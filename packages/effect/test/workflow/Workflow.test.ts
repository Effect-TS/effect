import { describe, it } from "@effect/vitest"
import { Cause, Deferred, Effect, Exit, Fiber, Scheduler, Schema } from "effect"
import { Assert } from "effect/testing"
import { Activity, Workflow } from "effect/workflow"
import { WorkflowInstance } from "effect/workflow/WorkflowEngine"

// Execution ids and activity idempotency keys are persisted, so they must stay
// byte-for-byte stable. Expected values are the first 16 bytes of SHA-256 in hex,
// computed with node:crypto.
describe("persisted ids", () => {
  it.effect("keep their SHA-256 derived values", () =>
    Effect.gen(function*() {
      const workflow = Workflow.make("Order", {
        payload: {},
        idempotencyKey: () => "42"
      })
      const executionId = yield* workflow.executionId({})
      Assert.strictEquals(executionId, "0f62355133496e612090fb5d4307a4d2")

      const instance = WorkflowInstance.initial(workflow, executionId)
      Assert.strictEquals(
        yield* Activity.idempotencyKey("charge").pipe(Effect.provideService(WorkflowInstance, instance)),
        "c250939b26740218d8122b4cf6a3d2e1"
      )
      Assert.strictEquals(
        yield* Activity.idempotencyKey("charge", { includeAttempt: true }).pipe(
          Effect.provideService(WorkflowInstance, instance),
          Effect.provideService(Activity.CurrentAttempt, 3)
        ),
        "26241ff2cf66bbddd1be618b7ccdf48f"
      )
    }))
})

describe("Workflow.intoResult", () => {
  it.effect("waits for handler cleanup before workflow finalizers on immediate interruption", () =>
    Effect.gen(function*() {
      const workflow = Workflow.make("CleanupOrder", {
        payload: {},
        idempotencyKey: () => "one"
      })
      const instance = WorkflowInstance.initial(workflow, "one")
      const started = yield* Deferred.make<void>()
      const order: Array<string> = []
      const handler = Effect.gen(function*() {
        yield* Workflow.addFinalizer(() =>
          Effect.sync(() => {
            order.push("workflow-finalizer")
          })
        )
        yield* Deferred.succeed(started, undefined)
        return yield* Effect.never
      }).pipe(Effect.onExit(() =>
        Effect.sync(() => {
          order.push("handler-finalizer")
        })
      ))
      const running = yield* handler.pipe(
        Workflow.intoResult,
        Effect.provideService(WorkflowInstance, instance),
        Effect.forkChild
      )
      yield* Deferred.await(started)
      // Do not yield between startup and interruption: that would hide the race.
      order.push("interrupt")
      yield* Fiber.interrupt(running)
      Assert.equals(order, ["interrupt", "handler-finalizer", "workflow-finalizer"])
    }))

  const workflow = Workflow.make("CompensationDefect", {
    payload: {},
    error: Schema.String,
    idempotencyKey: () => "one"
  })
  const defects = (cause: Cause.Cause<unknown>) =>
    cause.reasons.filter(Cause.isDieReason).map((reason) => reason.defect)

  it.effect("captures compensation defects in Complete results by default", () =>
    Effect.gen(function*() {
      const failed = yield* Effect.gen(function*() {
        yield* Workflow.addFinalizer(() => Effect.die("compensation failed"))
        return yield* Effect.fail("refused")
      }).pipe(
        Workflow.intoResult,
        Effect.provideService(WorkflowInstance, WorkflowInstance.initial(workflow, "failed"))
      )
      Assert.ok(failed._tag === "Complete")
      Assert.ok(Exit.isFailure(failed.exit))
      Assert.equals(
        failed.exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error),
        ["refused"]
      )
      Assert.equals(defects(failed.exit.cause), ["compensation failed"])

      const succeeded = yield* Effect.gen(function*() {
        yield* Workflow.addFinalizer(() => Effect.die("compensation failed"))
      }).pipe(
        Workflow.intoResult,
        Effect.provideService(WorkflowInstance, WorkflowInstance.initial(workflow, "succeeded"))
      )
      Assert.ok(succeeded._tag === "Complete")
      Assert.ok(Exit.isFailure(succeeded.exit))
      Assert.equals(defects(succeeded.exit.cause), ["compensation failed"])
    }))

  it.effect("lets compensation defects escape when CaptureDefects is disabled", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.gen(function*() {
        yield* Workflow.addFinalizer(() => Effect.die("compensation failed"))
        return yield* Effect.fail("refused")
      }).pipe(
        Workflow.intoResult,
        Effect.provideService(
          WorkflowInstance,
          WorkflowInstance.initial(workflow.annotate(Workflow.CaptureDefects, false), "one")
        ),
        Effect.exit
      )
      Assert.ok(Exit.isFailure(exit))
      Assert.equals(defects(exit.cause), ["compensation failed"])
    }))

  it.effect("propagates finalizer interruption without producing a Complete result", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.gen(function*() {
        yield* Workflow.addFinalizer(() => Effect.interrupt)
        return yield* Effect.fail("refused")
      }).pipe(
        Workflow.intoResult,
        Effect.provideService(WorkflowInstance, WorkflowInstance.initial(workflow, "one")),
        Effect.exit
      )
      Assert.ok(Exit.hasInterrupts(exit) && !Exit.hasDies(exit))
    }))
})

describe("Workflow.wrapActivityResult", () => {
  it.effect("releases acquisition interrupted before the body starts", () =>
    Effect.gen(function*() {
      const workflow = Workflow.make("ActivityInterruption", {
        payload: {},
        idempotencyKey: () => "activity-interruption"
      })
      const instance = WorkflowInstance.initial(workflow, "acquisition")
      const scheduler = new class extends Scheduler.MixedScheduler {
        yielded = false
        override shouldYield(fiber: Fiber.Fiber<unknown, unknown>): boolean {
          if (this.yielded || instance.activityState.count !== 1) return super.shouldYield(fiber)
          this.yielded = true
          return true
        }
      }()
      let entered = false
      const fiber = yield* Workflow.wrapActivityResult(
        Effect.sync(() => {
          entered = true
        }),
        () => false
      ).pipe(
        Effect.provideService(WorkflowInstance, instance),
        Effect.provideService(Scheduler.Scheduler, scheduler),
        Effect.forkChild({ startImmediately: true })
      )
      Assert.isTrue(scheduler.yielded)
      yield* Fiber.interrupt(fiber)
      Assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(fiber)))
      Assert.isFalse(entered)
      Assert.strictEquals(instance.activityState.count, 0)
      yield* instance.activityState.latch.await
    }))
})
