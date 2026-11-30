import { assert, describe, it } from "@effect/vitest"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FiberRef from "effect/FiberRef"
import * as HashSet from "effect/HashSet"
import * as Redacted from "effect/Redacted"
import * as Scope from "effect/Scope"

const interruptBefore = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const ready = yield* Deferred.make<void>()
    const resume = yield* Deferred.make<void>()
    const fiber = yield* Effect.gen(function*() {
      yield* Deferred.succeed(ready, undefined)
      yield* Deferred.await(resume)
      yield* effect
    }).pipe(Effect.uninterruptible, Effect.fork)
    yield* Deferred.await(ready)
    yield* Fiber.interruptAsFork(fiber, yield* Effect.fiberId)
    yield* Deferred.succeed(resume, undefined)
    return yield* Fiber.await(fiber)
  })

describe("Effect.addFinalizer", () => {
  it.effect("does not import a masked acquirer's interruption into scope closure", () =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      let finalized = 0
      const acquired = yield* interruptBefore(
        Effect.addFinalizer(() => Effect.sync(() => finalized++)).pipe(Scope.extend(scope))
      )
      assert.isTrue(Exit.isInterrupted(acquired))
      assert.strictEqual(finalized, 0)
      assert.isTrue(Cause.isEmpty(yield* FiberRef.get(FiberRef.interruptedCause)))
      const closed = yield* Effect.exit(Scope.close(scope, Exit.void))
      assert.isTrue(Cause.isEmpty(yield* FiberRef.get(FiberRef.interruptedCause)))
      assert.deepStrictEqual(closed, Exit.void)
      assert.strictEqual(finalized, 1)
    }))

  it.effect("preserves genuine interruption of the closing fiber", () =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      let finalized = 0
      yield* Effect.addFinalizer(() => Effect.sync(() => finalized++)).pipe(Scope.extend(scope))
      const interruptor = yield* Effect.fiberId
      const closed = yield* interruptBefore(Scope.close(scope, Exit.void))
      assert.strictEqual(finalized, 1)
      assert.isTrue(Exit.isFailure(closed))
      if (Exit.isFailure(closed)) {
        assert.isTrue(Cause.isInterruptedOnly(closed.cause))
        const interruptors = Cause.interruptors(closed.cause)
        assert.strictEqual(HashSet.size(interruptors), 1)
        assert.isTrue(HashSet.has(interruptors, interruptor))
      }
    }))

  it.effect("replays the acquirer's other FiberRefs and restores the closer's values", () =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      const ref = FiberRef.unsafeMake("initial")
      let observed: string | undefined
      yield* Effect.gen(function*() {
        yield* FiberRef.set(ref, "acquirer")
        yield* Effect.addFinalizer(() =>
          Effect.gen(function*() {
            observed = yield* FiberRef.get(ref)
            yield* FiberRef.set(ref, "finalizer")
          })
        )
      }).pipe(Scope.extend(scope), Effect.fork, Effect.flatMap(Fiber.join))
      yield* FiberRef.set(ref, "closer")
      yield* Scope.close(scope, Exit.void)
      assert.strictEqual(observed, "acquirer")
      assert.strictEqual(yield* FiberRef.get(ref), "closer")
    }))

  it.effect("acquireRelease does not import interruption from masked acquisition", () =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      let released: string | undefined
      const ready = yield* Deferred.make<void>()
      const resume = yield* Deferred.make<void>()
      const acquirer = yield* Effect.acquireRelease(
        Effect.gen(function*() {
          yield* Deferred.succeed(ready, undefined)
          yield* Deferred.await(resume)
          return "resource"
        }),
        (resource) =>
          Effect.sync(() => {
            released = resource
          })
      ).pipe(Scope.extend(scope), Effect.fork)
      yield* Deferred.await(ready)
      yield* Fiber.interruptFork(acquirer)
      yield* Deferred.succeed(resume, undefined)
      assert.isTrue(Exit.isInterrupted(yield* Fiber.await(acquirer)))
      assert.isUndefined(released)
      assert.isTrue(Cause.isEmpty(yield* FiberRef.get(FiberRef.interruptedCause)))
      const closed = yield* Effect.exit(Scope.close(scope, Exit.void))
      assert.isTrue(Cause.isEmpty(yield* FiberRef.get(FiberRef.interruptedCause)))
      assert.deepStrictEqual(closed, Exit.void)
      assert.strictEqual(released, "resource")
    }))

  it.effect("preserves an interrupt arriving during a finalizer after another finalizer ran", () =>
    Effect.gen(function*() {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      let continuedAfterScope = false
      const fiber = yield* Effect.gen(function*() {
        yield* Effect.scoped(
          Effect.gen(function*() {
            // Registered first, so it runs last.
            yield* Effect.addFinalizer(() =>
              Effect.gen(function*() {
                yield* Deferred.succeed(entered, undefined)
                yield* Deferred.await(release)
              })
            )
            // Registered second, so it runs first and finishes immediately.
            yield* Effect.addFinalizer(() => Effect.void)
          })
        )
        continuedAfterScope = true
      }).pipe(Effect.fork)
      yield* Deferred.await(entered)
      const interruptor = yield* Effect.fiberId
      yield* Fiber.interruptAsFork(fiber, interruptor)
      yield* Deferred.succeed(release, undefined)
      const exit = yield* Fiber.await(fiber)
      assert.isFalse(continuedAfterScope)
      assert.isTrue(Exit.isFailure(exit))
      if (Exit.isFailure(exit)) {
        assert.isTrue(Cause.isInterruptedOnly(exit.cause))
        const interruptors = Cause.interruptors(exit.cause)
        assert.strictEqual(HashSet.size(interruptors), 1)
        assert.isTrue(HashSet.has(interruptors, interruptor))
      }
    }))

  it.effect("preserves an interrupt arriving during addFinalizer after an acquireRelease finalizer ran", () =>
    Effect.gen(function*() {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      let continuedAfterScope = false
      const fiber = yield* Effect.gen(function*() {
        yield* Effect.scoped(
          Effect.gen(function*() {
            yield* Effect.addFinalizer(() =>
              Effect.gen(function*() {
                yield* Deferred.succeed(entered, undefined)
                yield* Deferred.await(release)
              })
            )
            yield* Effect.acquireRelease(Effect.void, () => Effect.void)
          })
        )
        continuedAfterScope = true
      }).pipe(Effect.fork)
      yield* Deferred.await(entered)
      const interruptor = yield* Effect.fiberId
      yield* Fiber.interruptAsFork(fiber, interruptor)
      yield* Deferred.succeed(release, undefined)
      const exit = yield* Fiber.await(fiber)
      assert.isFalse(continuedAfterScope)
      assert.isTrue(Exit.isFailure(exit))
      if (Exit.isFailure(exit)) {
        assert.isTrue(Cause.isInterruptedOnly(exit.cause))
        assert.isTrue(HashSet.has(Cause.interruptors(exit.cause), interruptor))
      }
    }))

  it.effect("preserves an interrupt arriving during a single finalizer registered by a masked interrupted acquirer", () =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const acquirerInterruptor = yield* Effect.fiberId
      const acquired = yield* interruptBefore(
        Effect.addFinalizer(() =>
          Effect.gen(function*() {
            yield* Deferred.succeed(entered, undefined)
            yield* Deferred.await(release)
            yield* Effect.yieldNow()
          })
        ).pipe(Scope.extend(scope))
      )
      assert.isTrue(Exit.isInterrupted(acquired))
      let continuedAfterClose = false
      const closer = yield* Effect.gen(function*() {
        yield* Scope.close(scope, Exit.void).pipe(Effect.uninterruptible)
        continuedAfterClose = true
      }).pipe(Effect.fork)
      yield* Deferred.await(entered)
      const closerInterruptor = yield* Effect.fiberId.pipe(Effect.fork, Effect.flatMap(Fiber.join))
      yield* Fiber.interruptAsFork(closer, closerInterruptor)
      yield* Deferred.succeed(release, undefined)
      const exit = yield* Fiber.await(closer)
      assert.isFalse(continuedAfterClose)
      assert.isTrue(Exit.isFailure(exit))
      if (Exit.isFailure(exit)) {
        assert.isTrue(Cause.isInterruptedOnly(exit.cause))
        const interruptors = Cause.interruptors(exit.cause)
        assert.isTrue(HashSet.has(interruptors, closerInterruptor))
        assert.isFalse(HashSet.has(interruptors, acquirerInterruptor))
      }
    }))

  it.effect("preserves an additional interrupt arriving while an already-interrupted closer runs a finalizer", () =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      const ready = yield* Deferred.make<void>()
      const resume = yield* Deferred.make<void>()
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      yield* Effect.addFinalizer(() =>
        Effect.gen(function*() {
          yield* Deferred.succeed(entered, undefined)
          yield* Deferred.await(release)
        })
      ).pipe(Scope.extend(scope))
      const closer = yield* Effect.gen(function*() {
        yield* Deferred.succeed(ready, undefined)
        yield* Deferred.await(resume)
        yield* Scope.close(scope, Exit.void)
      }).pipe(Effect.uninterruptible, Effect.fork)
      yield* Deferred.await(ready)
      const firstInterruptor = yield* Effect.fiberId
      yield* Fiber.interruptAsFork(closer, firstInterruptor)
      yield* Deferred.succeed(resume, undefined)
      yield* Deferred.await(entered)
      const secondInterruptor = yield* Effect.fiberId.pipe(Effect.fork, Effect.flatMap(Fiber.join))
      yield* Fiber.interruptAsFork(closer, secondInterruptor)
      yield* Deferred.succeed(release, undefined)
      const exit = yield* Fiber.await(closer)
      assert.isTrue(Exit.isFailure(exit))
      if (Exit.isFailure(exit)) {
        assert.isTrue(Cause.isInterruptedOnly(exit.cause))
        const interruptors = Cause.interruptors(exit.cause)
        assert.isTrue(HashSet.has(interruptors, firstInterruptor))
        assert.isTrue(HashSet.has(interruptors, secondInterruptor))
      }
    }))

  it.effect("preserves the acquired service object identity when closer has an equal service", () =>
    Effect.gen(function*() {
      class SecretTag extends Context.Tag("SecretTag")<SecretTag, Redacted.Redacted<string>>() {}
      const scope = yield* Scope.make()
      const acquiredSecret = Redacted.make("sample")
      const closerSecret = Redacted.make("sample")
      yield* Effect.addFinalizer(() =>
        Effect.flatMap(SecretTag, (secret) => Effect.sync(() => Redacted.unsafeWipe(secret)))
      ).pipe(
        Effect.provideService(SecretTag, acquiredSecret),
        Scope.extend(scope)
      )
      yield* Scope.close(scope, Exit.void).pipe(
        Effect.provideService(SecretTag, closerSecret)
      )
      assert.strictEqual(Redacted.value(closerSecret), "sample")
      assert.throws(() => Redacted.value(acquiredSecret))
    }))

  it.effect("preserves acquirer FiberRef ancestor stacks when joining an unmodified child inside a finalizer", () =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      const ref = FiberRef.unsafeMake(0)
      let observed: number | undefined
      yield* Effect.gen(function*() {
        yield* FiberRef.set(ref, 7)
        const child = yield* Effect.fork(Effect.void)
        yield* Fiber.await(child)
        yield* Effect.addFinalizer(() =>
          Effect.gen(function*() {
            yield* FiberRef.set(ref, 20)
            yield* Fiber.join(child)
            observed = yield* FiberRef.get(ref)
          })
        )
      }).pipe(Scope.extend(scope), Effect.fork, Effect.flatMap(Fiber.await), Effect.flatten)
      yield* Effect.gen(function*() {
        yield* FiberRef.set(ref, 7)
        yield* Scope.close(scope, Exit.void)
      }).pipe(Effect.fork, Effect.flatMap(Fiber.await), Effect.flatten)
      assert.strictEqual(observed, 20)
    }))
})
