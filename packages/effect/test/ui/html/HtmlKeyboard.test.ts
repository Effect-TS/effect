import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { Html, HtmlKeyboard, HtmlSubscription } from "effect/ui/html"
import { HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"

describe("HtmlKeyboard.shortcuts", () => {
  const key = (
    overrides: Partial<HtmlSubscription.GlobalPayload<Html.KeyPayload>>
  ): HtmlSubscription.GlobalPayload<Html.KeyPayload> => ({
    key: "",
    code: "",
    shift: false,
    ctrl: false,
    alt: false,
    meta: false,
    composing: false,
    repeat: false,
    editable: false,
    selectionStart: null,
    selectionEnd: null,
    timeStamp: 0,
    defaultPrevented: false,
    modal: false,
    ...overrides
  })

  it("matches rows in order with modifier, typing, repeat, composing and defaultPrevented guards", () => {
    const handle = HtmlKeyboard.shortcuts([
      { key: "?", message: "help" },
      { key: "Escape", message: "close", whileTyping: true },
      { key: "ArrowDown", message: "down", repeat: true },
      { key: "k", meta: true, shift: true, message: "cmd-shift-k" },
      { key: "k", meta: true, message: "cmd-k" },
      { key: "o", mod: true, message: "open" }
    ])
    Assert.strictEquals(handle(key({ key: "?", shift: true })), "help")
    Assert.isUndefined(handle(key({ key: "?", ctrl: true })))
    Assert.isUndefined(handle(key({ key: "?", editable: true })))
    Assert.isUndefined(handle(key({ key: "?", repeat: true })))
    Assert.isUndefined(handle(key({ key: "?", composing: true })))
    Assert.isUndefined(handle(key({ key: "?", defaultPrevented: true })))
    Assert.strictEquals(handle(key({ key: "Escape", editable: true })), "close")
    Assert.strictEquals(handle(key({ key: "ArrowDown", repeat: true })), "down")
    Assert.strictEquals(
      handle(key({ key: "k", meta: true, shift: true })),
      "cmd-shift-k"
    )
    Assert.strictEquals(handle(key({ key: "k", meta: true })), "cmd-k")
    Assert.strictEquals(handle(key({ key: "o", ctrl: true })), "open")
    Assert.strictEquals(handle(key({ key: "o", meta: true })), "open")
    Assert.isUndefined(handle(key({ key: "o", ctrl: true, meta: true })))
    Assert.isUndefined(handle(key({ key: "o", ctrl: true, alt: true })))
    Assert.isUndefined(handle(key({ key: "o" })))
    Assert.isUndefined(handle(key({ key: "x" })))
  })

  it("skips rows while a modal is open, unless they opt in with whileModal", () => {
    const handle = HtmlKeyboard.shortcuts([
      { key: "?", message: "help" },
      { key: "Escape", message: "close", whileModal: true }
    ])
    Assert.isUndefined(handle(key({ key: "?", modal: true })))
    Assert.strictEquals(handle(key({ key: "Escape", modal: true })), "close")
  })

  it.effect("works with both an element's keydown handler and HtmlSubscription.onDocument", () =>
    Effect.gen(function*() {
      const Panel = Html.component({
        name: "Panel",
        model: Schema.Array(Schema.String),
        message: Schema.String
      }).make({
        init: (): ReadonlyArray<string> => [],
        update: ($, entry) => [...$.model, entry],
        view: (h, log) =>
          h.div(
            h.button.on(
              "keydown",
              HtmlKeyboard.shortcuts([{ key: "j", message: "el:j" }]),
              { preventDefault: true }
            )
              .children("Row"),
            h.output(log.join(","))
          ),
        subscriptions: () => [
          HtmlSubscription.onDocument(
            "keydown",
            HtmlKeyboard.shortcuts([
              { key: "?", message: "doc:help" },
              { key: "Escape", message: "doc:close", whileTyping: true }
            ]),
            { preventDefault: true }
          )
        ]
      })
      const scene = yield* HtmlScene.make(Panel, {})
      scene.keydown(Locator.text("Row"), "j").expectDefaultPrevented()
        .keydown(Locator.text("Row"), "x").expectIgnored()
        .expectDefaultPrevented(false)
        .fireDocument("keydown", { key: "?", editable: true }).expectIgnored()
        .fireDocument("keydown", { key: "?", shift: true })
        .expectDefaultPrevented()
        .fireDocument("keydown", { key: "Escape", editable: true })
        .expectDefaultPrevented()
        .expect(Locator.tag("output")).toHaveText("el:j,doc:help,doc:close")
    }))
})
