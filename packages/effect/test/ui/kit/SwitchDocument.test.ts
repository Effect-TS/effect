// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Field, Switch } from "effect/ui/kit"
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

describe("Switch in a document", { concurrent: false }, () => {
  it.effect("a required switch blocks its form until on, and hands invalid focus to its button, and a disabled one blocks and submits nothing", () =>
    Effect.gen(function*() {
      const app = yield* container
      yield* BrowserHost.mountEffect(Settings, {}, app)
      yield* tick
      const form = byId("form") as HTMLFormElement
      const notify = byId("notify")
      Assert.isFalse(form.checkValidity())
      ;(notify.nextElementSibling as HTMLInputElement).focus()
      yield* tick
      Assert.strictEquals(document.activeElement, notify)
      notify.click()
      yield* tick
      Assert.isTrue(form.checkValidity())
      Assert.equals([...new FormData(form)], [["notify", "on"]])
    }).pipe(Effect.scoped))
})
