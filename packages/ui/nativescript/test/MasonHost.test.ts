import { describe, expect, it, vi } from "vitest"

// Mock NativeScript & MasonKit native modules so MasonHost runs cleanly in Node Vitest.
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
import { TestDialogPresenter, TestMasonView } from "@effect/ui-nativescript/testing"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Switch } from "effect/ui/kit"

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 10))

describe("MasonHost (HTML-compatible NativeScript host)", () => {
  it("mounts and updates a shared Html.component with click events and live text nodes", async () => {
    const Msg = UiSchema.TaggedEnum({
      ClickedIncrement: {},
      ClickedReset: {}
    })

    const Counter = Html.component({
      name: "Counter",
      model: Schema.Struct({ count: Schema.Number }),
      message: Msg
    }).make({
      init: () => ({ count: 0 }),
      update: {
        ClickedIncrement: ($) => $.evolve({ count: (c) => c + 1 }),
        ClickedReset: ($) => $.evolve({ count: 0 })
      },
      view: (h, model) =>
        h.div.class("counter p-4").children(
          h.h2("Counter"),
          h.p.id("count").children(`Count: ${model.count}`),
          h.button.id("inc").on("click", Msg.ClickedIncrement()).children("+1"),
          h.button.id("reset").on("click", Msg.ClickedReset()).children("Reset")
        )
    })

    const rootContainer = TestMasonView.make("scroll")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const mounted = yield* MasonHost.mountEffect(
            Counter,
            {},
            rootContainer,
            {
              host: {
                createElement: (tag) => TestMasonView.make(tag)
              }
            }
          )

          expect(mounted.model()).toEqual({ count: 0 })
          const countEl = TestMasonView.find(rootContainer, (v) => v.id === "count")[0]!
          expect(TestMasonView.textContent(countEl)).toBe("Count: 0")

          const incBtn = TestMasonView.find(rootContainer, (v) => v.id === "inc")[0]!
          incBtn.emit("click")
          incBtn.emit("click")
          yield* Effect.promise(flushMicrotasks)

          expect(mounted.model()).toEqual({ count: 2 })
          expect(TestMasonView.textContent(countEl)).toBe("Count: 2")

          const resetBtn = TestMasonView.find(rootContainer, (v) => v.id === "reset")[0]!
          resetBtn.emit("click")
          yield* Effect.promise(flushMicrotasks)

          expect(mounted.model()).toEqual({ count: 0 })
          expect(TestMasonView.textContent(countEl)).toBe("Count: 0")
        })
      )
    )
  })

  it("supports controlled inputs, form submission, and reverts rejected edits", async () => {
    const Msg = UiSchema.TaggedEnum({
      UpdatedDraft: { value: Schema.String },
      Submitted: { value: Schema.String }
    })

    const FormComp = Html.component({
      name: "FormComp",
      model: Schema.Struct({ draft: Schema.String, lastSubmitted: Schema.String }),
      message: Msg
    }).make({
      init: () => ({ draft: "", lastSubmitted: "" }),
      update: {
        // Reject digits to verify controlled input revert.
        UpdatedDraft: ($, { value }) => /\d/.test(value) ? $.model : $.evolve({ draft: value }),
        Submitted: ($, { value }) => $.evolve({ draft: "", lastSubmitted: value })
      },
      view: (h, model) =>
        h.form
          .on("submit", ({ fields }) => Msg.Submitted({ value: fields["title"] ?? "" }))
          .children(
            h.input
              .id("title-input")
              .attr("name", "title")
              .value(model.draft)
              .on("input", ({ value }) => Msg.UpdatedDraft({ value })),
            h.button.id("submit-btn").attr("type", "submit").children("Save")
          )
    })

    const rootContainer = TestMasonView.make("scroll")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const mounted = yield* MasonHost.mountEffect(
            FormComp,
            {},
            rootContainer,
            {
              host: {
                createElement: (tag) => TestMasonView.make(tag)
              }
            }
          )

          const input = TestMasonView.find(rootContainer, (v) => v.id === "title-input")[0]!
          input.value = "Ship MasonHost"
          input.emit("input", { value: "Ship MasonHost" })
          yield* Effect.promise(flushMicrotasks)
          expect(mounted.model()?.draft).toBe("Ship MasonHost")

          // Rejected input containing digits reverts back to model value.
          input.value = "Ship123"
          input.emit("input", { value: "Ship123" })
          yield* Effect.promise(flushMicrotasks)
          expect(mounted.model()?.draft).toBe("Ship MasonHost")
          expect(input.value).toBe("Ship MasonHost")

          // Clicking submit button dispatches form `submit` with collected fields.
          const submitBtn = TestMasonView.find(rootContainer, (v) => v.id === "submit-btn")[0]!
          submitBtn.emit("click")
          yield* Effect.promise(flushMicrotasks)
          expect(mounted.model()).toEqual({ draft: "", lastSubmitted: "Ship MasonHost" })
          expect(input.value).toBe("")
        })
      )
    )
  })

  it("presents <dialog> through the DialogPresenter and handles cancel events", async () => {
    const Msg = UiSchema.TaggedEnum({
      ClickedOpen: {},
      CancelledDialog: {}
    })

    const DialogDemo = Html.component({
      name: "DialogDemo",
      model: Schema.Struct({ open: Schema.Boolean }),
      message: Msg
    }).make({
      init: () => ({ open: false }),
      update: {
        ClickedOpen: ($) => $.evolve({ open: true }),
        CancelledDialog: ($) => $.evolve({ open: false })
      },
      view: (h, model) =>
        h.div(
          h.button.id("open-btn").on("click", Msg.ClickedOpen()).children("Open"),
          h.dialog
            .id("modal-dialog")
            .modal(model.open)
            .on("cancel", Msg.CancelledDialog())
            .children(h.p("Native Modal Content"))
        )
    })

    const rootContainer = TestMasonView.make("scroll")
    const dialogs = TestDialogPresenter.make()

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const mounted = yield* MasonHost.mountEffect(DialogDemo, {}, rootContainer, {
            host: {
              createElement: (tag) => TestMasonView.make(tag),
              dialogPresenter: dialogs.presenter
            }
          })

          expect(dialogs.openDialogs.size).toBe(0)

          TestMasonView.find(rootContainer, (v) => v.id === "open-btn")[0]!.emit("click")
          yield* Effect.promise(flushMicrotasks)

          expect(mounted.model()).toEqual({ open: true })
          expect(dialogs.openDialogs.size).toBe(1)

          const [record] = [...dialogs.openDialogs.values()]
          expect(record?.mode).toBe("modal")
          expect(TestMasonView.textContent(record?.dialog)).toBe("Native Modal Content")

          // A backdrop tap cancels; the Model closes the dialog.
          record?.onCancel()
          yield* Effect.promise(flushMicrotasks)

          expect(mounted.model()).toEqual({ open: false })
          expect(dialogs.openDialogs.size).toBe(0)
        })
      )
    )
  })

  it("renders @effect/ui-kit Switch with data-checked / data-unchecked CSS state notifications", async () => {
    const Msg = UiSchema.TaggedEnum({
      ToggledHaptics: { checked: Schema.Boolean }
    })

    const SettingsComp = Html.component({
      name: "SettingsComp",
      model: Schema.Struct({ enabled: Schema.Boolean }),
      message: Msg
    }).make({
      init: () => ({ enabled: false }),
      update: {
        ToggledHaptics: ($, { checked }) => $.evolve({ enabled: checked })
      },
      view: (h, model) =>
        Switch(h, {
          props: { checked: model.enabled },
          onToggle: ({ checked }) => Msg.ToggledHaptics({ checked }),
          view: (parts) =>
            parts
              .root(h.button.id("haptics-switch").class("switch"))
              .children(parts.thumb(h.span.class("thumb")))
        })
    })

    const rootContainer = TestMasonView.make("scroll")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const mounted = yield* MasonHost.mountEffect(
            SettingsComp,
            {},
            rootContainer,
            {
              host: {
                createElement: (tag) => TestMasonView.make(tag)
              }
            }
          )

          const sw = TestMasonView.find(rootContainer, (v) => v.id === "haptics-switch")[0]!
          expect(sw["role"]).toBe("switch")
          expect(sw["data-unchecked"]).toBe("")
          expect(sw["data-checked"]).toBeUndefined()
          const initialCssTicks = sw.cssStateChanges

          sw.emit("click")
          yield* Effect.promise(flushMicrotasks)

          expect(mounted.model()).toEqual({ enabled: true })
          expect(sw["data-checked"]).toBe("")
          expect(sw["data-unchecked"]).toBeUndefined()
          expect(sw.cssStateChanges).toBeGreaterThan(initialCssTicks)
        })
      )
    )
  })

  it("renders no box for @effect/ui-kit Switch's hidden input and still submits its value", async () => {
    const Msg = UiSchema.TaggedEnum({
      ToggledHaptics: { checked: Schema.Boolean },
      Submitted: { value: Schema.String }
    })

    const SettingsForm = Html.component({
      name: "SettingsForm",
      model: Schema.Struct({ enabled: Schema.Boolean, submitted: Schema.String }),
      message: Msg
    }).make({
      init: () => ({ enabled: true, submitted: "" }),
      update: {
        ToggledHaptics: ($, { checked }) => $.evolve({ enabled: checked }),
        Submitted: ($, { value }) => $.evolve({ submitted: value })
      },
      view: (h, model) =>
        h.form
          .on("submit", ({ fields }) => Msg.Submitted({ value: fields["haptics"] ?? "" }))
          .children(
            Switch(h, {
              props: { checked: model.enabled, name: "haptics" },
              onToggle: ({ checked }) => Msg.ToggledHaptics({ checked }),
              view: (parts) =>
                parts
                  .root(h.button.id("haptics-switch"))
                  .children(parts.thumb(h.span.class("thumb")))
            }),
            h.button.id("save").attr("type", "submit").children("Save")
          )
    })

    const rootContainer = TestMasonView.make("scroll")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const mounted = yield* MasonHost.mountEffect(
            SettingsForm,
            {},
            rootContainer,
            { host: { createElement: (tag) => TestMasonView.make(tag) } }
          )

          const sw = TestMasonView.find(rootContainer, (v) => v.id === "haptics-switch")[0]!
          const [hidden] = TestMasonView.find(sw, (v) => v.tag === "input")
          expect(hidden?.type).toBe("hidden")
          expect(hidden?.visibility).toBe("collapse")
          expect(hidden?.style["display"]).toBe("none")

          TestMasonView.find(rootContainer, (v) => v.id === "save")[0]!.emit("click")
          yield* Effect.promise(flushMicrotasks)
          expect(mounted.model()?.submitted).toBe("on")
        })
      )
    )
  })
})

describe("MasonHost extensions", () => {
  const make = (tag: string) => TestMasonView.make(tag)

  it("attaches <select> and <dialog> children inline when no extension owns them", () => {
    const host = MasonHost.makeHost({ createElement: make, extensions: [] })
    const root = make("div")
    const select = host.createElement("select", {})
    const option = host.createElement("option", {})
    const dialog = host.createElement("dialog", {})
    host.insertBefore(select, option, undefined)
    host.insertBefore(root, select, undefined)
    host.insertBefore(root, dialog, undefined)

    expect((select as TestMasonView.TestMasonView).nativeChildren).toEqual([option])
    expect(root.nativeChildren).toEqual([select, dialog])
  })

  it("runs an extension's hooks for the elements it owns", () => {
    const calls: Array<string> = []
    const host = MasonHost.makeHost({
      createElement: make,
      extensions: [{
        make: (ext) => ({
          created: (_, tag) => calls.push(`created ${tag}`),
          ownsChildren: (tag) => tag === "chart",
          setAttr: (_, tag, name) => tag === "chart" && name === "data",
          inserted: (node) => calls.push(`inserted ${ext.tagOf(node)}`),
          childrenChanged: (parent) => calls.push(`childrenChanged ${ext.tagOf(parent)}`),
          removed: (_, tag) => calls.push(`removed ${tag}`),
          commit: () => calls.push("commit")
        })
      }]
    })
    const chart = host.createElement("chart", {})
    const bar = host.createElement("bar", {})
    host.insertBefore(chart, bar, undefined)
    host.setAttr(chart, "data", "1,2,3")
    host.setAttr(chart, "title", "Sales")
    host.commit?.()
    host.remove(chart)

    const view = chart as TestMasonView.TestMasonView
    expect(view.nativeChildren).toEqual([])
    expect(host.parentOf(bar)).toBe(chart)
    expect(view["data"]).toBeUndefined()
    expect(view["title"]).toBe("Sales")
    expect(calls).toEqual(["created chart", "created bar", "inserted bar", "commit", "removed chart", "removed bar"])
  })

  it("tells extensions about the parent a moved node left", () => {
    const changed: Array<unknown> = []
    const host = MasonHost.makeHost({
      createElement: make,
      extensions: [{ make: () => ({ childrenChanged: (parent) => changed.push(parent) }) }]
    })
    const from = host.createElement("div", {})
    const to = host.createElement("div", {})
    const child = host.createElement("span", {})
    host.insertBefore(from, child, undefined)
    host.insertBefore(to, child, undefined)

    expect(changed).toEqual([from])
    expect(host.parentOf(child)).toBe(to)
  })

  it("lets an extension take over a controlled prop", () => {
    const seen: Array<unknown> = []
    const host = MasonHost.makeHost({
      createElement: make,
      extensions: [{
        make: () => ({
          setControlled: (_, tag, name, value) => {
            if (tag !== "gauge" || name !== "value") return false
            seen.push(value)
            return true
          }
        })
      }]
    })
    const gauge = host.createElement("gauge", {})
    const input = host.createElement("input", {})
    host.setProp(gauge, "value", 3)
    host.setProp(gauge, "value", undefined)
    host.setProp(input, "value", "typed")

    expect(seen).toEqual([3, undefined])
    expect((gauge as TestMasonView.TestMasonView).value).toBe("")
    expect((input as TestMasonView.TestMasonView).value).toBe("typed")
  })
})
