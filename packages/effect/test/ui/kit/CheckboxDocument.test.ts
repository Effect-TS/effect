// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Checkbox, Field } from "effect/ui/kit"
import { byId, container, tick } from "./utils/document.ts"

const Message = UiSchema.TaggedEnum({ Toggled: { checked: Schema.Boolean } })

// A required checkbox in a wrapping label, and two in a disabled field, one
// drawn on the field's control and one under it, that would submit "no".
const Terms = Html.component({
  name: "Terms",
  model: Schema.Struct({ terms: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ terms: false }),
  update: {
    Toggled: ($, { checked }) => $.evolve({ terms: checked })
  },
  view: (h, model) =>
    h.form.attr("id", "form").children(
      Checkbox(h, {
        key: "terms",
        props: { checked: model.terms, name: "terms", required: true },
        onEmit: { Toggled: ({ checked }) => Message.Toggled({ checked }) },
        view: (checkbox) =>
          h.label.attr("id", "label").children(
            checkbox.root(h.button.attr("id", "terms")),
            "I accept the terms"
          )
      }),
      ...(["inside", "outside"] as const).map((name) =>
        Field(h, {
          key: name,
          props: { disabled: true },
          view: (field) =>
            Checkbox(h, {
              props: { name, uncheckedValue: "no", required: true },
              view: (checkbox) =>
                name === "inside"
                  ? checkbox.root(field.control(h.button))
                  : field.control(checkbox.root(h.button))
            })
        })
      )
    )
})

describe("Checkbox in a document", { concurrent: false }, () => {
  it.effect("a required checkbox blocks its form until checked, hands invalid focus to its button, and a disabled one blocks and submits nothing", () =>
    Effect.gen(function*() {
      const app = yield* container
      yield* BrowserHost.mountEffect(Terms, {}, app)
      yield* tick
      const form = byId("form") as HTMLFormElement
      const terms = byId("terms")
      const native = terms.nextElementSibling as HTMLInputElement
      Assert.strictEquals((byId("label") as HTMLLabelElement).control, terms)
      Assert.isFalse(form.checkValidity())
      native.focus()
      yield* tick
      Assert.strictEquals(document.activeElement, terms)
      byId("label").click()
      yield* tick
      Assert.isTrue(form.checkValidity())
      Assert.equals([...new FormData(form)], [["terms", "on"]])
    }).pipe(Effect.scoped))
})
