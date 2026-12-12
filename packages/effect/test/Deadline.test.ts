import { assert, describe, it } from "@effect/vitest"
import { Deadline, Duration, Effect, Fiber, Option } from "effect"
import { TestClock } from "effect/testing"

const remainingMillis = Effect.map(
  Deadline.remaining,
  Option.map(Duration.toMillis)
)

describe("Deadline", () => {
  it.effect("fails with DeadlineExceededError when time runs out", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(Effect.flip(Effect.never.pipe(Deadline.within(100))))
      yield* TestClock.adjust(99)
      assert.isUndefined(fiber.pollUnsafe())
      yield* TestClock.adjust(1)

      const error = yield* Fiber.join(fiber)
      assert.isTrue(Deadline.isDeadlineExceededError(error))
      assert.strictEqual(error._tag, "DeadlineExceededError")
      assert.strictEqual(error.deadline, 100)
    }))

  it.effect("returns the result when the effect finishes in time", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(Effect.sleep(50).pipe(Effect.as("done"), Deadline.within(100)))
      yield* TestClock.adjust(50)

      assert.strictEqual(yield* Fiber.join(fiber), "done")
    }))

  it.effect("passes the effect's own errors through", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Effect.fail("boom").pipe(Deadline.within(100)))

      assert.strictEqual(error, "boom")
    }))

  it.effect("interrupts the effect and waits for its finalizers", () =>
    Effect.gen(function*() {
      const log: Array<string> = []
      const effect = Effect.never.pipe(
        Effect.ensuring(Effect.sleep(10).pipe(Effect.andThen(Effect.sync(() => void log.push("finalized")))))
      )
      const fiber = yield* Effect.forkChild(Effect.flip(effect.pipe(Deadline.within(100))))
      yield* TestClock.adjust(100)
      assert.isUndefined(fiber.pollUnsafe())
      yield* TestClock.adjust(10)
      yield* Fiber.join(fiber)

      assert.deepStrictEqual(log, ["finalized"])
    }))

  it.effect("does not run an effect whose deadline has already passed", () =>
    Effect.gen(function*() {
      let ran = false
      const error = yield* Effect.flip(Effect.sync(() => void (ran = true)).pipe(Deadline.at(0)))

      assert.isFalse(ran)
      assert.strictEqual(error.deadline, 0)
    }))

  it.effect("accepts an absolute deadline", () =>
    Effect.gen(function*() {
      yield* TestClock.adjust(1000)
      const fiber = yield* Effect.forkChild(Effect.flip(Effect.never.pipe(Deadline.at(1500))))
      yield* TestClock.adjust(500)

      assert.strictEqual((yield* Fiber.join(fiber)).deadline, 1500)
    }))

  it.effect("reports no remaining time when there is no deadline", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* remainingMillis, Option.none())
    }))

  it.effect("reports the time that is left", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(
        Effect.gen(function*() {
          const before = yield* remainingMillis
          yield* Effect.sleep(30)
          const after = yield* remainingMillis
          return [before, after]
        }).pipe(Deadline.within(100))
      )
      yield* TestClock.adjust(30)

      assert.deepStrictEqual(yield* Fiber.join(fiber), [Option.some(100), Option.some(70)])
    }))

  it.effect("clears the deadline once the region ends", () =>
    Effect.gen(function*() {
      yield* Effect.void.pipe(Deadline.within(100))

      assert.deepStrictEqual(yield* remainingMillis, Option.none())
    }))

  it.effect("lets a nested deadline tighten the outer one", () =>
    Effect.gen(function*() {
      const left = yield* remainingMillis.pipe(Deadline.within(50), Deadline.within(100))

      assert.deepStrictEqual(left, Option.some(50))
    }))

  it.effect("never lets a nested deadline extend the outer one", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(Effect.flip(
        Effect.never.pipe(Deadline.within(1000), Deadline.within(100))
      ))
      yield* TestClock.adjust(100)

      assert.strictEqual((yield* Fiber.join(fiber)).deadline, 100)
    }))

  it.effect("passes the outer deadline to a looser nested region", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(
        remainingMillis.pipe(Deadline.within(1000), Deadline.within(100))
      )

      assert.deepStrictEqual(yield* Fiber.join(fiber), Option.some(100))
    }))

  it.effect("is inherited by child fibers", () =>
    Effect.gen(function*() {
      const result = yield* Effect.gen(function*() {
        const child = yield* Effect.forkChild(remainingMillis)
        return yield* Fiber.join(child)
      }).pipe(Deadline.within(100))

      assert.deepStrictEqual(result, Option.some(100))
    }))

  it.effect("check fails once the deadline has passed", () =>
    Effect.gen(function*() {
      const results: Array<boolean> = []
      const succeeded = Effect.map(Effect.exit(Deadline.check), (exit) => exit._tag === "Success")
      const fiber = yield* Effect.forkChild(
        Effect.gen(function*() {
          results.push(yield* succeeded)
          // Outlive the deadline: the timeout can only interrupt after this
          yield* Effect.uninterruptible(Effect.sleep(100))
          results.push(yield* succeeded)
        }).pipe(Deadline.within(100), Effect.exit)
      )
      yield* TestClock.adjust(100)
      yield* Fiber.join(fiber)

      assert.deepStrictEqual(results, [true, false])
    }))

  it.effect("check fails inside the region after the deadline", () =>
    Effect.gen(function*() {
      yield* TestClock.adjust(200)
      const error = yield* Effect.flip(Deadline.check.pipe(Deadline.at(200), Effect.andThen(Effect.void)))

      assert.strictEqual(error.deadline, 200)
    }))

  it.effect("check succeeds when there is no deadline", () =>
    Effect.gen(function*() {
      yield* Deadline.check
    }))

  it.effect("lets a retry loop stop early", () =>
    Effect.gen(function*() {
      let attempts = 0
      const attempt = Effect.gen(function*() {
        yield* Deadline.check
        attempts++
        yield* Effect.sleep(40)
        return yield* Effect.fail("again")
      })
      const loop = Effect.forever(Effect.catch(attempt, () => Effect.void))
      const fiber = yield* Effect.forkChild(Effect.flip(loop.pipe(Deadline.within(100))))
      yield* TestClock.adjust(100)

      assert.strictEqual((yield* Fiber.join(fiber))._tag, "DeadlineExceededError")
      assert.strictEqual(attempts, 3)
    }))

  it("recognizes only deadline errors", () => {
    assert.isTrue(Deadline.isDeadlineExceededError(new Deadline.DeadlineExceededError({ deadline: 1 })))
    assert.isFalse(Deadline.isDeadlineExceededError(new Error("no")))
    assert.strictEqual(new Deadline.DeadlineExceededError({ deadline: 1 }).message, "Deadline exceeded at 1")
  })
})
