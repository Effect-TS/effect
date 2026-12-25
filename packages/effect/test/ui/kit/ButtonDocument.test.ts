// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Button, Menu, Toolbar } from "effect/ui/kit"
import { activate, byId, container, key, popovers, tick } from "./utils/document.ts"

const Message = UiSchema.TaggedEnum({ SetOpen: { open: Schema.Boolean } })

// A menu's trigger, which is a toolbar item too, drawn on a button that is busy.
const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ busy: Schema.Boolean }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ open: false }),
  update: { SetOpen: ($, { open }) => $.evolve({ open }) },
  view: (h, model) =>
    Toolbar(h, {
      props: { items: [{ value: "menu" }, { value: "next" }] },
      view: (toolbar) =>
        toolbar.root(h.div).children(
          Menu(h, {
            props: { open: model.open, items: [{ value: "copy", label: "Copy" }] },
            onEmit: {
              RequestedOpen: () => Message.SetOpen({ open: true }),
              RequestedClose: () => Message.SetOpen({ open: false }),
              Picked: () => undefined,
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined
            },
            view: (menu) =>
              h.div(
                Button(h, {
                  element: toolbar.button({
                    element: menu.trigger({ element: h.button.attr("id", "menu") }),
                    value: "menu"
                  }),
                  props: { disabled: h.props.busy, focusableWhenDisabled: true }
                }).children("Edit"),
                menu.positioner(h.div).children(
                  menu.popup(h.div).children(menu.item({ element: h.div, value: "copy" }).children("Copy"))
                )
              )
          }),
          toolbar.button({ element: h.button.attr("id", "next"), value: "next" }).children("Next")
        )
    })
})

const presses = {
  "a mouse press": (target: Element) =>
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
  // The browser turns Enter and Space on a button into a click.
  "Enter or Space": (target: Element) => activate(target),
  ArrowDown: (target: Element) => key(target, "ArrowDown"),
  ArrowUp: (target: Element) => key(target, "ArrowUp")
}

describe("Button in a document", { concurrent: false }, () => {
  it.effect("a disabled button that stays focusable opens no menu stacked on it, however it is pressed, and still moves focus on", () =>
    Effect.gen(function*() {
      yield* popovers
      for (const [press, act] of Object.entries(presses)) {
        for (const busy of [true, false]) {
          yield* Effect.gen(function*() {
            yield* BrowserHost.mountEffect(Page, { busy }, yield* container)
            yield* tick
            byId("menu").focus()
            yield* tick
            act(byId("menu"))
            yield* tick
            assert.strictEqual(byId("menu").getAttribute("aria-expanded"), `${!busy}`, press)
            if (!busy) return
            key(byId("menu"), "ArrowRight")
            yield* tick
            assert.strictEqual(document.activeElement, byId("next"))
          }).pipe(Effect.scoped)
        }
      }
    }).pipe(Effect.scoped))
})
