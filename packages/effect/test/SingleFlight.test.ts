import { assert, describe, it } from "@effect/vitest"
import { Data, Deferred, Effect, Exit, Fiber, SingleFlight } from "effect"
import { TestClock } from "effect/testing"

// Counts runs and records interruptions of each run
const probe = (duration = 100) => {
  const state = { runs: 0, interrupted: 0, finalized: 0 }
  const effect = Effect.suspend(() => {
    const run = ++state.runs
    return Effect.sleep(duration).pipe(
      Effect.as(run),
      Effect.onInterrupt(() => Effect.sync(() => void state.interrupted++)),
      Effect.ensuring(Effect.sync(() => void state.finalized++))
    )
  })
  return { effect, state }
}

describe("SingleFlight", () => {
  it.effect("shares one run between concurrent callers", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const { effect, state } = probe()
      const fibers = yield* Effect.forEach(
        [1, 2, 3],
        () => Effect.forkChild(SingleFlight.run(flights, "key", effect))
      )
      yield* TestClock.adjust(100)

      assert.deepStrictEqual(yield* Effect.forEach(fibers, Fiber.join), [1, 1, 1])
      assert.strictEqual(state.runs, 1)
    }))

  it.effect("runs different keys independently", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const { effect, state } = probe()
      const a = yield* Effect.forkChild(SingleFlight.run(flights, "a", effect))
      const b = yield* Effect.forkChild(SingleFlight.run(flights, "b", effect))
      yield* TestClock.adjust(100)

      assert.deepStrictEqual([yield* Fiber.join(a), yield* Fiber.join(b)], [1, 2])
      assert.strictEqual(state.runs, 2)
    }))

  it.effect("does not remember results after a run finishes", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const { effect } = probe()
      const first = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(100)
      const second = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(100)

      assert.deepStrictEqual([yield* Fiber.join(first), yield* Fiber.join(second)], [1, 2])
      assert.strictEqual(yield* SingleFlight.size(flights), 0)
    }))

  it.effect("shares a failure and then allows a new run", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      let runs = 0
      const effect = Effect.suspend(() => {
        const run = ++runs
        return Effect.sleep(10).pipe(Effect.andThen(run === 1 ? Effect.fail("boom") : Effect.succeed(run)))
      })
      const callers = yield* Effect.forEach(
        [1, 2],
        () => Effect.forkChild(Effect.flip(SingleFlight.run(flights, "key", effect)))
      )
      yield* TestClock.adjust(10)
      assert.deepStrictEqual(yield* Effect.forEach(callers, Fiber.join), ["boom", "boom"])

      const retry = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(10)
      assert.strictEqual(yield* Fiber.join(retry), 2)
    }))

  it.effect("shares a defect", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const effect = Effect.sleep(10).pipe(Effect.andThen(Effect.die("defect")))
      const a = yield* Effect.forkChild(Effect.exit(SingleFlight.run(flights, "key", effect)))
      const b = yield* Effect.forkChild(Effect.exit(SingleFlight.run(flights, "key", effect)))
      yield* TestClock.adjust(10)

      assert.deepStrictEqual(yield* Fiber.join(a), Exit.die("defect"))
      assert.deepStrictEqual(yield* Fiber.join(b), Exit.die("defect"))
    }))

  it.effect("can be used in a pipeline", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const result = yield* Effect.succeed("ok").pipe(SingleFlight.run(flights, "key"))

      assert.strictEqual(result, "ok")
    }))

  it.effect("ignores the effects of later callers", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const first = yield* Effect.forkChild(SingleFlight.run(flights, "key", Effect.sleep(10).pipe(Effect.as("first"))))
      const second = yield* Effect.forkChild(SingleFlight.run(flights, "key", Effect.succeed("second")))
      yield* TestClock.adjust(10)

      assert.deepStrictEqual([yield* Fiber.join(first), yield* Fiber.join(second)], ["first", "first"])
    }))

  it.effect("compares keys structurally", () =>
    Effect.gen(function*() {
      class UserId extends Data.Class<{ readonly id: number }> {}
      const flights = yield* SingleFlight.make<UserId>()
      const { effect, state } = probe()
      const a = yield* Effect.forkChild(SingleFlight.run(flights, new UserId({ id: 1 }), effect))
      const b = yield* Effect.forkChild(SingleFlight.run(flights, new UserId({ id: 1 }), effect))
      yield* TestClock.adjust(100)
      yield* Fiber.join(a)
      yield* Fiber.join(b)

      assert.strictEqual(state.runs, 1)
    }))

  it.effect("keeps running when one of several waiters is interrupted", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const { effect, state } = probe()
      const a = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      const b = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(50)
      yield* Fiber.interrupt(a)
      yield* TestClock.adjust(50)

      assert.strictEqual(yield* Fiber.join(b), 1)
      assert.strictEqual(state.interrupted, 0)
    }))

  it.effect("keeps running when the caller that started it is interrupted", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const { effect, state } = probe()
      const leader = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      const follower = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(10)
      yield* Fiber.interrupt(leader)
      yield* TestClock.adjust(90)

      assert.strictEqual(yield* Fiber.join(follower), 1)
      assert.strictEqual(state.runs, 1)
      assert.strictEqual(state.interrupted, 0)
    }))

  it.effect("interrupts the run when every waiter is interrupted", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const { effect, state } = probe()
      const a = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      const b = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(10)
      yield* Fiber.interrupt(a)
      assert.strictEqual(state.interrupted, 0)
      yield* Fiber.interrupt(b)

      assert.strictEqual(state.interrupted, 1)
      assert.strictEqual(state.finalized, 1)
      assert.strictEqual(yield* SingleFlight.size(flights), 0)
    }))

  it.effect("starts a fresh run after every waiter was interrupted", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const { effect, state } = probe()
      const first = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(10)
      yield* Fiber.interrupt(first)
      const second = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(100)

      assert.strictEqual(yield* Fiber.join(second), 2)
      assert.strictEqual(state.runs, 2)
    }))

  it.effect("waits for finalizers before the last interruption completes", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const log: Array<string> = []
      const effect = Effect.never.pipe(
        Effect.ensuring(Effect.sleep(20).pipe(Effect.andThen(Effect.sync(() => void log.push("finalized")))))
      )
      const caller = yield* Effect.forkChild(SingleFlight.run(flights, "key", effect))
      yield* TestClock.adjust(1)
      const interruption = yield* Effect.forkChild(Fiber.interrupt(caller))
      yield* TestClock.adjust(20)
      yield* Fiber.join(interruption)
      log.push("interrupted")

      assert.deepStrictEqual(log, ["finalized", "interrupted"])
    }))

  it.effect("runs a synchronous effect once per call without leaving entries", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      let runs = 0
      const effect = Effect.sync(() => ++runs)
      const first = yield* SingleFlight.run(flights, "key", effect)
      const second = yield* SingleFlight.run(flights, "key", effect)

      assert.deepStrictEqual([first, second], [1, 2])
      assert.strictEqual(yield* SingleFlight.size(flights), 0)
    }))

  it.effect("tracks the number of keys in flight", () =>
    Effect.gen(function*() {
      const flights = yield* SingleFlight.make<string>()
      const gate = yield* Deferred.make<void>()
      const effect = Deferred.await(gate)
      const a = yield* Effect.forkChild(SingleFlight.run(flights, "a", effect))
      const b = yield* Effect.forkChild(SingleFlight.run(flights, "b", effect))
      yield* TestClock.adjust(1)
      assert.strictEqual(yield* SingleFlight.size(flights), 2)
      yield* Deferred.succeed(gate, void 0)
      yield* Fiber.join(a)
      yield* Fiber.join(b)

      assert.strictEqual(yield* SingleFlight.size(flights), 0)
    }))

  it("recognizes single flights", () =>
    Effect.runSync(Effect.gen(function*() {
      assert.isTrue(SingleFlight.isSingleFlight(yield* SingleFlight.make<string>()))
      assert.isFalse(SingleFlight.isSingleFlight({}))
    })))
})
