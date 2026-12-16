import { describe, it } from "@effect/vitest"
import { Cause, Deferred, Effect, Equal, Fiber, FiberDiagnostics, Hash, Result } from "effect"
import { setImmediate } from "effect/Scheduler"
import { Assert } from "effect/testing"
import { isDeepStrictEqual } from "node:util"

describe("FiberDiagnostics", () => {
  it.effect("snapshot and stats report live fibers by state", () =>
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
          const stats = yield* FiberDiagnostics.stats(diagnostics)
          return { self, blocked, pending, snapshot, stats }
        }),
        diagnostics
      )
      Assert.equals(result.snapshot, [
        { _tag: "Running", fiber: result.self, parent: undefined },
        { _tag: "Blocked", fiber: result.blocked, parent: result.self, blockedOn: deferred },
        { _tag: "Pending", fiber: result.pending, parent: result.self }
      ], { equivalence: isDeepStrictEqual })
      const { changes, ...counts } = result.stats
      Assert.equals(counts, { started: 3, running: 1, blocked: 1, pending: 1 })

      yield* FiberDiagnostics.settle(diagnostics)
      const { changes: changesAfter, ...countsAfter } = yield* FiberDiagnostics.stats(diagnostics)
      Assert.equals(countsAfter, { started: 3, running: 0, blocked: 0, pending: 0 })
      Assert.greaterThan(changesAfter, changes)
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
      Assert.ok(exit._tag === "Failure")
      yield* Deferred.succeed(gate, void 0)
      yield* FiberDiagnostics.settle(diagnostics)
      const defects = yield* FiberDiagnostics.unjoinedDefects(diagnostics)
      Assert.strictEquals(defects.length, 3)
      Assert.strictEquals(defects[0].fiberId, lost?.id)
      Assert.strictEquals(defects[2].fiberId, abandoned?.id)
      Assert.equals(
        defects.map((entry) => Cause.findDefect(entry.cause)),
        [Result.succeed("lost"), Result.succeed("main"), Result.succeed("abandoned")]
      )
      Assert.equals(
        yield* diagnostics.pipe(FiberDiagnostics.unjoinedDefects({ except: exit.cause })),
        [defects[0], defects[2]]
      )
    }))

  it.effect("settle waits for a fiber that is still finishing", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      const fiber = yield* Effect.withSupervisor(
        Effect.forkDetach(Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)))),
        diagnostics
      )
      yield* FiberDiagnostics.settle(diagnostics)
      Assert.strictEquals(fiber.pollUnsafe()?._tag, "Success")
      Assert.equals(yield* FiberDiagnostics.snapshot(diagnostics), [])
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
      Assert.strictEquals(snapshots.length, 1)
      Assert.equals(snapshots[0].map((entry) => entry.fiber), [first])
      const second = yield* Effect.withSupervisor(Effect.forkDetach(Effect.never), diagnostics)
      yield* Effect.sleep("150 millis")
      Assert.strictEquals(snapshots.length, 2)
      Assert.equals(snapshots[1].map((entry) => entry.fiber), [first, second])
      yield* Fiber.interruptAll([first, second])
    }).pipe(Effect.scoped))

  it.effect("compares by identity, so comparing the fibers it sees does not walk what it tracks", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      const [a, b] = yield* Effect.withSupervisor(
        Effect.all([Effect.forkDetach(Effect.never), Effect.forkDetach(Effect.never)]),
        diagnostics
      )
      Assert.isTrue(Equal.equals(diagnostics, diagnostics))
      Assert.isFalse(Equal.equals(diagnostics, FiberDiagnostics.makeUnsafe()))
      Assert.strictEquals(Hash.hash(diagnostics), Hash.hash(diagnostics))
      // each fiber's context holds the tracker, which holds both fibers
      Assert.isFalse(Equal.equals(a, b))
      yield* Fiber.interruptAll([a, b])
    }))
})
