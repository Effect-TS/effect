import { assert, describe, it } from "@effect/vitest"
import { Cause, Deferred, Effect, Fiber, FiberDiagnostics, Result } from "effect"

describe("FiberDiagnostics", () => {
  it.effect("snapshot lists live fibers in start order with parent and state", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      const deferred = Deferred.makeUnsafe<void>()
      const result = yield* Effect.withSupervisor(
        Effect.gen(function*() {
          const self = Fiber.getCurrent()!
          const blocked = yield* Effect.forkChild(Deferred.await(deferred), { startImmediately: true })
          const pending = yield* Effect.forkChild(
            Effect.promise(() => new Promise<void>(() => {})),
            { startImmediately: true }
          )
          const snapshot = yield* FiberDiagnostics.snapshot(diagnostics)
          return { self, blocked, pending, snapshot }
        }),
        diagnostics
      )
      assert.deepStrictEqual(result.snapshot, [
        { _tag: "Running", fiber: result.self, parent: undefined },
        { _tag: "Blocked", fiber: result.blocked, parent: result.self, blockedOn: deferred },
        { _tag: "Pending", fiber: result.pending, parent: result.self }
      ])
    }))

  it.effect("stats counts fibers by state and advances changes", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      const deferred = Deferred.makeUnsafe<void>()
      const { before, pending } = yield* Effect.withSupervisor(
        Effect.gen(function*() {
          yield* Effect.forkDetach(Deferred.await(deferred), { startImmediately: true })
          const pending = yield* Effect.forkDetach(
            Effect.promise(() => new Promise<void>(() => {})),
            { startImmediately: true }
          )
          const before = yield* FiberDiagnostics.stats(diagnostics)
          return { before, pending }
        }),
        diagnostics
      )
      assert.strictEqual(before.started, 3)
      assert.strictEqual(before.running, 1)
      assert.strictEqual(before.blocked, 1)
      assert.strictEqual(before.pending, 1)
      assert.isAbove(before.changes, 0)

      yield* Deferred.succeed(deferred, void 0)
      yield* FiberDiagnostics.settle(diagnostics)
      const after = yield* FiberDiagnostics.stats(diagnostics)
      assert.strictEqual(after.running, 0)
      assert.strictEqual(after.blocked, 0)
      assert.strictEqual(after.pending, 1)
      assert.isAbove(after.changes, before.changes)
      yield* Fiber.interrupt(pending)
    }))

  it.effect("unjoinedDefects reports unawaited defects, skips awaited ones, and filters with except", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      const gate = Deferred.makeUnsafe<void>()
      let lost: Fiber.Fiber<never> | undefined
      let abandoned: Fiber.Fiber<never> | undefined
      const exit = yield* Effect.withSupervisor(
        Effect.gen(function*() {
          const joined = yield* Effect.forkChild(Effect.die("joined"))
          yield* Effect.exit(Fiber.join(joined))
          lost = yield* Effect.forkDetach(Effect.die("lost"), { startImmediately: true })
          abandoned = yield* Effect.forkDetach(
            Deferred.await(gate).pipe(Effect.andThen(Effect.die("abandoned"))),
            { startImmediately: true }
          )
          const joiner = yield* Effect.forkChild(Fiber.join(abandoned), { startImmediately: true })
          yield* Fiber.interrupt(joiner)
          return yield* Effect.die("main")
        }),
        diagnostics
      ).pipe(Effect.exit)
      assert(exit._tag === "Failure")
      yield* Deferred.succeed(gate, void 0)
      yield* FiberDiagnostics.settle(diagnostics)
      const defects = yield* FiberDiagnostics.unjoinedDefects(diagnostics)
      assert.strictEqual(defects.length, 3)
      assert.strictEqual(defects[0].fiberId, lost?.id)
      assert.strictEqual(defects[2].fiberId, abandoned?.id)
      assert.deepStrictEqual(
        defects.map((entry) => Cause.findDefect(entry.cause)),
        [Result.succeed("lost"), Result.succeed("main"), Result.succeed("abandoned")]
      )
      assert.deepStrictEqual(
        yield* diagnostics.pipe(FiberDiagnostics.unjoinedDefects({ except: exit.cause })),
        [defects[0], defects[2]]
      )
    }))

  it.effect("settle waits for a fiber that is still finishing", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      yield* Effect.withSupervisor(
        Effect.forkDetach(
          Effect.promise(() =>
            new Promise<void>((resolve) => {
              if (typeof setImmediate === "function") setImmediate(resolve)
              else setTimeout(resolve, 0)
            })
          )
        ),
        diagnostics
      )
      yield* FiberDiagnostics.settle(diagnostics)
      assert.deepStrictEqual(yield* FiberDiagnostics.snapshot(diagnostics), [])
    }))

  it.live("watch calls onStall once per quiet period and again after progress", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      const snapshots: Array<ReadonlyArray<FiberDiagnostics.FiberState>> = []
      yield* FiberDiagnostics.watch(diagnostics, {
        quietFor: "40 millis",
        onStall: (snapshot) => snapshots.push(snapshot)
      })
      const first = yield* Effect.withSupervisor(Effect.forkDetach(Effect.never), diagnostics)
      yield* Effect.sleep("150 millis")
      assert.strictEqual(snapshots.length, 1)
      assert.deepStrictEqual(snapshots[0].map((entry) => entry.fiber), [first])
      const second = yield* Effect.withSupervisor(Effect.forkDetach(Effect.never), diagnostics)
      yield* Effect.sleep("150 millis")
      assert.strictEqual(snapshots.length, 2)
      assert.deepStrictEqual(snapshots[1].map((entry) => entry.fiber), [first, second])
      yield* Fiber.interruptAll([first, second])
    }).pipe(Effect.scoped))
})
