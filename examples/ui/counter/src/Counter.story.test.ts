import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import { Story } from "effect/ui/testing"
import { Counter, CounterMessage } from "./Counter.ts"

describe("Counter", () => {
  it.effect("increments, decrements past zero, and resets", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Counter, {})
      Assert.strictEquals(story.model.count, 0)

      story.send(CounterMessage.ClickedIncrement())
      Assert.strictEquals(story.model.count, 1)

      story.send(CounterMessage.ClickedDecrement())
        .send(CounterMessage.ClickedDecrement())
      Assert.strictEquals(story.model.count, -1)

      story.send(CounterMessage.ClickedReset())
      Assert.strictEquals(story.model.count, 0)
    }))
})
