// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Checkbox, Field, Switch } from "effect/ui/kit"
import { byId, container, tick } from "./utils/document.ts"

const Message = UiSchema.TaggedEnum({ Toggled: { checked: Schema.Boolean } })

const Settings = Html.component({
  name: "Settings",
  model: Schema.Struct({ notify: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ notify: false }),
  update: {
    Toggled: ($, { checked }) => $.evolve({ notify: checked })
  },
  view: (h, model) =>
    h.form.attr("id", "form").children(
      Switch(h, {
        props: { checked: model.notify, name: "notify", required: true },
        onToggle: ({ checked }) => Message.Toggled({ checked }),
        view: (parts) => parts.root(h.button.attrs({ id: "notify", "aria-label": "Notifications" }))
      }),
      // A disabled field around the part, which would submit "off".
      Field(h, {
        props: { disabled: true },
        view: (field) =>
          Switch(h, {
            props: { checked: false, name: "alerts", uncheckedValue: "off", required: true },
            view: (parts) => field.control(parts.root(h.button))
          })
      }),
      // A `disabled` chained after the part, which would submit "off".
      Switch(h, {
        props: { checked: false, name: "muted", uncheckedValue: "off" },
        view: (parts) => parts.root(h.button).disabled(true)
      })
    )
})

const Fields = Html.component({ name: "Fields", model: Schema.Null, message: Schema.Never }).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div(
      ...(["checkbox", "switch"] as const).map((name) =>
        Field(h, {
          key: name,
          view: (field) =>
            field.root(h.div.attr("id", name)).children(
              name === "checkbox"
                ? Checkbox(h, { view: (checkbox) => checkbox.root(field.control(h.button)) })
                : Switch(h, { props: { checked: false }, view: (parts) => parts.root(field.control(h.button)) })
            )
        })
      )
    )
})

describe("Switch in a document", { concurrent: false }, () => {
  it.effect("a press and a leave touch the field of a checkbox and a switch in Safari, which focuses no button without a tabindex", () =>
    Effect.gen(function*() {
      yield* BrowserHost.mountEffect(Fields, {}, yield* container)
      yield* tick
      for (const id of ["checkbox", "switch"]) {
        const button = byId(id).querySelector("button")!
        if (button.hasAttribute("tabindex")) button.focus()
        yield* tick
        button.blur()
        yield* tick
        assert.isTrue(byId(id).hasAttribute("data-touched"), id)
      }
    }).pipe(Effect.scoped))

  it.effect("a required switch blocks its form until on, and hands invalid focus to its button, and a disabled one blocks and submits nothing", () =>
    Effect.gen(function*() {
      const app = yield* container
      yield* BrowserHost.mountEffect(Settings, {}, app)
      yield* tick
      const form = byId("form") as HTMLFormElement
      const notify = byId("notify")
      assert.isFalse(form.checkValidity())
      ;(notify.nextElementSibling as HTMLInputElement).focus()
      yield* tick
      assert.strictEqual(document.activeElement, notify)
      notify.click()
      yield* tick
      assert.isTrue(form.checkValidity())
      assert.deepStrictEqual([...new FormData(form)], [["notify", "on"]])
    }).pipe(Effect.scoped))
})
