// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Checkbox, CheckboxGroup, Field } from "effect/ui/kit"
import { container, tick } from "./utils/document.ts"

const fruits = ["apple", "pear", "plum", "fig"]

const BasketMessage = UiSchema.TaggedEnum({
  ChangedFruits: { value: Schema.Array(Schema.String) },
  ToggledPear: { checked: Schema.Boolean },
  ToggledLock: {},
  ToggledFreeze: {}
})

const SenderMessage = UiSchema.TaggedEnum({ Clicked: {} })

const Sender = Html.component({
  name: "Sender",
  model: Schema.Struct({}),
  message: SenderMessage,
  reads: { group: { provider: CheckboxGroup } }
}).make({
  init: () => ({}),
  update: {
    Clicked: ($) => $.send(CheckboxGroup, { _tag: "ToggledItem", value: "pear" })
  },
  view: (h) =>
    h.button.class("sender").attr("type", "button").on(
      "click",
      SenderMessage.Clicked()
    )
})

const Basket = Html.component({
  name: "Basket",
  model: Schema.Struct({
    fruits: Schema.Array(Schema.String),
    pearToggled: Schema.NullOr(Schema.Boolean),
    locked: Schema.Boolean,
    frozen: Schema.Boolean
  }),
  message: BasketMessage
}).make({
  init: () => ({
    fruits: ["apple", "fig"],
    pearToggled: null,
    locked: false,
    frozen: false
  }),
  update: {
    ChangedFruits: ($, { value }) => ({ ...$.model, fruits: value }),
    ToggledPear: ($, { checked }) => ({ ...$.model, pearToggled: checked }),
    ToggledLock: ($) => ({ ...$.model, locked: !$.model.locked }),
    ToggledFreeze: ($) => ({ ...$.model, frozen: !$.model.frozen })
  },
  view: (h, model) =>
    h.form.attr(
      "data-pear-toggled",
      model.pearToggled === null ? undefined : String(model.pearToggled)
    ).children(
      Field(h, {
        props: { disabled: model.locked },
        view: (field) =>
          field.root(h.div).children(
            field.legend(h.div.class("legend")).children("Fruit"),
            CheckboxGroup(h, {
              props: {
                value: model.fruits,
                allValues: fruits,
                name: "fruit",
                disabled: field.disabled
              },
              onEmit: {
                Updated: ({ value }) => BasketMessage.ChangedFruits({ value })
              },
              view: (checkboxGroup) =>
                checkboxGroup.root(
                  field.group(
                    h.div.class("group").attrs({
                      role: "list",
                      "data-disabled": ""
                    })
                  )
                )
                  .children(
                    h.label.children(
                      Checkbox(h, {
                        props: { parent: true, name: "all" },
                        view: (checkbox) =>
                          checkbox.root(
                            field.member(
                              h.button.class("parent").attrs({
                                id: "all-fruit",
                                "aria-controls": "panel"
                              })
                            )
                          )
                      }),
                      "All"
                    ),
                    h.label.children(
                      Checkbox(h, {
                        key: "extra",
                        props: { name: "extra", uncheckedValue: "no" },
                        view: (checkbox) => checkbox.root(h.button.class("extra"))
                      }),
                      "Extra"
                    ),
                    Sender(h, { key: "sender" }),
                    ...fruits.map((fruit) =>
                      h.label.children(
                        Checkbox(h, {
                          key: fruit,
                          props: {
                            value: fruit,
                            id: fruit === "apple" ? "apple-id" : undefined,
                            disabled: fruit === "fig" ||
                              (fruit === "plum" && model.frozen),
                            uncheckedValue: fruit === "pear" ? "no" : undefined
                          },
                          onEmit: fruit === "pear"
                            ? {
                              Toggled: ({ checked }) => BasketMessage.ToggledPear({ checked })
                            }
                            : undefined,
                          view: (checkbox) =>
                            checkbox.root(field.member(
                              fruit === "pear"
                                ? h.button.class(fruit).attr("data-parent", "")
                                : h.button.class(fruit)
                            ))
                        }),
                        fruit
                      )
                    )
                  )
            })
          )
      }),
      h.button.class("lock").attr("type", "button").on(
        "click",
        BasketMessage.ToggledLock()
      ).children("Lock"),
      h.button.class("freeze").attr("type", "button").on(
        "click",
        BasketMessage.ToggledFreeze()
      ).children("Freeze plum")
    )
})

const mount = Effect.gen(function*() {
  const app = yield* container
  yield* BrowserHost.mountEffect(Basket, {}, app)
  yield* tick
  const button = (name: string) => app.querySelector<HTMLButtonElement>(`.${name}`)!
  return {
    app,
    button,
    click: (name: string) => Effect.sync(() => button(name).click()).pipe(Effect.andThen(tick)),
    ticked: () => fruits.filter((fruit) => button(fruit).getAttribute("aria-checked") === "true"),
    submitted: (name = "fruit") => new FormData(app.querySelector("form")!).getAll(name)
  }
})

describe("CheckboxGroup", { concurrent: false }, () => {
  it.effect("a member drawn on field.control keeps the id its label points at, and one id given to both is the parent's too", () =>
    Effect.gen(function*() {
      const Terms = Html.component({
        name: "Terms",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) =>
          CheckboxGroup(h, {
            props: { value: [], allValues: ["apple", "pear"] },
            view: (checkboxGroup) =>
              checkboxGroup.root(h.div).children(
                Checkbox(h, {
                  key: "all",
                  props: { parent: true },
                  view: (checkbox) => checkbox.root(h.button.class("all"))
                }),
                ...["apple", "pear"].map((fruit) =>
                  Field(h, {
                    key: fruit,
                    props: { id: fruit === "apple" ? "apple" : undefined },
                    view: (field) =>
                      field.root(h.div).children(
                        field.label(h.label).children(fruit),
                        Checkbox(h, {
                          props: {
                            value: fruit,
                            id: fruit === "apple" ? "apple" : undefined
                          },
                          view: (checkbox) => checkbox.root(field.control(h.button))
                        })
                      )
                  })
                )
              )
          })
      })
      const app = yield* container
      yield* BrowserHost.mountEffect(Terms, {}, app)
      yield* tick
      const [apple, pear] = Array.from(app.querySelectorAll("label")).map(
        (label) => label.control
      )
      Assert.strictEquals(apple?.id, "apple")
      Assert.strictEquals(pear?.getAttribute("role"), "checkbox")
      Assert.contains(
        app.querySelector(".all")!.getAttribute("aria-controls")!.split(" "),
        "apple"
      )
    }).pipe(Effect.scoped))

  it.effect("members tick the group's value, and the parent cycles mix, all, none and back, leaving a disabled member alone", () =>
    Effect.gen(function*() {
      const { app, button, click, submitted, ticked } = yield* mount
      const parent = button("parent")
      const group = app.querySelector(".group")!
      Assert.strictEquals(group.getAttribute("role"), "group")
      Assert.isFalse(group.hasAttribute("data-disabled"))
      Assert.strictEquals(
        group.getAttribute("aria-labelledby"),
        app.querySelector(".legend")!.id
      )
      Assert.strictEquals(parent.id, "all-fruit")
      Assert.strictEquals(parent.getAttribute("aria-checked"), "mixed")
      Assert.isTrue(parent.hasAttribute("data-parent"))
      Assert.isFalse(button("pear").hasAttribute("data-parent"))
      const ids = fruits.map((fruit) => button(fruit).id)
      Assert.strictEquals(ids[0], "apple-id")
      Assert.strictEquals(
        new Set(ids.filter((id) => id !== "")).size,
        fruits.length
      )
      Assert.strictEquals(
        parent.getAttribute("aria-controls"),
        `panel ${ids.join(" ")}`
      )
      Assert.equals(submitted(), ["apple"])
      Assert.equals(submitted("extra"), [])

      yield* click("pear")
      Assert.equals(ticked(), ["apple", "pear", "fig"])
      Assert.strictEquals(
        app.querySelector("form")!.getAttribute("data-pear-toggled"),
        "true"
      )
      yield* click("parent")
      Assert.equals(ticked(), fruits)
      Assert.strictEquals(parent.getAttribute("aria-checked"), "true")
      Assert.equals(submitted(), ["apple", "pear", "plum"])
      Assert.equals(submitted("all"), [])
      yield* click("parent")
      Assert.equals(ticked(), ["fig"])
      yield* click("parent")
      Assert.equals(ticked(), ["apple", "pear", "fig"])

      yield* click("apple")
      yield* click("pear")
      Assert.equals(ticked(), ["fig"])
      yield* click("freeze")
      yield* click("parent")
      Assert.equals(ticked(), ["apple", "pear", "fig"])
      Assert.strictEquals(parent.getAttribute("aria-checked"), "mixed")
      yield* click("pear")
      yield* click("parent")
      Assert.equals(ticked(), ["apple", "pear", "fig"])
    }).pipe(Effect.scoped))

  it.effect("a disabled group disables every checkbox, submits nothing and ignores clicks", () =>
    Effect.gen(function*() {
      const { app, button, click, submitted, ticked } = yield* mount
      yield* click("lock")
      Assert.isTrue(app.querySelector(".group")!.hasAttribute("data-disabled"))
      for (const name of ["parent", ...fruits]) {
        Assert.isTrue(button(name).disabled)
      }
      Assert.equals(submitted(), [])
      yield* Effect.sync(() => {
        button("parent").dispatchEvent(
          new MouseEvent("click", { bubbles: true })
        )
        button("pear").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      })
      yield* tick
      Assert.equals(ticked(), ["apple", "fig"])
    }).pipe(Effect.scoped))

  it.effect("a disabled group ignores a toggle sent to it", () =>
    Effect.gen(function*() {
      const { click, ticked } = yield* mount
      yield* click("lock")
      yield* click("sender")
      Assert.equals(ticked(), ["apple", "fig"])
    }).pipe(Effect.scoped))
})
