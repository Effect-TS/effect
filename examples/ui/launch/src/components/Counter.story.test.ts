import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import { Story } from "effect/ui/testing"
import { Counter, CounterMessage, DelayReset } from "./Counter.ts"

describe("Counter", () => {
  it.effect("resets after the delay", () =>
    Effect.gen(function*() {
      // {} is Counter's props. Each step runs when it is called and
      // returns story, so the steps chain. story.model is the Model
      // after the last one.
      const story = yield* Story.make(Counter, {})
      story.given({ count: 5, isAutoCounting: false })
        .send(CounterMessage.ClickedResetAfterDelay())
        .expectExact(DelayReset)
        .resolve(DelayReset, CounterMessage.CompletedDelayReset())
      Assert.strictEquals(story.model.count, 0)
    }))

  it.effect("counts each tick while auto-counting", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Counter, {})
      Assert.equals(story.subscriptions, [])
      story.send(CounterMessage.ClickedToggleAutoCount())
      Assert.equals(story.subscriptions, ["tick"])
      story.subscription("tick", CounterMessage.Ticked())
      Assert.strictEquals(story.model.count, 1)
      story.send(CounterMessage.ClickedToggleAutoCount())
      Assert.equals(story.subscriptions, [])
    }))
})
