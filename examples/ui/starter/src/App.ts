import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedName: { name: Schema.String }
})

export const App = Html.component({
  name: "App",
  model: Schema.Struct({ name: Schema.String }),
  message: AppMessage
}).make({
  init: () => ({ name: "" }),
  update: {
    ChangedName: ($, { name }) => $.evolve({ name })
  },
  view: (h, model) =>
    h.main.children(
      h.h1.children(`Hello, ${model.name.trim() || "world"}!`),
      h.label.children(
        "Your name",
        h.input
          .value(model.name)
          .on("input", ({ value }) => AppMessage.ChangedName({ name: value }))
      )
    )
})
