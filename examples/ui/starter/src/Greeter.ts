import { Context, Effect, Layer } from "effect"

export class Greeter extends Context.Service<Greeter, {
  greet(name: string): Effect.Effect<string, string>
}>()("app/Greeter") {
  // Each mount gets a fresh service. Only the first request for Ada fails.
  static readonly layer = (wait: Effect.Effect<void>) =>
    Layer.sync(Greeter, () => {
      let failed = false
      return {
        greet: Effect.fnUntraced(function*(name: string) {
          yield* wait
          if (name === "Ada" && !failed) {
            failed = true
            return yield* Effect.fail("Couldn’t say hello. Please try again.")
          }
          return `Hello, ${name}!`
        })
      }
    })
}
