/**
 * The workflow Durable Object runtime. One object holds one workflow
 * execution: its payload, run result, activity results keyed
 * `${name}/${attempt}`, durable deferred exits, and the clock due table behind
 * the single alarm. Handlers are looked up in the module-level workflow
 * registry and built once per wake; a crash or hibernation wipes RAM and the
 * next contact replays the execution from SQLite.
 *
 * @internal
 */
import type { DurableObjectStorage, SqlStorage } from "@cloudflare/workers-types"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Schedule from "effect/Schedule"
import * as Scope from "effect/Scope"
import * as DurableClock from "effect/workflow/DurableClock"
import * as Workflow from "effect/workflow/Workflow"
import * as WorkflowEngine from "effect/workflow/WorkflowEngine"
import { decodeName, encodeName } from "./clusterName.ts"
import type { Registrations } from "./clusterRegistry.ts"
import { CurrentExecutionHandle, type WorkflowRunOptions, type WorkflowStub } from "./workflowRegistry.ts"
import * as WorkflowStorage from "./workflowStorage.ts"
import { decodePayload, encodeDefectResult, encodeExit, encodeResult } from "./workflowWire.ts"

/** @internal */
export const InterruptSignalName = "Workflow/InterruptSignal"

const childResultPrefix = "Workflow/ChildResult/"

/**
 * The deferred holding a parent's own copy of a child's completed result. A
 * parent replays from it, so the child can expire before the parent finishes.
 *
 * @internal
 */
export const childResultName = (workflowName: string, executionId: string): string =>
  childResultPrefix + encodeName(workflowName, executionId)

/**
 * The deferred marking a detached child as started. The child never reports
 * back, so this alone stops a replay from starting it again once it expired.
 *
 * @internal
 */
export const detachedChildName = (workflowName: string, executionId: string): string =>
  "Workflow/DetachedChild/" + encodeName(workflowName, executionId)

/**
 * When an execution may be deleted. Undefined unless it completed and its
 * workflow has a retention.
 *
 * @internal
 */
export const expiresAt = (
  retentions: Registrations["retentions"],
  row: WorkflowStorage.ExecutionRow | undefined
): number | undefined => {
  if (row?.completedAt === undefined) return undefined
  const retention = retentions.get(row.workflowName)
  if (retention === undefined || !WorkflowStorage.isComplete(row.result)) return undefined
  const at = row.completedAt + retention
  return Number.isFinite(at) ? at : undefined
}

const resumeGuardMillis = 60_000

// The encoded void exit is a constant that needs no services, so one encode
// serves every workflow object in the isolate.
let voidExitCache: Promise<string> | undefined
const voidExitText = (): Promise<
  string
> => (voidExitCache ??= Effect.runPromise(encodeExit(Exit.void, Context.empty())))

const mergeWake = (
  current: WorkflowStorage.WakeMode | undefined,
  mode: WorkflowStorage.WakeMode
): WorkflowStorage.WakeMode => current === "explicit" ? current : mode

const parseResult = (result: string) => JSON.parse(result) as { readonly _tag?: unknown; readonly failed?: unknown }

/** @internal */
export type WorkflowAlarm = Pick<DurableObjectStorage, "deleteAlarm" | "setAlarm">

/** @internal */
export interface WorkflowRuntimeOptions {
  readonly registry: Registrations
  /** The context the runtime runs its effects with. */
  readonly context?: Context.Context<never> | undefined
  readonly name: string
  readonly sql: SqlStorage
  readonly alarm: WorkflowAlarm
  readonly deleteAll: () => Promise<void>
  readonly now: () => number
  readonly waitUntil: (promise: Promise<unknown>) => void
  readonly getStub: (name: string) => Pick<WorkflowStub, "deferredDone">
}

/** @internal */
export interface WorkflowRuntime extends WorkflowStub {
  readonly executionId: string
  readonly loadActivity: (key: string) => string | undefined
  readonly saveActivity: (key: string, exit: string) => void
  readonly loadDeferred: (name: string) => string | undefined
  readonly saveDeferred: (name: string, exit: string) => void
  readonly completeOwnDeferred: (name: string, exit: string) => Effect.Effect<void>
  readonly runAlarm: () => Promise<void>
}

interface Inflight {
  readonly instance: WorkflowEngine.WorkflowInstance["Service"]
  readonly fiber: Fiber.Fiber<{
    readonly result: Workflow.Result<unknown, unknown>
    readonly text: string
  }, unknown>
  readonly promise: Promise<string>
}

/** @internal */
export const makeWorkflowRuntime = (options: WorkflowRuntimeOptions): WorkflowRuntime => {
  const context = options.context ?? Context.empty()
  const runPromise = Effect.runPromiseWith(context)
  const runFork = Effect.runForkWith(context)
  const name = decodeName(options.name)
  if (name === undefined) {
    throw new Error("ClusterWorkflow requires a canonical workflow Durable Object name")
  }
  const { deferredState, retentions, workflows } = options.registry
  const workflowName = name.type
  const executionId = name.id
  const sql = options.sql

  // Tables are created by the first write and dropped when the execution
  // expires, after which this runtime can serve a new one.
  let hasTables = WorkflowStorage.openWorkflowStorage(sql)
  const ensureTables = (): void => {
    if (hasTables) return
    WorkflowStorage.ensureWorkflowStorage(sql)
    hasTables = true
  }
  const loadExecution = (): WorkflowStorage.ExecutionRow | undefined =>
    hasTables ? WorkflowStorage.loadExecution(sql) : undefined

  let inflight: Inflight | undefined
  let resumeRequested: WorkflowStorage.WakeMode | undefined
  let guardAt: number | undefined
  // Parent of every attempt's scope. As in the memory engine, scopes of
  // attempts that suspended stay open under it, so their finalizers and
  // resources last until the execution completes or an attempt defects.
  let executionScope = Scope.makeUnsafe()

  // The final attempt's scope has already closed with the real exit. Closing
  // the parent closes earlier attempts' scopes in reverse order with
  // `Exit.void`, so their superseded compensations are skipped. A fresh
  // parent is swapped in first: a later replay must not fork from a closed
  // scope, which would run its finalizers as soon as they are registered.
  const closeExecutionScope = Effect.suspend(() => {
    const closing = executionScope
    executionScope = Scope.makeUnsafe()
    return Scope.close(closing, Exit.void)
  })

  const detach = (promise: Promise<unknown>): void => {
    options.waitUntil(promise.then(() => undefined, () => undefined))
  }

  // As in the memory engine, only an explicit wake replays a failure suspension.
  const isUnwakeable = (result: string | undefined, mode: WorkflowStorage.WakeMode): boolean => {
    if (result === undefined) return false
    const parsed = parseResult(result)
    return parsed._tag === "Complete" || (mode === "automatic" && parsed.failed === true)
  }

  /**
   * Records a wake durably. A running attempt queues it and decides when it
   * settles, since its result may still become a failure suspension. Returns
   * whether a replay is now pending.
   */
  const requestWake = (mode: WorkflowStorage.WakeMode): boolean => {
    const row = loadExecution()
    if (row === undefined || WorkflowStorage.isComplete(row.result)) return false
    if (inflight === undefined && isUnwakeable(row.result, mode)) return false
    const pending = mergeWake(row.resumePending, mode)
    if (pending !== row.resumePending) WorkflowStorage.setResumePending(sql, pending)
    if (inflight !== undefined) resumeRequested = mergeWake(resumeRequested, mode)
    return true
  }

  // Only the owning attempt releases the handle; an earlier one may still be settling.
  const releaseInflight = (owner: Inflight["instance"] | undefined): void => {
    if (inflight?.instance !== owner) return
    inflight = undefined
    resumeRequested = undefined
  }

  // Derive the single alarm from current state so concurrent updates cannot
  // write a stale target, and keep an armed guard deadline until it fires.
  const syncAlarm = (): Promise<void> => {
    if (!hasTables) return options.alarm.deleteAlarm()
    const row = loadExecution()
    // A complete execution keeps its guard until every parent has its result,
    // and only then waits to expire.
    const complete = WorkflowStorage.isComplete(row?.result)
    const undelivered = complete && WorkflowStorage.hasParents(sql)
    const due = !complete
      ? WorkflowStorage.earliestClockWakeUp(sql)
      : undelivered
      ? undefined
      : expiresAt(retentions, row)
    const needsGuard = inflight !== undefined || undelivered ||
      (row?.resumePending !== undefined && !isUnwakeable(row.result, row.resumePending))
    guardAt = needsGuard ? guardAt ?? options.now() + resumeGuardMillis : undefined
    const target = Math.min(due ?? Infinity, guardAt ?? Infinity)
    return Number.isFinite(target) ? options.alarm.setAlarm(target) : options.alarm.deleteAlarm()
  }

  const deliverResult = (parent: WorkflowStorage.ParentRef, result: string) =>
    Effect.promise(() =>
      options.getStub(encodeName(parent.workflowName, parent.executionId))
        .deferredDone(childResultName(workflowName, executionId), result)
    ).pipe(
      Effect.sandbox,
      Effect.retry({ times: 5, schedule: Schedule.exponential(200) })
    )

  const logDeliveryFailure = (cause: Cause.Cause<unknown>) =>
    Effect.logError("Workflow result delivery to parent failed", cause)

  const deliverToParents = Effect.suspend(() => {
    const result = loadExecution()?.result
    if (result === undefined || !WorkflowStorage.isComplete(result)) return Effect.void
    const parents = WorkflowStorage.loadParents(sql)
    if (parents.length === 0) return Effect.void
    // Re-arm before sending so a crash or exhausted retries leave another attempt.
    return Effect.promise(syncAlarm).pipe(
      Effect.andThen(
        Effect.forEach(
          parents,
          (parent) =>
            deliverResult(parent, result).pipe(
              Effect.tap(() => Effect.sync(() => WorkflowStorage.deleteParent(sql, parent))),
              Effect.catchCause(logDeliveryFailure)
            ),
          { concurrency: "unbounded", discard: true }
        )
      ),
      // Clears the guard once every parent has the result, or keeps it for the rest.
      Effect.andThen(Effect.promise(syncAlarm))
    )
  })

  const completeAttempt = Effect.fnUntraced(function*(text: string, owner: Inflight["instance"] | undefined) {
    const hasParents = WorkflowStorage.hasParents(sql)
    // Arm before saving so a persisted completion always has a delivery wake.
    if (hasParents) yield* Effect.promise(syncAlarm)
    WorkflowStorage.saveCompletion(sql, text, options.now())
    releaseInflight(owner)
    if (hasParents) options.waitUntil(runPromise(deliverToParents))
    else yield* Effect.promise(syncAlarm)
    return text
  })

  // An attempt the machinery cannot finish (a defect with `CaptureDefects`
  // off, a payload that no longer decodes, a result that fails to encode, a
  // dying finalizer, a missing registration) completes the execution with the
  // defect, as `ClusterWorkflowEngine` stores an exhausted defect retry. The
  // object never rejects `run` for such a reason, so a caller can tell the
  // child's own defect from a transport failure, and a parent replaying a
  // discarded child finds the result instead of restarting it.
  const failAttempt = (cause: Cause.Cause<unknown>, owner?: Inflight["instance"]): Promise<string> =>
    runPromise(Effect.gen(function*() {
      yield* Effect.logError("Workflow execution failed", cause)
      const text = yield* encodeDefectResult(Cause.squash(cause))
      return yield* completeAttempt(text, owner)
    }))

  const startAttempt = (row: WorkflowStorage.ExecutionRow): Promise<string> => {
    const registration = workflows.get(workflowName)
    if (registration === undefined) {
      return failAttempt(Cause.die(new Error(`No workflow registered for name: ${workflowName}`)))
    }
    const workflow = registration.workflow
    const instance = WorkflowEngine.WorkflowInstance.initial(workflow, executionId, {
      scope: Scope.forkUnsafe(executionScope)
    })
    const execute = decodePayload(workflow, row.payload, registration.context).pipe(
      Effect.flatMap((payload) => registration.execute(payload, executionId) as Effect.Effect<unknown, unknown>),
      Effect.onExit((exit) => {
        const suspendOnFailure = Context.get(workflow.annotations, Workflow.SuspendOnFailure)
        if (!instance.suspended && !(suspendOnFailure && exit._tag === "Failure")) {
          return Effect.void
        }
        if (WorkflowStorage.loadDeferred(sql, InterruptSignalName) === undefined) {
          return Effect.void
        }
        instance.suspended = false
        instance.interrupted = true
        return Effect.withFiber<void>((fiber) => Effect.interruptible(Fiber.interrupt(fiber)))
      }),
      Workflow.intoResult,
      (effect) => deferredState.trackRun(instance, effect),
      Effect.flatMap((result) =>
        Effect.map(encodeResult(workflow, result, registration.context), (text) => ({ result, text }))
      ),
      Effect.provideService(DurableClock.InMemoryThreshold, Duration.zero),
      Effect.provideService(CurrentExecutionHandle, runtime)
    )
    const persist = ({ result, text }: {
      readonly result: Workflow.Result<unknown, unknown>
      readonly text: string
    }): Promise<string> =>
      runPromise(
        Effect.gen(function*() {
          // Stay in flight until the result is saved so a concurrent resume
          // queues behind this attempt instead of replaying alongside it.
          if (result._tag === "Complete") return yield* completeAttempt(text, instance)
          const replay = resumeRequested !== undefined && !isUnwakeable(text, resumeRequested)
            ? resumeRequested
            : undefined
          WorkflowStorage.saveSuspension(sql, text, replay)
          releaseInflight(instance)
          if (replay !== undefined) detach(startAttempt(row))
          else yield* Effect.promise(syncAlarm)
          return text
        })
      )
    const finish = (attempt: {
      readonly result: Workflow.Result<unknown, unknown>
      readonly text: string
    }): Promise<string> => {
      if (attempt.result._tag !== "Complete") return persist(attempt)
      // Close retained scopes before saving, so a durable completion never
      // has unrun finalizers. A dying finalizer fails the attempt instead.
      return runPromise(Effect.exit(closeExecutionScope)).then((closed) =>
        Exit.isSuccess(closed) ? persist(attempt) : failAttempt(closed.cause, instance)
      )
    }
    const fiber = runFork(execute)
    const settled = runPromise(Fiber.await(fiber)).then((exit) => {
      if (Exit.isSuccess(exit)) return finish(exit.value)
      if (Cause.hasInterruptsOnly(exit.cause) && (instance.interrupted || instance.suspended)) {
        // A hard interrupt (or a completion preempting the fiber after it
        // already produced its result) kills the fiber before it can encode;
        // synthesize the result from the instance state so it still persists.
        const result: Workflow.Result<unknown, unknown> = instance.interrupted
          ? new Workflow.Complete({ exit: exit as Exit.Exit<unknown, unknown> })
          : new Workflow.Suspended({})
        return runPromise(encodeResult(workflow, result, registration.context))
          .then((text) => finish({ result, text }))
      }
      // A defect ends every retained attempt; a replay starts in fresh scopes.
      // Stay in flight while closing so cleanup precedes any replay.
      return runPromise(Effect.exit(closeExecutionScope)).then((closed) =>
        failAttempt(Exit.isSuccess(closed) ? exit.cause : Cause.combine(exit.cause, closed.cause), instance)
      )
    })
    // A rejected save or alarm write must not leave this attempt in flight.
    const promise = settled.finally(() => releaseInflight(instance))
    inflight = { instance, fiber, promise }
    return promise
  }

  const run = (payload: string, opts: WorkflowRunOptions): Promise<string> => {
    let row = loadExecution()
    if (row === undefined) {
      ensureTables()
      WorkflowStorage.createExecution(sql, workflowName, executionId, payload)
      row = {
        workflowName,
        executionId,
        payload,
        result: undefined,
        resumePending: undefined,
        completedAt: 0
      }
    }
    if (opts.parent !== undefined && !WorkflowStorage.isComplete(row.result)) {
      WorkflowStorage.addParent(sql, opts.parent)
    }
    if (inflight !== undefined) return opts.discard ? Promise.resolve("") : inflight.promise
    // Returned to a discarding caller too: a parent keeps a completed result.
    if (row.result !== undefined) return Promise.resolve(row.result)
    // The attempt stays pending under the guard alarm until it persists a
    // result, so an attempt lost with this object is replayed even when no
    // caller awaits it.
    WorkflowStorage.setResumePending(sql, mergeWake(row.resumePending, "automatic"))
    const attempt = startAttempt(row)
    const armed = syncAlarm()
    if (opts.discard) {
      detach(attempt)
      return armed.then(() => "")
    }
    return Promise.all([attempt, armed]).then(([text]) => text)
  }

  const startPending = (): void => {
    const row = loadExecution()
    if (row === undefined || row.resumePending === undefined || inflight !== undefined) return
    if (isUnwakeable(row.result, row.resumePending)) return
    detach(startAttempt(row))
  }

  const resume = (mode: WorkflowStorage.WakeMode = "explicit"): Promise<void> => {
    if (!requestWake(mode)) return Promise.resolve()
    // Persist and guard the resume before acknowledging it, so an abort after
    // the RPC returns is still recovered.
    return syncAlarm().then(startPending)
  }

  const completeDeferred = (
    deferredName: string,
    exitText: string,
    mode: WorkflowStorage.WakeMode
  ): Promise<void> => {
    ensureTables()
    if (!WorkflowStorage.saveDeferred(sql, deferredName, exitText)) return Promise.resolve()
    // Persisted with the exit in the same write batch: if this wake is lost
    // before the replay finishes, the next wake (or the guard alarm) replays
    // the execution. The in-flight request is set synchronously so a settling
    // attempt cannot clear the pending resume without a restart.
    if (!requestWake(mode)) return Promise.resolve()
    return syncAlarm()
      .then(() => runPromise(deferredState.deferredDone(executionId, deferredName)))
      .then(() => resume(mode))
  }

  const deferredDone = (deferredName: string, exitText: string): Promise<void> => {
    if (deferredName.startsWith(childResultPrefix)) {
      // A parent that finished or expired never replays, so it must not keep
      // the result, nor recreate its tables for it.
      const row = loadExecution()
      if (row === undefined || WorkflowStorage.isComplete(row.result)) return Promise.resolve()
    }
    return completeDeferred(deferredName, exitText, "automatic")
  }

  // The caller belongs to the run this wake interrupts, so awaiting that run
  // would wait on the caller's own cleanup. As in the memory engine, the wake
  // starts on a separate fiber after the caller continues.
  const completeOwnDeferred = (deferredName: string, exitText: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (!WorkflowStorage.saveDeferred(sql, deferredName, exitText) || !requestWake("automatic")) {
        return Effect.void
      }
      const wake = deferredState.deferredDone(executionId, deferredName).pipe(
        Effect.andThen(
          Effect.suspend(() => inflight === undefined ? Effect.promise(() => resume("automatic")) : Effect.void)
        )
      )
      return Effect.promise(syncAlarm).pipe(
        Effect.andThen(Effect.forkDetach(wake)),
        Effect.flatMap((fiber) => Effect.sync(() => detach(runPromise(Fiber.await(fiber)))))
      )
    })

  const interrupt = (): Promise<void> => {
    const row = loadExecution()
    if (row === undefined || WorkflowStorage.isComplete(row.result)) return Promise.resolve()
    return voidExitText().then((exitText) => completeDeferred(InterruptSignalName, exitText, "explicit"))
  }

  const interruptUnsafe = (): Promise<void> => {
    const current = inflight
    const signalled = interrupt()
    if (current === undefined) return signalled
    current.instance.interrupted = true
    return signalled
      .then(() => runPromise(Fiber.interrupt(current.fiber)))
      .then(() => undefined)
  }

  const scheduleClock = (clockName: string, deferredName: string, wakeUp: number): Promise<void> => {
    ensureTables()
    return WorkflowStorage.saveClock(sql, clockName, deferredName, wakeUp) ? syncAlarm() : Promise.resolve()
  }

  const isExpired = (): boolean => {
    const at = expiresAt(retentions, loadExecution())
    return at !== undefined && at <= options.now() && inflight === undefined && !WorkflowStorage.hasParents(sql)
  }

  const runAlarm = (): Promise<void> => {
    if (!hasTables) return Promise.resolve()
    if (isExpired()) {
      // Older compatibility dates keep the alarm through `deleteAll`.
      const deleted = Promise.all([options.alarm.deleteAlarm(), options.deleteAll()])
      hasTables = false
      return deleted.then(() => undefined)
    }
    return voidExitText().then((voidExit) => {
      // A guard that fired is spent, so the next sync renews it if still needed.
      if (guardAt !== undefined && guardAt <= options.now()) guardAt = undefined
      const completed = WorkflowStorage.dueClocks(sql, options.now()).filter((clock) => {
        WorkflowStorage.markClockFired(sql, clock.name)
        return WorkflowStorage.saveDeferred(sql, clock.deferredName, voidExit)
      })
      if (completed.length > 0) requestWake("automatic")
      return runPromise(Effect.forEach(
        completed,
        (clock) => deferredState.deferredDone(executionId, clock.deferredName),
        { discard: true }
      )).then(() => {
        const row = loadExecution()
        const mode = row?.resumePending
        const pending = mode !== undefined && !isUnwakeable(row?.result, mode)
        // A live attempt is not lost: only re-arm the guard. Requesting a wake
        // would replay the attempt once it suspends, for no reason.
        return (pending && inflight === undefined ? resume(mode) : Promise.resolve()).then(syncAlarm)
      })
    }).then(() => runPromise(deliverToParents)).then(() => undefined)
  }

  const runtime: WorkflowRuntime = {
    executionId,
    run,
    poll: () => Promise.resolve(loadExecution()?.result),
    resume,
    interrupt,
    interruptUnsafe,
    deferredDone,
    scheduleClock,
    runAlarm,
    loadActivity: (key) => WorkflowStorage.loadActivity(sql, key),
    saveActivity: (key, exit) => WorkflowStorage.saveActivity(sql, key, exit),
    loadDeferred: (deferredName) => WorkflowStorage.loadDeferred(sql, deferredName),
    saveDeferred: (deferredName, exit) => {
      WorkflowStorage.saveDeferred(sql, deferredName, exit)
    },
    completeOwnDeferred
  }

  // Self-heal on wake: a resume recorded by deferredDone but lost with the
  // previous isolate replays now instead of waiting for external contact.
  const pending = loadExecution()?.resumePending
  if (pending !== undefined) {
    void resume(pending)
  }

  return runtime
}
