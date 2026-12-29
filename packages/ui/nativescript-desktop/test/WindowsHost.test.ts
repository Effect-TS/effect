import * as WindowsHost from "@effect/ui-nativescript-desktop/WindowsHost"
import * as WindowsPlatform from "@effect/ui-nativescript-desktop/WindowsPlatform"
import * as Platform from "@effect/ui-nativescript/Platform"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import { DesktopDemo, flushMicrotasks } from "./utils/desktopDemo.ts"

const makeBackend = () => {
  const state = {
    frames: [] as Array<ReadonlyArray<WindowsHost.VisualItem>>,
    opened: [] as Array<WindowsHost.WindowsNode>,
    closed: 0,
    titles: [] as Array<string>,
    onClose: undefined as (() => void) | undefined
  }
  const backend: WindowsHost.Backend = {
    mode: "custom",
    renderFrame: (items) => {
      state.frames.push(items)
    },
    openDialog: (dialog, _items, _width, _height, _dark, onClose) => {
      state.opened.push(dialog)
      state.onClose = onClose
      return { id: state.opened.length }
    },
    closeDialog: () => {
      state.closed += 1
    },
    setTitle: (title) => {
      state.titles.push(title)
    }
  }
  return { state, backend }
}

describe("WindowsHost", () => {
  it("mounts a component, hit-tests clicks, takes input and opens a modal dialog", async () => {
    const { backend, state } = makeBackend()
    const host = WindowsHost.makeHost({ getViewportWidth: () => 460, getDarkMode: () => false, backend })

    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* WindowsHost.mountEffect(DesktopDemo, {}, host)
      yield* Effect.promise(flushMicrotasks)

      expect(state.frames.length).toBeGreaterThan(0)
      expect(host.items().some((item) => item.text === "Count: 0")).toBe(true)

      const increment = host.items().find((item) => item.node.id === "inc-btn")!
      expect(host.clickAt(increment.frame.x + increment.frame.width / 2, increment.frame.y + 2)).toBe(true)
      expect(host.clickAt(-10, -10)).toBe(false)
      yield* Effect.promise(flushMicrotasks)
      expect(host.items().some((item) => item.text === "Count: 1")).toBe(true)

      const input = host.items().find((item) => item.isInput)!
      expect(input.inputValue).toBe("hello")
      expect(input.placeholder).toBe("Type here")
      host.input(input.node, "winui")
      yield* Effect.promise(flushMicrotasks)
      expect(host.items().find((item) => item.isInput)?.inputValue).toBe("winui")

      host.click(host.items().find((item) => item.node.id === "open-dlg-btn")!.node)
      yield* Effect.promise(flushMicrotasks)
      expect(state.opened).toHaveLength(1)
      expect(host.dialogItems(state.opened[0]!).some((item) => item.text === "Modal draft: winui")).toBe(true)

      // The user closing the dialog window sends `cancel`; the Model closes it.
      state.onClose?.()
      yield* Effect.promise(flushMicrotasks)
      expect(state.closed).toBe(0)
      expect(host.dialogItems(state.opened[0]!)).toEqual([])

      expect(state.titles).toEqual(["Desktop demo"])
    })))
    host.dispose()
  })

  it("puts back an edit the Model rejects and keeps one to an uncontrolled input", async () => {
    const Msg = UiSchema.TaggedEnum({ Typed: { value: Schema.String } })
    const Locked = Html.component({
      name: "Locked",
      model: Schema.Struct({ value: Schema.String }),
      message: Msg
    }).make({
      init: () => ({ value: "fixed" }),
      update: { Typed: ($) => $.model },
      view: (h, model) =>
        h.div.children(
          h.input.id("locked").value(model.value).on("input", (p) => Msg.Typed({ value: p.value })),
          h.input.id("free")
        )
    })
    const { backend, state } = makeBackend()
    const host = WindowsHost.makeHost({ getViewportWidth: () => 460, getDarkMode: () => false, backend })

    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* WindowsHost.mountEffect(Locked, {}, host)
      yield* Effect.promise(flushMicrotasks)
      const byId = (id: string) => host.items().find((item) => item.node.id === id)!

      const drawn = state.frames.length
      host.input(byId("free").node, "typed")
      yield* Effect.promise(flushMicrotasks)
      expect(state.frames.length).toBe(drawn)
      host.relayout()
      expect(byId("free").inputValue).toBe("typed")

      host.input(byId("locked").node, "changed")
      yield* Effect.promise(flushMicrotasks)
      expect(state.frames.length).toBe(drawn + 2)
      expect(byId("locked").inputValue).toBe("fixed")
    })))
  })

  it("submits a form's named fields from a submit button", async () => {
    const submitted: Array<Html.SubmitPayload> = []
    const Msg = UiSchema.TaggedEnum({ Submitted: {} })
    const Form = Html.component({ name: "Form", model: Schema.Struct({}), message: Msg }).make({
      init: () => ({}),
      update: { Submitted: ($) => $.model },
      view: (h) =>
        h.form.on("submit", (payload) => {
          submitted.push(payload)
          return Msg.Submitted()
        }).children(
          h.input.attr("name", "email").attr("value", "a@b.c"),
          h.button.id("send").attr("type", "submit").children("Send"),
          h.button.id("plain").attr("type", "button").children("Plain")
        )
    })
    const { backend } = makeBackend()
    const host = WindowsHost.makeHost({ getViewportWidth: () => 460, getDarkMode: () => false, backend })

    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* WindowsHost.mountEffect(Form, {}, host)
      yield* Effect.promise(flushMicrotasks)
      host.click(host.items().find((item) => item.node.id === "plain")!.node)
      host.click(host.items().find((item) => item.node.id === "send")!.node)
      expect(submitted).toEqual([{ fields: { email: "a@b.c" }, entries: [["email", "a@b.c"]] }])
    })))
  })

  it("closes an open dialog when it leaves the tree", async () => {
    const Msg = UiSchema.TaggedEnum({ Hide: {} })
    const Toggle = Html.component({ name: "Toggle", model: Schema.Struct({ shown: Schema.Boolean }), message: Msg })
      .make({
        init: () => ({ shown: true }),
        update: { Hide: ($) => $.evolve({ shown: false }) },
        view: (h, model) =>
          h.div.children(
            h.button.id("hide").on("click", Msg.Hide()).children("Hide"),
            model.shown ? h.dialog.open(true).children(h.p("Shown")) : null
          )
      })
    const { backend, state } = makeBackend()
    const host = WindowsHost.makeHost({ getViewportWidth: () => 460, getDarkMode: () => false, backend })

    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* WindowsHost.mountEffect(Toggle, {}, host)
      yield* Effect.promise(flushMicrotasks)
      expect(state.opened).toHaveLength(1)
      host.click(host.items().find((item) => item.node.id === "hide")!.node)
      yield* Effect.promise(flushMicrotasks)
      expect(state.closed).toBe(1)
    })))
  })

  it("answers prefers-color-scheme from the host's appearance", async () => {
    const { backend } = makeBackend()
    const host = WindowsHost.makeHost({ getViewportWidth: () => 460, getDarkMode: () => true, backend })
    const media = await Effect.runPromise(
      Effect.gen(function*() {
        const queries = yield* HtmlSubscription.MediaQueries
        return [
          queries.matches("(prefers-color-scheme: dark)"),
          queries.matches("(prefers-color-scheme: light)"),
          queries.matches("(min-width: 600px)")
        ]
      }).pipe(Effect.provide(WindowsHost.layer(host)))
    )
    expect(media).toEqual([true, false, undefined])
  })
})

describe("WindowsPlatform", () => {
  it("provides the Platform services without WinRT", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const device = yield* Platform.DeviceInfo
        const haptics = yield* Platform.Haptics
        const lifecycle = yield* Platform.AppLifecycle
        const clipboard = yield* Platform.Clipboard
        yield* haptics.tap
        yield* clipboard.copy("windows-effect-ui")
        return {
          info: device.info,
          copied: yield* clipboard.read,
          appearance: yield* lifecycle.appearance,
          state: yield* lifecycle.state
        }
      }).pipe(Effect.provide(WindowsPlatform.layer))
    )
    expect(result.info).toMatchObject({ platform: "windows", host: "windows", osVersion: "Windows", isNative: true })
    expect(result.copied).toBe("windows-effect-ui")
    expect(result.appearance).toBe("light")
    expect(result.state).toBe("active")
  })
})
