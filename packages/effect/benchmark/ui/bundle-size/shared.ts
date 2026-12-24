import { Effect, Layer, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"

const Message = UiSchema.TaggedEnum({ Increment: {} })

const Count = Component.define({
  name: "Count",
  model: Schema.Number,
  message: Message,
  shares: { value: ({ model }) => model, receives: ["Increment"] }
}).make({
  init: () => 0,
  update: ($) => $.model + 1
})

const Reader = Html.component({
  name: "Reader",
  model: Schema.Null,
  message: Message,
  reads: { count: Count }
}).make({
  init: () => null,
  update: ($, message) => $.send(Count, message),
  view: (h) => h.button.on("click", Message.Increment()).children(String(h.reads.count))
})

const Pair = Html.component({
  name: "Pair",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div(Reader(h, { key: "left" }), Reader(h, { key: "right" }))
}).pipe(Component.provide([Count]))

Layer.launch(BrowserHost.mount(Pair, {}, document.getElementById("app")!))
  .pipe(Effect.runFork)
