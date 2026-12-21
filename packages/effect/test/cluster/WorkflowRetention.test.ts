import { describe, expect, it } from "@effect/vitest"
import { Clock, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import {
  ClusterWorkflowEngine,
  EntityAddress,
  EntityId,
  EntityType,
  MessageStorage,
  RunnerHealth,
  Runners,
  RunnerStorage,
  ShardId,
  Sharding,
  ShardingConfig
} from "effect/cluster"
import { TestClock } from "effect/testing"
import { Activity, DurableClock, DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow"

const makeRetentionEngine = () =>
  ClusterWorkflowEngine.layer.pipe(
    Layer.provideMerge(
      Sharding.layer.pipe(
        Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop, Runners.layerNoop]),
        Layer.provideMerge(MessageStorage.layerMemory),
        Layer.provide(ShardingConfig.layer({
          entityMailboxCapacity: 10,
          entityTerminationTimeout: 0,
          entityMessagePollInterval: 5000,
          sendRetryInterval: 100
        }))
      )
    )
  )

const addressFor = (entityType: string, executionId: string) =>
  EntityAddress.make({
    entityType: EntityType.make(entityType),
    entityId: EntityId.make(executionId),
    shardId: ShardId.make("default", 0)
  })

const pollUntil = Effect.fnUntraced(function*<A extends Schema.Top, E extends Schema.Top>(
  workflow: Workflow.Workflow<any, any, A, E>,
  executionId: string,
  tag: "Suspended" | "Complete"
) {
  const sharding = yield* Sharding.Sharding
  let result = yield* workflow.poll(executionId)
  for (let i = 0; i < 2000 && !(Option.isSome(result) && result.value._tag === tag); i++) {
    yield* Effect.yieldNow
    yield* TestClock.adjust(1)
    yield* sharding.pollStorage
    if (i % 25 === 24) {
      yield* TestClock.withLive(Effect.sleep("1 millis"))
    }
    result = yield* workflow.poll(executionId)
  }
  expect(Option.getOrUndefined(result)?._tag).toEqual(tag)
  return Option.getOrThrow(result)
})

const waitUntil = Effect.fnUntraced(function*<E, R>(
  predicate: Effect.Effect<boolean, E, R>,
  stepMs = 0
) {
  const sharding = yield* Sharding.Sharding
  for (let i = 0; i < 2000; i++) {
    if (yield* predicate) return
    yield* Effect.yieldNow
    if (stepMs > 0) {
      yield* TestClock.adjust(stepMs)
    }
    yield* sharding.pollStorage
    if (i % 25 === 24) {
      yield* TestClock.withLive(Effect.sleep("1 millis"))
    }
  }
  expect(yield* predicate).toBe(true)
})

describe("ClusterWorkflowEngine retention", { concurrent: false }, () => {
  it.effect("retention singleton forgets settled executions older than retention while keeping recent and unretained workflows", () =>
    Effect.gen(function*() {
      const Retained = Workflow.make("RetainedWorkflow", {
        payload: { id: Schema.String },
        success: Schema.Number,
        idempotencyKey: ({ id }) => id
      })
      const Unretained = Workflow.make("UnretainedWorkflow", {
        payload: { id: Schema.String },
        success: Schema.Number,
        idempotencyKey: ({ id }) => id
      })
      const runs = { retained: 0, unretained: 0 }

      const layer = Layer.mergeAll(
        Retained.toLayer(() =>
          Activity.make({
            name: "step",
            success: Schema.Number,
            execute: Effect.sync(() => ++runs.retained)
          })
        ),
        Unretained.toLayer(() =>
          Activity.make({
            name: "step",
            success: Schema.Number,
            execute: Effect.sync(() => ++runs.unretained)
          })
        ),
        ClusterWorkflowEngine.retention({
          workflow: Retained,
          retention: "10 minutes",
          interval: "1 minute"
        })
      ).pipe(Layer.provideMerge(makeRetentionEngine()))

      yield* Effect.gen(function*() {
        yield* TestClock.adjust(1)
        const retainedId = yield* Retained.executionId({ id: "a" })
        const unretainedId = yield* Unretained.executionId({ id: "a" })

        expect(yield* Retained.execute({ id: "a" })).toEqual(1)
        expect(yield* Unretained.execute({ id: "a" })).toEqual(1)

        // Younger than retention: cached results still served
        yield* TestClock.adjust("5 minutes")
        expect(yield* Retained.execute({ id: "a" })).toEqual(1)
        expect(yield* Unretained.execute({ id: "a" })).toEqual(1)
        expect(Option.isSome(yield* Retained.poll(retainedId))).toBe(true)

        // Past retention: Retained is pruned and reruns on duplicate idempotency key; Unretained stays cached
        yield* TestClock.adjust("6 minutes")
        yield* waitUntil(Effect.map(Retained.poll(retainedId), Option.isNone))
        expect(Option.isSome(yield* Unretained.poll(unretainedId))).toBe(true)

        expect(yield* Retained.execute({ id: "a" })).toEqual(2)
        expect(yield* Unretained.execute({ id: "a" })).toEqual(1)
        expect(runs).toEqual({ retained: 2, unretained: 1 })
      }).pipe(Effect.provide(layer))
    }))

  it.effect("keeps suspended workflows (DurableDeferred, DurableClock, SuspendOnFailure) and paginates past them", () =>
    Effect.gen(function*() {
      const WaitDeferred = DurableDeferred.make("Approval", { success: Schema.String })
      const Mixed = Workflow.make("MixedWorkflow", {
        payload: {
          id: Schema.String,
          mode: Schema.Literals(["complete", "deferred", "clock", "fail"])
        },
        success: Schema.String,
        error: Schema.String,
        idempotencyKey: ({ id }) => id
      }).annotate(Workflow.SuspendOnFailure, true)

      const layer = Mixed.toLayer((payload) =>
        Effect.gen(function*() {
          if (payload.mode === "deferred") {
            return yield* DurableDeferred.await(WaitDeferred)
          }
          if (payload.mode === "clock") {
            yield* DurableClock.sleep({ name: "long-wait", duration: "10 days" })
            return "woke"
          }
          if (payload.mode === "fail") {
            return yield* Effect.fail("transient")
          }
          return `done:${payload.id}`
        })
      ).pipe(Layer.provideMerge(makeRetentionEngine()))

      yield* Effect.gen(function*() {
        yield* TestClock.adjust(1)

        // Start 70 suspended workflows BEFORE the completed ones (exceeds the 64-item page floor)
        const suspendedIds: Array<string> = []
        for (let i = 0; i < 68; i++) {
          suspendedIds.push(
            yield* Mixed.execute({ id: `def-${i}`, mode: "deferred" }, { discard: true })
          )
        }
        const clockId = yield* Mixed.execute({ id: "clk-1", mode: "clock" }, { discard: true })
        const failedId = yield* Mixed.execute({ id: "fail-1", mode: "fail" }, { discard: true })

        // Let every suspended workflow persist its Suspended reply
        const allSuspendedIds = [...suspendedIds, clockId, failedId]
        yield* waitUntil(
          Effect.gen(function*() {
            for (const id of allSuspendedIds) {
              const polled = yield* Mixed.poll(id)
              if (Option.isNone(polled) || polled.value._tag !== "Suspended") {
                return false
              }
            }
            return true
          }),
          1
        )

        // Now complete 3 newer workflows
        const completedIds: Array<string> = []
        for (let i = 0; i < 3; i++) {
          const payload = { id: `done-${i}`, mode: "complete" as const }
          expect(yield* Mixed.execute(payload)).toEqual(`done:done-${i}`)
          completedIds.push(yield* Mixed.executionId(payload))
        }

        // Advance past idle timeout and prune
        yield* TestClock.adjust("2 minutes")
        const now = yield* Clock.currentTimeMillis
        const pruned = yield* ClusterWorkflowEngine.pruneCompleted({
          workflow: Mixed,
          completedBefore: now - Duration.toMillis("1 minute"),
          limit: 10
        })
        expect(pruned).toEqual(3)

        // All 3 completed executions are gone; all suspended executions remain intact
        for (const id of completedIds) {
          expect(Option.isNone(yield* Mixed.poll(id))).toBe(true)
        }
        for (const id of [...suspendedIds.slice(0, 3), clockId, failedId]) {
          const polled = yield* Mixed.poll(id)
          expect(Option.isSome(polled)).toBe(true)
          expect(Option.getOrUndefined(polled)?._tag).toEqual("Suspended")
        }
      }).pipe(Effect.provide(layer))
    }))

  it.effect("removes unused future DurableClock rows from raced workflows so they do not leave orphan messages", () =>
    Effect.gen(function*() {
      const Approval = DurableDeferred.make("RaceApproval", { success: Schema.String })
      const Raced = Workflow.make("RacedClockWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })

      const layer = Raced.toLayer(() =>
        Effect.raceFirst(
          DurableDeferred.await(Approval),
          DurableClock.sleep({ name: "timeout", duration: "5 minutes" }).pipe(Effect.as("timed-out"))
        )
      ).pipe(Layer.provideMerge(makeRetentionEngine()))

      yield* Effect.gen(function*() {
        const storage = yield* MessageStorage.MessageStorage
        yield* TestClock.adjust(1)

        const executionId = yield* Raced.execute({ id: "race-1" }, { discard: true })
        yield* pollUntil(Raced, executionId, "Suspended")

        // Complete via Approval while the 5-minute DurableClock is still unprocessed in storage
        yield* DurableDeferred.done(Approval, {
          token: DurableDeferred.tokenFromExecutionId(Approval, { workflow: Raced, executionId }),
          exit: Exit.succeed("approved")
        })

        const polled = yield* pollUntil(Raced, executionId, "Complete")
        expect(polled).toEqual(new Workflow.Complete({ exit: Exit.succeed("approved") }))

        // Confirm the unused future DurableClock row is sitting in storage before pruning
        const clockAddr = addressFor("Workflow/-/DurableClock", executionId)
        const wfAddr = addressFor(`Workflow/${Raced._tag}`, executionId)
        expect(yield* storage.requestsForAddress({ address: clockAddr, tag: "run" })).toHaveLength(1)

        // Prune after retention window (before the 5-minute clock would have fired)
        yield* TestClock.adjust("2 minutes")
        const now = yield* Clock.currentTimeMillis
        const pruned = yield* ClusterWorkflowEngine.pruneCompleted({
          workflow: Raced,
          completedBefore: now - Duration.toMillis("1 minute")
        })
        expect(pruned).toEqual(1)

        // Both workflow rows and the unused future DurableClock row are gone
        expect(yield* storage.requestsForAddress({ address: wfAddr, tag: "run" })).toEqual([])
        expect(yield* storage.requestsForAddress({ address: wfAddr, tag: "deferred" })).toEqual([])
        expect(yield* storage.requestsForAddress({ address: clockAddr, tag: "run" })).toEqual([])

        // Advancing past the original 5-minute deadline does not trigger any zombie clock wake or orphan deferred row
        yield* TestClock.adjust("5 minutes")
        expect(yield* storage.requestsForAddress({ address: wfAddr, tag: "deferred" })).toEqual([])
      }).pipe(Effect.provide(layer))
    }))

  it.effect("protects non-detached children while parent is unsettled and allows pruning detached children or once parent settles", () =>
    Effect.gen(function*() {
      const Gate = DurableDeferred.make("ParentGate", { success: Schema.String })
      let childRuns = 0
      let detachedRuns = 0

      const Child = Workflow.make("ChildWorkflow", {
        payload: { id: Schema.String },
        success: Schema.Number,
        idempotencyKey: ({ id }) => id
      })
      const DetachedChild = Workflow.make("DetachedChildWorkflow", {
        payload: { id: Schema.String },
        success: Schema.Number,
        idempotencyKey: ({ id }) => id
      })
      const Parent = Workflow.make("ParentWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })

      const layer = Layer.mergeAll(
        Child.toLayer(() =>
          Activity.make({
            name: "child-step",
            success: Schema.Number,
            execute: Effect.sync(() => ++childRuns)
          })
        ),
        DetachedChild.toLayer(() =>
          Activity.make({
            name: "detached-step",
            success: Schema.Number,
            execute: Effect.sync(() => ++detachedRuns)
          })
        ),
        Parent.toLayer((payload) =>
          Effect.gen(function*() {
            const childResult = yield* Child.execute({ id: payload.id })
            yield* DetachedChild.execute({ id: payload.id }, { detached: true, discard: true })
            const gateResult = yield* DurableDeferred.await(Gate)
            return `${childResult}:${gateResult}`
          })
        )
      ).pipe(Layer.provideMerge(makeRetentionEngine()))

      yield* Effect.gen(function*() {
        yield* TestClock.adjust(1)

        const parentExecId = yield* Parent.execute({ id: "p1" }, { discard: true })
        const childExecId = yield* Child.executionId({ id: "p1" })
        const detachedExecId = yield* DetachedChild.executionId({ id: "p1" })

        // Child and detached child both finished; parent is suspended on Gate
        yield* pollUntil(Child, childExecId, "Complete")
        yield* pollUntil(DetachedChild, detachedExecId, "Complete")
        yield* pollUntil(Parent, parentExecId, "Suspended")

        yield* TestClock.adjust("2 minutes")
        const now1 = yield* Clock.currentTimeMillis
        const cutoff1 = now1 - Duration.toMillis("1 minute")

        // Non-detached child MUST be skipped while parent is suspended
        expect(
          yield* ClusterWorkflowEngine.pruneCompleted({ workflow: Child, completedBefore: cutoff1 })
        ).toEqual(0)
        expect(Option.isSome(yield* Child.poll(childExecId))).toBe(true)

        // Detached child IS eligible even while parent is suspended
        expect(
          yield* ClusterWorkflowEngine.pruneCompleted({ workflow: DetachedChild, completedBefore: cutoff1 })
        ).toEqual(1)
        expect(Option.isNone(yield* DetachedChild.poll(detachedExecId))).toBe(true)

        // Complete parent: replay must reuse Child's cached result without re-running Child
        yield* DurableDeferred.done(Gate, {
          token: DurableDeferred.tokenFromExecutionId(Gate, { workflow: Parent, executionId: parentExecId }),
          exit: Exit.succeed("ok")
        })

        expect(yield* pollUntil(Parent, parentExecId, "Complete")).toEqual(
          new Workflow.Complete({ exit: Exit.succeed("1:ok") })
        )
        expect(childRuns).toEqual(1)
        // Because DetachedChild was pruned before Parent replayed, replaying the detached execute started a new run
        yield* pollUntil(DetachedChild, detachedExecId, "Complete")
        expect(detachedRuns).toEqual(2)

        // Once parent settles, child can now be pruned
        yield* TestClock.adjust("2 minutes")
        const now2 = yield* Clock.currentTimeMillis
        expect(
          yield* ClusterWorkflowEngine.pruneCompleted({
            workflow: Child,
            completedBefore: now2 - Duration.toMillis("1 minute")
          })
        ).toEqual(1)
        expect(Option.isNone(yield* Child.poll(childExecId))).toBe(true)
      }).pipe(Effect.provide(layer))
    }))

  it.effect("clamps live retention to idle eviction time so reusing an idempotency key sees no stale cached deferreds", () =>
    Effect.gen(function*() {
      const Signal = DurableDeferred.make("ReuseSignal", { success: Schema.String })
      let starts = 0

      const Reusable = Workflow.make("ReusableWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })

      const layer = Layer.mergeAll(
        Reusable.toLayer(() =>
          Effect.gen(function*() {
            const runNumber = yield* Activity.make({
              name: "count",
              success: Schema.Number,
              execute: Effect.sync(() => ++starts)
            })
            const value = yield* DurableDeferred.await(Signal)
            return `${runNumber}:${value}`
          })
        ),
        ClusterWorkflowEngine.retention({
          workflow: Reusable,
          // Intentionally tiny retention: must clamp to >= 20 seconds (2 * entityMaxIdleTime)
          retention: "1 second",
          interval: "5 seconds"
        })
      ).pipe(Layer.provideMerge(makeRetentionEngine()))

      yield* Effect.gen(function*() {
        yield* TestClock.adjust(1)
        const executionId = yield* Reusable.executionId({ id: "same-key" })

        // First run
        const firstFiber = yield* Reusable.execute({ id: "same-key" }).pipe(Effect.forkChild)
        yield* pollUntil(Reusable, executionId, "Suspended")
        yield* DurableDeferred.done(Signal, {
          token: DurableDeferred.tokenFromExecutionId(Signal, { workflow: Reusable, executionId }),
          exit: Exit.succeed("first")
        })
        yield* pollUntil(Reusable, executionId, "Complete")
        expect(yield* Fiber.join(firstFiber)).toEqual("1:first")

        // At +10s (past 1s requested retention, below 20s clamped safe floor), execution is NOT pruned yet
        yield* TestClock.adjust("10 seconds")
        expect(Option.isSome(yield* Reusable.poll(executionId))).toBe(true)

        // Advance past the 20s idle eviction bound + interval: entity is reaped and pruned
        yield* TestClock.adjust("20 seconds")
        yield* waitUntil(Effect.map(Reusable.poll(executionId), Option.isNone))

        // Second run with the SAME idempotency key on the SAME live runner must NOT observe stale "first"
        const secondFiber = yield* Reusable.execute({ id: "same-key" }).pipe(Effect.forkChild)
        yield* pollUntil(Reusable, executionId, "Suspended")

        yield* DurableDeferred.done(Signal, {
          token: DurableDeferred.tokenFromExecutionId(Signal, { workflow: Reusable, executionId }),
          exit: Exit.succeed("second")
        })
        yield* pollUntil(Reusable, executionId, "Complete")
        expect(yield* Fiber.join(secondFiber)).toEqual("2:second")
        expect(starts).toEqual(2)
      }).pipe(Effect.provide(layer))
    }))

  it.effect("skips pruning an execution that received a late message after completedBefore until that message ages out", () =>
    Effect.gen(function*() {
      const Late = DurableDeferred.make("LateSignal", { success: Schema.String })
      const Simple = Workflow.make("LateMessageWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })

      const layer = Simple.toLayer(({ id }) => Effect.succeed(`done:${id}`)).pipe(
        Layer.provideMerge(makeRetentionEngine())
      )

      yield* Effect.gen(function*() {
        const storage = yield* MessageStorage.MessageStorage
        yield* TestClock.adjust(1)
        const executionId = yield* Simple.executionId({ id: "late-1" })
        const wfAddr = addressFor(`Workflow/${Simple._tag}`, executionId)
        expect(yield* Simple.execute({ id: "late-1" })).toEqual("done:late-1")

        // Age the completed run past 2 minutes, then send a late deferredDone right before pruning
        yield* TestClock.adjust("2 minutes")
        const beforeLate = yield* Clock.currentTimeMillis
        yield* DurableDeferred.done(Late, {
          token: DurableDeferred.tokenFromExecutionId(Late, { workflow: Simple, executionId }),
          exit: Exit.succeed("late")
        })
        yield* waitUntil(
          Effect.map(
            storage.requestsForAddress({ address: wfAddr, tag: "deferred" }),
            (reqs) => reqs.length > 0
          ),
          1
        )

        // The late message is newer than `beforeLate`, so pruning at `beforeLate` must skip it
        expect(
          yield* ClusterWorkflowEngine.pruneCompleted({
            workflow: Simple,
            completedBefore: beforeLate
          })
        ).toEqual(0)
        expect(Option.isSome(yield* Simple.poll(executionId))).toBe(true)

        // Once the late message also ages past the cutoff, the whole execution prunes cleanly
        yield* TestClock.adjust("2 minutes")
        const now = yield* Clock.currentTimeMillis
        expect(
          yield* ClusterWorkflowEngine.pruneCompleted({
            workflow: Simple,
            completedBefore: now - Duration.toMillis("1 minute")
          })
        ).toEqual(1)
        expect(Option.isNone(yield* Simple.poll(executionId))).toBe(true)
      }).pipe(Effect.provide(layer))
    }))

  it.effect("protects an already-settled child referenced by a later non-detached parent or detached-then-awaited parent", () =>
    Effect.gen(function*() {
      const GateA = DurableDeferred.make("SecondParentGate", { success: Schema.String })
      const ReadyToAwait = DurableDeferred.make("ReadyToAwaitPromoted", { success: Schema.Void })
      const GateB = DurableDeferred.make("DetachedThenAwaitedGate", { success: Schema.String })
      let sharedRuns = 0
      let promotedRuns = 0
      let reachedGateB = false

      const SharedChild = Workflow.make("SharedChildWorkflow", {
        payload: { id: Schema.String },
        success: Schema.Number,
        idempotencyKey: ({ id }) => id
      })
      const SecondParent = Workflow.make("SecondParentWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })
      const PromotedChild = Workflow.make("PromotedChildWorkflow", {
        payload: { id: Schema.String },
        success: Schema.Number,
        idempotencyKey: ({ id }) => id
      })
      const DetachThenAwaitParent = Workflow.make("DetachThenAwaitParentWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })

      const layer = Layer.mergeAll(
        SharedChild.toLayer(() =>
          Activity.make({
            name: "shared-step",
            success: Schema.Number,
            execute: Effect.sync(() => ++sharedRuns)
          })
        ),
        SecondParent.toLayer((payload) =>
          Effect.gen(function*() {
            const c = yield* SharedChild.execute({ id: payload.id })
            const g = yield* DurableDeferred.await(GateA)
            return `${c}:${g}`
          })
        ),
        PromotedChild.toLayer(() =>
          Activity.make({
            name: "promoted-step",
            success: Schema.Number,
            execute: Effect.sync(() => ++promotedRuns)
          })
        ),
        DetachThenAwaitParent.toLayer((payload) =>
          Effect.gen(function*() {
            // Start detached, wait until test confirms PromotedChild settled, then await non-detached before GateB
            yield* PromotedChild.execute({ id: payload.id }, { detached: true, discard: true })
            yield* DurableDeferred.await(ReadyToAwait)
            const c = yield* PromotedChild.execute({ id: payload.id })
            reachedGateB = true
            const g = yield* DurableDeferred.await(GateB)
            return `${c}:${g}`
          })
        )
      ).pipe(Layer.provideMerge(makeRetentionEngine()))

      yield* Effect.gen(function*() {
        yield* TestClock.adjust(1)

        // 1. Pre-settle SharedChild top-level before SecondParent ever references it
        expect(yield* SharedChild.execute({ id: "s1" })).toEqual(1)
        const sharedId = yield* SharedChild.executionId({ id: "s1" })

        const secondParentId = yield* SecondParent.execute({ id: "s1" }, { discard: true })
        const detachParentId = yield* DetachThenAwaitParent.execute({ id: "p1" }, { discard: true })
        const promotedId = yield* PromotedChild.executionId({ id: "p1" })

        // Confirm SecondParent suspended on GateA, PromotedChild settled, and DetachThenAwaitParent suspended on ReadyToAwait
        yield* pollUntil(SecondParent, secondParentId, "Suspended")
        yield* pollUntil(PromotedChild, promotedId, "Complete")
        yield* pollUntil(DetachThenAwaitParent, detachParentId, "Suspended")

        // Release ReadyToAwait so DetachThenAwaitParent awaits the already-settled PromotedChild and suspends on GateB
        yield* DurableDeferred.done(ReadyToAwait, {
          token: DurableDeferred.tokenFromExecutionId(ReadyToAwait, {
            workflow: DetachThenAwaitParent,
            executionId: detachParentId
          }),
          exit: Exit.void
        })
        yield* waitUntil(Effect.sync(() => reachedGateB), 1)
        yield* pollUntil(DetachThenAwaitParent, detachParentId, "Suspended")

        // Advance past retention: BOTH children MUST be protected while their non-detached parents are suspended
        yield* TestClock.adjust("2 minutes")
        const now1 = yield* Clock.currentTimeMillis
        const cutoff1 = now1 - Duration.toMillis("1 minute")
        expect(yield* ClusterWorkflowEngine.pruneCompleted({ workflow: SharedChild, completedBefore: cutoff1 }))
          .toEqual(0)
        expect(yield* ClusterWorkflowEngine.pruneCompleted({ workflow: PromotedChild, completedBefore: cutoff1 }))
          .toEqual(0)

        // Resume both parents: neither child may re-execute
        yield* DurableDeferred.done(GateA, {
          token: DurableDeferred.tokenFromExecutionId(GateA, { workflow: SecondParent, executionId: secondParentId }),
          exit: Exit.succeed("okA")
        })
        yield* DurableDeferred.done(GateB, {
          token: DurableDeferred.tokenFromExecutionId(GateB, {
            workflow: DetachThenAwaitParent,
            executionId: detachParentId
          }),
          exit: Exit.succeed("okB")
        })

        expect(yield* pollUntil(SecondParent, secondParentId, "Complete")).toEqual(
          new Workflow.Complete({ exit: Exit.succeed("1:okA") })
        )
        expect(yield* pollUntil(DetachThenAwaitParent, detachParentId, "Complete")).toEqual(
          new Workflow.Complete({ exit: Exit.succeed("1:okB") })
        )
        expect(sharedRuns).toEqual(1)
        expect(promotedRuns).toEqual(1)

        // Once both parents settle, both children prune cleanly
        yield* TestClock.adjust("2 minutes")
        const now2 = yield* Clock.currentTimeMillis
        const cutoff2 = now2 - Duration.toMillis("1 minute")
        expect(yield* ClusterWorkflowEngine.pruneCompleted({ workflow: SharedChild, completedBefore: cutoff2 }))
          .toEqual(1)
        expect(yield* ClusterWorkflowEngine.pruneCompleted({ workflow: PromotedChild, completedBefore: cutoff2 }))
          .toEqual(1)
        expect(Option.isNone(yield* SharedChild.poll(sharedId))).toBe(true)
        expect(Option.isNone(yield* PromotedChild.poll(promotedId))).toBe(true)
      }).pipe(Effect.provide(layer))
    }))

  it.effect("prunes executions settled via Workflow.interruptUnsafe even when a late Interrupt envelope remains", () =>
    Effect.gen(function*() {
      const Hold = DurableDeferred.make("InterruptUnsafeHold", { success: Schema.String })
      const Interruptible = Workflow.make("InterruptUnsafeWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })

      const layer = Interruptible.toLayer(() => DurableDeferred.await(Hold)).pipe(
        Layer.provideMerge(makeRetentionEngine())
      )

      yield* Effect.gen(function*() {
        const engine = yield* WorkflowEngine.WorkflowEngine
        yield* TestClock.adjust(1)
        const executionId = yield* Interruptible.execute({ id: "int-1" }, { discard: true })
        yield* pollUntil(Interruptible, executionId, "Suspended")

        yield* engine.interruptUnsafe(Interruptible, executionId)
        yield* pollUntil(Interruptible, executionId, "Complete")

        yield* TestClock.adjust("2 minutes")
        const now = yield* Clock.currentTimeMillis
        expect(
          yield* ClusterWorkflowEngine.pruneCompleted({
            workflow: Interruptible,
            completedBefore: now - Duration.toMillis("1 minute")
          })
        ).toEqual(1)
        expect(Option.isNone(yield* Interruptible.poll(executionId))).toBe(true)
      }).pipe(Effect.provide(layer))
    }))

  it.effect("handles multi-level Grandparent -> Parent -> Child nesting and already-pruned parents", () =>
    Effect.gen(function*() {
      const GrandGate = DurableDeferred.make("GrandGate", { success: Schema.String })
      const Leaf = Workflow.make("LeafWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })
      const Mid = Workflow.make("MidWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })
      const Grand = Workflow.make("GrandWorkflow", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })

      const layer = Layer.mergeAll(
        Leaf.toLayer(({ id }) => Effect.succeed(`leaf:${id}`)),
        Mid.toLayer(({ id }) => Effect.map(Leaf.execute({ id }), (r) => `mid(${r})`)),
        Grand.toLayer(({ id }) =>
          Effect.gen(function*() {
            const m = yield* Mid.execute({ id })
            const g = yield* DurableDeferred.await(GrandGate)
            return `${m}:${g}`
          })
        )
      ).pipe(Layer.provideMerge(makeRetentionEngine()))

      yield* Effect.gen(function*() {
        yield* TestClock.adjust(1)
        const grandId = yield* Grand.execute({ id: "g1" }, { discard: true })
        const midId = yield* Mid.executionId({ id: "g1" })
        const leafId = yield* Leaf.executionId({ id: "g1" })

        yield* pollUntil(Leaf, leafId, "Complete")
        yield* pollUntil(Mid, midId, "Complete")
        yield* pollUntil(Grand, grandId, "Suspended")

        yield* TestClock.adjust("2 minutes")
        const now1 = yield* Clock.currentTimeMillis
        const cutoff1 = now1 - Duration.toMillis("1 minute")

        // Mid is protected because Grand is still suspended
        expect(yield* ClusterWorkflowEngine.pruneCompleted({ workflow: Mid, completedBefore: cutoff1 })).toEqual(0)

        // Complete Grand, then prune Grand BEFORE pruning Mid (tests already-pruned parent)
        yield* DurableDeferred.done(GrandGate, {
          token: DurableDeferred.tokenFromExecutionId(GrandGate, { workflow: Grand, executionId: grandId }),
          exit: Exit.succeed("done")
        })
        expect(yield* pollUntil(Grand, grandId, "Complete")).toEqual(
          new Workflow.Complete({ exit: Exit.succeed("mid(leaf:g1):done") })
        )

        yield* TestClock.adjust("2 minutes")
        const now2 = yield* Clock.currentTimeMillis
        const cutoff2 = now2 - Duration.toMillis("1 minute")
        expect(yield* ClusterWorkflowEngine.pruneCompleted({ workflow: Grand, completedBefore: cutoff2 })).toEqual(1)
        expect(yield* ClusterWorkflowEngine.pruneCompleted({ workflow: Mid, completedBefore: cutoff2 })).toEqual(1)
        expect(yield* ClusterWorkflowEngine.pruneCompleted({ workflow: Leaf, completedBefore: cutoff2 })).toEqual(1)
        expect(Option.isNone(yield* Grand.poll(grandId))).toBe(true)
        expect(Option.isNone(yield* Mid.poll(midId))).toBe(true)
        expect(Option.isNone(yield* Leaf.poll(leafId))).toBe(true)
      }).pipe(Effect.provide(layer))
    }))

  it.effect("isolates DurableClock deletion by workflowName when two workflows manually share an executionId", () =>
    Effect.gen(function*() {
      const WfA = Workflow.make("ClockIsoA", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })
      const WfB = Workflow.make("ClockIsoB", {
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })

      const layer = Layer.mergeAll(
        WfA.toLayer(() =>
          Effect.gen(function*() {
            yield* DurableClock.sleep({ name: "clock-a", duration: "2 minutes" })
            return "a-done"
          })
        ),
        WfB.toLayer(() =>
          Effect.gen(function*() {
            yield* DurableClock.sleep({ name: "clock-b", duration: "10 minutes" })
            return "b-done"
          })
        )
      ).pipe(Layer.provideMerge(makeRetentionEngine()))

      yield* Effect.gen(function*() {
        const engine = yield* WorkflowEngine.WorkflowEngine
        const storage = yield* MessageStorage.MessageStorage
        yield* TestClock.adjust(1)

        const sharedId = "shared-manual-exec-id"
        yield* engine.execute(WfA, { executionId: sharedId, payload: { id: "x" }, discard: true })
        yield* engine.execute(WfB, { executionId: sharedId, payload: { id: "x" }, discard: true })
        yield* pollUntil(WfA, sharedId, "Suspended")
        yield* pollUntil(WfB, sharedId, "Suspended")

        const clockAddr = addressFor("Workflow/-/DurableClock", sharedId)
        expect(yield* storage.requestsForAddress({ address: clockAddr, tag: "run" })).toHaveLength(2)

        yield* TestClock.adjust("2 minutes")
        yield* pollUntil(WfA, sharedId, "Complete")
        expect(Option.getOrUndefined(yield* WfB.poll(sharedId))?._tag).toEqual("Suspended")

        yield* TestClock.adjust("2 minutes")
        const now = yield* Clock.currentTimeMillis
        expect(
          yield* ClusterWorkflowEngine.pruneCompleted({
            workflow: WfA,
            completedBefore: now - Duration.toMillis("1 minute")
          })
        ).toEqual(1)

        // WfA is pruned and its clock-a row is gone, while WfB's clock-b row remains untouched
        expect(Option.isNone(yield* WfA.poll(sharedId))).toBe(true)
        const remainingClocks = yield* storage.requestsForAddress({ address: clockAddr, tag: "run" })
        expect(remainingClocks).toHaveLength(1)
        expect((remainingClocks[0].payload as { readonly workflowName: string }).workflowName).toEqual(WfB._tag)
      }).pipe(Effect.provide(layer))
    }))
})
