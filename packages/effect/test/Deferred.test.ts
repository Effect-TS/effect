import { describe, it } from "@effect/vitest"
import { Deferred, Fiber, Option } from "effect"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { Assert } from "effect/testing"
import * as TestClock from "effect/testing/TestClock"

describe("Deferred", () => {
  describe("success", () => {
    it.effect("succeed - should propagate the value", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number>()
        Assert.isTrue(yield* Deferred.succeed(deferred, 1))
        Assert.isFalse(yield* Deferred.succeed(deferred, 1))
        Assert.strictEquals(yield* Deferred.await(deferred), 1)
      }))

    it.effect("complete - should memoize the result of the provided effect", () =>
      Effect.gen(function*() {
        let value = 0
        const complete = Effect.sync(() => {
          value += 1
          return value
        })
        const deferred = yield* Deferred.make<number>()
        Assert.isTrue(yield* Deferred.complete(deferred, complete))
        Assert.isFalse(yield* Deferred.complete(deferred, complete))
        Assert.strictEquals(value, 1)
        Assert.strictEquals(yield* Deferred.await(deferred), 1)
        Assert.strictEquals(yield* Deferred.await(deferred), 1)
        Assert.strictEquals(value, 1)
      }))

    it.effect("completeWith - should not memoize the provided effect", () =>
      Effect.gen(function*() {
        let value = 0
        const complete = Effect.sync(() => {
          value += 1
          return value
        })
        const complete2 = Effect.sync(() => {
          value += 10
          return value
        })
        const deferred = yield* Deferred.make<number>()
        Assert.isTrue(yield* Deferred.completeWith(deferred, complete))
        Assert.isFalse(yield* Deferred.completeWith(deferred, complete2))
        Assert.strictEquals(value, 0)
        Assert.strictEquals(yield* Deferred.await(deferred), 1)
        Assert.strictEquals(yield* Deferred.await(deferred), 2)
        Assert.strictEquals(value, 2)
      }))
  })

  describe("failure", () => {
    it.effect("fail - should propagate the failure", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number, string>()
        Assert.isTrue(yield* Deferred.fail(deferred, "boom"))
        Assert.isFalse(yield* Deferred.succeed(deferred, 1))
        const result = yield* Effect.exit(Deferred.await(deferred))
        Assert.equals(result, Exit.fail("boom"))
      }))

    it.effect("complete - should memoize the failure of the provided effect", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number, string>()
        Assert.isTrue(yield* Deferred.complete(deferred, Effect.fail("boom")))
        Assert.isFalse(yield* Deferred.complete(deferred, Effect.fail("boom2")))
        const result1 = yield* Effect.exit(Deferred.await(deferred))
        const result2 = yield* Effect.exit(Deferred.await(deferred))
        Assert.equals(result1, Exit.fail("boom"))
        Assert.equals(result2, Exit.fail("boom"))
      }))

    it.effect("completeWith - should memoize the provided effect", () =>
      Effect.gen(function*() {
        let i = 0
        const failures = ["boom", "boom2"]
        const complete = Effect.failSync(() => failures[i++])
        const complete2 = Effect.failSync(() => "boom3")
        const deferred = yield* Deferred.make<number, string>()
        Assert.isTrue(yield* Deferred.completeWith(deferred, complete))
        Assert.isFalse(yield* Deferred.completeWith(deferred, complete2))
        const result = yield* Effect.exit(Deferred.await(deferred))
        const result2 = yield* Effect.exit(Deferred.await(deferred))
        Assert.equals(result, Exit.fail("boom"))
        Assert.equals(result2, Exit.fail("boom2"))
      }))
  })

  describe("interruption", () => {
    it.effect("interrupt - should propagate the interruption", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number>()
        Assert.isTrue(yield* Deferred.interruptWith(deferred, -1))
        Assert.isFalse(yield* Deferred.interrupt(deferred))
        const result = yield* Effect.exit(Deferred.await(deferred))
        Assert.equals(result, Exit.failCause(Cause.interrupt(-1)))
      }))

    it.effect("await - interrupting a suspended waiter removes it", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number>()
        const interrupted = yield* Deferred.await(deferred).pipe(
          Effect.forkChild({ startImmediately: true })
        )
        const live = yield* Deferred.await(deferred).pipe(
          Effect.forkChild({ startImmediately: true })
        )

        Assert.strictEquals(deferred.resumes?.length, 2)
        yield* Fiber.interrupt(interrupted)
        Assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(interrupted)))
        Assert.strictEquals(deferred.resumes?.length, 1)

        Assert.isTrue(yield* Deferred.succeed(deferred, 42))
        Assert.strictEquals(yield* Fiber.join(live), 42)
      }))

    it.effect("await - interrupting a waiter after completion does not die", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number>()
        const interrupted = yield* Deferred.await(deferred).pipe(
          Effect.forkChild({ startImmediately: true })
        )
        const live = yield* Deferred.await(deferred).pipe(
          Effect.forkChild({ startImmediately: true })
        )
        Assert.strictEquals(deferred.resumes?.length, 2)

        // Waiters resume by running the completion effect, so a suspension
        // inside it leaves the await's cleanup on the waiter's stack after
        // completion has already cleared `resumes`. Interrupting the waiter
        // from the same tick then runs that cleanup post-completion.
        yield* Effect.sync(() => {
          Deferred.doneUnsafe(deferred, Effect.as(Effect.yieldNow, 42))
          Assert.isUndefined(deferred.resumes)
          interrupted.interruptUnsafe()
        })

        const exit = yield* Fiber.await(interrupted)
        Assert.isTrue(Exit.hasInterrupts(exit))
        Assert.isFalse(Exit.hasDies(exit))

        Assert.strictEquals(yield* Fiber.join(live), 42)
      }))

    it.effect("done with an interrupt cause resumes every suspended waiter", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number>()
        const first = yield* Deferred.await(deferred).pipe(
          Effect.forkChild({ startImmediately: true })
        )
        const second = yield* Deferred.await(deferred).pipe(
          Effect.forkChild({ startImmediately: true })
        )
        Assert.strictEquals(deferred.resumes?.length, 2)

        // Resuming the first waiter with an interrupt cause kills it
        // synchronously, so its await cleanup must not shift later waiters
        // out from under the completion loop.
        Assert.isTrue(yield* Deferred.done(deferred, Exit.failCause(Cause.interrupt())))

        const settled = yield* Fiber.awaitAll([first, second]).pipe(
          Effect.timeoutOption(1000),
          Effect.forkChild({ startImmediately: true })
        )
        yield* TestClock.adjust(1000)
        const exits = yield* Fiber.join(settled)
        Assert.isSome(exits, "every waiter should settle")
        for (const exit of Option.getOrThrow(exits)) {
          Assert.isTrue(Exit.hasInterrupts(exit))
        }
      }))
  })

  describe("polling", () => {
    it.effect("poll - should return Option.none when the deferred is incomplete", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number>()
        const result = yield* Deferred.poll(deferred)
        Assert.equals(result, Option.none())
      }))

    it.effect("poll - should return Option.some when the deferred was completed", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number>()
        yield* Deferred.succeed(deferred, 1)
        const polled = yield* Deferred.poll(deferred)
        if (Option.isNone(polled)) {
          Assert.fail("expected Option.some")
          return
        }
        const result = yield* polled.value
        Assert.equals(result, 1)
      }))

    it.effect("poll - should return Option.some when the deferred was failed", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number, string>()
        yield* Deferred.fail(deferred, "boom")
        const polled = yield* Deferred.poll(deferred)
        if (Option.isNone(polled)) {
          Assert.fail("expected Option.some")
          return
        }
        const result = yield* Effect.exit(polled.value)
        Assert.equals(result, Exit.fail("boom"))
      }))

    it.effect("poll - should return Option.some when the deferred was interrupted", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number, string>()
        yield* Deferred.interruptWith(deferred, -1)
        const polled = yield* Deferred.poll(deferred)
        if (Option.isNone(polled)) {
          Assert.fail("expected Option.some")
          return
        }
        const result = yield* Effect.exit(polled.value)
        Assert.equals(result, Exit.failCause(Cause.interrupt(-1)))
      }))
  })

  describe("done", () => {
    it.effect("isDone - should return true when suceeded", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number>()
        yield* Deferred.succeed(deferred, 1)
        Assert.isTrue(yield* Deferred.isDone(deferred))
      }))

    it.effect("isDone - should return true when failed", () =>
      Effect.gen(function*() {
        const deferred = yield* Deferred.make<number, string>()
        yield* Deferred.fail(deferred, "boom")
        Assert.isTrue(yield* Deferred.isDone(deferred))
      }))
  })
})
