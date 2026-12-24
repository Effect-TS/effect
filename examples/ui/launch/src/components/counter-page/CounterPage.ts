import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { LabeledCounter } from "./LabeledCounter.ts"

const CounterPageMessage = UiSchema.TaggedEnum({
  ClickedToggleCounter: {}
})

export const CounterPage = Html.component({
  name: "CounterPage",
  model: Schema.Struct({ isCounterShown: Schema.Boolean }),
  message: CounterPageMessage
}).make({
  init: () => ({ isCounterShown: true }),
  update: {
    ClickedToggleCounter: ($) => ({
      isCounterShown: !$.model.isCounterShown
    })
  },
  view: (h, model) =>
    h.div
      .class("counter-page")
      .children(
        h.button
          .on("click", CounterPageMessage.ClickedToggleCounter())
          .children(model.isCounterShown ? "Hide counter" : "Show counter"),
        // Calling a Component in the view renders it as a child. The
        // runtime holds its Model until the view stops rendering it.
        // To render two LabeledCounters here, give each one a key.
        model.isCounterShown &&
          LabeledCounter(h, { props: { label: "Likes" } })
      )
})
