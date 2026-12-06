import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlScheduler } from "effect/ui/html"
import { Field, RadioGroup, Switch } from "effect/ui/kit"

const kind = new URLSearchParams(location.search).get("kind")
const items = [{ value: "ssd", disabled: true }, { value: "hdd" }, { value: "nvme" }]
const Message = UiSchema.TaggedEnum({ Picked: { value: Schema.String }, Submitted: {} })

const Page = Html.component({
  name: "Page",
  model: Schema.Struct({ value: Schema.NullOr(Schema.String), submits: Schema.Number }),
  message: Message
}).make({
  init: () => ({ value: null, submits: 0 }),
  update: {
    Picked: ($, { value }) => $.evolve({ value }),
    Submitted: ($) => $.evolve({ submits: $.model.submits + 1 })
  },
  view: (h, model) =>
    h.form.attrs({ id: "form", "data-submits": String(model.submits) }).on("submit", Message.Submitted(), {
      preventDefault: true
    }).children(
      kind === "radio"
        ? RadioGroup(h, {
          props: { value: model.value, items, name: "storage", required: true },
          onEmit: { Picked: ({ value }) => Message.Picked({ value }) },
          view: (g) =>
            g.root(h.div.attr("aria-label", "Storage")).children(
              ...items.map(({ value }) => g.radio({ element: h.button.attr("id", value), value }).children(value))
            )
        })
        : kind === "chained"
        ? Switch(h, {
          props: { checked: false, name: "notify", uncheckedValue: "off" },
          view: (parts) => parts.root(h.button).disabled(true)
        })
        : Field(h, {
          props: { disabled: true },
          view: (field) =>
            Switch(h, {
              props: { checked: false, name: "notify", uncheckedValue: "off", required: true },
              view: (parts) =>
                kind === "outer"
                  ? field.control(parts.root(h.button))
                  : parts.root(field.control(h.button))
            })
        }),
      h.button.attrs({ id: "submit", type: "submit" }).children("Submit")
    )
})

BrowserHost.mount(Page, {}, document.getElementById("root")!).pipe(
  Layer.provide(HtmlScheduler.layer({ budget: "1 second" })),
  Layer.launch,
  Effect.runFork
)
