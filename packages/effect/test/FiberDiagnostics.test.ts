import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, FiberDiagnostics } from "effect"

// Forks `wait` under a fresh FiberDiagnostics and returns the snapshot made while it waits
const snapshotWhile = Effect.fnUntraced(function*(wait: Effect.Effect<unknown, unknown>) {
  const diagnostics = FiberDiagnostics.makeUnsafe()
  const fiber = yield* Effect.withSupervisor(Effect.forkDetach(wait, { startImmediately: true }), diagnostics)
  yield* Effect.yieldNow
  const snapshot = yield* FiberDiagnostics.snapshot(diagnostics)
  yield* Fiber.interrupt(fiber)
  return { fiber, snapshot }
})

describe("FiberDiagnostics", () => {
  describe("snapshot", () => {
    it.effect("the state of a fiber per wait", () =>
      Effect.gen(function*() {
        const deferred = Deferred.makeUnsafe<void>()
        const stateOf = Effect.fnUntraced(function*(wait: Effect.Effect<unknown>) {
          const { fiber, snapshot } = yield* snapshotWhile(wait)
          const { parent: _, ...entry } = snapshot.find((entry) => entry.fiber === fiber)!
          return entry
        })
        const cases: ReadonlyArray<
          readonly [Effect.Effect<unknown>, (fiber: Fiber.Fiber<unknown, unknown>) => object]
        > = [
          [Deferred.await(deferred), (fiber) => ({ _tag: "Blocked", fiber, blocker: deferred })],
          [Effect.never, (fiber) => ({ _tag: "Blocked", fiber, blocker: Effect.never })],
          [Effect.promise(() => new Promise<void>(() => {})), (fiber) => ({ _tag: "Pending", fiber })]
        ]
        for (const [wait, expected] of cases) {
          const entry = yield* stateOf(wait)
          assert.deepStrictEqual(entry, expected(entry.fiber))
        }
      }))

    it.effect("lists live fibers in start order, with parents among the fibers it sees", () =>
      Effect.gen(function*() {
        const { fiber, snapshot } = yield* snapshotWhile(Effect.gen(function*() {
          const child = yield* Effect.forkChild(Effect.never, { startImmediately: true })
          return yield* Fiber.join(child)
        }))
        const [parent, child] = snapshot
        assert.strictEqual(snapshot.length, 2)
        assert.strictEqual(parent.fiber, fiber)
        assert.strictEqual(child.parent, fiber)
        assert(parent._tag === "Blocked")
        assert.strictEqual(parent.blocker, child.fiber)
      }))
  })

  describe("stats", () => {
    it.effect("counts running, blocked and pending fibers, and every change", () =>
      Effect.gen(function*() {
        const diagnostics = FiberDiagnostics.makeUnsafe()
        const deferred = Deferred.makeUnsafe<void>()
        const fibers = yield* Effect.withSupervisor(
          Effect.all([
            Effect.forkDetach(Deferred.await(deferred), { startImmediately: true }),
            Effect.forkDetach(Effect.promise(() => new Promise<void>(() => {})), { startImmediately: true })
          ]),
          diagnostics
        )
        assert.deepStrictEqual(yield* FiberDiagnostics.stats(diagnostics), {
          started: 3,
          // 3 starts, 2 blocks, the region's end
          changes: 6,
          running: 0,
          blocked: 1,
          pending: 1
        })
        yield* Deferred.succeed(deferred, void 0)
        yield* FiberDiagnostics.settle(diagnostics)
        const after = yield* FiberDiagnostics.stats(diagnostics)
        assert.deepStrictEqual([after.running, after.blocked, after.pending], [0, 0, 1])
        assert.deepStrictEqual((yield* FiberDiagnostics.snapshot(diagnostics)).map((entry) => entry.fiber), [
          fibers[1]
        ])
        yield* Fiber.interrupt(fibers[1])
      }))
  })

  describe("unjoinedDefects", () => {
    it.effect("reports defects of fibers nobody waited on, except those of a given cause", () =>
      Effect.gen(function*() {
        const diagnostics = FiberDiagnostics.makeUnsafe()
        let lost: Fiber.Fiber<never> | undefined
        const exit = yield* Effect.withSupervisor(
          Effect.gen(function*() {
            // joined: not reported
            const joined = yield* Effect.forkChild(Effect.die("joined"))
            yield* Effect.exit(Fiber.join(joined))
            lost = yield* Effect.forkDetach(Effect.die("lost"))
            yield* Effect.yieldNow
            return yield* Effect.die("main")
          }),
          diagnostics
        ).pipe(Effect.exit)
        assert(exit._tag === "Failure")
        const defects = yield* FiberDiagnostics.unjoinedDefects(diagnostics)
        assert.deepStrictEqual(defects.map((entry) => entry.defect), ["lost", "main"])
        assert.strictEqual(defects[0].fiberId, lost?.id)
        assert.deepStrictEqual(yield* diagnostics.pipe(FiberDiagnostics.unjoinedDefects({ except: exit.cause })), [
          defects[0]
        ])
      }))
  })

  describe("settle", () => {
    it.effect("waits for a fiber that is finishing outside the program", () =>
      Effect.gen(function*() {
        const diagnostics = FiberDiagnostics.makeUnsafe()
        yield* Effect.withSupervisor(
          Effect.forkDetach(Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))),
          diagnostics
        )
        yield* FiberDiagnostics.settle(diagnostics)
        assert.deepStrictEqual(yield* FiberDiagnostics.snapshot(diagnostics), [])
      }))
  })

  describe("watch", () => {
    it.live("calls onStall once per stall, and again after progress", () =>
      Effect.gen(function*() {
        const diagnostics = FiberDiagnostics.makeUnsafe()
        let stalls = 0
        yield* FiberDiagnostics.watch(diagnostics, { quietFor: "40 millis", onStall: () => stalls++ })
        yield* Effect.withSupervisor(Effect.forkDetach(Effect.never), diagnostics)
        yield* Effect.sleep("150 millis")
        assert.strictEqual(stalls, 1)
        yield* Effect.withSupervisor(Effect.forkDetach(Effect.never), diagnostics)
        yield* Effect.sleep("150 millis")
        assert.strictEqual(stalls, 2)
        for (const { fiber } of FiberDiagnostics.snapshotUnsafe(diagnostics)) fiber.interruptUnsafe()
      }).pipe(Effect.scoped))
  })
})
