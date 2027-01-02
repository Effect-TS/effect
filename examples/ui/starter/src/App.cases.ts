import { Effect } from "effect"
import { Case } from "effect/ui/testing"
import { App, AppMessage, Greeting } from "./App.ts"
import { Greeter } from "./Greeter.ts"

// Skip the browser delay in the workbench and Play.
const layer = Greeter.layer(Effect.void)
const ada = AppMessage.ChangedName({ name: "Ada" })

export const AppCases = Case.make(App, {
  empty: { layer },
  filled: { layer, messages: [ada] },
  loading: {
    layer: Greeter.layer(Effect.never),
    messages: [ada, AppMessage.SubmittedName()]
  },
  success: {
    layer,
    model: { name: "Sam", greeting: Greeting.Success({ text: "Hello, Sam!" }) }
  },
  failure: {
    layer,
    model: {
      name: "Sam",
      greeting: Greeting.Failure({
        reason: "Couldn’t say hello. Please try again."
      })
    }
  }
})
