import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"

const Message = UiSchema.TaggedEnum({ Increment: {} })

const Counter = Html.component({
  name: "Counter",
  props: Schema.Struct({ label: Schema.String }),
  model: Schema.Number,
  message: Message
}).make({
  init: () => 0,
  update: ($) => $.model + 1,
  view: (h, model) => h.button.on("click", Message.Increment()).children(h.props.label + model)
})

Layer.launch(BrowserHost.defineElement("ui-counter", Counter, {
  props: { label: "a" },
  attributes: { label: Schema.String },
  shadow: true
})).pipe(Effect.runFork)
