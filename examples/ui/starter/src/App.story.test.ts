import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { Story } from "effect/ui/testing"
import { App, AppMessage, Greeting, SayHello } from "./App.ts"

it.effect("keeps the name after a failure and retries", () =>
  Effect.gen(function*() {
    const story = yield* Story.make(App, {})
    story.send(AppMessage.ChangedName({ name: "Sam" }))
      .send(AppMessage.SubmittedName())
      // A second submit while the first is pending starts no new Command.
      .keepPending(SayHello)
      .send(AppMessage.SubmittedName())
      .expectExact(SayHello.make({ name: "Sam" }))
    assert.deepStrictEqual(story.model.greeting, Greeting.Loading())

    story.resolve(SayHello, AppMessage.FailedGreeting({ reason: "Offline" }))
    assert.deepStrictEqual(story.model, {
      name: "Sam",
      greeting: Greeting.Failure({ reason: "Offline" })
    })

    story.send(AppMessage.SubmittedName())
      .resolve(SayHello, AppMessage.SucceededGreeting({ text: "Hi, Sam!" }))
    assert.deepStrictEqual(
      story.model.greeting,
      Greeting.Success({ text: "Hi, Sam!" })
    )
  }))
