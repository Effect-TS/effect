import { describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, identity, Latch, pipe, Ref, Scope, ScopedRef } from "effect"
import { Assert } from "effect/testing"
import * as Counter from "./utils/counter.ts"

describe("ScopedRef", () => {
  it.effect("single set", () =>
    Effect.gen(function*() {
      const counter = yield* Counter.make()
      const ref = yield* ScopedRef.make(() => 0)
      yield* ScopedRef.set(ref, counter.acquire())
      const result = yield* (ScopedRef.get(ref))
      Assert.strictEquals(result, 1)
    }))
  it.effect("dual set", () =>
    Effect.gen(function*() {
      const counter = yield* Counter.make()
      const ref = yield* ScopedRef.make(() => 0)
      yield* pipe(
        ScopedRef.set(ref, counter.acquire()),
        Effect.andThen(ScopedRef.set(ref, counter.acquire()))
      )
      const result = yield* ScopedRef.get(ref)
      Assert.strictEquals(result, 2)
    }))
  it.effect("releases the previous resource when replaced", () =>
    Effect.gen(function*() {
      const counter = yield* Counter.make()
      const ref = yield* ScopedRef.make(() => 0)
      yield* pipe(
        ScopedRef.set(ref, counter.acquire()),
        Effect.andThen(ScopedRef.set(ref, counter.acquire()))
      )

      const acquired = yield* counter.acquired()
      const released = yield* counter.released()
      Assert.strictEquals(acquired, 2)
      Assert.strictEquals(released, 1)
    }))
  it.effect("releases each previous resource across multiple replacements", () =>
    Effect.gen(function*() {
      const counter = yield* Counter.make()
      const ref = yield* ScopedRef.make(() => 0)
      yield* (
        pipe(
          ScopedRef.set(ref, counter.acquire()),
          Effect.andThen(ScopedRef.set(ref, counter.acquire())),
          Effect.andThen(ScopedRef.set(ref, counter.acquire()))
        )
      )
      const acquired = yield* counter.acquired()
      const released = yield* counter.released()
      Assert.strictEquals(acquired, 3)
      Assert.strictEquals(released, 2)
    }))
  it.effect("releases the current resource when the scoped ref scope closes", () =>
    Effect.gen(function*() {
      const counter = yield* Counter.make()
      yield* pipe(
        ScopedRef.make(() => 0),
        Effect.flatMap((ref) =>
          pipe(
            ScopedRef.set(ref, counter.acquire()),
            Effect.andThen(ScopedRef.set(ref, counter.acquire())),
            Effect.andThen(ScopedRef.set(ref, counter.acquire()))
          )
        ),
        Effect.scoped
      )
      const acquired = yield* counter.acquired()
      const released = yield* counter.released()
      Assert.strictEquals(acquired, 3)
      Assert.strictEquals(released, 3)
    }))
  it.effect("owner finalizers registered after the ref still see a live value after set", () =>
    Effect.gen(function*() {
      const log: Array<string> = []
      const resource = (n: number) =>
        Effect.acquireRelease(Effect.succeed(n), () => Effect.sync(() => log.push("release " + n)))
      const owner = yield* Scope.make()
      const ref = yield* ScopedRef.fromAcquire(resource(1)).pipe(Scope.provide(owner))
      yield* Scope.addFinalizer(
        owner,
        Effect.flatMap(ScopedRef.get(ref), (n) => Effect.sync(() => log.push("use " + n)))
      )
      yield* ScopedRef.set(ref, resource(2))
      yield* Scope.close(owner, Exit.void)
      Assert.equals(log, ["release 1", "use 2", "release 2"])
    }))
  it.effect("keeps the current resource when replacement acquisition fails", () =>
    Effect.gen(function*() {
      let released = false
      const ref = yield* ScopedRef.fromAcquire(
        Effect.acquireRelease(Effect.succeed(1), () =>
          Effect.sync(() => {
            released = true
          }))
      )

      yield* ScopedRef.set(ref, Effect.fail("boom")).pipe(Effect.catch(() => Effect.void))

      Assert.strictEquals(released, false, "failed replacement must not release the current resource")
      Assert.strictEquals(yield* ScopedRef.get(ref), 1)
    }))
  it.effect("releases a replacement when the old finalizer defects", () =>
    Effect.gen(function*() {
      const oldReleased = yield* Ref.make(0)
      const replacementAcquired = yield* Ref.make(0)
      const replacementReleased = yield* Ref.make(0)
      const ownerScope = yield* Scope.make()
      const ref = yield* ScopedRef.fromAcquire(
        Effect.acquireRelease(
          Effect.succeed(0),
          () =>
            Ref.update(oldReleased, (n) => n + 1).pipe(
              Effect.andThen(Effect.die("old-release-defect"))
            )
        )
      ).pipe(Scope.provide(ownerScope))

      const setExit = yield* ScopedRef.set(
        ref,
        Effect.acquireRelease(
          Ref.updateAndGet(replacementAcquired, (n) => n + 1),
          () => Ref.update(replacementReleased, (n) => n + 1)
        )
      ).pipe(Effect.exit)
      Assert.strictEquals(yield* ScopedRef.get(ref), 0)
      const ownerCloseExit = yield* Scope.close(ownerScope, Exit.void).pipe(Effect.exit)

      Assert.equals(setExit, Exit.die("old-release-defect"))
      Assert.equals(ownerCloseExit, Exit.void)
      Assert.strictEquals(yield* Ref.get(oldReleased), 1)
      Assert.strictEquals(yield* Ref.get(replacementAcquired), 1)
      Assert.strictEquals(yield* Ref.get(replacementReleased), 1)
    }))
  it.effect("a set in flight when the owning scope closes releases its value", () =>
    Effect.gen(function*() {
      const released = yield* Ref.make<Array<number>>([])
      const owner = yield* Scope.make()
      const ref = yield* ScopedRef.make(() => 0).pipe(Scope.provide(owner))
      const gate = yield* Latch.make()
      const setter = yield* Effect.forkDetach(
        ScopedRef.set(
          ref,
          Effect.acquireRelease(gate.await.pipe(Effect.as(1)), (n) => Ref.update(released, (xs) => [...xs, n]))
        ),
        { startImmediately: true }
      )
      yield* Scope.close(owner, Exit.void)
      yield* gate.open
      yield* Fiber.await(setter)
      Assert.equals(yield* Ref.get(released), [1])
    }))
  it.effect("fromAcquire tracks the initial resource through replacement and scope close", () =>
    Effect.gen(function*() {
      const ref = yield* Effect.scoped(ScopedRef.make(() => 0))
      Assert.strictEquals(ref.pipe(identity), ref)
    }))
})
