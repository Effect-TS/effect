import { describe, it } from "@effect/vitest"
import { Array, Cause, Effect, Exit, Fiber, Latch, Number, Option, Random, Stream, SubscriptionRef } from "effect"
import { Assert } from "effect/testing"

describe("SubscriptionRef", () => {
  it.effect("isSubscriptionRef", () =>
    Effect.gen(function*() {
      const ref = yield* SubscriptionRef.make(0)
      Assert.isTrue(SubscriptionRef.isSubscriptionRef(ref))
      Assert.isFalse(SubscriptionRef.isSubscriptionRef([0]))
    }))

  it.effect("getAndUpdateEffect", () =>
    Effect.gen(function*() {
      const ref = yield* SubscriptionRef.make(1)
      const previous = yield* SubscriptionRef.getAndUpdateEffect(ref, (value) => Effect.succeed(value + 1))
      Assert.strictEquals(previous, 1)
      Assert.strictEquals(yield* SubscriptionRef.get(ref), 2)
    }))

  it.effect("getAndUpdateSome returns the current value when no update is selected", () =>
    Effect.gen(function*() {
      const ref = yield* SubscriptionRef.make(1)
      const previous = yield* SubscriptionRef.getAndUpdateSome(ref, () => Option.none())

      Assert.strictEquals(previous, 1)
    }))

  it.effect("multiple subscribers can receive changes", () =>
    Effect.gen(function*() {
      const ref = yield* SubscriptionRef.make(0)
      const latch1 = yield* Latch.make()
      const latch2 = yield* Latch.make()
      const fiber1 = yield* SubscriptionRef.changes(ref).pipe(
        Stream.tap(() => latch1.open),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped
      )
      yield* latch1.await
      yield* SubscriptionRef.update(ref, Number.increment)
      const fiber2 = yield* SubscriptionRef.changes(ref).pipe(
        Stream.tap(() => latch2.open),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped
      )
      yield* latch2.await
      yield* SubscriptionRef.update(ref, Number.increment)
      const result1 = yield* Fiber.join(fiber1)
      const result2 = yield* Fiber.join(fiber2)
      Assert.equals(result1, [0, 1, 2])
      Assert.equals(result2, [1, 2])
    }))

  it.effect("subscriptions are interruptible", () =>
    Effect.gen(function*() {
      const ref = yield* SubscriptionRef.make(0)
      const latch1 = yield* Latch.make()
      const latch2 = yield* Latch.make()
      const fiber1 = yield* SubscriptionRef.changes(ref).pipe(
        Stream.tap(() => latch1.open),
        Stream.take(5),
        Stream.runCollect,
        Effect.forkScoped
      )
      yield* latch1.await
      yield* SubscriptionRef.update(ref, Number.increment)
      const fiber2 = yield* SubscriptionRef.changes(ref).pipe(
        Stream.tap(() => latch2.open),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped
      )
      yield* latch2.await
      yield* SubscriptionRef.update(ref, Number.increment)
      yield* Fiber.interrupt(fiber1)
      const result1 = yield* Fiber.await(fiber1)
      const result2 = yield* Fiber.join(fiber2)
      Assert.isTrue(Exit.isFailure(result1) && Cause.hasInterruptsOnly(result1.cause))
      Assert.equals(result2, [1, 2])
    }))

  it.effect("concurrent subscribes and unsubscribes are handled correctly", () =>
    Effect.gen(function*() {
      const ref = yield* SubscriptionRef.make(0)
      const producer = yield* SubscriptionRef.update(ref, Number.increment).pipe(
        Effect.forever,
        Effect.forkScoped
      )
      const [result1, result2] = yield* Effect.all([
        makeConsumer(ref),
        makeConsumer(ref)
      ], { concurrency: 2 })
      yield* Fiber.interrupt(producer)
      Assert.equals(result1, Array.sort(Number.Order)(result1))
      Assert.equals(result2, Array.sort(Number.Order)(result2))
    }))
})

const makeConsumer = Effect.fnUntraced(
  function*(ref: SubscriptionRef.SubscriptionRef<number>) {
    const n = yield* Random.nextIntBetween(0, 200)
    const changes = SubscriptionRef.changes(ref)
    return yield* changes.pipe(Stream.take(n), Stream.runCollect)
  }
)
