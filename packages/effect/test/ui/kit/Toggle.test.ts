import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema, View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Toggle, type ToggleElement, Tooltip } from "effect/ui/kit"
import { Locator, TestHost } from "effect/ui/testing"

const ToolbarMessage = UiSchema.TaggedEnum({
  ToggledBold: { pressed: Schema.Boolean },
  RequestedCloseTip: {}
})

// The toggle stacked on a tooltip trigger: the tooltip's part has its own
// handler layer, so both hear the click.
const Toolbar = Html.component({
  name: "Toolbar",
  model: Schema.Struct({ bold: Schema.Boolean, open: Schema.Boolean }),
  message: ToolbarMessage
}).make({
  init: () => ({ bold: false, open: true }),
  update: {
    ToggledBold: ($, { pressed }) => ({ ...$.model, bold: pressed }),
    RequestedCloseTip: ($) => ({ ...$.model, open: false })
  },
  view: (h, model) =>
    Tooltip(h, {
      key: "bold",
      props: { open: model.open },
      onEmit: (event) =>
        event._tag === "RequestedClose"
          ? ToolbarMessage.RequestedCloseTip()
          : undefined,
      view: (tooltip) =>
        Toggle(h, {
          element: tooltip.trigger(h.button),
          props: { pressed: model.bold },
          onToggle: ({ pressed }) => ToolbarMessage.ToggledBold({ pressed })
        }).children("Bold")
    })
})

const toggle = Locator.tag("button")
const h = View.makeHelper<typeof ToolbarMessage.Type, {}, Html.Elements>(
  {},
  Html
)

describe("Toggle", () => {
  it.effect("stacked on a tooltip trigger, a click toggles and dismisses the tooltip", () =>
    Effect.gen(function*() {
      const root = yield* TestHost.mount(Toolbar, {})
      const before = root.get(toggle).attrs
      Assert.strictEquals(before?.["data-popup-open"], "")

      Locator.fire(root.get(toggle), "click")
      yield* TestHost.settle
      const after = root.get(toggle).attrs
      Assert.strictEquals(after?.["aria-pressed"], "true")
      Assert.strictEquals(after?.["data-pressed"], "")
      Assert.isUndefined(after?.["data-popup-open"])

      Locator.fire(root.get(toggle), "click")
      yield* TestHost.settle
      const released = root.get(toggle).attrs
      Assert.strictEquals(released?.["aria-pressed"], "false")
      Assert.isUndefined(released?.["data-pressed"])
    }).pipe(Effect.provide(TestHost.layer())))

  it("the toggle's own attributes win before and after the call, the consumer's others stay, and a click handler clashes with onToggle", () => {
    const own = (element: ToggleElement<typeof ToolbarMessage.Type>) =>
      element
        .class("tool")
        .attrs({
          type: "submit",
          "aria-pressed": "mixed",
          "aria-disabled": "true",
          "data-pressed": "x",
          "data-disabled": "x"
        })
        .disabled(true)
    // Set on the element before the call, the state leaves each one absent.
    const before = View.build(
      Toggle(h, { element: own(h.button), props: { pressed: false } }),
      []
    )
    Assert.equals(before.attrs, {
      class: "tool",
      type: "button",
      "aria-pressed": "false"
    })
    const onToggle = ({ pressed }: { readonly pressed: boolean }) => ToolbarMessage.ToggledBold({ pressed })
    const { click } = View.build(Toggle(h, { props: { pressed: false }, onToggle }), [])
      .handlers
    Assert.equals(
      typeof click === "function" ? click({}) : click,
      ToolbarMessage.ToggledBold({ pressed: true })
    )

    // Chained after the call, the state sets each one.
    const props = { pressed: true, disabled: true }
    const after = View.build(own(Toggle(h, { props, onToggle })), [])
    Assert.isUndefined(after.handlers.click)
    Assert.equals(after.attrs, {
      class: "tool",
      type: "button",
      "aria-pressed": "true",
      "data-pressed": "",
      "data-disabled": "",
      disabled: ""
    })

    const clicked = ToolbarMessage.RequestedCloseTip()
    Assert.equals(
      View.build(
        Toggle(h, {
          element: h.button.on("click", clicked),
          props: { pressed: false }
        }),
        []
      ).handlers,
      { click: clicked }
    )
    for (const disabled of [false, true]) {
      const props = { pressed: false, disabled }
      Assert.match(
        Assert.throws(() =>
          View.build(
            Toggle(h, {
              element: h.button.on("click", clicked),
              props,
              onToggle
            }),
            []
          ), Error).message,
        /Toggle: the element already handles click/
      )
      Assert.match(
        Assert.throws(() => View.build(Toggle(h, { props, onToggle }).on("click", clicked), []), Error).message,
        /Toggle: the element already handles click/
      )
    }
  })
})
