import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"

const Counter = Html.component({
  name: "Counter",
  props: Schema.Struct({ label: Schema.String }),
  model: Schema.Number,
  message: Schema.Literal("Increment")
}).make({
  init: () => 0,
  update: ($) => $.model + 1,
  view: (h, n) => h.button.on("click", "Increment").children(`${h.props.label}: ${n}`)
})

Layer.launch(BrowserHost.defineElement("count-button", Counter, {
  props: { label: "Count" },
  attributes: { label: Schema.String },
  shadow: { styles: [] }
})).pipe(Effect.runFork)
