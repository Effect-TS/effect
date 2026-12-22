/**
 * The cluster workflow engine runs durable workflows on top of cluster sharding
 * and message storage. It adapts `WorkflowEngine.WorkflowEngine` so workflow
 * executions, activities, deferred completions, resumes, interrupts, and durable
 * clock wakeups are represented as persisted cluster entity messages.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import * as DateTime from "../DateTime.ts"
import * as Deferred from "../Deferred.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as Headers from "../http/Headers.ts"
import * as Latch from "../Latch.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as PrimaryKey from "../PrimaryKey.ts"
import * as RcMap from "../RcMap.ts"
import type * as Record from "../Record.ts"
import * as Rpc from "../rpc/Rpc.ts"
import { ClientAbort } from "../rpc/RpcSchema.ts"
import * as Schedule from "../Schedule.ts"
import * as Schema from "../Schema.ts"
import * as Scope from "../Scope.ts"
import * as Semaphore from "../Semaphore.ts"
import * as Activity from "../workflow/Activity.ts"
import * as DurableClock from "../workflow/DurableClock.ts"
import * as DurableDeferred from "../workflow/DurableDeferred.ts"
import { RetryingExecution } from "../workflow/internal/retry.ts"
import { markScopeAbandoned, reuseOrForkScope } from "../workflow/internal/scope.ts"
import * as Workflow from "../workflow/Workflow.ts"
import * as WorkflowEngine from "../workflow/WorkflowEngine.ts"
import * as ClusterSchema from "./ClusterSchema.ts"
import * as DeliverAt from "./DeliverAt.ts"
import * as Entity from "./Entity.ts"
import * as EntityAddress from "./EntityAddress.ts"
import * as EntityId from "./EntityId.ts"
import * as EntityType from "./EntityType.ts"
import * as Envelope from "./Envelope.ts"
import * as ClusterAbandon from "./internal/clusterAbandon.ts"
import { CurrentActivationScope, CurrentRetirementLatch } from "./internal/entityActivation.ts"
import { RequestPersisted } from "./internal/requestPersisted.ts"
import * as Message from "./Message.ts"
import { MessageStorage } from "./MessageStorage.ts"
import type { WithExitEncoded } from "./Reply.ts"
import * as Reply from "./Reply.ts"
import * as ShardId from "./ShardId.ts"
import * as Sharding from "./Sharding.ts"
import * as Singleton from "./Singleton.ts"
import * as Snowflake from "./Snowflake.ts"

/**
 * Creates a `WorkflowEngine` implementation backed by cluster sharding and
 * message storage.
 *
 * **Details**
 *
 * Workflow executions, activities, deferred completions, resumes, interrupts,
 * and durable clock wakeups are coordinated through persisted cluster entities.
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const make = Effect.gen(function*() {
  const sharding = yield* Sharding.Sharding
  const storage = yield* MessageStorage

  const workflows = new Map<string, Workflow.Any>()
  const entities = new Map<
    string,
    Entity.Entity<
      string,
      | Rpc.Rpc<
        "run",
        Schema.Struct<
          Record<
            typeof payloadParentKey,
            Schema.optional<
              Schema.Struct<{
                workflowName: typeof Schema.String
                executionId: typeof Schema.String
              }>
            >
          >
        >,
        Schema.declare<Workflow.Result<any, any>>
      >
      | Rpc.Rpc<"deferred", Schema.Struct<{ name: typeof Schema.String; exit: typeof ExitUnknown }>, typeof ExitUnknown>
      | Rpc.Rpc<
        "activity",
        Schema.Struct<
          { name: typeof Schema.String; attempt: typeof Schema.Int; withTransaction: typeof Schema.Boolean }
        >,
        Schema.declare<Workflow.Result<any, any>>
      >
      | typeof ResumeRpc
      | typeof ParentRpc
    >
  >()
  const partialEntities = new Map<
    string,
    Entity.Entity<
      string,
      | Rpc.Rpc<"deferred", Schema.Struct<{ name: typeof Schema.String; exit: typeof ExitUnknown }>, typeof ExitUnknown>
      | Rpc.Rpc<
        "activity",
        Schema.Struct<{ name: typeof Schema.String; attempt: typeof Schema.Int }>,
        Schema.declare<Workflow.Result<any, any>>
      >
    >
  >()
  const ensureEntity = (workflow: Workflow.Any) => {
    let entity = entities.get(workflow._tag)
    if (!entity) {
      entity = makeWorkflowEntity(workflow) as any
      workflows.set(workflow._tag, workflow)
      entities.set(workflow._tag, entity as any)
    }
    return entity!
  }
  const ensurePartialEntity = (workflowName: string) => {
    let entity = partialEntities.get(workflowName)
    if (!entity) {
      entity = makePartialWorkflowEntity(workflowName) as any
      partialEntities.set(workflowName, entity as any)
    }
    return entity!
  }

  // Scoped to the waiting caller; `result` holds the handler's last outcome.
  const activities = new Map<string, ActivityRegistration>()
  const deferredState = WorkflowEngine.makeDeferredState()
  // Rebuilds share an activation; overlapping activations have separate results.
  // Weak keys do not retain scopes, but contexts captured by clients, activities,
  // or finalizers can keep a closed scope (and its results) reachable until later.
  const pendingByActivation = new WeakMap<Scope.Scope, ActivationState>()
  // Closes the scopes retained by suspended runs. The latest run already closed
  // its own scope with its real exit, so earlier finalizers observe success and
  // skip superseded compensations. Abandonment releases owner-local resources
  // without running durable finalizers, so the run can replay elsewhere.
  const closeRuns = (state: ActivationState, abandoned: boolean) =>
    Effect.suspend(() => {
      const scope = state.scope
      if (abandoned) {
        markScopeAbandoned(scope)
      }
      state.scope = Scope.makeUnsafe()
      return Scope.close(scope, Exit.void)
    })
  const clients = yield* RcMap.make({
    lookup: Effect.fnUntraced(function*(workflowName: string) {
      const entity = entities.get(workflowName)
      if (!entity) {
        return yield* Effect.die(`Workflow ${workflowName} not registered`)
      }
      yield* RcMap.invalidate(clientsPartial, workflowName)
      return yield* entity.client
    }),
    idleTimeToLive: "5 minutes"
  })
  const clientsPartial = yield* RcMap.make({
    lookup: Effect.fnUntraced(function*(workflowName: string) {
      const entity = entities.get(workflowName) ?? ensurePartialEntity(workflowName)
      return yield* entity.client
    }),
    idleTimeToLive: "5 minutes"
  })
  const shardGroupFor = (workflow: Workflow.Any, executionId: string) =>
    Context.get(workflow.annotations, ClusterSchema.ShardGroup)(executionId as EntityId.EntityId)
  const entityAddress = (entityType: string, executionId: string, shardGroup: string) => {
    const entityId = EntityId.make(executionId)
    return EntityAddress.make({
      entityType: EntityType.make(entityType),
      entityId,
      shardId: sharding.getShardId(entityId, shardGroup)
    })
  }
  const entityAddressFor = (options: {
    readonly workflow: Workflow.Any
    readonly entityType: string
    readonly executionId: string
  }) => entityAddress(options.entityType, options.executionId, shardGroupFor(options.workflow, options.executionId))

  const sendDiscard = Effect.fnUntraced(function*(options: {
    readonly rpc: Rpc.AnyWithProps
    readonly address: EntityAddress.EntityAddress
    readonly payload: unknown
  }) {
    const payload = (options.rpc.payloadSchema as any).make(options.payload)
    const span = yield* Effect.orDie(Effect.currentSpan)
    const envelope = Envelope.makeRequest<any>({
      requestId: yield* sharding.getSnowflake,
      address: options.address,
      tag: options.rpc._tag as any,
      payload,
      headers: Headers.empty,
      traceId: span.traceId,
      spanId: span.spanId,
      sampled: span.sampled
    })
    yield* sharding.sendOutgoing(
      new Message.OutgoingRequest({
        envelope,
        context: Context.empty() as Context.Context<any>,
        lastReceivedReply: Option.none(),
        rpc: options.rpc,
        respond: () => Effect.void,
        annotations: Context.get(options.rpc.annotations, ClusterSchema.Dynamic)(
          options.rpc.annotations,
          envelope as any
        )
      }),
      true
    )
  })

  const requestIdFor = Effect.fnUntraced(function*(options: {
    readonly workflow: Workflow.Any
    readonly entityType: string
    readonly executionId: string
    readonly tag: string
    readonly id: string
  }) {
    const address = entityAddressFor(options)
    return yield* storage.requestIdForPrimaryKey({ address, tag: options.tag, id: options.id })
  })

  const replyForRequestId = (requestId: Snowflake.Snowflake) => storedReply(storage, requestId)

  const requestReply = Effect.fnUntraced(function*(options: {
    readonly workflow: Workflow.Any
    readonly entityType: string
    readonly executionId: string
    readonly tag: string
    readonly id: string
  }) {
    const requestId = yield* requestIdFor(options)
    if (Option.isNone(requestId)) {
      return Option.none<WithExitEncoded<Workflow.ResultEncoded<any, any>>>()
    }
    return yield* replyForRequestId(requestId.value)
  })

  const runReply = (workflow: Workflow.Any, executionId: string) =>
    requestReply({ workflow, entityType: `Workflow/${workflow._tag}`, executionId, tag: "run", id: "" })

  const decodeRunReply = Effect.fnUntraced(function*(
    workflow: Workflow.Any,
    reply: WithExitEncoded<Workflow.ResultEncoded<any, any>>
  ) {
    const exitSchema = Schema.toCodecJson(Rpc.exitSchema(ensureEntity(workflow).protocol.requests.get("run")!))
    const exit = yield* (Schema.decodeUnknownEffect(exitSchema)(reply.exit) as Effect.Effect<
      Exit.Exit<any, any>,
      Schema.SchemaError
    >)
    return yield* exit
  })

  const resetActivityAttempt = Effect.fnUntraced(
    function*(options: {
      readonly workflow: Workflow.Any
      readonly executionId: string
      readonly activity: Activity.Any
      readonly attempt: number
    }) {
      const requestId = yield* requestIdFor({
        workflow: options.workflow,
        entityType: `Workflow/${options.workflow._tag}`,
        executionId: options.executionId,
        tag: "activity",
        id: activityPrimaryKey(options.activity.name, options.attempt)
      })
      if (Option.isNone(requestId)) return
      // Reset only the Suspended reply this runner saw. If another runner has
      // stored a newer reply, storage skips the reset and the caller reads it.
      const reply = yield* replyForRequestId(requestId.value)
      if (Option.isNone(reply) || !isSuspendedReply(reply.value)) return
      yield* sharding.reset(requestId.value, { expectedReplyId: Snowflake.Snowflake(reply.value.id) })
    },
    Effect.retry({
      times: 3,
      schedule: Schedule.exponential(250)
    }),
    Effect.orDie
  )

  const clearClock = Effect.fnUntraced(function*(options: {
    readonly workflow: Workflow.Any
    readonly executionId: string
  }) {
    yield* storage.clearAddress(entityAddressFor({ ...options, entityType: ClockEntity.type }))
  })

  const resume = Effect.fnUntraced(function*(
    workflow: Workflow.Any,
    executionId: string,
    mode: WakeMode,
    pending?: ActivationState
  ) {
    const maybeReply = yield* runReply(workflow, executionId)
    // Before an activation's first run, a stored reply is older than every
    // result it has cached, so the cache belongs to that run.
    if (pending && Option.isSome(maybeReply)) pending.runId ??= Snowflake.Snowflake(maybeReply.value.requestId)

    const maybeSuspended = Option.filter(maybeReply, isSuspendedReply)

    if (Option.isNone(maybeSuspended)) return
    // Replies without `failed` retain automatic wakes for compatibility.
    if (mode === "automatic" && isFailedReply(maybeSuspended.value)) return
    if (
      !(yield* sharding.reset(
        Snowflake.Snowflake(maybeSuspended.value.requestId),
        { expectedReplyId: Snowflake.Snowflake(maybeSuspended.value.id) }
      ))
    ) {
      return yield* Effect.fail(new Error("Failed to reset workflow run"))
    }
    yield* sharding.pollStorage
  })

  // Activations load a persisted interrupt when they start, so the per-call
  // check reads only memory.
  const interruptPending = (instance: WorkflowEngine.WorkflowInstance["Service"]) =>
    Effect.map(Effect.serviceOption(CurrentActivationScope), (activation) => {
      const pending = Option.isSome(activation) ? pendingByActivation.get(activation.value) : undefined
      return pending?.workflowName === instance.workflow._tag && pending.executionId === instance.executionId &&
        pending.results.has(InterruptSignal.name)
    })

  // Records that `parent` replays this child's stored result, so `retention`
  // keeps the child until the parent finishes. The reference is marked
  // detached, so the child does not wake the parent. Returns `false` if the
  // child is not stored, or with `settledOnly` if it has not settled.
  const keepForParent = Effect.fnUntraced(function*(
    workflow: Workflow.Any,
    executionId: string,
    parent: ParentRef,
    settledOnly: boolean
  ) {
    const address = entityAddressFor({ workflow, entityType: `Workflow/${workflow._tag}`, executionId })
    const [run] = yield* storage.requestsForAddress({ address, tag: "run" })
    if (!run) return false
    if (settledOnly && !isRunSettled(yield* replyForRequestId(Snowflake.Snowflake(run.requestId)))) return false
    const first = payloadParent(run)
    if (first && sameParent(first, parent)) return true
    const reference: ParentRef = { ...parent, detached: true }
    for (const ref of [parent, reference]) {
      const existing = yield* storage.requestIdForPrimaryKey({ address, tag: "parent", id: parentPrimaryKey(ref) })
      if (Option.isSome(existing)) return true
    }
    yield* sendDiscard({ rpc: ParentRpc, address, payload: reference })
    return true
  })

  const sendResumeParent = Effect.fnUntraced(function*(parent: ParentRef, child: ParentRef) {
    // Parents saved before `shardGroup` existed, or in the default group, omit it.
    const workflow = workflows.get(parent.workflowName)
    const address = entityAddress(
      `Workflow/${parent.workflowName}`,
      parent.executionId,
      parent.shardGroup ?? (workflow ? shardGroupFor(workflow, parent.executionId) : "default")
    )
    // Retention deleted the finished parent, and would never delete this wake.
    if (Option.isNone(yield* storage.requestIdForPrimaryKey({ address, tag: "run", id: "" }))) return
    const requestId = yield* storage.requestIdForPrimaryKey({
      address,
      tag: "resume",
      id: child.executionId
    })
    if (Option.isNone(requestId)) {
      return yield* sendDiscard({
        rpc: ResumeRpc,
        address,
        payload: {
          childExecutionId: child.executionId,
          childWorkflowName: child.workflowName,
          childShardGroup: child.shardGroup
        }
      })
    }
    const reply = yield* replyForRequestId(requestId.value)
    if (Option.isNone(reply)) return
    yield* sharding.reset(requestId.value, { expectedReplyId: Snowflake.Snowflake(reply.value.id) })
  })

  // Older wakes do not name the child's workflow and proceed immediately.
  // While the child's result is unsettled, schedule a delayed follow-up wake
  // and release this request so the parent's mailbox stays open.
  const childResultReady = (
    workflow: Workflow.Any,
    address: EntityAddress.EntityAddress,
    executionId: string,
    payload: ResumePayload,
    retired?: Latch.Latch
  ) => {
    if (payload.childWorkflowName === undefined || payload.childExecutionId === undefined) {
      return Effect.succeed(true)
    }
    const childExecutionId = payload.childExecutionId
    const childWorkflowName = payload.childWorkflowName
    const childAddress = entityAddress(
      `Workflow/${childWorkflowName}`,
      childExecutionId,
      payload.childShardGroup ?? "default"
    )
    const check = Effect.interruptible(
      Effect.gen(function*() {
        const requestId = yield* storage.requestIdForPrimaryKey({ address: childAddress, tag: "run", id: "" })
        if (Option.isNone(requestId)) return true
        if (isRunSettled(yield* replyForRequestId(requestId.value))) return true
        if (isRunSettled(yield* runReply(workflow, executionId))) return false
        let attempt = (payload.attempt ?? 0) + 1
        while (true) {
          const id = `${childExecutionId}:${attempt}`
          const existing = yield* storage.requestIdForPrimaryKey({ address, tag: "resume", id })
          if (Option.isNone(existing)) break
          if (Option.isNone(yield* replyForRequestId(existing.value))) return false
          attempt++
        }
        const now = yield* DateTime.now
        const delay = Math.min(Math.ceil(200 * 1.5 ** (attempt - 1)), 60_000)
        yield* sendDiscard({
          rpc: ResumeRpc,
          address,
          payload: {
            childExecutionId,
            childWorkflowName,
            childShardGroup: payload.childShardGroup,
            deliverAt: DateTime.mapEpochMillis(DateTime.addDuration(now, Duration.millis(delay)), Math.ceil),
            attempt
          }
        })
        return false
      }).pipe(Effect.retry(retryPolicy), Effect.orDie)
    )
    if (!retired) return check
    return Effect.flatMap(
      Effect.raceFirst(
        Effect.as(Effect.interruptible(retired.await), Option.none<boolean>()),
        Effect.map(check, Option.some)
      ),
      Option.match({ onNone: () => ClusterAbandon.interrupt, onSome: Effect.succeed })
    )
  }

  // Subscribe to the run's next reply before reading storage, so a reply
  // cannot fall between the read and the subscription. Returns `true` when the
  // stored reply already settles the wait, `false` when a new reply arrived.
  const awaitRunReply = Effect.fnUntraced(function*(
    workflow: Workflow.Any,
    request: Envelope.Request<any>,
    isSettled: (reply: WithExitEncoded<Workflow.ResultEncoded<any, any>>) => boolean
  ) {
    const waiter = yield* storage.registerReplyHandler(
      new Message.OutgoingRequest<any>({
        envelope: request,
        context: Context.empty() as Context.Context<any>,
        rpc: ensureEntity(workflow).protocol.requests.get("run")!,
        lastReceivedReply: Option.none(),
        respond: () => Effect.void,
        annotations: Context.empty()
      })
    ).pipe(Effect.forkScoped({ startImmediately: true }))
    const reply = yield* replyForRequestId(request.requestId)
    if (Option.isSome(reply)) {
      if (isSettled(reply.value)) return true
    } else {
      // Retention deleted the run, so no reply will arrive.
      const stored = yield* storage.requestIdForPrimaryKey({ address: request.address, tag: "run", id: "" })
      if (Option.isNone(stored) || stored.value !== request.requestId) return true
    }
    yield* Fiber.join(waiter)
    return false
  }, Effect.scoped)

  // A child or deferred may complete while a run is still unwinding. Wait for
  // the run's reply so the wake cannot fall between the run's last read and
  // its suspended reply.
  const waitForRunReply = (workflow: Workflow.Any, request: Entity.Request<any>) =>
    awaitRunReply(workflow, request, () => true).pipe(
      Effect.asVoid,
      Effect.catchTag("EntityNotAssignedToRunner", () => ClusterAbandon.interrupt),
      Effect.catchCause((cause) => ClusterAbandon.isCause(cause) ? ClusterAbandon.interrupt : Effect.failCause(cause))
    )

  // Wake an external caller once its run publishes a reply other than
  // `Suspended`. Replies are only observed on the runner that saves them, so
  // callers on other runners, and any failure here, leave delivery to the
  // caller's retry schedule.
  const awaitComplete = Effect.fnUntraced(function*(workflow: Workflow.Any, executionId: string) {
    const address = entityAddressFor({ workflow, entityType: `Workflow/${workflow._tag}`, executionId })
    if (!sharding.hasShardId(address.shardId)) return yield* Effect.never
    const requestId = yield* storage.requestIdForPrimaryKey({ address, tag: "run", id: "" })
    if (Option.isNone(requestId)) return yield* Effect.never
    const request = Envelope.makeRequest<any>({
      requestId: requestId.value,
      address,
      tag: "run",
      payload: {},
      headers: Headers.empty
    })
    // A replay that suspends again re-arms the wait, so it does not spend a
    // step of the caller's retry schedule.
    let settled = false
    while (!settled) {
      settled = yield* awaitRunReply(workflow, request, (reply) => !isSuspendedReply(reply))
    }
  }, Effect.catchCause(() => Effect.never))

  const interrupt = Effect.fnUntraced(
    function*(workflow: Workflow.Any, executionId: string) {
      ensureEntity(workflow)
      const requestId = yield* requestIdFor({
        workflow,
        entityType: `Workflow/${workflow._tag}`,
        executionId,
        tag: "run",
        id: ""
      })
      if (Option.isNone(requestId)) {
        return Option.none()
      }
      const reply = yield* replyForRequestId(requestId.value)

      if (isRunSettled(reply)) {
        return Option.none()
      }

      yield* engine.deferredDone(InterruptSignal, {
        workflowName: workflow._tag,
        executionId,
        deferredName: InterruptSignal.name,
        exit: Exit.void
      })

      return requestId
    },
    retryPersistenceBounded
  )

  const storedDeferred = Effect.fnUntraced(function*(workflow: Workflow.Any, executionId: string, name: string) {
    const requestId = yield* requestIdFor({
      workflow,
      entityType: `Workflow/${workflow._tag}`,
      executionId,
      tag: "deferred",
      id: name
    })
    if (Option.isNone(requestId)) {
      return Option.none<Exit.Exit<unknown, unknown>>()
    }
    const reply = yield* replyForRequestId(requestId.value)
    if (Option.isSome(reply)) {
      return Option.some(deferredReplyExit(reply.value))
    }
    // The first completion saved under the deferred name wins, so a
    // request the owner has not processed yet already holds the result.
    const [request] = yield* storage.unprocessedMessagesById([requestId.value])
    if (request?.envelope._tag === "Request") {
      return Option.some(decodeDeferredPayload(request.envelope.payload).exit)
    }
    // It was processed after the first read, so its reply is stored now.
    return Option.map(yield* replyForRequestId(requestId.value), deferredReplyExit)
  })

  const engine = WorkflowEngine.makeUnsafe({
    register: (workflow, execute) =>
      Effect.suspend(() => {
        const existing = workflows.get(workflow._tag)
        const registration = sharding.registerEntity(
          ensureEntity(workflow),
          Effect.gen(function*() {
            const address = yield* Entity.CurrentAddress
            const executionId = address.entityId
            const activation = yield* CurrentActivationScope
            const self: ParentRef = {
              workflowName: workflow._tag,
              executionId,
              ...(address.shardId.group === "default" ? undefined : { shardGroup: address.shardId.group })
            }
            let pending = pendingByActivation.get(activation)
            if (!pending) {
              const results = new Map<string, Exit.Exit<unknown, unknown>>()
              // A new owner must see an interrupt persisted before it took over.
              // Publish the cache only once loaded, so a retried build repeats
              // a failed lookup.
              const interrupt = yield* Effect.orDie(requestReply({
                workflow,
                entityType: `Workflow/${workflow._tag}`,
                executionId,
                tag: "deferred",
                id: InterruptSignal.name
              }))
              if (Option.isSome(interrupt)) {
                const decoded = decodeDeferredWithExit(interrupt.value as any)
                results.set(
                  InterruptSignal.name,
                  (decoded.exit._tag === "Success" ? decoded.exit.value : decoded.exit) as Exit.Exit<unknown, unknown>
                )
              }
              const retired = Option.getOrUndefined(yield* Effect.serviceOption(CurrentRetirementLatch))
              pending = {
                workflowName: workflow._tag,
                executionId,
                results,
                scope: Scope.makeUnsafe(),
                retired,
                idle: Latch.makeUnsafe(true),
                executing: 0,
                runId: undefined
              }
              yield* Scope.addFinalizer(activation, closeRuns(pending, true))
              pendingByActivation.set(activation, pending)
            }
            // Retain awaited names through reply persistence, including suspension.
            // Replays reuse the request id but track a fresh set of awaits.
            let currentRun: {
              readonly request: Entity.Request<any>
              readonly instance: WorkflowEngine.WorkflowInstance["Service"]
              // Activity awaits must wake the run after suspension without preempting it.
              readonly activityAwaits: Map<string, number>
              // Set once the exiting run starts listing its parents, so a later
              // `parent` registration waits for the reply and wakes its own parent.
              completing: boolean
            } | undefined
            // Concurrent automatic wakes share one wait for the current run to
            // publish its reply. Explicit wakes cannot be dropped, because an
            // automatic wake skips the reset of a failure suspension, so they
            // wait outside the gate. Operator resume does not use the gate.
            const resumeGate = Semaphore.makeUnsafe(1)
            const waitForCurrentRunReply = Effect.suspend(() =>
              currentRun ? waitForRunReply(workflow, currentRun.request) : Effect.void
            )
            const resumeCurrentRun = (mode: WakeMode) =>
              ensureSuccess(
                mode === "explicit"
                  ? Effect.andThen(waitForCurrentRunReply, resume(workflow, executionId, mode, pending))
                  : resumeGate.withPermitsIfAvailable(1)(waitForCurrentRunReply).pipe(
                    // Release the gate before reset can start another run, so later
                    // completions can wake that replay.
                    Effect.flatMap((waited) =>
                      Option.isSome(waited) ? resume(workflow, executionId, mode, pending) : Effect.void
                    )
                  )
              )
            // An asynchronous reply releases the RPC concurrency permit while
            // the effect waits; the pending request still occupies mailbox capacity.
            // The activation owns the fiber so it survives handler rebuilds,
            // but activation shutdown still interrupts it for durable redelivery.
            const forkReply = <A>(effect: Effect.Effect<A>) => {
              const reply = Deferred.makeUnsafe<A>()
              return effect.pipe(
                Deferred.into(reply),
                Effect.forkIn(activation, { startImmediately: true }),
                Effect.as(reply)
              )
            }
            // The cache may hold signals of an execution that retention has since
            // deleted. Awaits read any other missing result from storage.
            const reloadResults = Effect.gen(function*() {
              pending.results.clear()
              const interrupt = yield* retryPersistence(storedDeferred(workflow, executionId, InterruptSignal.name))
              if (Option.isSome(interrupt)) pending.results.set(InterruptSignal.name, interrupt.value)
            })
            return {
              run: (request: Entity.Request<any>) => {
                const reload = pending.runId !== request.requestId && pending.results.size > 0
                pending.runId = request.requestId
                // A superseded instance retained by a finalizer no longer needs its wait sets.
                currentRun?.instance.awaitedDeferreds.clear()
                currentRun?.instance.completedDeferreds.clear()
                const instance = WorkflowEngine.WorkflowInstance.initial(workflow, executionId, {
                  scope: reuseOrForkScope(currentRun?.instance.scope, pending.scope)
                })
                const current = { request, instance, activityAwaits: new Map<string, number>(), completing: false }
                currentRun = current
                const parent = payloadParent(request)
                const run = execute(workflow.payloadSchema.make(request.payload) as object, executionId).pipe(
                  Effect.onExit((exit) => {
                    const suspendOnFailure = Context.get(workflow.annotations, Workflow.SuspendOnFailure)
                    // An annotated cluster abandonment means this owner can no
                    // longer finish the run. Do not resume the parent, but
                    // still allow a pending durable interrupt to take effect.
                    instance.abandoned ||= exit._tag === "Failure" && ClusterAbandon.isCause(exit.cause)
                    if (instance.abandoned) {
                      instance.suspended = false
                    }
                    // Abandoned runs never wake parents; another owner replays them.
                    const resumeParent = instance.abandoned ? Effect.void : ensureSuccess(Effect.gen(function*() {
                      current.completing = true
                      const parents = (yield* storage.requestsForAddress({ address, tag: "parent" }))
                        .map((registration) => registration.payload as ParentRef)
                        .filter((ref) => !ref.detached)
                      // Registrations are unique by parent; only an older caller's payload parent can repeat one.
                      if (parent && !parent.detached && !parents.some((ref) => sameParent(ref, parent))) {
                        parents.push(parent)
                      }
                      for (const ref of parents) {
                        yield* sendResumeParent(ref, self)
                      }
                    }))
                    if (
                      !instance.suspended &&
                      !instance.abandoned &&
                      !(suspendOnFailure && exit._tag === "Failure")
                    ) {
                      if (exit._tag === "Success" || !Cause.hasInterruptsOnly(exit.cause)) {
                        return resumeParent
                      }
                      // `interruptUnsafe` cuts the run off without a result and
                      // its replay applies the interrupt. Retain the scope like a
                      // suspended run, so `closeRuns` supersedes it and only the
                      // final run's compensations observe the interrupt.
                      return engine.deferredResult(InterruptSignal).pipe(
                        Effect.flatMap((maybeExit) => {
                          if (Option.isNone(maybeExit)) {
                            return resumeParent
                          }
                          instance.suspended = true
                          return Effect.void
                        }),
                        Effect.orDie
                      )
                    }
                    return engine.deferredResult(InterruptSignal).pipe(
                      Effect.flatMap((maybeExit) => {
                        if (Option.isNone(maybeExit)) {
                          return Effect.void
                        }
                        instance.suspended = false
                        instance.interrupted = true
                        // The interrupt completes the run, so wake the parent
                        // to observe it.
                        return Effect.ignore(clearClock({ workflow, executionId })).pipe(
                          Effect.andThen(resumeParent),
                          Effect.andThen(
                            Effect.withFiber<void>((fiber) => Effect.interruptible(Fiber.interrupt(fiber)))
                          )
                        )
                      }),
                      Effect.orDie
                    )
                  }),
                  // Deferred wakes interrupt only the body, so `intoResult` still reports `Suspended`.
                  (effect) => deferredState.trackRun(instance, effect),
                  Workflow.intoResult,
                  Effect.onExit((exit) =>
                    Exit.isSuccess(exit) && exit.value._tag === "Suspended"
                      ? Effect.void
                      : closeRuns(pending, instance.abandoned)
                  ),
                  Effect.provideService(WorkflowEngine.WorkflowInstance, instance),
                  // Request middleware and local callers may carry another entity's context.
                  Effect.provideService(CurrentActivationScope, activation)
                ) as any
                return reload ? Effect.andThen(reloadResults, run) : run
              },

              activity(request: Entity.Request<any>) {
                const payload = request.payload as { name: string; attempt: number; withTransaction: boolean }
                const activityId = activityRegistrationKey(executionId, payload.name, payload.attempt)
                const instance = WorkflowEngine.WorkflowInstance.initial(workflow, executionId, {
                  awaitedDeferreds: currentRun?.activityAwaits
                })
                const entry = activities.get(activityId)
                if (!entry) {
                  // Replay may never register a losing race activity. Answer it
                  // without waiting; a later registration can reset this reply.
                  return Effect.succeed(new Workflow.Suspended({})).pipe(Rpc.wrap({ fork: true }))
                }
                // The request is redelivered when its reply could not be saved.
                // A transaction rolled the activity back, so it runs again.
                if (entry.result && !payload.withTransaction) {
                  return Effect.succeed(entry.result).pipe(Rpc.wrap({ fork: true }))
                }
                const context = entry.context.pipe(
                  Context.add(WorkflowEngine.WorkflowInstance, instance),
                  Context.add(CurrentActivationScope, activation),
                  Context.add(Activity.CurrentAttempt, payload.attempt)
                )
                pending.executing++
                pending.idle.closeUnsafe()
                return entry.activity.executeEncoded.pipe(
                  Effect.provideContext(context),
                  Workflow.intoResult,
                  Effect.provideService(RetryingExecution, Context.get(entry.context, RetryingExecution)),
                  Effect.tap((result) =>
                    Effect.sync(() => {
                      entry.result = result
                    })
                  ),
                  Effect.catchCause((cause) => {
                    // we only want to store interrupts as suspends when the
                    // client requested it
                    const suspend = cause.reasons.some((f) =>
                      f._tag === "Interrupt" && f.annotations.has(ClientAbort.key)
                    )
                    return suspend ? Effect.succeed(new Workflow.Suspended({})) : Effect.failCause(cause)
                  }),
                  Effect.ensuring(Effect.sync(() => {
                    if (--pending.executing === 0) pending.idle.openUnsafe()
                  })),
                  Effect.provideService(WorkflowEngine.WorkflowInstance, instance),
                  Effect.provideService(Activity.CurrentAttempt, payload.attempt),
                  Rpc.wrap({ fork: true, uninterruptible: true })
                )
              },

              deferred: (request: Entity.Request<any>) => {
                const payload = request.payload as any
                pending.results.set(payload.name, payload.exit)
                const mode: WakeMode = payload.name === InterruptSignal.name ? "explicit" : "automatic"
                // Await registers before reading the cache. If this run has not
                // registered yet, a later await will see the result just stored.
                // Check when the wake runs and skip preemption too: interrupting
                // a later await would require waiting for its reply before reset.
                // A run completing its own deferred also reads it from the cache
                // when it awaits later, unless an activity is already parked on it.
                // A run only reads InterruptSignal while suspending, so an interrupt
                // always waits for the current run's reply before it resets the run.
                const wake = Effect.suspend(() =>
                  currentRun && mode === "automatic" && !currentRun.instance.awaitedDeferreds.has(payload.name)
                    ? currentRun.activityAwaits.has(payload.name)
                      // Hold an activity wake until the run has published its reply.
                      ? resumeCurrentRun(mode)
                      : currentRun.instance.completedDeferreds.has(payload.name)
                      ? Effect.void
                      : ensureSuccess(resume(workflow, executionId, mode, pending))
                    : deferredState.deferredDone(executionId, payload.name).pipe(
                      Effect.andThen(resumeCurrentRun(mode))
                    )
                )
                return forkReply(Effect.as(wake, payload.exit as Exit.Exit<unknown, unknown>))
              },

              // A child sends its wake before its result is saved; defer the
              // wake if the result is not stored yet so replay sees it without
              // holding the parent's mailbox.
              resume: (request: Entity.Request<any>) =>
                Effect.flatMap(
                  childResultReady(workflow, address, executionId, request.payload as ResumePayload, pending.retired),
                  (ready) => ready ? resumeCurrentRun("automatic") : Effect.void
                ).pipe(Rpc.wrap({ fork: true, uninterruptible: true })),

              parent: (request: Entity.Request<any>) => {
                const ref = request.payload as ParentRef
                if (ref.detached) return Effect.void
                // The exiting run may have listed parents before this
                // registration; wait for its reply, then wake.
                if (currentRun?.completing) {
                  return forkReply(
                    ensureSuccess(
                      Effect.andThen(waitForRunReply(workflow, currentRun.request), sendResumeParent(ref, self))
                    )
                  )
                }
                return Effect.gen(function*() {
                  if (isRunSettled(yield* retryPersistence(runReply(workflow, executionId)))) {
                    yield* ensureSuccess(sendResumeParent(ref, self))
                  }
                }).pipe(Rpc.wrap({ fork: true }))
              }
            }
          }),
          // Alongside the run, let deferred and `parent` handlers briefly acquire a
          // permit to fork their wake and return an asynchronous reply.
          { concurrency: 2, maxIdleTime: entityMaxIdleTime }
        ) as Effect.Effect<void, never, Scope.Scope>
        if (existing === undefined || existing === workflow) return registration
        return Effect.logWarning(
          `Workflow "${workflow._tag}" is already registered with payload shape ${
            payloadShape(
              existing
            )
          }; ignoring duplicate definition with payload shape ${payloadShape(workflow)}`
        ).pipe(Effect.andThen(registration))
      }),

    execute: (workflow, { detached, discard, executionId, parent, payload }) => {
      ensureEntity(workflow)
      const send = RcMap.get(clients, workflow._tag).pipe(
        Effect.flatMap((make) => {
          const client = make(executionId)
          // The shard group lets a runner without the parent's workflow address its wake.
          const shardGroup = parent && !detached ? shardGroupFor(parent.workflow, parent.executionId) : "default"
          const ref: ParentRef | undefined = parent && {
            workflowName: parent.workflow._tag,
            executionId: parent.executionId,
            ...(shardGroup === "default" ? undefined : { shardGroup })
          }
          const run = client.run(
            ref ?
              {
                ...payload,
                // A detached child keeps its parent for observability only.
                [payloadParentKey]: detached ? { ...ref, detached: true } : ref
              } :
              payload,
            { discard }
          )
          if (!ref || sameParent(ref, { workflowName: workflow._tag, executionId })) {
            return run
          }
          if (detached) {
            const keep = keepForParent(workflow, executionId, ref, false)
            // A new detached run stores this parent in its payload, unless
            // another caller started it first.
            return Effect.flatMap(keep, (kept) => kept ? run : Effect.tap(run, () => keep))
          }
          // A child that has not settled, or that retention deleted, wakes
          // this parent when its run finishes.
          const register = Effect.flatMap(
            keepForParent(workflow, executionId, ref, true),
            // Discarded, so an open transaction or an older runner cannot block it.
            (kept) => kept ? Effect.void : client.parent(ref, { discard: true })
          )
          return Effect.andThen(register, run)
        }),
        // A failed save inside a workflow would be stored as its result. Top-level
        // calls still fail, so their callers are not blocked during an outage.
        parent ? retryPersistence : Effect.orDie,
        Effect.scoped
      )
      if (parent || discard) return send
      // Once its run is stored, a waiting caller reads the result by request id.
      // Retention may delete the run, and its idempotency key may then start
      // another execution, whose result does not belong to this caller.
      const entityType = `Workflow/${workflow._tag}`
      const storedRunId = Effect.map(
        requestIdFor({ workflow, entityType, executionId, tag: "run", id: "" }),
        Option.getOrUndefined
      )
      const deleted = Effect.die(
        `${workflow._tag}.execute: execution "${executionId}" was deleted before its result was read`
      )
      let runId: Snowflake.Snowflake | undefined
      // A caller on another runner polls storage for the reply, which never
      // arrives if retention deletes the run between two polls. The run's id is
      // captured when it is stored, as it may be deleted before the first check.
      const failWhenDeleted = Effect.gen(function*() {
        let delay = 1000
        while (true) {
          yield* Effect.sleep(delay)
          if (runId === undefined) continue
          if ((yield* retryPersistence(storedRunId)) !== runId) return yield* deleted
          delay = Math.min(delay * 2, 30_000)
        }
      })
      const sendAndWait = Effect.raceFirst(
        Effect.provideService(send, RequestPersisted, (requestId) => {
          runId ??= requestId
        }),
        failWhenDeleted
      )
      return Effect.gen(function*() {
        if (runId === undefined) {
          const result = yield* sendAndWait
          if ((result as Workflow.Result<unknown, unknown>)._tag === "Suspended") {
            const stored = yield* storedRunId
            runId ??= stored
            if (runId === undefined || stored !== runId) return yield* deleted
          }
          return result
        }
        while (true) {
          const reply = yield* replyForRequestId(runId)
          if (Option.isSome(reply)) return yield* decodeRunReply(workflow, reply.value)
          if ((yield* storedRunId) !== runId) return yield* deleted
          // The run is replaying. Sending it again waits for its next reply.
          yield* sendAndWait
        }
      }).pipe(Effect.orDie)
    },

    poll: Effect.fnUntraced(function*(workflow, executionId) {
      const reply = yield* runReply(workflow, executionId)
      if (Option.isNone(reply)) return Option.none()
      return Option.some(yield* decodeRunReply(workflow, reply.value))
    }, Effect.orDie),

    interrupt: (workflow, executionId) => Effect.asVoid(interrupt(workflow, executionId)),
    interruptUnsafe: Effect.fnUntraced(function*(workflow, executionId) {
      const requestId = yield* interrupt(workflow, executionId)
      if (Option.isNone(requestId)) return
      const entity = ensureEntity(workflow)
      const runRpc = entity.protocol.requests.get("run")!
      yield* Effect.orDie(sharding.sendOutgoing(
        new Message.OutgoingEnvelope({
          rpc: runRpc,
          envelope: new Envelope.Interrupt({
            id: yield* sharding.getSnowflake,
            address: entityAddressFor({
              workflow,
              entityType: `Workflow/${workflow._tag}`,
              executionId
            }),
            requestId: requestId.value
          })
        }),
        false
      ))
    }),

    resume: (workflow, executionId) => ensureSuccess(resume(workflow, executionId, "explicit")),

    awaitComplete,

    activityExecute: Effect.fnUntraced(
      function*(activity, attempt) {
        const services = yield* Effect.context<WorkflowEngine.WorkflowInstance>()
        const instance = Context.get(services, WorkflowEngine.WorkflowInstance)
        yield* Effect.annotateCurrentSpan("executionId", instance.executionId)
        const activityId = activityRegistrationKey(instance.executionId, activity.name, attempt)
        // A pending interrupt replays only to rebuild compensations, so it must
        // not run new activities. Finalizers run once `interrupted` is set.
        if (!instance.interrupted && (yield* interruptPending(instance))) {
          const reply = yield* retryPersistence(requestReply({
            workflow: instance.workflow,
            entityType: `Workflow/${instance.workflow._tag}`,
            executionId: instance.executionId,
            tag: "activity",
            id: activityPrimaryKey(activity.name, attempt)
          }))
          // Suspend so `onExit` applies the interrupt to the run.
          if (Option.isNone(reply) || isSuspendedReply(reply.value)) {
            return new Workflow.Suspended({})
          }
        }
        const client = (yield* RcMap.get(clientsPartial, instance.workflow._tag))(instance.executionId)
        const entry = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const entry: ActivityRegistration = { activity, context: services }
            activities.set(activityId, entry)
            return entry
          }),
          (entry) =>
            Effect.sync(() => {
              if (activities.get(activityId) === entry) activities.delete(activityId)
            })
        )
        const activation = yield* Effect.serviceOption(CurrentActivationScope)
        const pending = Option.isSome(activation) ? pendingByActivation.get(activation.value) : undefined
        const handoff = pending?.retired &&
            pending.workflowName === instance.workflow._tag &&
            pending.executionId === instance.executionId
          ? Effect.andThen(pending.retired.await, Effect.as(pending.idle.await, Option.none()))
          : Effect.never
        while (true) {
          const maybeResult = yield* retryPersistence(
            client.activity({
              name: activity.name,
              attempt,
              withTransaction: Context.get(activity.annotations, ClusterSchema.WithTransaction)
            })
          ).pipe(Effect.asSome, Effect.raceFirst(handoff))
          // The retired entity will not run this activity. Leave the run for
          // the next owner, which replays it and reads the saved results.
          if (Option.isNone(maybeResult)) return yield* ClusterAbandon.interrupt
          const result = maybeResult.value
          // If the activity has suspended and did not execute, we need to resume
          // it by resetting the attempt and re-executing.
          if (
            result._tag === "Suspended" && activities.get(activityId) === entry && entry.result?._tag !== "Suspended"
          ) {
            yield* resetActivityAttempt({
              workflow: instance.workflow,
              executionId: instance.executionId,
              activity,
              attempt
            })
            continue
          }
          return result
        }
      },
      Effect.scoped
    ),

    deferredResult: (deferred) =>
      WorkflowEngine.WorkflowInstance.pipe(
        Effect.flatMap(Effect.fnUntraced(function*(instance) {
          const activation = yield* Effect.serviceOption(CurrentActivationScope)
          const pending = Option.isSome(activation) ? pendingByActivation.get(activation.value) : undefined
          // Captured contexts can cross workflow boundaries. Never use another
          // execution's completion, even if its deferred has the same name.
          const exit = pending?.workflowName === instance.workflow._tag && pending.executionId === instance.executionId
            ? pending.results.get(deferred.name)
            : undefined
          if (exit) {
            return Option.some(exit)
          }
          return yield* storedDeferred(instance.workflow, instance.executionId, deferred.name)
        })),
        // Uninterruptible exit cleanup reads the interrupt signal, so bound its retries.
        deferred.name === InterruptSignal.name ? retryPersistenceBounded : retryPersistence
      ),

    deferredDone: Effect.fnUntraced(
      function*({ deferredName, executionId, exit, workflowName }) {
        const instance = yield* Effect.serviceOption(WorkflowEngine.WorkflowInstance)
        // Activities run with their own instance, so their completions still
        // wake a run that suspended before reaching the await. An interrupt
        // must wake the run even when it signals itself.
        if (
          Option.isSome(instance) && instance.value.executionId === executionId &&
          deferredName !== InterruptSignal.name
        ) {
          instance.value.completedDeferreds.add(deferredName)
        }
        const workflow = workflows.get(workflowName)
        if (workflow) {
          return yield* retryPersistence(sendDiscard({
            rpc: DeferredRpc,
            address: entityAddressFor({
              workflow,
              entityType: `Workflow/${workflowName}`,
              executionId
            }),
            payload: {
              name: deferredName,
              exit
            }
          }))
        }
        const client = yield* RcMap.get(clientsPartial, workflowName)
        return yield* retryPersistence(
          client(executionId).deferred({
            name: deferredName,
            exit
          }, { discard: true })
        )
      },
      Effect.scoped
    ),

    scheduleClock(workflow, options) {
      // Compute the deadline once, so a retried save keeps the original wake-up.
      return Effect.flatMap(DateTime.now, (now) =>
        retryPersistence(sendDiscard({
          rpc: ClockRpc,
          address: entityAddressFor({
            workflow,
            entityType: ClockEntity.type,
            executionId: options.executionId
          }),
          payload: {
            name: options.clock.name,
            workflowName: workflow._tag,
            wakeUp: DateTime.mapEpochMillis(
              DateTime.addDuration(now, options.clock.duration),
              Math.ceil
            )
          }
        })))
    }
  })

  return engine
})

const retryPolicy = Schedule.min([
  Schedule.exponential(200, 1.5),
  Schedule.spaced("1 minute")
])

// A transient storage failure must not become the workflow result. Activity,
// clock, deferred and child run requests are saved under a primary key, so a
// retry after a lost acknowledgement is deduplicated instead of stored twice.
const retryPersistence = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({ schedule: retryPolicy, while: (e) => e._tag === "PersistenceError" }),
    Effect.orDie
  )

const retryPersistenceBounded = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({ times: 3, schedule: Schedule.exponential(250), while: (e) => e._tag === "PersistenceError" }),
    Effect.orDie
  )

// A cluster abandonment means this owner can no longer complete the effect, so
// retrying it would only wait on a retired run. Re-raise it as an annotated
// interrupt, so the activation can unwind and its shard can be released.
const ensureSuccess = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.sandbox,
    Effect.retry({ schedule: retryPolicy, while: (cause) => !ClusterAbandon.isCause(cause) }),
    Effect.catchIf(ClusterAbandon.isCause, () => ClusterAbandon.interrupt),
    Effect.orDie
  )

const AnyOrVoid = Schema.Union([Schema.Undefined, Schema.Any])
const ExitUnknown = Schema.Exit(AnyOrVoid, AnyOrVoid, Schema.Any)

const ActivityRpc = Rpc.make("activity", {
  payload: {
    name: Schema.String,
    attempt: Schema.Int,
    withTransaction: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false))
    )
  },
  primaryKey: ({ attempt, name }) => activityPrimaryKey(name, attempt),
  success: Workflow.Result({
    success: AnyOrVoid,
    error: AnyOrVoid
  })
})
  .annotate(ClusterSchema.Persisted, true)
  .annotate(
    ClusterSchema.Dynamic,
    (annotations, request) =>
      (request.payload as any).withTransaction
        ? Context.add(annotations, ClusterSchema.WithTransaction, true)
        : annotations
  )

const DeferredRpc = Rpc.make("deferred", {
  payload: {
    name: Schema.String,
    exit: ExitUnknown
  },
  primaryKey: ({ name }) => name,
  success: ExitUnknown
})
  .annotate(ClusterSchema.Persisted, true)
  .annotate(ClusterSchema.Uninterruptible, true)

type WakeMode = "explicit" | "automatic"

interface ActivationState {
  readonly workflowName: string
  readonly executionId: string
  readonly results: Map<string, Exit.Exit<unknown, unknown>>
  // Parent of every run's scope, so runs that suspended keep their resources
  // and durable finalizers until the execution finishes.
  scope: Scope.Closeable
  // Opens when this activation retires; paired with `idle` so in-flight
  // activities finish before any waiting run hands off to the next owner.
  readonly retired: Latch.Latch | undefined
  readonly idle: Latch.Latch
  executing: number
  // The run that `results` belongs to.
  runId: Snowflake.Snowflake | undefined
}

const lastExit = (
  replies: ReadonlyArray<Reply.Encoded>
): Option.Option<WithExitEncoded<Workflow.ResultEncoded<any, any>>> => {
  const last = replies[replies.length - 1]
  return last && last._tag === "WithExit"
    ? Option.some(last as WithExitEncoded<Workflow.ResultEncoded<any, any>>)
    : Option.none()
}

const storedReply = (storage: MessageStorage["Service"], requestId: Snowflake.Snowflake) =>
  Effect.map(storage.repliesForUnfiltered([requestId]), lastExit)

const isSuspendedReply = (reply: WithExitEncoded<Workflow.ResultEncoded<any, any>>) =>
  reply.exit._tag === "Success" && reply.exit.value._tag === "Suspended"

const isRunSettled = (reply: Option.Option<WithExitEncoded<Workflow.ResultEncoded<any, any>>>) =>
  Option.isSome(reply) && !isSuspendedReply(reply.value)

const isFailedReply = (reply: WithExitEncoded<Workflow.ResultEncoded<any, any>>) =>
  reply.exit._tag === "Success" && reply.exit.value._tag === "Suspended" && reply.exit.value.failed === true

const decodeDeferredWithExit = Schema.decodeSync(Schema.toCodecJson(Reply.WithExit.schema(DeferredRpc)))
const decodeDeferredPayload = Schema.decodeUnknownSync(Schema.toCodecJson(DeferredRpc.payloadSchema))
const deferredReplyExit = (reply: WithExitEncoded<Workflow.ResultEncoded<any, any>>): Exit.Exit<unknown, unknown> => {
  const decoded = decodeDeferredWithExit(reply as any)
  return decoded.exit._tag === "Success" ? decoded.exit.value : decoded.exit
}

class ResumePayload extends Schema.Class<ResumePayload>("effect/cluster/ClusterWorkflowEngine/ResumePayload")({
  childExecutionId: Schema.optional(Schema.String),
  childWorkflowName: Schema.optional(Schema.String),
  childShardGroup: Schema.optional(Schema.String),
  deliverAt: Schema.optional(Schema.DateTimeUtcFromMillis),
  attempt: Schema.optional(Schema.Int)
}) {
  // Older persisted resume envelopes have an empty payload and use the empty key.
  // Different children must not share an in-flight wake: the parent may have
  // already started another run when the next child finishes.
  [PrimaryKey.symbol]() {
    if (this.childExecutionId === undefined) return ""
    return this.attempt !== undefined ? `${this.childExecutionId}:${this.attempt}` : this.childExecutionId
  }
  [DeliverAt.symbol]() {
    return this.deliverAt ?? DateTime.makeUnsafe(0)
  }
}

const ResumeRpc = Rpc.make("resume", { payload: ResumePayload })
  .annotate(ClusterSchema.Persisted, true)
  .annotate(ClusterSchema.Uninterruptible, "server")

const ParentRefSchema = Schema.Struct({
  workflowName: Schema.String,
  executionId: Schema.String,
  shardGroup: Schema.optional(Schema.String),
  // Only keeps the child from retention; the child does not wake this parent.
  detached: Schema.optional(Schema.Boolean)
})
type ParentRef = typeof ParentRefSchema.Type

// The shard group only routes the wake, so it is not part of a parent's identity.
const sameParent = (a: ParentRef, b: ParentRef) => a.workflowName === b.workflowName && a.executionId === b.executionId

// Length-prefixed so an execution id containing a separator cannot collide. A
// detached reference must not stand in for a later registration that wakes.
const parentPrimaryKey = (parent: ParentRef) =>
  `${parent.detached ? "detached:" : ""}${parent.workflowName.length}:${parent.workflowName}:${parent.executionId}`

const ParentRpc = Rpc.make("parent", {
  payload: ParentRefSchema.fields,
  primaryKey: parentPrimaryKey
})
  .annotate(ClusterSchema.Persisted, true)
  .annotate(ClusterSchema.Uninterruptible, "server")

const payloadParentKey = "~effect/cluster/ClusterWorkflowEngine/payloadParentKey"

const payloadParent = (run: { readonly payload: unknown }) =>
  (run.payload as any)[payloadParentKey] as ParentRef | undefined

// Workflow state is durable, so an idle entity (completed or suspended) can
// be released quickly and is rebuilt from storage when the next message
// arrives. This keeps completed and suspended executions from holding
// `maxResidentEntities` slots for the full `entityMaxIdleTime`.
const entityMaxIdleTime = Duration.seconds(10)

const makeWorkflowEntity = (workflow: Workflow.Any) =>
  Entity.make(`Workflow/${workflow._tag}`, [
    Rpc.make("run", {
      payload: {
        ...workflow.payloadSchema.fields,
        [payloadParentKey]: Schema.optional(ParentRefSchema)
      },
      primaryKey: () => "",
      success: Workflow.Result({
        success: workflow.successSchema,
        error: workflow.errorSchema
      })
    })
      .annotate(ClusterSchema.Persisted, true)
      .annotate(ClusterSchema.Uninterruptible, true),

    DeferredRpc,
    ResumeRpc,
    ParentRpc,
    ActivityRpc
  ]).annotateMerge(workflow.annotations)

const makePartialWorkflowEntity = (workflowName: string) =>
  Entity.make(`Workflow/${workflowName}`, [
    DeferredRpc,
    ActivityRpc
  ])

interface ActivityRegistration {
  readonly activity: Activity.Any
  readonly context: Context.Context<any>
  result?: Workflow.Result<any, any> | undefined
}

const activityPrimaryKey = (activity: string, attempt: number) => `${activity}/${attempt}`

const activityRegistrationKey = (executionId: string, activity: string, attempt: number) =>
  `${executionId}/${activityPrimaryKey(activity, attempt)}`

class ClockPayload extends Schema.Class<ClockPayload>(`Workflow/DurableClock/Run`)({
  name: Schema.String,
  workflowName: Schema.String,
  wakeUp: Schema.DateTimeUtcFromMillis
}) {
  [PrimaryKey.symbol]() {
    return this.name
  }
  [DeliverAt.symbol]() {
    return this.wakeUp
  }
}

const ClockRpc = Rpc.make("run", { payload: ClockPayload })
  .annotate(ClusterSchema.Persisted, true)
  .annotate(ClusterSchema.Uninterruptible, true)

const ClockEntity = Entity.make("Workflow/-/DurableClock", [
  ClockRpc
])

const ClockEntityLayer = ClockEntity.toLayer(
  Effect.gen(function*() {
    const engine = yield* WorkflowEngine.WorkflowEngine
    const address = yield* Entity.CurrentAddress
    const executionId = address.entityId
    return {
      run(request) {
        const deferred = DurableClock.make({ name: request.payload.name, duration: Duration.zero }).deferred
        return ensureSuccess(engine.deferredDone(deferred, {
          workflowName: request.payload.workflowName,
          executionId,
          deferredName: deferred.name,
          exit: Exit.void
        }))
      }
    }
  }),
  { maxIdleTime: entityMaxIdleTime }
)

const InterruptSignal = DurableDeferred.make("Workflow/InterruptSignal")

/**
 * Layer that provides `WorkflowEngine.WorkflowEngine` using the cluster workflow
 * engine implementation.
 *
 * **Details**
 *
 * It requires cluster sharding and message storage, and also registers the
 * durable clock entity used for workflow wakeups.
 *
 * **Gotchas**
 *
 * Do not delete stored workflow messages or replies while a runner is live.
 * Workflow entities cache stored state until they go idle, so reusing an
 * idempotency key after deleting rows can return stale results or leave requests
 * unanswered. Give each test unique idempotency keys instead of clearing storage,
 * or stop every runner sharing the store and wait for their scopes to close
 * before clearing it. Use `retention` to delete finished executions safely.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layer: Layer.Layer<
  WorkflowEngine.WorkflowEngine,
  never,
  Sharding.Sharding | MessageStorage
> = ClockEntityLayer.pipe(
  Layer.provideMerge(Layer.effect(WorkflowEngine.WorkflowEngine)(make))
)

const retentionBatchSize = 100

/**
 * Creates a layer that registers a singleton deleting a workflow's finished
 * executions once they are older than `retention`.
 *
 * **When to use**
 *
 * Use when a workflow would otherwise keep the messages and replies of every
 * execution it has ever run.
 *
 * **Details**
 *
 * Every `interval` (default 10 minutes), the singleton deletes each execution
 * that succeeded, failed or was interrupted more than `retention` ago, with its
 * activities, deferred results and durable clocks. Suspended executions are
 * kept, including ones parked by `Workflow.SuspendOnFailure`.
 *
 * A parent workflow reads its children's stored results each time it replays,
 * so a child is kept until every parent that executed it has finished, however
 * old the child is. Failures are logged and retried on the next interval.
 *
 * The singleton runs in `shardGroup` (default `"default"`), not the workflow's
 * shard group.
 *
 * **Gotchas**
 *
 * - Executing a workflow again with the same idempotency key after deletion
 *   starts a new execution, and polling the old execution returns nothing.
 * - A caller waiting on `execute` from another runner reads the result on its
 *   next `suspendedRetrySchedule` step or `entityReplyPollInterval` poll. If the
 *   execution is deleted first, the call dies, even if its idempotency key has
 *   started another execution, so choose a `retention` longer than both.
 * - A signal that arrives after deletion stays stored, and a new execution with
 *   the same idempotency key reads it.
 * - Children of a parent that never finishes are never deleted.
 * - A parent that first executes an expired child while it is being deleted can
 *   read the old result, then run the child again on its next replay. Set
 *   `retention` well beyond the age at which a new parent might still execute an
 *   existing child.
 * - Earlier versions did not record a parent that executed an already finished
 *   child, or a running child with `detached: true`. Such a parent only
 *   protects the child once it replays on this version, so upgrade every runner
 *   and let suspended parents replay before adding this layer.
 * - Include the layer on every runner that can be assigned `shardGroup`, so it
 *   keeps running when shards move.
 * - SQL storage on MySQL needs `binlog_format` `ROW` or `MIXED`. Otherwise every
 *   cleanup fails and is logged.
 *
 * **Example** (Deleting month-old executions)
 *
 * ```ts
 * import { Effect, Layer, Schema } from "effect"
 * import { ClusterWorkflowEngine } from "effect/cluster"
 * import { Workflow } from "effect/workflow"
 *
 * const SendInvoice = Workflow.make("SendInvoice", {
 *   payload: { id: Schema.String },
 *   idempotencyKey: ({ id }) => id
 * })
 *
 * export const SendInvoiceLive = Layer.mergeAll(
 *   SendInvoice.toLayer(() => Effect.void),
 *   ClusterWorkflowEngine.retention({ workflow: SendInvoice, retention: "30 days" })
 * )
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const retention = (options: {
  readonly workflow: Workflow.Any
  readonly retention: Duration.Input
  readonly interval?: Duration.Input | undefined
  readonly shardGroup?: string | undefined
}): Layer.Layer<never, never, Sharding.Sharding | MessageStorage> => {
  const entityType = `Workflow/${options.workflow._tag}`
  const retentionMillis = Duration.toMillis(options.retention)
  const interval = options.interval ?? Duration.minutes(10)
  return Singleton.make(
    `effect/cluster/ClusterWorkflowEngine/retention/${options.workflow._tag}`,
    Effect.gen(function*() {
      const storage = yield* MessageStorage
      while (true) {
        yield* Effect.sleep(interval)
        const completedBefore = (yield* Clock.currentTimeMillis) - retentionMillis
        yield* clearFinished(storage, entityType, completedBefore).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Workflow retention failed", cause))
        )
      }
    }).pipe(
      Effect.annotateLogs({
        module: "effect/cluster/ClusterWorkflowEngine",
        workflow: options.workflow._tag
      })
    ),
    { shardGroup: options.shardGroup }
  )
}

const clearFinished = Effect.fnUntraced(function*(
  storage: MessageStorage["Service"],
  entityType: string,
  completedBefore: number
) {
  let after: Snowflake.Snowflake | undefined
  while (true) {
    const page = yield* storage.processedRequests({
      entityType,
      tag: "run",
      completedBefore,
      after,
      limit: retentionBatchSize
    })
    const replies = yield* storage.repliesForUnfiltered(
      page.map(({ request }) => Snowflake.Snowflake(request.requestId))
    )
    // Matched by reply id, since an execution listed as suspended may have
    // finished after the page was read.
    const settled = new Set<string>()
    for (const reply of replies) {
      if (isRunSettled(lastExit([reply]))) settled.add(reply.id)
    }
    for (const { replyId, request } of page) {
      if (settled.has(String(replyId))) yield* clearExecution(storage, request)
    }
    if (page.length < retentionBatchSize) return
    after = page[page.length - 1].replyId
  }
})

const clearExecution = Effect.fnUntraced(function*(
  storage: MessageStorage["Service"],
  run: Envelope.PartialRequestEncoded
) {
  // Storage matches these addresses by type and id, so any shard works.
  const address = (entityType: string, executionId: string) =>
    EntityAddress.make({
      entityType: EntityType.make(entityType),
      entityId: EntityId.make(executionId),
      shardId: ShardId.make(run.address.shardId.group, run.address.shardId.id)
    })
  const executionId = run.address.entityId
  const self = address(run.address.entityType, executionId)
  const parents = (yield* storage.requestsForAddress({ address: self, tag: "parent" })).map(({ payload }) =>
    payload as ParentRef
  )
  const first = payloadParent(run)
  if (first) parents.push(first)
  // Not atomic with the deletion: a parent that first executes this child in
  // between reads its result, then runs it again on its next replay.
  for (const parent of parents) {
    const requestId = yield* storage.requestIdForPrimaryKey({
      address: address(`Workflow/${parent.workflowName}`, parent.executionId),
      tag: "run",
      id: ""
    })
    if (Option.isSome(requestId) && !isRunSettled(yield* storedReply(storage, requestId.value))) return
  }
  // An overlapping singleton may have deleted this execution, and its
  // idempotency key may have started another since the page was read.
  const expected = { expectedRequestId: Snowflake.Snowflake(run.requestId) }
  // The run goes last, so an interrupted deletion is retried.
  yield* storage.clearAddress(address(ClockEntity.type, executionId), expected)
  yield* storage.clearAddress(self, expected)
})

const payloadShape = (workflow: Workflow.Any): string => {
  try {
    const { definitions, schema } = Schema.toJsonSchemaDocument(workflow.payloadSchema)
    return JSON.stringify(Object.keys(definitions).length === 0 ? schema : { ...schema, $defs: definitions })
  } catch {
    return "<unavailable>"
  }
}
