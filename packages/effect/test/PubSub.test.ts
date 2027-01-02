import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Exit, Fiber, Latch, MutableList, Option, PubSub, Scheduler, Scope, Stream } from "effect"
import { pipe } from "effect/Function"
import { TestClock } from "effect/testing"

describe("PubSub", () => {
  it.effect("isSubscription accepts a Subscription and rejects its PubSub", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      assert.isTrue(PubSub.isSubscription(yield* PubSub.subscribe(pubsub)))
      assert.isFalse(PubSub.isSubscription(pubsub))
    }))

  it.effect("isPubSub type guard", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.bounded<string>(10)

      assert.isTrue(PubSub.isPubSub(pubsub))
      assert.isFalse(PubSub.isPubSub({}))
      assert.isFalse(PubSub.isPubSub(null))
    }))

  it.effect("takeBetween returns a large backlog", () =>
    Effect.gen(function*() {
      const values = Array.makeBy(200000, (i) => i)
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* PubSub.publishAll(pubsub, values)
      assert.deepStrictEqual(yield* PubSub.takeBetween(subscription, 1, values.length), values)
    }))

  for (const batch of [false, true]) {
    it.effect.each([1, 2, 3])(
      `sliding capacity %s delivers each retained message once per subscriber (batch: ${batch})`,
      (capacity) =>
        Effect.gen(function*() {
          const pubsub = yield* PubSub.sliding<number>(capacity)
          const first = yield* PubSub.subscribe(pubsub)
          const second = yield* PubSub.subscribe(pubsub)
          const values = Array.range(1, capacity + 2)
          const retained = values.slice(-capacity)
          yield* PubSub.publishAll(pubsub, values)

          const received = batch
            ? yield* PubSub.takeAll(first)
            : yield* Effect.forEach(retained, () => PubSub.take(first))
          const duplicate = yield* PubSub.takeUpTo(first, capacity)
          const other = yield* PubSub.takeUpTo(second, capacity)

          assert.deepStrictEqual([received, duplicate, other], [retained, [], retained])
        })
    )
  }

  it.effect.each([1, 2, 3])(
    "unsubscribing after a slide preserves the other subscriber's messages (capacity: %s)",
    (capacity) =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.sliding<number>(capacity)
        const scope = yield* Scope.make()
        const first = yield* PubSub.subscribe(pubsub).pipe(Scope.provide(scope))
        const second = yield* PubSub.subscribe(pubsub)
        const values = Array.range(1, capacity + 2)
        const retained = values.slice(-capacity)
        yield* PubSub.publishAll(pubsub, values)
        yield* PubSub.takeAll(first)
        yield* Scope.close(scope, Exit.void)

        assert.deepStrictEqual(yield* PubSub.takeUpTo(second, capacity), retained)
      })
  )

  it.effect("publishAll - capacity 2 (BoundedPubSubPow2)", () => {
    const messages = [1, 2]
    return PubSub.bounded<number>(2).pipe(
      Effect.flatMap((pubsub) =>
        Effect.scoped(
          Effect.gen(function*() {
            const sub1 = yield* PubSub.subscribe(pubsub)
            const sub2 = yield* PubSub.subscribe(pubsub)
            yield* PubSub.publishAll(pubsub, messages)
            const takes1 = yield* PubSub.takeAll(sub1)
            const takes2 = yield* PubSub.takeAll(sub2)
            assert.deepStrictEqual(takes1, messages)
            assert.deepStrictEqual(takes2, messages)
          })
        )
      )
    )
  })
  it.effect("publishAll - capacity 4 (BoundedPubSubPow2)", () => {
    const messages = [1, 2]
    return PubSub.bounded<number>(4).pipe(
      Effect.flatMap((pubsub) =>
        Effect.scoped(
          Effect.gen(function*() {
            const sub1 = yield* PubSub.subscribe(pubsub)
            const sub2 = yield* PubSub.subscribe(pubsub)
            yield* PubSub.publishAll(pubsub, messages)
            const takes1 = yield* PubSub.takeAll(sub1)
            const takes2 = yield* PubSub.takeAll(sub2)
            assert.deepStrictEqual(takes1, messages)
            assert.deepStrictEqual(takes2, messages)
          })
        )
      )
    )
  })
  it.effect("publishAll - capacity 3 (BoundedPubSubArb)", () => {
    const messages = [1, 2]
    return PubSub.bounded<number>(3).pipe(
      Effect.flatMap((pubsub) =>
        Effect.scoped(
          Effect.gen(function*() {
            const sub1 = yield* PubSub.subscribe(pubsub)
            const sub2 = yield* PubSub.subscribe(pubsub)
            yield* PubSub.publishAll(pubsub, messages)
            const takes1 = yield* PubSub.takeAll(sub1)
            const takes2 = yield* PubSub.takeAll(sub2)
            assert.deepStrictEqual(takes1, messages)
            assert.deepStrictEqual(takes2, messages)
          })
        )
      )
    )
  })
  it.effect("sequential publishers and subscribers with one publisher and one subscriber", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 9)
      const latch = yield* Latch.make()
      const pubsub = yield* PubSub.bounded<number>(10)
      const subscriber = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) =>
          latch.await.pipe(
            Effect.andThen(Effect.forEach(values, () => PubSub.take(subscription)))
          )
        ),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* PubSub.publishAll(pubsub, values)
      yield* latch.open
      const result = yield* Fiber.join(subscriber)
      assert.deepStrictEqual(result, values)
    }))
  it.effect("sequential publishers and subscribers with one publisher and two subscribers", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 9)
      const latch = yield* Latch.make()
      const pubsub = yield* PubSub.bounded<number>(10)
      const subscriber1 = yield* pubsub.pipe(
        PubSub.subscribe,
        Effect.flatMap((subscription) =>
          pipe(
            latch.await,
            Effect.andThen(pipe(values, Effect.forEach(() => PubSub.take(subscription))))
          )
        ),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const subscriber2 = yield* pubsub.pipe(
        PubSub.subscribe,
        Effect.flatMap((subscription) =>
          pipe(
            latch.await,
            Effect.andThen(pipe(values, Effect.forEach(() => PubSub.take(subscription))))
          )
        ),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* PubSub.publishAll(pubsub, values)
      yield* latch.open
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      assert.deepStrictEqual(result1, values)
      assert.deepStrictEqual(result2, values)
    }))
  it.effect("backpressured concurrent publishers and subscribers - one to one", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      const pubsub = yield* PubSub.bounded<number>(64)
      const subscriber = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.forkChild(PubSub.publishAll(pubsub, values))
      const result = yield* Fiber.join(subscriber)
      assert.deepStrictEqual(result, values)
    }))
  it.effect("backpressured concurrent publishers and subscribers - one to many", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      const pubsub = yield* PubSub.bounded<number>(64)
      const subscriber1 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const subscriber2 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.forkChild(PubSub.publishAll(pubsub, values))
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      assert.deepStrictEqual(result1, values)
      assert.deepStrictEqual(result2, values)
    }))
  it.effect("backpressured concurrent publishers and subscribers - many to many", () =>
    Effect.gen(function*() {
      const values = Array.range(1, 64)
      const pubsub = yield* PubSub.bounded<number>(64 * 2)
      const subscriber1 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values.concat(values), (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const subscriber2 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values.concat(values), (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const fiber = yield* Effect.forkChild(PubSub.publishAll(pubsub, values))
      yield* Effect.forkChild(PubSub.publishAll(pubsub, Array.map(values, (n) => -n)))
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(Array.filter(result1, (n) => n > 0), values)
      assert.deepStrictEqual(
        Array.filter(result1, (n) => n < 0),
        Array.map(values, (n) => -n)
      )
      assert.deepStrictEqual(Array.filter(result2, (n) => n > 0), values)
      assert.deepStrictEqual(
        Array.filter(result2, (n) => n < 0),
        Array.map(values, (n) => -n)
      )
    }))
  it.effect("dropping concurrent publishers and subscribers - one to one", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      const pubsub = yield* PubSub.dropping<number>(64)
      const subscriber = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.forkChild(Effect.forEach(values, (n) => PubSub.publish(pubsub, n)))
      const result = yield* Fiber.join(subscriber)
      assert.deepStrictEqual(result, values)
    }))
  it.effect("dropping concurrent publishers and subscribers - one to many", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      const pubsub = yield* PubSub.dropping<number>(64)
      const subscriber1 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const subscriber2 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.forkChild(Effect.forEach(values, (n) => PubSub.publish(pubsub, n)))
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      assert.deepStrictEqual(result1, values)
      assert.deepStrictEqual(result2, values)
    }))
  it.effect("dropping concurrent publishers and subscribers - many to many", () =>
    Effect.gen(function*() {
      const values = Array.range(1, 64)
      const pubsub = yield* PubSub.dropping<number>(64 * 2)
      const subscriber1 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values.concat(values), (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const subscriber2 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values.concat(values), (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const fiber = yield* Effect.forkChild(Effect.forEach(values, (n) => PubSub.publish(pubsub, n)))
      yield* Effect.forkChild(Effect.forEach(values, (n) => PubSub.publish(pubsub, -n)))
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(pipe(result1, Array.filter((n) => n > 0)), values)
      assert.deepStrictEqual(
        pipe(result1, Array.filter((n) => n < 0)),
        pipe(values, Array.map((n) => -n))
      )
      assert.deepStrictEqual(pipe(result2, Array.filter((n) => n > 0)), values)
      assert.deepStrictEqual(
        pipe(result2, Array.filter((n) => n < 0)),
        pipe(values, Array.map((n) => -n))
      )
    }))
  it.effect("sliding concurrent publishers and subscribers - one to one", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      const pubsub = yield* PubSub.sliding<number>(64)
      const subscriber = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.forkChild(Effect.forEach(values, (n) => PubSub.publish(pubsub, n)))
      const result = yield* Fiber.join(subscriber)
      assert.deepStrictEqual(result, values)
    }))
  it.effect("sliding concurrent publishers and subscribers - one to many", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      const pubsub = yield* PubSub.sliding<number>(64)
      const subscriber1 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const subscriber2 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.forkChild(PubSub.publishAll(pubsub, values))
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      assert.deepStrictEqual(result1, values)
      assert.deepStrictEqual(result2, values)
    }))
  it.effect("sliding concurrent publishers and subscribers - many to many", () =>
    Effect.gen(function*() {
      const values = Array.range(1, 64)
      const pubsub = yield* PubSub.sliding<number>(64 * 2)
      const subscriber1 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values.concat(values), (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const subscriber2 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values.concat(values), (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const fiber = yield* Effect.forkChild(PubSub.publishAll(pubsub, values))
      yield* Effect.forkChild(PubSub.publishAll(pubsub, Array.map(values, (n) => -n)))
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(pipe(result1, Array.filter((n) => n > 0)), values)
      assert.deepStrictEqual(
        pipe(result1, Array.filter((n) => n < 0)),
        pipe(values, Array.map((n) => -n))
      )
      assert.deepStrictEqual(pipe(result2, Array.filter((n) => n > 0)), values)
      assert.deepStrictEqual(
        pipe(result2, Array.filter((n) => n < 0)),
        pipe(values, Array.map((n) => -n))
      )
    }))
  it.effect("unbounded concurrent publishers and subscribers - one to one", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      const pubsub = yield* PubSub.unbounded<number>()
      const subscriber = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.forkChild(PubSub.publishAll(pubsub, values))

      const result = yield* Fiber.join(subscriber)
      assert.deepStrictEqual(result, values)
    }))
  it.effect("unbounded concurrent publishers and subscribers - one to many", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      const pubsub = yield* PubSub.unbounded<number>()
      const subscriber1 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const subscriber2 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values, (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.forkChild(PubSub.publishAll(pubsub, values))
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      assert.deepStrictEqual(result1, values)
      assert.deepStrictEqual(result2, values)
    }))
  it.effect("unbounded concurrent publishers and subscribers - many to many", () =>
    Effect.gen(function*() {
      const values = Array.range(1, 64)
      const pubsub = yield* PubSub.unbounded<number>()
      const subscriber1 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values.concat(values), (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )

      const subscriber2 = yield* PubSub.subscribe(pubsub).pipe(
        Effect.flatMap((subscription) => Effect.forEach(values.concat(values), (_) => PubSub.take(subscription))),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )
      const fiber = yield* Effect.forkChild(PubSub.publishAll(pubsub, values))
      yield* Effect.forkChild(PubSub.publishAll(pubsub, Array.map(values, (n) => -n)))
      const result1 = yield* Fiber.join(subscriber1)
      const result2 = yield* Fiber.join(subscriber2)
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(Array.filter(result1, (n) => n > 0), values)
      assert.deepStrictEqual(
        Array.filter(result1, (n) => n < 0),
        Array.map(values, (n) => -n)
      )
      assert.deepStrictEqual(Array.filter(result2, (n) => n > 0), values)
      assert.deepStrictEqual(
        Array.filter(result2, (n) => n < 0),
        Array.map(values, (n) => -n)
      )
    }))

  it.effect("infinite capacity behaves as unbounded", () =>
    Effect.gen(function*() {
      const values = Array.range(0, 64)
      for (const make of [PubSub.bounded, PubSub.dropping, PubSub.sliding]) {
        const pubsub = yield* make<number>({ capacity: Infinity, replay: 2 })
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publishAll(pubsub, values)
        assert.deepStrictEqual(yield* PubSub.takeAll(subscription), values)
        const late = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeAll(late), [63, 64])
      }
    }))

  it.effect("null values", () => {
    const messages = [1, null]
    return PubSub.unbounded<number | null>().pipe(
      Effect.flatMap((pubsub) =>
        Effect.scoped(
          Effect.gen(function*() {
            const sub1 = yield* PubSub.subscribe(pubsub)
            const sub2 = yield* PubSub.subscribe(pubsub)
            yield* PubSub.publishAll(pubsub, messages)
            const takes1 = yield* PubSub.takeAll(sub1)
            const takes2 = yield* PubSub.takeAll(sub2)
            assert.deepStrictEqual([...takes1], messages)
            assert.deepStrictEqual([...takes2], messages)
          })
        )
      )
    )
  })

  it.effect("publish does not increase size while no subscribers", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.dropping<number>(2)
      yield* PubSub.publish(pubsub, 1)
      yield* PubSub.publish(pubsub, 2)
      assert.deepStrictEqual(PubSub.sizeUnsafe(pubsub), 0)
    }))

  it.effect("publishAll does not increase size while no subscribers", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.dropping<number>(2)
      yield* PubSub.publishAll(pubsub, [1, 2])
      assert.deepStrictEqual(PubSub.sizeUnsafe(pubsub), 0)
    }))

  for (const options of [false, true]) {
    it.each([Number.NaN, 0.5, 1.5])(
      `makeAtomicBounded rejects invalid capacity %s (options: ${options})`,
      (capacity) => {
        assert.throws(() => PubSub.makeAtomicBounded<number>(options ? { capacity } : capacity))
      }
    )
  }

  it("normalizes low-level polling and replay counts", () => {
    const implementations = [
      PubSub.makeAtomicBounded<number>(1),
      PubSub.makeAtomicBounded<number>(3),
      PubSub.makeAtomicBounded<number>(4),
      PubSub.makeAtomicUnbounded<number>()
    ]

    for (const pubsub of implementations) {
      const subscription = pubsub.subscribe()
      pubsub.publishAll([1, 2, 3])
      assert.deepStrictEqual(subscription.pollUpTo(1.9), [1])
      assert.deepStrictEqual(subscription.pollUpTo(Number.NaN), [])
    }

    const replayPubSub = PubSub.makeAtomicUnbounded<number>({ replay: 3 })
    replayPubSub.publishAll([1, 2, 3])
    const replay = replayPubSub.replayWindow()
    assert.deepStrictEqual(replay.takeN(1.9), [1])
    assert.deepStrictEqual(replay.takeN(Number.NaN), [])
    assert.deepStrictEqual(replay.takeAll(), [2, 3])
  })

  it("polls MutableList.Empty as a value", () => {
    const pubsub = PubSub.makeAtomicBounded<symbol>(1)
    const subscription = pubsub.subscribe()
    pubsub.publish(MutableList.Empty)

    assert.deepStrictEqual(subscription.pollUpTo(1), [MutableList.Empty])
  })

  it("publishes after a capacity-one subscriber unsubscribes from a slid message", () => {
    const pubsub = PubSub.makeAtomicBounded<number>(1)
    const subscription = pubsub.subscribe()
    pubsub.publish(1)
    pubsub.slide()
    subscription.unsubscribe()

    const next = pubsub.subscribe()
    assert.isTrue(pubsub.publish(2))
    assert.strictEqual(pubsub.size(), 1)
    assert.deepStrictEqual(next.pollUpTo(1), [2])
  })

  describe("replay", () => {
    it("does not retain values published after the replay window is drained", () => {
      const pubsub = PubSub.makeAtomicUnbounded<object>({ replay: 1 })
      pubsub.publish({})
      const replayWindow = pubsub.replayWindow()
      replayWindow.take()

      const slidOut = {}
      pubsub.publish(slidOut)
      pubsub.publish({})

      assert.isFalse(retains(replayWindow, slidOut))
    })

    it("does not retain values published outside an undrained replay window", () => {
      const pubsub = PubSub.makeAtomicUnbounded<object>({ replay: 1 })
      const replayed = {}
      pubsub.publish(replayed)
      const replayWindow = pubsub.replayWindow()

      const slidOut = {}
      pubsub.publish(slidOut)
      pubsub.publish({})

      assert.isFalse(retains(replayWindow, slidOut))
      assert.strictEqual(replayWindow.take(), replayed)
    })

    it("does not retain values through a dropped replay node", () => {
      const pubsub = PubSub.makeAtomicUnbounded<object>({ replay: 1 })
      const first = {}
      pubsub.publish(first)
      const droppedNode = (pubsub as unknown as { readonly replayBuffer: { readonly head: object } }).replayBuffer.head
      const second = {}
      pubsub.publish(second)

      assert.isFalse(retains(droppedNode, first))
      assert.isFalse(retains(droppedNode, second))
    })

    it("preserves replay order across multiple slides", () => {
      const pubsub = PubSub.makeAtomicBounded<number>({ capacity: 4, replay: 3 })
      pubsub.publishAll([1, 2, 3, 4, 5])
      const subscription = pubsub.subscribe()
      const replayWindow = pubsub.replayWindow()
      pubsub.publishAll([6, 7, 8, 9])
      for (const value of [10, 11, 12]) {
        pubsub.slide()
        pubsub.publish(value)
      }

      assert.deepStrictEqual(replayWindow.takeAll(), [6, 7, 8])
      assert.deepStrictEqual(subscription.pollUpTo(Number.POSITIVE_INFINITY), [9, 10, 11, 12])
    })

    it.effect("unbounded", () =>
      Effect.gen(function*() {
        const messages = [1, 2, 3, 4, 5]
        const pubsub = yield* PubSub.unbounded<number>({ replay: 3 })
        yield* PubSub.publishAll(pubsub, messages)
        const sub = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeAll(sub), [3, 4, 5])
      }))

    it.effect("unbounded rounds up fractional replay", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>({ replay: 1.5 })
        yield* PubSub.publishAll(pubsub, [1, 2, 3, 4])
        const sub = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeAll(sub), [3, 4])
      }))

    it.effect("unbounded disables non-positive replay", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>({ replay: -1 })
        yield* PubSub.publishAll(pubsub, [1, 2])
        const sub = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeUpTo(sub, 2), [])
      }))

    it.effect("unbounded takeUpTo", () => {
      const messages = [1, 2, 3, 4, 5]
      return PubSub.unbounded<number>({ replay: 3 }).pipe(
        Effect.flatMap((pubsub) =>
          Effect.scoped(
            Effect.gen(function*() {
              yield* PubSub.publishAll(pubsub, messages)

              const sub1 = yield* PubSub.subscribe(pubsub)
              yield* PubSub.publish(pubsub, 6)
              const sub2 = yield* PubSub.subscribe(pubsub)

              assert.strictEqual(yield* PubSub.remaining(sub1), 4)
              assert.strictEqual(yield* PubSub.remaining(sub2), 3)
              assert.deepStrictEqual(yield* PubSub.takeUpTo(sub1, 2), [3, 4])
              assert.deepStrictEqual(yield* PubSub.takeUpTo(sub1, 2), [5, 6])
              assert.deepStrictEqual(yield* PubSub.takeUpTo(sub2, 3), [4, 5, 6])
            })
          )
        )
      )
    })

    it.effect("takeUpTo and takeBetween normalize message counts", () =>
      Effect.gen(function*() {
        const livePubSub = yield* PubSub.unbounded<number>()
        const live = yield* PubSub.subscribe(livePubSub)
        yield* PubSub.publishAll(livePubSub, [1, 2, 3])
        assert.deepStrictEqual(yield* PubSub.takeUpTo(live, 1.9), [1])

        const betweenPubSub = yield* PubSub.unbounded<number>()
        const between = yield* PubSub.subscribe(betweenPubSub)
        yield* PubSub.publishAll(betweenPubSub, [1, 2, 3])
        assert.deepStrictEqual(yield* PubSub.takeBetween(between, 1.9, 2.9), [1, 2])

        const replayPubSub = yield* PubSub.unbounded<number>({ replay: 3 })
        yield* PubSub.publishAll(replayPubSub, [1, 2, 3])
        const replay = yield* PubSub.subscribe(replayPubSub)
        assert.deepStrictEqual(yield* PubSub.takeUpTo(replay, 1.9), [1])
        assert.deepStrictEqual(yield* PubSub.takeUpTo(replay, Number.NaN), [])
        assert.deepStrictEqual(yield* PubSub.takeAll(replay), [2, 3])
      }))

    it.effect("takeUpTo keeps its limit when run again after taking replayed messages", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>({ replay: 2 })
        yield* PubSub.publishAll(pubsub, [1, 2])
        const sub = yield* PubSub.subscribe(pubsub)
        const takeThree = PubSub.takeUpTo(sub, 3)
        yield* PubSub.publish(pubsub, 3)
        assert.deepStrictEqual(yield* takeThree, [1, 2, 3])
        yield* PubSub.publishAll(pubsub, [4, 5, 6])
        assert.deepStrictEqual(yield* takeThree, [4, 5, 6])
      }))

    it.effect("dropping", () =>
      Effect.gen(function*() {
        const messages = [1, 2, 3, 4, 5]
        const pubsub = yield* PubSub.dropping<number>({ capacity: 2, replay: 3 })

        yield* PubSub.publishAll(pubsub, messages)
        const sub = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeAll(sub), [3, 4, 5])
        yield* PubSub.publishAll(pubsub, [6, 7])
        assert.deepStrictEqual(yield* PubSub.takeAll(sub), [6, 7])

        const sub2 = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeAll(sub2), [5, 6, 7])

        yield* PubSub.publishAll(pubsub, [8, 9, 10, 11])
        assert.deepStrictEqual(yield* PubSub.takeAll(sub), [8, 9])
        assert.deepStrictEqual(yield* PubSub.takeAll(sub2), [8, 9])

        const sub3 = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeAll(sub3), [7, 8, 9])
      }))

    it.effect("sliding", () =>
      Effect.gen(function*() {
        const messages = [1, 2, 3, 4, 5]
        const pubsub = yield* PubSub.sliding<number>({ capacity: 4, replay: 3 })

        yield* PubSub.publishAll(pubsub, messages)
        const sub = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.take(sub), 3)
        yield* PubSub.publishAll(pubsub, [6, 7, 8, 9, 10])
        assert.deepStrictEqual(yield* PubSub.takeAll(sub), [5, 6, 7, 8, 9, 10])

        const sub2 = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeAll(sub2), [8, 9, 10])

        yield* PubSub.publishAll(pubsub, [11, 12, 13, 14, 15, 16])
        assert.deepStrictEqual(yield* PubSub.takeAll(sub), [13, 14, 15, 16])
        assert.deepStrictEqual(yield* PubSub.takeAll(sub2), [13, 14, 15, 16])

        const sub3 = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeAll(sub3), [14, 15, 16])
      }))

    it.effect("sliding preserves publish order with a lagging subscriber", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.sliding<number>({ capacity: 4, replay: 3 })
        yield* PubSub.subscribe(pubsub)
        yield* PubSub.publishAll(pubsub, [1, 2])
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publishAll(pubsub, [3, 4, 5])

        const values = yield* PubSub.takeAll(subscription)
        assert.isTrue(values.every((value, index) => index === 0 || values[index - 1] <= value))
      }))
  })

  it.effect("shutdown interrupts suspended subscribers", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      const fiber = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })

      yield* PubSub.shutdown(pubsub)

      const exit = yield* Fiber.await(fiber)
      assert.isTrue(Exit.hasInterrupts(exit!))
    }))

  it.effect("shutdown interrupts suspended publishers", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.bounded<number>(1)
      yield* PubSub.subscribe(pubsub)
      yield* PubSub.publish(pubsub, 1)
      const publish = yield* Effect.forkChild(PubSub.publish(pubsub, 2), { startImmediately: true })
      const publishAll = yield* Effect.forkChild(PubSub.publishAll(pubsub, [3, 4]), { startImmediately: true })

      yield* PubSub.shutdown(pubsub)

      assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(publish)))
      assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(publishAll)))
    }))

  it.effect("shutdown interrupts all waiters when a fiber observer throws", () =>
    Effect.gen(function*() {
      const full = yield* PubSub.bounded<number>(1)
      const fullSubscription = yield* PubSub.subscribe(full)
      yield* PubSub.publish(full, 1)
      const empty = yield* PubSub.bounded<number>(1)
      const subscription = yield* PubSub.subscribe(empty)

      for (
        const [pubsub, wait] of [
          [full, Effect.asVoid(PubSub.publish(full, 2))],
          [empty, Effect.asVoid(PubSub.take(subscription))]
        ] as const
      ) {
        const first = yield* Effect.forkChild(wait, { startImmediately: true })
        const second = yield* Effect.forkChild(wait, { startImmediately: true })
        first.addObserver(() => {
          throw new Error("boom")
        })

        assert.isTrue(Exit.hasDies(yield* Effect.exit(PubSub.shutdown(pubsub))))
        const exit = second.pollUnsafe()
        assert.isTrue(exit !== undefined && Exit.hasInterrupts(exit))
      }
      assert.isTrue(Exit.hasInterrupts(yield* Effect.exit(PubSub.take(fullSubscription))))
      assert.strictEqual(empty.subscribers.size, 0)
    }))

  it.effect("publish succeeds after interrupting a suspended subscriber", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.dropping<number>(1)
      const subscription = yield* PubSub.subscribe(pubsub)
      const fiber = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })

      yield* Fiber.interrupt(fiber)

      assert.isTrue(yield* PubSub.publish(pubsub, 42))
      assert.strictEqual(yield* PubSub.take(subscription), 42)
    }))

  // A small op budget makes the fiber yield at each point between starting a
  // wait and suspending on it; interrupting it there must leave nothing behind.
  // (With a budget below 3 a fiber yields again before making progress.)
  const interruptAtEveryYield = Effect.fnUntraced(function*(
    test: (
      budget: (effect: Effect.Effect<unknown>) => Effect.Effect<unknown>
    ) => Effect.Effect<boolean, never, Scope.Scope>
  ) {
    const failed: Array<number> = []
    for (let ops = 3; ops <= 64; ops++) {
      const ok = yield* Effect.scoped(test(Effect.provideService(Scheduler.MaxOpsBeforeYield, ops)))
      if (!ok) failed.push(ops)
    }
    assert.deepStrictEqual(failed, [])
  })

  it.effect("shutdown never admits a suspended publisher when a subscription closes concurrently", () =>
    interruptAtEveryYield((budget) =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<number>(1)
        const scope = yield* Scope.make()
        yield* PubSub.subscribe(pubsub).pipe(Scope.provide(scope))
        yield* PubSub.publish(pubsub, 1)
        const publisher = yield* Effect.forkChild(PubSub.publish(pubsub, 2), { startImmediately: true })
        yield* Effect.forkChild(budget(PubSub.shutdown(pubsub)), { startImmediately: true })
        yield* PubSub.awaitShutdown(pubsub)
        yield* Scope.close(scope, Exit.void)
        return Exit.hasInterrupts(yield* Fiber.await(publisher))
      })
    ))

  it.effect("an interrupted take never swallows the next message", () =>
    interruptAtEveryYield((budget) =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<number>(4)
        const subscription = yield* PubSub.subscribe(pubsub)
        const fiber = yield* Effect.forkChild(budget(PubSub.take(subscription)), { startImmediately: true })
        yield* Fiber.interrupt(fiber)
        yield* PubSub.publish(pubsub, 1)
        return (yield* PubSub.takeUpTo(subscription, 1)).length === 1
      })
    ))

  it.effect("an interrupted take stops waiting before its fiber yields", () =>
    interruptAtEveryYield((budget) =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        const fiber = yield* Effect.forkChild(budget(PubSub.take(subscription)), { startImmediately: true })
        // Let the take start waiting, even if it yielded first.
        yield* Effect.yieldNow
        yield* Effect.yieldNow
        fiber.interruptUnsafe()
        yield* PubSub.publish(pubsub, 1)
        yield* Fiber.await(fiber)
        return (yield* PubSub.takeUpTo(subscription, 1)).length === 1
      })
    ))

  const takes: ReadonlyArray<(subscription: PubSub.Subscription<number>) => Effect.Effect<number | Array<number>>> = [
    PubSub.take,
    PubSub.takeAll
  ]

  it.effect("takes keep removed messages when interrupted at a scheduler yield", () =>
    interruptAtEveryYield((budget) =>
      Effect.gen(function*() {
        for (const take of takes) {
          const pubsub = yield* PubSub.unbounded<number>()
          const subscription = yield* PubSub.subscribe(pubsub)
          yield* PubSub.publish(pubsub, 1)
          const fiber = yield* Effect.forkChild(budget(take(subscription)), { startImmediately: true })
          yield* Fiber.interrupt(fiber)
          const exit = yield* Fiber.await(fiber)
          const received = Exit.isSuccess(exit) ? Array.ensure(exit.value as number | Array<number>) : []
          received.push(...yield* PubSub.takeUpTo(subscription, 1))
          if (received.length !== 1 || received[0] !== 1) return false
        }
        return true
      })
    ))

  it.effect("takes deliver removed messages before an interrupt from a resumed publisher", () =>
    Effect.gen(function*() {
      for (const take of takes) {
        const pubsub = yield* PubSub.bounded<number>(1)
        const subscription = yield* PubSub.subscribe(pubsub)
        const latch = yield* Latch.make()
        yield* PubSub.publish(pubsub, 1)
        let received: Array<number> = []
        let ranAfter = false
        const taker = yield* Effect.gen(function*() {
          yield* latch.await
          received = Array.ensure(yield* take(subscription))
          yield* Effect.yieldNow
          ranAfter = true
        }).pipe(Effect.forkChild({ startImmediately: true }))
        yield* PubSub.publish(pubsub, 2).pipe(
          Effect.andThen(Fiber.interrupt(taker)),
          Effect.forkChild({ startImmediately: true })
        )
        yield* latch.open
        assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(taker)))
        assert.isFalse(ranAfter)
        assert.deepStrictEqual(received, [1])
        assert.strictEqual(yield* PubSub.take(subscription), 2)
      }
    }))

  it.effect("takeBetween keeps collected messages when timed out before its minimum", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* PubSub.publishAll(pubsub, [1, 2])
      const fiber = yield* PubSub.takeBetween(subscription, 3, 3).pipe(
        Effect.timeoutOption("1 second"),
        Effect.forkChild({ startImmediately: true })
      )
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Fiber.join(fiber), Option.none())
      yield* PubSub.publish(pubsub, 3)
      assert.deepStrictEqual(yield* PubSub.takeAll(subscription), [1, 2, 3])
    }))

  it.effect("takeBetween keeps collected messages when interrupted at a scheduler yield under backpressure", () =>
    interruptAtEveryYield((budget) =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<number>(1)
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publish(pubsub, 1)
        const publisher = yield* Effect.forkChild(PubSub.publish(pubsub, 2), { startImmediately: true })
        const fiber = yield* Effect.forkChild(budget(PubSub.takeBetween(subscription, 3, 3)), {
          startImmediately: true
        })
        yield* Fiber.interrupt(fiber)
        const first = yield* PubSub.takeUpTo(subscription, 2)
        yield* Fiber.join(publisher)
        const rest = yield* PubSub.takeUpTo(subscription, 2)
        const received = [...first, ...rest]
        return received.length === 2 && received[0] === 1 && received[1] === 2
      })
    ))

  it.effect("takeBetween hands returned messages to waiting takes in order on interruption", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      const interrupted = yield* Effect.forkChild(PubSub.takeBetween(subscription, 4, 4), {
        startImmediately: true
      })
      yield* PubSub.publishAll(pubsub, [1, 2, 3])
      const first = yield* Effect.forkChild(
        PubSub.take(subscription).pipe(Effect.tap(() => PubSub.publish(pubsub, 4))),
        { startImmediately: true }
      )
      const second = yield* Effect.forkChild(PubSub.takeBetween(subscription, 3, 3), {
        startImmediately: true
      })
      yield* Fiber.interrupt(interrupted)
      assert.deepStrictEqual(first.pollUnsafe(), Exit.succeed(1))
      assert.deepStrictEqual(second.pollUnsafe(), Exit.succeed([2, 3, 4]))
    }))

  it.effect("takeBetween keeps a returned message when the next waiting take is interrupted by the previous one", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* PubSub.publishAll(pubsub, [1, 2])
      const interrupted = yield* Effect.forkChild(PubSub.takeBetween(subscription, 3, 3), {
        startImmediately: true
      })
      const first = yield* Effect.forkChild(
        PubSub.take(subscription).pipe(Effect.tap(() => Fiber.interrupt(second))),
        { startImmediately: true }
      )
      const second = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
      yield* Fiber.interrupt(interrupted)
      assert.strictEqual(yield* Fiber.join(first), 1)
      assert.deepStrictEqual(yield* PubSub.takeUpTo(subscription, 2), [2])
    }))

  it.effect("takeBetween returns messages to waiting takes without nesting when they publish", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* PubSub.publishAll(pubsub, [1, 2])
      const interrupted = yield* Effect.forkChild(PubSub.takeBetween(subscription, 3, 3), {
        startImmediately: true
      })
      const events: Array<string> = []
      for (let i = 0; i < 3; i++) {
        yield* Effect.forkChild(
          Effect.gen(function*() {
            const message = yield* PubSub.take(subscription)
            events.push(`received ${message}`)
            yield* PubSub.publishAll(pubsub, message === 1 ? [3] : [])
            events.push(`published ${message}`)
          }),
          { startImmediately: true }
        )
      }
      yield* Fiber.interrupt(interrupted)
      assert.deepStrictEqual(events, [
        "received 1",
        "published 1",
        "received 2",
        "published 2",
        "received 3",
        "published 3"
      ])
    }))

  it.effect("takeBetween returns messages to every waiting take when a fiber observer throws", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* PubSub.publishAll(pubsub, [1, 2])
      const interrupted = yield* Effect.forkChild(PubSub.takeBetween(subscription, 3, 3), {
        startImmediately: true
      })
      const first = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
      const second = yield* Effect.forkChild(
        PubSub.take(subscription).pipe(Effect.tap(() => PubSub.publish(pubsub, 3))),
        { startImmediately: true }
      )
      const third = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
      first.addObserver(() => {
        throw new Error("boom")
      })
      yield* Fiber.interrupt(interrupted)
      assert.deepStrictEqual(second.pollUnsafe(), Exit.succeed(2))
      assert.deepStrictEqual(third.pollUnsafe(), Exit.succeed(3))
    }))

  it.effect("takeBetween can be interrupted while publishers keep refilling the subscription", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.bounded<number>(1)
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* PubSub.publish(pubsub, 0)
      let published = 0
      yield* Effect.forkChild(
        Effect.gen(function*() {
          while (published < 100) {
            yield* PubSub.publish(pubsub, published + 1)
            published++
            if (published === 1) batch.interruptUnsafe()
          }
        }),
        { startImmediately: true }
      )
      const batch = yield* Effect.forkChild(PubSub.takeBetween(subscription, Infinity, Infinity))
      yield* Fiber.await(batch)
      assert.isBelow(published, 100)
      assert.deepStrictEqual(yield* PubSub.takeUpTo(subscription, 2), [0, 1])
    }))

  it.effect("end delivers returned messages to waiting takes before the final message", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* PubSub.publishAll(pubsub, [1, 2])
      const interrupted = yield* Effect.forkChild(PubSub.takeBetween(subscription, 3, 3), {
        startImmediately: true
      })
      const first = yield* Effect.forkChild(
        PubSub.take(subscription).pipe(Effect.tap(() => PubSub.end(pubsub, 0))),
        { startImmediately: true }
      )
      const second = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
      yield* Fiber.interrupt(interrupted)
      assert.strictEqual(yield* Fiber.join(first), 1)
      assert.strictEqual(yield* Fiber.join(second), 2)
      assert.strictEqual(yield* PubSub.take(subscription), 0)
    }))

  it.effect("end resumes every waiting take when fiber observers throw", () =>
    Effect.gen(function*() {
      const throwOnExit = (fiber: Fiber.Fiber<number>) =>
        fiber.addObserver(() => {
          throw new Error("boom")
        })
      for (const source of ["returned", "published"]) {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        const batch = yield* Effect.forkChild(PubSub.takeBetween(subscription, 4, 4), { startImmediately: true })
        if (source === "returned") yield* PubSub.publishAll(pubsub, [1, 2, 3])
        else yield* Fiber.interrupt(batch)
        const ender = yield* Effect.forkChild(
          PubSub.take(subscription).pipe(Effect.andThen(PubSub.end(pubsub, 0))),
          { startImmediately: true }
        )
        const takers: Array<Fiber.Fiber<number>> = []
        for (let i = 0; i < 4; i++) {
          takers.push(yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true }))
        }
        throwOnExit(takers[0])
        throwOnExit(takers[2])
        if (source === "returned") yield* Fiber.interrupt(batch)
        else yield* PubSub.publishAll(pubsub, [1, 2, 3])
        assert.deepStrictEqual(takers.map((fiber) => fiber.pollUnsafe()), [2, 3, 0, 0].map((n) => Exit.succeed(n)))
        assert.isTrue(Exit.hasDies(yield* Fiber.await(ender)))
        assert.strictEqual(pubsub.subscribers.size, 0)
      }
    }))

  it.effect("end resumes every waiting take when the backing subscription throws", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      const first = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
      const second = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
      subscription.subscription.isEmpty = () => false
      subscription.subscription.poll = () => {
        throw "boom"
      }
      const die = Exit.die("boom")
      assert.deepStrictEqual(yield* Effect.exit(PubSub.end(pubsub, 0)), die)
      assert.deepStrictEqual([first.pollUnsafe(), second.pollUnsafe()], [die, die])
    }))

  it.effect("end resumes every waiting take when called while the backing subscription is polled", () =>
    Effect.gen(function*() {
      for (const throws of [false, true]) {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        const first = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
        const second = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
        const poll = subscription.subscription.poll
        subscription.subscription.poll = function() {
          const message = poll.call(this)
          PubSub.endUnsafe(pubsub, 0)
          if (throws) throw "boom"
          return message
        }
        const die = Exit.die("boom")
        assert.deepStrictEqual(yield* Effect.exit(PubSub.publish(pubsub, 1)), throws ? die : Exit.succeed(true))
        assert.deepStrictEqual(first.pollUnsafe(), throws ? die : Exit.succeed(1))
        assert.deepStrictEqual(second.pollUnsafe(), Exit.succeed(0))
      }
    }))

  it.effect("end notifies the strategy once the PubSub has ended", () =>
    Effect.gen(function*() {
      const strategy = new PubSub.DroppingStrategy<number>()
      const pubsub = yield* PubSub.make({
        atomicPubSub: () => PubSub.makeAtomicUnbounded<number>(),
        strategy: () => strategy
      })
      const ended: Array<boolean> = []
      strategy.completeSubscribersUnsafe = () => {
        ended.push(Option.isSome(pubsub.ended.current))
      }
      yield* PubSub.end(pubsub, 0)
      assert.deepStrictEqual(ended, [true])
    }))

  it.effect("takeBetween does not return the final message when interrupted", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      const batch = yield* Effect.forkChild(PubSub.takeBetween(subscription, Infinity, Infinity), {
        startImmediately: true
      })
      yield* PubSub.publish(pubsub, 0)
      yield* PubSub.end(pubsub, 0)
      yield* Fiber.interrupt(batch)
      assert.deepStrictEqual(yield* PubSub.takeUpTo(subscription, 2), [0])
    }))

  it.effect("takeBetween keeps collected messages when the strategy throws as it starts waiting", () =>
    Effect.gen(function*() {
      const strategy = new PubSub.DroppingStrategy<number>()
      const pubsub = yield* PubSub.make({
        atomicPubSub: () => PubSub.makeAtomicUnbounded<number>(),
        strategy: () => strategy
      })
      const subscription = yield* PubSub.subscribe(pubsub)
      yield* PubSub.publish(pubsub, 1)
      const completePollers = strategy.completePollersUnsafe
      strategy.completePollersUnsafe = () => {
        strategy.completePollersUnsafe = completePollers
        throw new Error("boom")
      }
      assert.isTrue(Exit.isFailure(yield* Effect.exit(PubSub.takeBetween(subscription, 2, 2))))
      assert.deepStrictEqual(yield* PubSub.takeUpTo(subscription, 2), [1])
    }))

  const withCustomBacking = (original: PubSub.Subscription<number>): PubSub.Subscription<number> => {
    const backing = original.subscription
    const empty: Array<number> = []
    return {
      ...original,
      pipe: original.pipe,
      subscription: {
        isEmpty: () => backing.isEmpty(),
        size: () => backing.size(),
        poll: () => backing.poll(),
        pollUpTo: (n) => backing.isEmpty() ? empty : backing.pollUpTo(n),
        unsubscribe: () => backing.unsubscribe()
      }
    }
  }

  it.effect("takeBetween keeps collected messages when interrupted by another copy of the module", () =>
    Effect.gen(function*() {
      const copy = "../src/PubSub.ts?copy"
      const Other: typeof PubSub = yield* Effect.promise(() => import(copy))
      assert.notStrictEqual(Other.takeBetween, PubSub.takeBetween)
      for (const custom of [false, true]) {
        const pubsub = yield* PubSub.unbounded<number>()
        const original = yield* PubSub.subscribe(pubsub)
        const subscription = custom ? withCustomBacking(original) : original
        yield* PubSub.publish(pubsub, 1)
        const batch = yield* Effect.forkChild(Other.takeBetween(subscription, 2, 2), { startImmediately: true })
        yield* Fiber.interrupt(batch)
        yield* PubSub.publish(pubsub, 2)
        assert.deepStrictEqual(yield* PubSub.takeUpTo(subscription, 2), [1, 2])
      }
    }))

  it.effect("takeBetween does not modify an empty array reused by a custom backing subscription", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = withCustomBacking(yield* PubSub.subscribe(pubsub))
      const batch = yield* Effect.forkChild(PubSub.takeBetween(subscription, 1, 1), { startImmediately: true })
      yield* PubSub.publish(pubsub, 1)
      assert.deepStrictEqual(yield* Fiber.join(batch), [1])
      assert.deepStrictEqual(yield* PubSub.takeUpTo(subscription, 1), [])
    }))

  it.effect("strategies receive the backing subscription created by the atomic PubSub", () =>
    Effect.gen(function*() {
      const atomic = PubSub.makeAtomicUnbounded<number>()
      const strategy = new PubSub.DroppingStrategy<number>()
      const created: Array<unknown> = []
      const subscribe = atomic.subscribe
      atomic.subscribe = () => {
        const backing = subscribe.call(atomic)
        created.push(backing)
        return backing
      }
      const received: Array<unknown> = []
      const completePollers = strategy.completePollersUnsafe
      strategy.completePollersUnsafe = (pubsub, subscribers, subscription, pollers) => {
        received.push(subscription)
        completePollers.call(strategy, pubsub, subscribers, subscription, pollers)
      }
      const pubsub = yield* PubSub.make({ atomicPubSub: () => atomic, strategy: () => strategy })
      const subscription = yield* PubSub.subscribe(pubsub)
      const taker = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
      yield* PubSub.publish(pubsub, 1)
      assert.strictEqual(yield* Fiber.join(taker), 1)
      assert.isNotEmpty(received)
      assert.isTrue(received.every((backing) => backing === created[0]))
    }))

  it.effect("returned messages are dropped when a subscription with a custom backing subscription closes", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* Effect.scoped(Effect.gen(function*() {
        const subscription = withCustomBacking(yield* PubSub.subscribe(pubsub))
        yield* PubSub.publishAll(pubsub, [1, 2])
        const batch = yield* Effect.forkChild(PubSub.takeBetween(subscription, 3, 3), { startImmediately: true })
        const taker = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })
        yield* Fiber.interrupt(batch)
        assert.strictEqual(yield* Fiber.join(taker), 1)
        assert.strictEqual(yield* PubSub.remaining(subscription), 1)
        return subscription
      }))
      assert.strictEqual(pubsub.subscribers.size, 0)
      assert.deepStrictEqual(subscription.subscription.pollUpTo(1), [])
    }))

  it.effect("take receives a returned message equal to MutableList.Empty", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<symbol>({ replay: 1 })
      yield* PubSub.publish(pubsub, MutableList.Empty)
      const subscription = yield* PubSub.subscribe(pubsub)
      const batch = yield* Effect.forkChild(PubSub.takeBetween(subscription, 2, 2), { startImmediately: true })
      yield* Fiber.interrupt(batch)
      yield* PubSub.publish(pubsub, Symbol())
      assert.strictEqual(yield* PubSub.take(subscription), MutableList.Empty)
    }))

  it.effect("a take that starts waiting after unsubscribe is interrupted", () =>
    interruptAtEveryYield((budget) =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const scope = yield* Scope.make()
        const subscription = yield* PubSub.subscribe(pubsub).pipe(Scope.provide(scope))
        const fiber = yield* Effect.forkChild(budget(PubSub.take(subscription)), { startImmediately: true })
        yield* Scope.close(scope, Exit.void)
        for (let i = 0; i < 100 && fiber.pollUnsafe() === undefined; i++) yield* Effect.yieldNow
        const exit = fiber.pollUnsafe()
        return exit !== undefined && Exit.hasInterrupts(exit)
      })
    ))

  it.effect("an interrupted backpressured publisher never publishes later", () =>
    interruptAtEveryYield((budget) =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<number>(1)
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publish(pubsub, 1)
        const fiber = yield* Effect.forkChild(budget(PubSub.publish(pubsub, 2)), { startImmediately: true })
        yield* Fiber.interrupt(fiber)
        yield* PubSub.takeUpTo(subscription, 1)
        return (yield* PubSub.takeUpTo(subscription, 1)).length === 0
      })
    ))

  it.effect("shutdown interrupts suspended takeAll subscribers", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const subscription = yield* PubSub.subscribe(pubsub)
      const fiber = yield* Effect.forkChild(PubSub.takeAll(subscription), { startImmediately: true })
      yield* PubSub.shutdown(pubsub)
      const exit = yield* Fiber.await(fiber)
      assert.isTrue(Exit.hasInterrupts(exit))
    }))

  it.effect("Stream.fromPubSub completes after shutdown", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      const fiber = yield* Effect.forkChild(Stream.runCollect(Stream.fromPubSub(pubsub)))

      yield* Effect.yieldNow
      assert.isUndefined(fiber.pollUnsafe())

      yield* PubSub.shutdown(pubsub)

      const result = yield* Fiber.join(fiber)
      assert.deepStrictEqual(result, [])
    }))

  it.effect("publish returns false after shutdown", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      yield* PubSub.shutdown(pubsub)

      assert.strictEqual(yield* PubSub.publish(pubsub, 1), false)
    }))

  it.effect("publishAll returns false after shutdown", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<number>()
      yield* PubSub.shutdown(pubsub)

      assert.strictEqual(yield* PubSub.publishAll(pubsub, [1, 2, 3]), false)
    }))

  describe("end", () => {
    // Yield after the empty check, before the subscriber registers its waiter.
    it.effect("take delivers data published during waiter registration before the final message", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        const fiber = yield* Effect.forkChild(
          PubSub.take(subscription).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 3)),
          { startImmediately: true }
        )
        PubSub.publishUnsafe(pubsub, 1)
        PubSub.endUnsafe(pubsub, 0)

        const first = yield* Fiber.join(fiber)
        const last = yield* PubSub.take(subscription)
        assert.deepStrictEqual([first, last], [1, 0])
      }))

    it.effect("takeAll delivers data published during waiter registration before the final message", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        const fiber = yield* Effect.forkChild(
          PubSub.takeAll(subscription).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 3)),
          { startImmediately: true }
        )
        PubSub.publishUnsafe(pubsub, 1)
        PubSub.endUnsafe(pubsub, 0)

        const first = yield* Fiber.join(fiber)
        const last = yield* PubSub.takeAll(subscription)
        assert.deepStrictEqual([first, last], [[1], [0]])
      }))

    it.effect("takeAll delivers MutableList.Empty published during waiter registration before the final message", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<symbol | number>(1)
        const subscription = yield* PubSub.subscribe(pubsub)
        const fiber = yield* Effect.forkChild(
          PubSub.takeAll(subscription).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 3)),
          { startImmediately: true }
        )
        PubSub.publishUnsafe(pubsub, MutableList.Empty)
        PubSub.endUnsafe(pubsub, 0)

        assert.deepStrictEqual(yield* Fiber.join(fiber), [MutableList.Empty])
        assert.deepStrictEqual(yield* PubSub.takeAll(subscription), [0])
      }))

    it.effect("delivers buffered messages before the final message and rejects later publishes", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<number>(4)
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publishAll(pubsub, [1, 2])

        assert.isTrue(yield* PubSub.end(pubsub, 0))
        assert.isFalse(yield* PubSub.end(pubsub, -1))
        assert.isFalse(yield* PubSub.publish(pubsub, 3))
        assert.isFalse(yield* PubSub.publishAll(pubsub, [3]))
        assert.isFalse(PubSub.publishUnsafe(pubsub, 3))

        assert.deepStrictEqual(yield* PubSub.takeAll(subscription), [1, 2])
        assert.strictEqual(yield* PubSub.take(subscription), 0)
        assert.strictEqual(yield* PubSub.take(subscription), 0)
        assert.deepStrictEqual(yield* PubSub.takeAll(subscription), [0])
      }))

    it.effect("wakes a suspended take", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        const fiber = yield* Effect.forkChild(PubSub.take(subscription), { startImmediately: true })

        yield* PubSub.end(pubsub, 0)

        assert.strictEqual(yield* Fiber.join(fiber), 0)
      }))

    it.effect("is not dropped by a full dropping PubSub", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.dropping<number>(1)
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publish(pubsub, 1)

        yield* PubSub.end(pubsub, 0)

        assert.strictEqual(yield* PubSub.take(subscription), 1)
        assert.strictEqual(yield* PubSub.take(subscription), 0)
      }))

    it.effect("late subscribers receive the replayed messages and then the final message", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>({ replay: 2 })
        yield* PubSub.publishAll(pubsub, [1, 2, 3])
        yield* PubSub.end(pubsub, 0)

        const subscription = yield* PubSub.subscribe(pubsub)
        assert.deepStrictEqual(yield* PubSub.takeBetween(subscription, 3, 3), [2, 3, 0])
      }))

    it.effect("rejects a suspended backpressured publish instead of delivering it after the final message", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<number>(1)
        const fast = yield* PubSub.subscribe(pubsub)
        const slow = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publish(pubsub, 1)
        // The buffer stays full until the slow subscriber takes 1, so this
        // publish suspends.
        const publisher = yield* Effect.forkChild(PubSub.publish(pubsub, 2), { startImmediately: true })
        assert.strictEqual(yield* PubSub.take(fast), 1)

        yield* PubSub.end(pubsub, 0)

        assert.strictEqual(yield* PubSub.take(fast), 0)
        assert.strictEqual(yield* PubSub.take(slow), 1)
        assert.isFalse(yield* Fiber.join(publisher))
        assert.strictEqual(yield* PubSub.take(fast), 0)
        assert.strictEqual(yield* PubSub.take(slow), 0)
      }))

    it.effect("delivers a backpressured publish to a waiting subscriber when the resumed publisher ends the PubSub", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<number>(1)
        const fast = yield* PubSub.subscribe(pubsub)
        const slow = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publish(pubsub, 1)
        yield* Effect.forkChild(
          PubSub.publish(pubsub, 2).pipe(Effect.andThen(PubSub.end(pubsub, 0))),
          { startImmediately: true }
        )
        assert.strictEqual(yield* PubSub.take(fast), 1)
        const waiting = yield* Effect.forkChild(PubSub.take(fast), { startImmediately: true })

        assert.strictEqual(yield* PubSub.take(slow), 1)

        assert.strictEqual(yield* Fiber.join(waiting), 2)
        assert.strictEqual(yield* PubSub.take(fast), 0)
      }))

    it.effect("delivers a published message to every waiting subscriber when the first one ends the PubSub", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const first = yield* PubSub.subscribe(pubsub)
        const second = yield* PubSub.subscribe(pubsub)
        yield* Effect.forkChild(
          PubSub.take(first).pipe(Effect.andThen(PubSub.end(pubsub, 0))),
          { startImmediately: true }
        )
        const waiting = yield* Effect.forkChild(PubSub.take(second), { startImmediately: true })

        yield* PubSub.publish(pubsub, 1)

        assert.strictEqual(yield* Fiber.join(waiting), 1)
        assert.strictEqual(yield* PubSub.take(second), 0)
      }))

    it.effect("delivers published messages before the final message to takers sharing a subscription", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const first = yield* PubSub.subscribe(pubsub)
        const shared = yield* PubSub.subscribe(pubsub)
        yield* Effect.forkChild(
          PubSub.take(first).pipe(Effect.andThen(PubSub.end(pubsub, 0))),
          { startImmediately: true }
        )
        const twice = yield* Effect.forkChild(
          Effect.all([PubSub.take(shared), PubSub.take(shared)]),
          { startImmediately: true }
        )
        const once = yield* Effect.forkChild(PubSub.take(shared), { startImmediately: true })

        yield* PubSub.publishAll(pubsub, [1, 2, 3])

        assert.deepStrictEqual(yield* Fiber.join(twice), [1, 3])
        assert.strictEqual(yield* Fiber.join(once), 2)
        assert.strictEqual(yield* PubSub.take(shared), 0)
      }))

    it.effect("rejects a backpressured publish that yields before registering its surplus", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.bounded<number>(1)
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* PubSub.publish(pubsub, 1)
        // Yield after the initial lifecycle check, before surplus registration.
        const publisher = yield* Effect.forkChild(
          PubSub.publish(pubsub, 2).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 3)),
          { startImmediately: true }
        )

        PubSub.endUnsafe(pubsub, 0)
        yield* Effect.yieldNow

        assert.strictEqual(yield* PubSub.take(subscription), 1)
        assert.strictEqual(yield* PubSub.take(subscription), 0)
        assert.isFalse(yield* Fiber.join(publisher))
      }))

    it.effect("shutdown still interrupts subscribers", () =>
      Effect.gen(function*() {
        const pubsub = yield* PubSub.unbounded<number>()
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* PubSub.end(pubsub, 0)
        yield* PubSub.shutdown(pubsub)

        assert.isTrue(Exit.hasInterrupts(yield* Effect.exit(PubSub.take(subscription))))
      }))
  })
})

const retains = (root: object, target: object): boolean => {
  const objects = [root]
  const seen = new Set<object>()
  while (objects.length > 0) {
    const current = objects.pop()!
    if (current === target) {
      return true
    }
    if (seen.has(current)) {
      continue
    }
    seen.add(current)
    for (const key of Reflect.ownKeys(current)) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key)
      const value = descriptor && "value" in descriptor ? descriptor.value : undefined
      if (typeof value === "object" && value !== null) {
        objects.push(value)
      }
    }
  }
  return false
}
