import { Effect, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Greeter } from "./Greeter.ts"

export const Greeting = UiSchema.TaggedEnum({
  Idle: {},
  Loading: {},
  Success: { text: Schema.String },
  Failure: { reason: Schema.String }
})

export const AppMessage = UiSchema.TaggedEnum({
  ChangedName: { name: Schema.String },
  SubmittedName: {},
  SucceededGreeting: { text: Schema.String },
  FailedGreeting: { reason: Schema.String }
})

export class SayHello extends Command.Service<SayHello>()("app/SayHello", {
  args: { name: Schema.String },
  success: AppMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const greeter = yield* Greeter
    return ({ name }) =>
      greeter.greet(name).pipe(Effect.match({
        onSuccess: (text) => AppMessage.SucceededGreeting({ text }),
        onFailure: (reason) => AppMessage.FailedGreeting({ reason })
      }))
  }))
}

export const App = Html.component({
  name: "App",
  model: Schema.Struct({ name: Schema.String, greeting: Greeting }),
  message: AppMessage
})
  .make({
    init: () => ({ name: "", greeting: Greeting.Idle() }),
    update: {
      ChangedName: ($, { name }) =>
        $.evolve({ name, greeting: Greeting.Idle() }),
      SubmittedName: ($) => {
        const name = $.model.name.trim()
        if (!name || $.model.greeting._tag === "Loading") return $.model
        return $.evolve({ greeting: Greeting.Loading() }).run(
          SayHello.make({ name })
        )
      },
      SucceededGreeting: ($, { text }) =>
        $.evolve({ greeting: Greeting.Success({ text }) }),
      FailedGreeting: ($, { reason }) =>
        $.evolve({ greeting: Greeting.Failure({ reason }) })
    },
    view: (h, { greeting, name }) => {
      const loading = greeting._tag === "Loading"
      const failed = greeting._tag === "Failure"
      return h.main.children(
        h.h1
          .attr("aria-live", "polite")
          .children(
            greeting._tag === "Success" ? greeting.text : "Hello, world!"
          ),
        h.form
          .on("submit", AppMessage.SubmittedName())
          .children(
            h.label.children(
              "Your name",
              h.input
                .value(name)
                .disabled(loading)
                .on(
                  "input",
                  ({ value }) => AppMessage.ChangedName({ name: value })
                )
            ),
            h.button
              .attr("type", "submit")
              .disabled(loading || !name.trim())
              .children(
                loading ? "Saying hello…" : failed ? "Retry" : "Say hello"
              ),
            failed && h.p
              .attr("role", "alert")
              .children(greeting.reason)
          ),
        h.p("Try Ada to see a failure on the first attempt.")
      )
    }
  })
  .pipe(Component.provide(SayHello.layer))
