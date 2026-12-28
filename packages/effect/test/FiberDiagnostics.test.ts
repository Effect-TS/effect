import { assert, describe, it } from "@effect/vitest"
import { Cause, Deferred, Effect, Equal, Fiber, FiberDiagnostics, Result } from "effect"
import { setImmediate } from "effect/Scheduler"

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
      assert.deepStrictEqual(result.snapshot, [
        { _tag: "Running", fiber: result.self, parent: undefined },
        { _tag: "Blocked", fiber: result.blocked, parent: result.self, blockedOn: deferred },
        { _tag: "Pending", fiber: result.pending, parent: result.self }
      ])
      const { changes, ...counts } = result.stats
      assert.deepStrictEqual(counts, { started: 3, running: 1, blocked: 1, pending: 1 })

      yield* FiberDiagnostics.settle(diagnostics)
      const { changes: changesAfter, ...countsAfter } = yield* FiberDiagnostics.stats(diagnostics)
      assert.deepStrictEqual(countsAfter, { started: 3, running: 0, blocked: 0, pending: 0 })
      assert.isAbove(changesAfter, changes)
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

  it.effect("can track live fibers without retaining their defects", () =>
    Effect.gen(function*() {
      const diagnostics = yield* FiberDiagnostics.make({ trackDefects: false })
      yield* Effect.exit(Effect.withSupervisor(Effect.die("lost"), diagnostics))
      assert.isAbove((yield* FiberDiagnostics.stats(diagnostics)).started, 0)
      assert.deepStrictEqual(yield* FiberDiagnostics.unjoinedDefects(diagnostics), [])
    }))

  it.effect("settle waits for a fiber that is still finishing", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      const fiber = yield* Effect.withSupervisor(
        Effect.forkDetach(Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)))),
        diagnostics
      )
      yield* FiberDiagnostics.settle(diagnostics)
      assert.strictEqual(fiber.pollUnsafe()?._tag, "Success")
      assert.deepStrictEqual(yield* FiberDiagnostics.snapshot(diagnostics), [])
    }))

  it.effect("settle returns false until pending fibers finish", () =>
    Effect.gen(function*() {
      const diagnostics = FiberDiagnostics.makeUnsafe()
      const { promise, resolve } = Promise.withResolvers<void>()
      const never = yield* Effect.withSupervisor(Effect.forkDetach(Effect.never), diagnostics)
      const io = yield* Effect.withSupervisor(Effect.forkDetach(Effect.promise(() => promise)), diagnostics)
      assert.isFalse(yield* FiberDiagnostics.settle(diagnostics))

      setTimeout(resolve, 50)
      yield* FiberDiagnostics.settle(diagnostics).pipe(Effect.repeat({ until: (settled) => settled }))
      assert.strictEqual(io.pollUnsafe()?._tag, "Success")
      assert.deepStrictEqual(
        (yield* FiberDiagnostics.snapshot(diagnostics)).map((entry) => entry.fiber),
        [never]
      )
      yield* Fiber.interrupt(never)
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

  it("compares trackers by identity", () => {
    const diagnostics = FiberDiagnostics.makeUnsafe()
    assert.isTrue(Equal.equals(diagnostics, diagnostics))
    assert.isFalse(Equal.equals(diagnostics, FiberDiagnostics.makeUnsafe()))
  })

  it.effect("distinct fibers tracked by the same supervisor compare unequal", () =>
    Effect.gen(function*() {
      const a = yield* Effect.forkChild(Effect.never)
      const b = yield* Effect.forkChild(Effect.never)
      assert.isFalse(Equal.equals(a, b))
    }).pipe(Effect.withSupervisor(FiberDiagnostics.makeUnsafe())))
})
