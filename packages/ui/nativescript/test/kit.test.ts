import { describe, expect, it, vi } from "vitest"

vi.mock("@nativescript/core", () => ({
  Application: {
    run: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    getRootView: () => undefined,
    systemAppearance: () => "light",
    systemAppearanceChangedEvent: "systemAppearanceChanged",
    orientationChangedEvent: "orientationChanged",
    resumeEvent: "resume",
    suspendEvent: "suspend"
  },
  CSSType: () => (cls: unknown) => cls,
  Frame: vi.fn(),
  Page: vi.fn(),
  Screen: { mainScreen: { widthDIPs: 390, heightDIPs: 844 } }
}))

vi.mock("@triniwiz/nativescript-masonkit", () => {
  class StubView {
    readonly stub = true
  }
  const names = [
    "A",
    "Abbr",
    "Address",
    "Article",
    "Aside",
    "B",
    "Bdi",
    "Bdo",
    "Blockquote",
    "Br",
    "Cite",
    "Code",
    "Dd",
    "Del",
    "Details",
    "Dfn",
    "Div",
    "Dl",
    "Dt",
    "Em",
    "Fieldset",
    "Figcaption",
    "Figure",
    "Footer",
    "Form",
    "Header",
    "Hgroup",
    "Hr",
    "I",
    "Img",
    "Input",
    "Ins",
    "Legend",
    "Link",
    "Main",
    "Mark",
    "Nav",
    "Ol",
    "Output",
    "P",
    "Picture",
    "Pre",
    "Q",
    "S",
    "Samp",
    "Scroll",
    "Section",
    "Small",
    "Span",
    "Strong",
    "Sub",
    "Summary",
    "Sup",
    "TextArea",
    "Time",
    "U",
    "Ul",
    "Var"
  ]
  const mod: Record<string, unknown> = {
    View: Object.assign(class extends StubView {}, { preflight: false })
  }
  for (const name of names) mod[name] = StubView
  return mod
})

import * as MasonHost from "@effect/ui-nativescript/MasonHost"
import * as NativeScriptCrash from "@effect/ui-nativescript/NativeScriptCrash"
import * as NativeScriptDevTools from "@effect/ui-nativescript/NativeScriptDevTools"
import * as NativeScriptKeyboard from "@effect/ui-nativescript/NativeScriptKeyboard"
import * as NativeScriptMotion from "@effect/ui-nativescript/NativeScriptMotion"
import { TestKeyboard, TestMasonView, TestMotion } from "@effect/ui-nativescript/testing"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Socket from "effect/socket/Socket"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

const settle = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 25)))

const host = { createElement: (tag: string) => TestMasonView.make(tag) }

describe("NativeScriptMotion on MasonHost", () => {
  it("animates on mount, drops `from` on updates, and runs animateTo on a ref", async () => {
    const Box = Html.ref("motion-box", "div")
    const Msg = UiSchema.TaggedEnum({ Toggle: {}, Pulse: {} })

    const MotionCard = Html.component({
      name: "MotionCard",
      model: Schema.Struct({ shifted: Schema.Boolean }),
      message: Msg
    }).make({
      init: () => ({ shifted: false }),
      update: {
        Toggle: ($) => $.evolve({ shifted: (s) => !s }),
        Pulse: ($) => $.run(NativeScriptMotion.animateTo(Box, { to: { scale: 1.12 }, spring: { damping: 0.6 } }))
      },
      view: (h, model) =>
        h.div
          .ref(Box)
          .onMount(
            NativeScriptMotion.track({
              from: { opacity: 0, translateY: 16 },
              to: { opacity: 1, translateX: model.shifted ? 120 : 0, translateY: 0 },
              spring: true
            })
          )
          .children("box")
    })

    const motion = TestMotion.make()
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = yield* MasonHost.mountEffect(MotionCard, {}, TestMasonView.make("scroll"), {
            host
          })
          yield* settle
          expect(motion.recorded).toHaveLength(1)
          expect(motion.recorded[0]!.spec.from).toEqual({ opacity: 0, translateY: 16 })
          expect(motion.recorded[0]!.spec.to.translateX).toBe(0)

          root.send(Msg.Toggle())
          yield* settle
          const toggled = motion.recorded.at(-1)!
          expect(toggled.spec).not.toHaveProperty("from")
          expect(toggled.spec.to.translateX).toBe(120)
          expect(toggled.node).toBe(motion.recorded[0]!.node)

          root.send(Msg.Pulse())
          yield* settle
          const pulsed = motion.recorded.at(-1)!
          expect(pulsed.spec.to.scale).toBe(1.12)
          expect(pulsed.node).toBe(motion.recorded[0]!.node)
        }).pipe(Effect.provide(motion.layer))
      )
    )
  })
})

describe("NativeScriptKeyboard on MasonHost", () => {
  it("streams keyboard changes into the Model and dismisses through the Command", async () => {
    const keyboard = TestKeyboard.make()
    const Msg = UiSchema.TaggedEnum({
      KeyboardChanged: { height: Schema.Number, visible: Schema.Boolean },
      PressedDone: {}
    })

    const Composer = Html.component({
      name: "Composer",
      model: Schema.Struct({ height: Schema.Number, visible: Schema.Boolean }),
      message: Msg
    }).make({
      init: () => ({ height: 0, visible: false }),
      subscriptions: () => [
        NativeScriptKeyboard.watchKeyboard((state) =>
          Msg.KeyboardChanged({ height: state.height, visible: state.visible })
        )
      ],
      update: {
        KeyboardChanged: ($, { height, visible }) => $.evolve({ height, visible }),
        PressedDone: ($) => $.run(NativeScriptKeyboard.DismissKeyboard.make())
      },
      view: (h, model) => h.div.children(`kb:${model.height}:${model.visible}`)
    })

    const layer = Layer.mergeAll(
      keyboard.layer,
      NativeScriptKeyboard.DismissKeyboard.layer.pipe(Layer.provide(keyboard.layer))
    )
    const container = TestMasonView.make("scroll")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = yield* MasonHost.mountEffect(Composer, {}, container, { host })
          yield* settle

          keyboard.emit({ visible: true, height: 336, durationMs: 250, phase: "visible" })
          yield* settle
          expect(TestMasonView.textContent(container)).toContain("kb:336:true")

          root.send(Msg.PressedDone())
          yield* settle
          expect(keyboard.dismissCount()).toBe(1)
          expect(TestMasonView.textContent(container)).toContain("kb:0:false")
        }).pipe(Effect.provide(layer))
      )
    )
  })
})

describe("NativeScriptCrash on MasonHost", () => {
  it("shows the HTML fallback when the root fails, with working buttons", async () => {
    let copied = ""
    let restarted = 0

    const Broken = Html.component({
      name: "Broken",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({ Explode: {} })
    }).make({
      init: () => ({}),
      update: {
        Explode: () => {
          throw new Error("Boom in update")
        }
      },
      view: (h) => h.div.children("healthy")
    })

    const container = TestMasonView.make("scroll")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = yield* MasonHost.mountEffect(Broken, {}, container, {
            host,
            fallback: NativeScriptCrash.makeHtmlCrashFallback({
              componentName: "Broken",
              onCopy: (text) => {
                copied = text
              },
              onRestart: () => {
                restarted += 1
              }
            })
          })

          expect(TestMasonView.textContent(container)).toContain("healthy")
          root.send({ _tag: "Explode" })
          yield* settle

          expect(TestMasonView.textContent(container)).toContain("Broken encountered an error")
          expect(TestMasonView.textContent(container)).toContain("Boom in update")

          TestMasonView.find(container, (v) => v.id === "crash-copy-btn")[0]!.emit("click")
          TestMasonView.find(container, (v) => v.id === "crash-restart-btn")[0]!.emit("click")
          expect(copied).toContain("[Broken] Broken encountered an error")
          expect(copied).toContain("Boom in update")
          expect(restarted).toBe(1)
        })
      )
    )
  })

  it("reads the Cause of an AsyncResult.Failure", () => {
    const report = NativeScriptCrash.buildCrashReport(
      { _tag: "Failure", cause: Cause.die(new Error("Simulated native crash")) },
      "PulseApp",
      () => new Date("2026-11-26T00:00:00.000Z")
    )
    expect(report.title).toBe("PulseApp encountered an error")
    expect(report.message).toContain("Simulated native crash")
    expect(report.timestamp).toBe("2026-11-26T00:00:00.000Z")
    expect(NativeScriptCrash.formatCrashText(report)).toContain("[PulseApp]")
  })
})

describe("NativeScriptDevTools on MasonHost", () => {
  it("streams Hello and Wire frames to the server's /log route", async () => {
    const urls: Array<string> = []
    const sent: Array<string> = []
    const socket: Socket.WebSocketLike = {
      readyState: 1,
      addEventListener() {},
      removeEventListener() {},
      close() {},
      send(data) {
        sent.push(String(data))
      }
    }
    const ws = Layer.succeed(Socket.WebSocketConstructor, (url) => {
      urls.push(url)
      return socket
    })

    const Counter = Html.component({
      name: "DevToolsCounter",
      model: Schema.Struct({ count: Schema.Number }),
      message: UiSchema.TaggedEnum({ Inc: {} })
    }).make({
      init: () => ({ count: 0 }),
      update: { Inc: ($) => $.evolve({ count: (c) => c + 1 }) },
      view: (h, model) => h.div.children(String(model.count))
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = yield* MasonHost.mountEffect(Counter, {}, TestMasonView.make("scroll"), { host })
          root.send({ _tag: "Inc" })
          yield* settle
        }).pipe(
          Effect.provide(
            NativeScriptDevTools.layerWebSocket({ server: "http://127.0.0.1:4775" }).pipe(Layer.provide(ws))
          )
        )
      )
    )

    expect(urls).toEqual(["ws://127.0.0.1:4775/log"])
    const frames = sent.map((raw) => JSON.parse(raw) as { readonly _tag: string; readonly host?: string })
    expect(frames[0]).toMatchObject({ _tag: "Hello", host: "native" })
    expect(frames.some((frame) => frame._tag === "Mounted")).toBe(true)
    expect(frames.some((frame) => frame._tag === "Update")).toBe(true)
  })
})
