import * as Arr from "../../Array.ts"
import * as Cause from "../../Cause.ts"
import { Clock } from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as Duration from "../../Duration.ts"
import type { Input } from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Equal from "../../Equal.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import { constVoid, identity } from "../../Function.ts"
import { scopeAddFinalizerUnsafe, scopeRemoveFinalizerUnsafe } from "../../internal/effect.ts"
import * as Latch from "../../Latch.ts"
import * as Metric from "../../Metric.ts"
import * as Option from "../../Option.ts"
import { CurrentLogAnnotations } from "../../References.ts"
import type * as Rpc from "../../rpc/Rpc.ts"
import * as RpcServer from "../../rpc/RpcServer.ts"
import * as Schedule from "../../Schedule.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import * as Scope from "../../Scope.ts"
import { isSqlError } from "../../sql/SqlError.ts"
import {
  AlreadyProcessingMessage,
  EntityNotAssignedToRunner,
  MailboxFull,
  MalformedMessage,
  PersistenceError
} from "../ClusterError.ts"
import * as ClusterMetrics from "../ClusterMetrics.ts"
import { isUninterruptibleForServer, Persisted, WithTransaction } from "../ClusterSchema.ts"
import * as ClusterSchema from "../ClusterSchema.ts"
import type { Entity, HandlersFrom } from "../Entity.ts"
import { CurrentAddress, CurrentRunnerAddress, KeepAliveLatch, KeepAliveRpc, Request } from "../Entity.ts"
import type { EntityAddress } from "../EntityAddress.ts"
import type { EntityId } from "../EntityId.ts"
import type * as Envelope from "../Envelope.ts"
import * as Message from "../Message.ts"
import * as MessageStorage from "../MessageStorage.ts"
import * as Reply from "../Reply.ts"
import type { RunnerAddress } from "../RunnerAddress.ts"
import type { ShardId } from "../ShardId.ts"
import type { Sharding } from "../Sharding.ts"
import { ShardingConfig } from "../ShardingConfig.ts"
import * as Snowflake from "../Snowflake.ts"
import type { ActiveTeardowns } from "./activeTeardowns.ts"
import * as ClusterAbandon from "./clusterAbandon.ts"
import { CurrentActivationScope, CurrentRetirementLatch } from "./entityActivation.ts"
import { EntityReaper } from "./entityReaper.ts"
import { ResourceMap } from "./resourceMap.ts"
import { ResourceRef } from "./resourceRef.ts"

/**
 * @internal
 */
export interface EntityManager {
  readonly sendLocal: <R extends Rpc.Any>(
    message: Message.IncomingLocal<R>
  ) => Effect.Effect<void, EntityNotAssignedToRunner | MailboxFull | AlreadyProcessingMessage>

  readonly send: (
    message: Message.Incoming<any>
  ) => Effect.Effect<void, EntityNotAssignedToRunner | MailboxFull | AlreadyProcessingMessage>

  readonly isProcessingFor: (message: Message.Incoming<any>, options?: {
    readonly excludeReplies?: boolean
    readonly excludeCompleted?: boolean
  }) => boolean
  readonly clearProcessed: () => void

  readonly isResidentUnsafe: (address: EntityAddress) => boolean
  readonly residentAddressesUnsafe: () => Array<EntityAddress>

  readonly interruptShard: (shardId: ShardId, options?: {
    readonly force?: boolean
  }) => Effect.Effect<void>
  // Whether any of the shard's entities are still open, including those that
  // `interruptShard` is waiting on
  readonly hasServersUnsafe: (shardId: ShardId) => boolean

  readonly activeEntityCount: Effect.Effect<number>
}

// Tracks how many entities are resident on the runner across all entity
// managers, so the spawn of new entities can be gated by
// `ShardingConfig.maxResidentEntities`.
/**
 * @internal
 */
export interface Residency {
  /**
   * Reserve a slot for a new entity. Returns `false` when the runner is at
   * capacity.
   */
  readonly admitUnsafe: () => boolean
  readonly releaseUnsafe: () => void
}

interface RequestTransaction {
  settle?: ((outcome: Exit.Exit<unknown, unknown>) => Effect.Effect<void>) | undefined
}

// Represents the entities managed by this entity manager
/**
 * @internal
 */
export type EntityState = {
  readonly address: EntityAddress
  readonly scope: Scope.Scope
  readonly activeRequests: Map<Snowflake.Snowflake, {
    readonly rpc: Rpc.AnyWithProps
    readonly message: Message.IncomingRequestLocal<any>
    sentReply: boolean
    /** The handler generation the request was last sent to, if any. */
    sentTo?: EntityState["write"] | undefined
    sentExit: boolean
    /** Treat early termination interrupts like shutdown interrupts. */
    terminating?: boolean | undefined
    lastSentChunk: Option.Option<Reply.Chunk<Rpc.Any>>
    sequence: number
    /** Set when the request should not outlive its caller. */
    callerScope?: Scope.Scope | undefined
    transaction?: RequestTransaction | undefined
    beginFailure?: Cause.Cause<unknown> | undefined
    /** Set when an interrupt arrives while no handlers are ready. */
    interrupted?: boolean | undefined
  }>
  lastActiveCheck: number
  write: RpcServer.RpcServer<any>["write"]
  /** Sends an admitted request to the handlers, or refuses it once retired. */
  readonly sendRequest: (request: ActiveRequest) => Effect.Effect<void, EntityNotAssignedToRunner>
  readonly keepAliveLatch: Latch.Latch
  keepAliveRequestId: Snowflake.Snowflake | undefined
}

type ActiveRequest = NonNullable<ReturnType<EntityState["activeRequests"]["get"]>>

/**
 * @internal
 */
export const make = Effect.fnUntraced(function*<
  Type extends string,
  Rpcs extends Rpc.Any,
  Handlers extends HandlersFrom<Rpcs>,
  RX
>(
  entity: Entity<Type, Rpcs>,
  buildHandlers: Effect.Effect<Handlers, never, RX>,
  options: {
    readonly sharding: Sharding["Service"]
    readonly storage: MessageStorage.MessageStorage["Service"]
    readonly runnerAddress: RunnerAddress
    readonly residency: Residency
    readonly maxIdleTime?: Input | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly mailboxCapacity?: number | "unbounded" | undefined
    readonly mailboxMetrics?: boolean | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly defectRetryPolicy?: Schedule.Schedule<any, unknown, never, never> | undefined
    readonly spanAttributes?: Record<string, string> | undefined
    /**
     * Called once a retiring entity stops accepting requests, so callers
     * waiting on requests it has not started can be released.
     */
    readonly abandonUndelivered: (
      address: EntityAddress,
      isDelivered: (requestId: Snowflake.Snowflake) => boolean
    ) => Effect.Effect<void>
    /**
     * Whether this runner still owns the shard, checked before storing the
     * final reply of a persisted request.
     */
    readonly isShardOwned: (shardId: ShardId) => Effect.Effect<boolean>
    /** Teardowns in progress on the owning `Sharding` instance. */
    readonly activeTeardowns: ActiveTeardowns
  }
) {
  const config = yield* ShardingConfig
  const { activeTeardowns } = options
  const snowflakeGen = yield* Snowflake.Generator
  const managerScope = yield* Effect.scope
  const storageEnabled = options.storage !== MessageStorage.noop
  const mailboxCapacity = options.mailboxCapacity ?? config.entityMailboxCapacity
  const mailboxMetrics = options.mailboxMetrics ?? config.entityMailboxMetrics
  const clock = yield* Clock
  const context = yield* Effect.context<Rpc.Services<Rpcs> | Rpc.Middleware<Rpcs> | RX>()
  const defectRetryPolicy = options.defectRetryPolicy
    ? Schedule.concat(options.defectRetryPolicy, defaultRetryPolicy)
    : defaultRetryPolicy
  const newRestartStep = Schedule.toStepWithSleep(defectRetryPolicy)
  const entityRpcs = new Map(entity.protocol.requests)

  // The series reads the mailbox size on snapshot, so delivery does no extra work.
  const registerMailboxSize = (address: EntityAddress, activeRequests: EntityState["activeRequests"]) =>
    Metric.registerUnsafe(
      Metric.withAttributes(ClusterMetrics.entityMailboxSize, {
        type: entity.type,
        id: address.entityId,
        shard: address.shardId.toString()
      }),
      context as Context.Context<never>,
      {
        get: () => ({ value: BigInt(activeRequests.size) }),
        update: constVoid,
        modify: constVoid
      }
    )

  // add internal rpcs
  entityRpcs.set(KeepAliveRpc._tag, KeepAliveRpc as any)

  const reaper = yield* EntityReaper
  const maxIdleTime = Duration.toMillis(
    Duration.fromInputUnsafe(options.maxIdleTime ?? config.entityMaxIdleTime)
  )
  const reapable = Number.isFinite(maxIdleTime)

  const activeServers = new Map<EntityId, EntityState>()
  // Entities finishing their in-flight requests after removal, which still
  // accept interrupts and acks
  const drainingServers = new Map<EntityId, EntityState>()
  // Mailboxes of every resident entity, including draining ones. Unlike the
  // server maps it is not keyed by entity id, which can be resident on several
  // shards at once.
  const residentMailboxes = new Set<EntityState["activeRequests"]>()

  // Registered before the entities resource map, so the series is removed
  // only after every entity has drained on shutdown.
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      Metric.registerUnsafe(
        Metric.withAttributes(ClusterMetrics.entityMailboxSizeMax, { type: entity.type }),
        context as Context.Context<never>,
        {
          get: () => {
            let max = 0
            for (const mailbox of residentMailboxes) {
              if (mailbox.size > max) max = mailbox.size
            }
            return { value: BigInt(max) }
          },
          update: constVoid,
          modify: constVoid
        }
      )
    ),
    (registration) => Effect.sync(registration.remove)
  )

  const serverCloseLatches = new Set<{
    readonly address: EntityAddress
    readonly closed: Latch.Latch
    readonly force: Latch.Latch
    closing: boolean
  }>()
  const processedRequestIds = new Set<Snowflake.Snowflake>()

  const entities: ResourceMap<
    EntityAddress,
    EntityState,
    EntityNotAssignedToRunner | MailboxFull
  > = yield* ResourceMap.make(Effect.fnUntraced(function*(address: EntityAddress) {
    if (!options.sharding.hasShardId(address.shardId)) {
      return yield* new EntityNotAssignedToRunner({ address })
    }

    const scope = yield* Effect.scope

    // Gate the spawn on the runner-wide entity cap. Registering the release
    // must be atomic with taking the slot, otherwise an interrupt in between
    // would leak it.
    yield* Effect.uninterruptible(Effect.suspend(() =>
      options.residency.admitUnsafe()
        ? Scope.addFinalizer(scope, Effect.sync(options.residency.releaseUnsafe))
        : Effect.fail(new MailboxFull({ address }))
    ))
    const endLatch = Latch.makeUnsafe()
    const keepAliveLatch = Latch.makeUnsafe()
    const closeLatches = {
      address,
      closed: Latch.makeUnsafe(),
      force: Latch.makeUnsafe(),
      closing: false
    }

    // Finalizers run in reverse, so the mailbox series and the resident
    // mailbox are removed only after the drain finalizer below has finished.
    const activeRequests: EntityState["activeRequests"] = new Map()
    // Drops a request that has left this entity, starting the idle timer when
    // it was the last one.
    const removeActiveRequest = (requestId: Snowflake.Snowflake) => {
      activeRequests.delete(requestId)
      if (activeRequests.size === 0) {
        state.lastActiveCheck = clock.currentTimeMillisUnsafe()
      }
    }
    // Answers a non-persisted request this entity can no longer serve, so its
    // sender routes it to the next owner. It is not marked as processed, as
    // that owner can be this runner again.
    const handBack = (request: ActiveRequest) =>
      Effect.suspend(() => {
        const requestId = request.message.envelope.requestId
        removeActiveRequest(requestId)
        return Effect.orDie(retryRespond(
          4,
          Effect.suspend(() =>
            request.message.respond(
              new Reply.WithExit({
                requestId,
                id: snowflakeGen.nextUnsafe(),
                exit: ClusterAbandon.handBack
              })
            )
          )
        ))
      })
    let mailboxSeries: Metric.Registration | undefined
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        // An entity that was still building never started its own teardown.
        if (closeLatches.closing) activeTeardowns.releaseActivation(scope)
        mailboxSeries?.remove()
        residentMailboxes.delete(activeRequests)
      })
    )

    // Runs once the handlers are gone. A request left without a reply was
    // waiting to run again, for example after a defect. One that was never sent
    // to the handlers is refused by `sendRequest` instead.
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() =>
        Effect.forEach(
          Arr.filter(activeRequests.values(), (request) => request.sentTo !== undefined && !isPersisted(request)),
          handBack,
          { discard: true }
        )
      )
    )

    // on shutdown, reset the storage for the entity
    yield* Scope.addFinalizerExit(
      scope,
      () => {
        closeLatches.closed.openUnsafe()
        serverCloseLatches.delete(closeLatches)
        return Effect.void
      }
    )

    const retired = Latch.makeUnsafe()
    const isActive = () => !retired.isOpen()
    const isOwner = () => isActive() && options.sharding.hasShardId(address.shardId)
    const notAssigned: Effect.Effect<never, EntityNotAssignedToRunner> = Effect.failSync(
      () => new EntityNotAssignedToRunner({ address })
    )
    const retiredFail = retired.whenOpen(notAssigned)
    // Cancels a storage wait on retirement so drain does not stall.
    const untilRetired = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E | EntityNotAssignedToRunner> =>
      isActive()
        ? Effect.raceFirst(Effect.interruptible(effect), retiredFail)
        : notAssigned

    // Per-activation restart backoff, reset when a request completes.
    let restartStep: Effect.Success<typeof newRestartStep> | undefined
    const restartDelay = Effect.ignore(Effect.gen(function*() {
      restartStep ??= yield* newRestartStep
      yield* restartStep(void 0)
    }))

    // An interrupted request is not run again. The server answers the
    // interrupt as it would for a request without a running handler. The flag
    // stays so a later generation still applies it if this one fails first.
    const dispatch = (
      request: ActiveRequest,
      write: EntityState["write"]
    ): Effect.Effect<void> => {
      request.sentTo = write
      request.sentExit = false
      return request.interrupted
        ? write(0, interruptEnvelope(request))
        : write(0, requestEnvelope(request), requestWriteOptions(request))
    }

    // Replay previously dispatched requests before admitting new work, along
    // with the persisted requests queued for the rebuild. The loop also visits
    // requests admitted while it runs, and publishing as it ends means later
    // ones find the handlers ready.
    const replay = Effect.fnUntraced(function*(write: EntityState["write"]) {
      for (const request of activeRequests.values()) {
        if (request.interrupted || (isActive() && (request.sentTo || isPersisted(request)))) {
          yield* dispatch(request, write)
        }
      }
      writeRef.publishUnsafe(write)
    })

    const writeRef = yield* ResourceRef.from(
      scope,
      Effect.fnUntraced(function*(handlerScope) {
        let isShuttingDown = false

        const handlerContext = context.pipe(
          Context.add(CurrentAddress, address),
          Context.add(CurrentRunnerAddress, options.runnerAddress),
          Context.add(KeepAliveLatch, keepAliveLatch),
          Context.add(CurrentActivationScope, scope),
          Context.add(CurrentRetirementLatch, retired),
          Context.add(Scope.Scope, handlerScope),
          Context.add(CurrentLogAnnotations, {})
        )

        // Initiate the behavior for the entity
        const handlers = yield* (entity.protocol.toHandlers(buildHandlers as any).pipe(
          Effect.setContext(handlerContext as Context.Context<any>),
          Effect.sandbox,
          Effect.tapError((cause) => Effect.logError("Defect building entity handlers", cause)),
          Effect.retry(defectRetryPolicy)
        ) as Effect.Effect<Context.Context<Rpc.ToHandler<Rpcs>>>)

        const server = yield* RpcServer.makeNoSerialization(entity.protocol, {
          spanAttributes: {
            ...options.spanAttributes,
            "effect.cluster.entity.id": address.entityId
          },
          concurrency: options.concurrency ?? 1,
          disableFatalDefects: options.disableFatalDefects,
          onFromServer(response): Effect.Effect<void> {
            switch (response._tag) {
              case "Exit": {
                const requestId = Snowflake.Snowflake(response.requestId)
                const request = activeRequests.get(requestId)
                if (!request) return Effect.void

                request.sentReply = true
                request.sentExit = true

                // Rebuild interrupts are not replies; replacement handlers replay the request.
                if (isShuttingDown && Exit.hasInterrupts(response.exit) && isActive()) {
                  return Effect.void
                }

                // RpcServer answers a failed transaction begin with an interrupt.
                let exit = response.exit
                const beginFailure = request.beginFailure
                if (beginFailure) {
                  request.beginFailure = undefined
                  if (isTransient(beginFailure)) return rerun(request)
                  if (!options.disableFatalDefects) return restartFrom(beginFailure)
                  exit = Exit.die(Cause.squash(beginFailure))
                }

                // Interrupted by shutdown, or abandoned because this owner can
                // no longer serve it, so it continues under the next owner.
                const interrupts = Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) ? exit.cause : undefined
                const abandoned = interrupts !== undefined &&
                  (isShuttingDown || request.terminating === true || (ClusterAbandon.isCause(interrupts) && !isOwner()))

                const persisted = storageEnabled && isPersisted(request)
                const writeExit = (exit: Exit.Exit<unknown, unknown>) =>
                  request.message.respond(
                    new Reply.WithExit({
                      requestId,
                      id: snowflakeGen.nextUnsafe(),
                      exit
                    })
                  )
                if (!persisted) {
                  const reply = () =>
                    abandoned ? handBack(request) : Effect.orDie(Effect.andThen(
                      retryRespond(4, Effect.suspend(() => writeExit(exit))),
                      complete(requestId)
                    ))
                  if (request.transaction && Exit.isFailure(exit)) {
                    request.transaction.settle = reply
                    return Effect.void
                  }
                  return reply()
                }

                if (interrupts !== undefined) {
                  // A durable request is left for replay instead of being answered.
                  if (abandoned) {
                    removeActiveRequest(requestId)
                    return options.storage.unregisterReplyHandler(requestId)
                  }
                  // An uninterruptible request ignores the interrupt and runs again.
                  if (isUninterruptibleForServer(request.message.annotations)) {
                    request.sentExit = false
                    return server.write(0, requestEnvelope(request), requestWriteOptions(request)).pipe(
                      Effect.setContext(handlerContext),
                      Effect.forkIn(handlerScope)
                    )
                  }
                }
                // Save once here: retrying an aborted transaction could store a reply without handler writes.
                let fenced = false
                const save = (exit: Exit.Exit<unknown, unknown>) =>
                  Effect.flatMap(
                    options.isShardOwned(address.shardId),
                    (owned): Effect.Effect<void, MalformedMessage | PersistenceError | EntityNotAssignedToRunner> => {
                      if (owned) return writeExit(exit)
                      fenced = true
                      return notAssigned
                    }
                  )
                const respond = (exit: Exit.Exit<unknown, unknown>): Effect.Effect<void> => {
                  const saveOnce = Effect.as(save(exit), false)
                  // Only recovery races retirement: a draining entity still saves its replies.
                  return Effect.catchTag(saveOnce, "PersistenceError", () => {
                    // A failed save may still have committed (e.g. lost COMMIT ack).
                    const recover: Effect.Effect<boolean, MalformedMessage | EntityNotAssignedToRunner> = Effect
                      .flatMap(
                        readStoredExit(requestId),
                        (stored) =>
                          stored
                            ? Effect.succeed(true)
                            : Effect.andThen(
                              restartDelay,
                              // Shutdown or shard release can begin during the delay while the lock is held.
                              Effect.suspend(() =>
                                isOwner() ? Effect.catchTag(saveOnce, "PersistenceError", () => recover) : notAssigned
                              )
                            )
                      )
                    return untilRetired(recover)
                  }).pipe(
                    Effect.matchEffect({
                      onSuccess: (fromStorage) => fromStorage ? completeFromStorage(requestId) : complete(requestId),
                      onFailure: (error) =>
                        error._tag === "EntityNotAssignedToRunner" ? abandon(requestId) : Effect.die(error)
                    })
                  )
                }
                const transaction = request.transaction
                if (!transaction) return respond(exit)

                if (Exit.isSuccess(exit)) {
                  transaction.settle = (outcome) => {
                    if (Exit.isSuccess(outcome)) return complete(requestId)
                    if (fenced) return abandon(requestId)
                    return Effect.flatMap(
                      hasStoredExit(requestId),
                      (committed) => {
                        if (committed) return completeFromStorage(requestId)
                        // Unlike BEGIN, handler in-memory state outlives rollback, so rebuild by default.
                        if (!options.disableFatalDefects) return restartFrom(outcome.cause)
                        if (isTransient(outcome.cause)) return rerun(request)
                        // Writes were rolled back, so do not reply with the handler's success.
                        return respond(Exit.die(Cause.squash(outcome.cause)))
                      }
                    ).pipe(Effect.catch(() => abandon(requestId)))
                  }
                  return Effect.orDie(save(exit))
                }
                transaction.settle = (outcome) => {
                  // A failed rollback adds a defect without committing anything.
                  if (
                    !options.disableFatalDefects &&
                    Exit.isFailure(outcome) &&
                    outcome.cause !== exit.cause &&
                    outcome.cause.reasons.some((reason) =>
                      Cause.isDieReason(reason) &&
                      !exit.cause.reasons.some((r) => Cause.isDieReason(r) && r.defect === reason.defect)
                    )
                  ) return restartFrom(outcome.cause)
                  return Exit.isFailure(outcome) &&
                      isTransient(exit.cause) &&
                      (outcome.cause === exit.cause || isTransient(outcome.cause))
                    ? rerun(request)
                    : respond(exit)
                }
                return Effect.void
              }
              case "Chunk": {
                const request = activeRequests.get(Snowflake.Snowflake(response.requestId))
                if (!request) return Effect.void
                const sequence = request.sequence
                request.sequence++
                if (!request.sentReply) {
                  request.sentReply = true
                }
                return Effect.orDie(retryRespond(
                  4,
                  Effect.suspend(() => {
                    const reply = new Reply.Chunk({
                      requestId: Snowflake.Snowflake(response.requestId),
                      id: snowflakeGen.nextUnsafe(),
                      sequence,
                      values: response.values
                    })
                    request.lastSentChunk = Option.some(reply)
                    return request.message.respond(reply)
                  })
                ))
              }
              case "Defect": {
                return restartFrom(Cause.die(response.defect))
              }
              case "ClientEnd": {
                return endLatch.open
              }
            }
          }
        }).pipe(
          Scope.provide(handlerScope),
          Effect.setContext(Context.merge(handlerContext, handlers))
        )

        const complete = (requestId: Snowflake.Snowflake) =>
          Effect.sync(() => {
            restartStep = undefined
            if (storageEnabled) {
              processedRequestIds.add(requestId)
            }
            removeActiveRequest(requestId)
          })

        // Unregister so callers read the already-stored reply from storage.
        const completeFromStorage = (requestId: Snowflake.Snowflake) =>
          Effect.andThen(
            complete(requestId),
            options.storage.unregisterReplyHandler(requestId)
          )

        // Reset after exit so RpcServer does not drop an immediate redelivery.
        const abandon = (requestId: Snowflake.Snowflake) =>
          Effect.withFiber((fiber) => {
            removeActiveRequest(requestId)
            return Effect.logDebug("Abandoning a request this runner can no longer serve").pipe(
              Effect.andThen(options.storage.unregisterReplyHandler(requestId)),
              Effect.andThen(
                Fiber.await(fiber).pipe(
                  Effect.andThen(Effect.ignore(options.storage.resetRequests([requestId]))),
                  Effect.forkIn(managerScope)
                )
              )
            )
          })

        // Only a successful empty read proves no reply was stored; catchCause retries
        // storage-returned interrupts too, while fiber interruption still exits the loop.
        const readStoredExit = (requestId: Snowflake.Snowflake): Effect.Effect<boolean, EntityNotAssignedToRunner> => {
          const ids = [requestId]
          return Effect.suspend(function read(): Effect.Effect<boolean, EntityNotAssignedToRunner> {
            if (!isOwner()) return notAssigned
            return options.storage.repliesForUnfiltered(ids).pipe(
              Effect.map(hasExitReply),
              Effect.catchCause(() => Effect.andThen(restartDelay, Effect.suspend(read)))
            )
          })
        }

        const hasStoredExit = (requestId: Snowflake.Snowflake): Effect.Effect<boolean, EntityNotAssignedToRunner> =>
          untilRetired(readStoredExit(requestId))

        // Runs a request again after a backoff, once its fiber has exited. A
        // rebuild replays the request itself, and an interrupt arriving during
        // the backoff answers it; a retired entity, or one whose shard is
        // gone, leaves it for the next owner.
        const rerun = (request: ActiveRequest) => {
          const requestId = request.message.envelope.requestId
          request.sentExit = false
          request.sentReply = Option.isSome(request.lastSentChunk)
          return restartDelay.pipe(
            Effect.andThen(Effect.suspend(() =>
              activeRequests.get(requestId) !== request || request.sentExit
                ? Effect.void
                : isOwner()
                ? server.write(0, requestEnvelope(request), requestWriteOptions(request))
                : Effect.interrupt
            )),
            Effect.onInterrupt(() => {
              if (activeRequests.get(requestId) !== request || request.sentExit || isOwner()) return Effect.void
              // Handed back once the handlers are gone.
              if (!isPersisted(request)) return Effect.void
              removeActiveRequest(requestId)
              return options.storage.unregisterReplyHandler(requestId)
            }),
            Effect.setContext(handlerContext),
            Effect.forkIn(handlerScope)
          )
        }

        // Uninterruptible, as a reply failing during replay supersedes the very
        // fiber running this, which must still fork the restart. Do not inherit
        // the failed handler's transaction context.
        const restartFrom = (cause: Cause.Cause<unknown>): Effect.Effect<void> =>
          Effect.uninterruptible(Effect.suspend(() => {
            if (!isActive()) return endLatch.open
            const rebuild = writeRef.rebuildUnsafe({ from: server.write, prepare: replay })
            if (!rebuild) return Effect.void
            return Effect.forkIn(Effect.setContext(restart(cause, rebuild), handlerContext), managerScope)
          }))

        yield* Scope.addFinalizer(
          handlerScope,
          Effect.sync(() => {
            isShuttingDown = true
          })
        )

        return server.write
      }),
      (release) => activeTeardowns.aroundActivation(scope, release)
    )

    function restart(cause: Cause.Cause<unknown>, rebuild: Effect.Effect<void>): Effect.Effect<void> {
      return Effect.logError("Defect in entity, restarting", cause).pipe(
        Effect.andThen(restartDelay),
        Effect.flatMap(() => isActive() ? rebuild : endLatch.open),
        Effect.annotateLogs({
          module: "EntityManager",
          address,
          runner: options.runnerAddress
        }),
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.void
          const retry = isActive() ? writeRef.rebuildUnsafe({ prepare: replay }) : undefined
          return retry ? restart(cause, retry) : Effect.void
        })
      )
    }

    const state: EntityState = {
      scope,
      address,
      write(clientId, message, writeOptions) {
        return Effect.suspend(() => {
          const write = writeRef.getUnsafe()
          // Interrupts, acks and EOF reach the handlers even during shutdown.
          if (write) return write(clientId, message, writeOptions)
          const preparing = writeRef.preparingUnsafe()
          switch (message._tag) {
            case "Interrupt": {
              const request = activeRequests.get(Snowflake.Snowflake(message.requestId))
              // Uninterruptible requests ignore interrupts.
              if (!request || request.interrupted || isUninterruptibleForServer(request.message.annotations)) {
                return Effect.void
              }
              // Remembered for the next dispatch, unless already replayed.
              request.interrupted = true
              return preparing && request.sentTo === preparing
                ? preparing(clientId, message, writeOptions)
                : Effect.void
            }
            case "Ack": {
              // Without a replacement, the chunk came from the failed handlers
              // and nothing will wait for its ack.
              return preparing ? preparing(clientId, message, writeOptions) : Effect.void
            }
            default: {
              return Effect.flatMap(writeRef.await, (write) => write(clientId, message, writeOptions))
            }
          }
        })
      },
      // The storage read loop serves every entity, so nothing it delivers may
      // wait for handlers to be ready, as that never happens if every rebuild
      // fails. Only a non-persisted request waits, on its sender's own fiber.
      sendRequest: (request) =>
        Effect.suspend(function send(): Effect.Effect<void, EntityNotAssignedToRunner> {
          const requestId = request.message.envelope.requestId
          // The caller may have left, or a rebuild may have sent the request,
          // since it was admitted.
          if (activeRequests.get(requestId) !== request || request.sentTo) return Effect.void
          if (!isActive()) {
            removeActiveRequest(requestId)
            return notAssigned
          }
          const write = writeRef.getUnsafe()
          if (write) return dispatch(request, write)
          // Left for the rebuild to send.
          if (isPersisted(request)) return Effect.void
          return Effect.flatMap(Effect.raceFirst(writeRef.await, retired.await), send)
        }),
      activeRequests,
      lastActiveCheck: clock.currentTimeMillisUnsafe(),
      keepAliveLatch,
      keepAliveRequestId: undefined
    }

    // During shutdown, signal that no more messages will be processed
    // and wait for the fiber to complete.
    //
    // If the termination timeout is reached, let the server clean itself up
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() => {
        if (activeServers.get(address.entityId) === state) {
          activeServers.delete(address.entityId)
        }
        closeLatches.closing = true
        activeTeardowns.acquireActivation(scope)
        retired.openUnsafe()
        drainingServers.set(address.entityId, state)
        return Effect.raceFirst(
          Effect.gen(function*() {
            for (const [requestId, request] of activeRequests) {
              if (
                !request.sentTo || request.sentExit ||
                !Context.get(request.message.annotations, ClusterSchema.InterruptOnTermination) ||
                isUninterruptibleForServer(request.message.annotations)
              ) continue
              request.terminating = true
              yield* state.write(0, { _tag: "Interrupt", requestId: requestId as any, interruptors: [] })
            }
            // A handler this drain waits for may be parked on a request the
            // retired entity will never start, such as its own queued request.
            // Release callers before `Eof`, which waits for handler acquisition.
            yield* options.abandonUndelivered(
              address,
              (requestId) => activeRequests.get(requestId)?.sentTo !== undefined
            )
            yield* state.write(0, { _tag: "Eof" })
          }).pipe(
            Effect.andThen(endLatch.await),
            // A defect restart that finds the entity retired opens `endLatch`
            // without building handlers, so the writes above may never land.
            Effect.raceFirst(endLatch.await),
            Effect.timeoutOption(config.entityTerminationTimeout),
            Effect.interruptible
          ),
          Effect.interruptible(closeLatches.force.await)
        ).pipe(Effect.ensuring(Effect.sync(() => {
          if (drainingServers.get(address.entityId) === state) {
            drainingServers.delete(address.entityId)
          }
        })))
      })
    )
    if (!options.sharding.hasShardId(address.shardId)) {
      return yield* new EntityNotAssignedToRunner({ address })
    }
    // Do not make shard interruption wait for an entity that is still building.
    serverCloseLatches.add(closeLatches)
    activeServers.set(address.entityId, state)
    if (reapable) reaper.wakeUnsafe()
    residentMailboxes.add(activeRequests)
    if (mailboxMetrics) {
      mailboxSeries = registerMailboxSize(address, activeRequests)
    }

    return state
  }, Effect.provideService(CurrentLogAnnotations, {})))

  if (reapable) {
    yield* reaper.register({
      maxIdleTime,
      servers: activeServers,
      entities
    })
  }

  // The series reads the active entity count on snapshot, so an idle runner
  // does no work.
  const entitiesSeries = Metric.registerUnsafe(
    Metric.withAttributes(ClusterMetrics.entities, { type: entity.type }),
    context as Context.Context<never>,
    {
      get: () => ({ value: BigInt(activeServers.size) }),
      update: constVoid,
      modify: constVoid
    }
  )
  yield* Scope.addFinalizer(managerScope, Effect.sync(entitiesSeries.remove))

  function sendEnvelope(server: EntityState, message: Message.IncomingEnvelope): Effect.Effect<void> {
    const entry = server.activeRequests.get(message.envelope.requestId)
    if (!entry) {
      return Effect.void
    } else if (
      message.envelope._tag === "AckChunk" &&
      Option.isSome(entry.lastSentChunk) &&
      message.envelope.replyId !== entry.lastSentChunk.value.id
    ) {
      return Effect.void
    }
    return server.write(
      0,
      message.envelope._tag === "AckChunk"
        ? { _tag: "Ack", requestId: message.envelope.requestId as any }
        : {
          _tag: "Interrupt",
          requestId: message.envelope.requestId as any,
          interruptors: []
        }
    )
  }

  function sendLocal<R extends Rpc.Any>(
    message: Message.IncomingLocal<R>
  ): Effect.Effect<void, EntityNotAssignedToRunner | MailboxFull | AlreadyProcessingMessage> {
    if (message._tag === "IncomingEnvelope") {
      const draining = drainingServers.get(message.envelope.address.entityId)
      if (draining?.activeRequests.has(message.envelope.requestId)) {
        return sendEnvelope(draining, message)
      }
    }
    return Effect.provideService(
      Effect.suspend(function loop(): Effect.Effect<
        void,
        EntityNotAssignedToRunner | MailboxFull | AlreadyProcessingMessage
      > {
        // Admit in the same step that finds the attached instance, so the
        // reaper cannot detach it in between.
        const server = entities.getUnsafe(message.envelope.address)
        if (server === undefined) {
          return Effect.flatMap(
            // An activation is interrupted when its shard is released, or when
            // the map closes.
            Effect.catchCauseIf(
              entities.get(message.envelope.address),
              Cause.hasInterruptsOnly,
              () => Effect.fail(new EntityNotAssignedToRunner({ address: message.envelope.address }))
            ),
            loop
          )
        }
        switch (message._tag) {
          case "IncomingRequestLocal": {
            // If the request is already running, then we might have more than
            // one sender for the same request. In this case, the other senders
            // should resume from storage only.
            let entry = server.activeRequests.get(message.envelope.requestId)
            if (entry || processedRequestIds.has(message.envelope.requestId)) {
              return Effect.fail(
                new AlreadyProcessingMessage({
                  envelopeId: message.envelope.requestId,
                  address: message.envelope.address
                })
              )
            }

            const rpc = entityRpcs.get(message.envelope.tag)! as any as Rpc.AnyWithProps
            if (!storageEnabled && Context.get(message.annotations, Persisted)) {
              return Effect.die(
                "EntityManager.sendLocal: Cannot process a persisted message without MessageStorage"
              )
            }

            // Cluster internal RPCs

            // keep-alive RPC
            if (rpc._tag === KeepAliveRpc._tag) {
              const msg = message as unknown as Message.IncomingRequestLocal<typeof KeepAliveRpc>
              const reply = Effect.suspend(() =>
                Effect.orDie(retryRespond(
                  4,
                  msg.respond(
                    new Reply.WithExit<typeof KeepAliveRpc>({
                      requestId: message.envelope.requestId,
                      id: snowflakeGen.nextUnsafe(),
                      exit: Exit.void
                    })
                  )
                ))
              )

              // Redelivery must not acknowledge the request held until the latch opens.
              if (server.keepAliveRequestId === message.envelope.requestId) return Effect.void
              if (server.keepAliveRequestId !== undefined) return reply
              server.keepAliveRequestId = message.envelope.requestId
              // Re-check: the latch may close again before this fiber runs.
              const release: Effect.Effect<void> = server.keepAliveLatch.whenOpen(Effect.suspend(() => {
                if (!server.keepAliveLatch.isOpen()) return release
                server.keepAliveRequestId = undefined
                return reply
              }))
              return release.pipe(
                Effect.forkIn(server.scope, { startImmediately: true }),
                Effect.asVoid
              )
            }

            if (mailboxCapacity !== "unbounded" && server.activeRequests.size >= mailboxCapacity) {
              return Effect.fail(new MailboxFull({ address: message.envelope.address }))
            }

            const callerScope = message.callerScope !== undefined &&
                !Context.get(message.annotations, Persisted) &&
                Context.get(message.annotations, ClusterSchema.Uninterruptible) === false
              ? message.callerScope
              : undefined
            if (callerScope?.state._tag === "Closed") {
              return Effect.void
            }
            entry = {
              rpc,
              message,
              sentReply: false,
              sentExit: false,
              lastSentChunk: Option.filter(
                message.lastSentReply,
                (reply): reply is Reply.Chunk<Rpc.Any> => reply._tag === "Chunk"
              ),
              sequence: Option.match(message.lastSentReply, {
                onNone: () => 0,
                onSome: (reply) => reply._tag === "Chunk" ? reply.sequence + 1 : 0
              }),
              callerScope
            }
            server.activeRequests.set(message.envelope.requestId, entry)
            if (callerScope !== undefined) {
              // Register cleanup atomically with admission, including requests awaiting delivery.
              scopeAddFinalizerUnsafe(callerScope, {}, () =>
                Effect.sync(() => {
                  if (server.activeRequests.delete(message.envelope.requestId) && server.activeRequests.size === 0) {
                    server.lastActiveCheck = clock.currentTimeMillisUnsafe()
                  }
                }))
            }
            return server.sendRequest(entry)
          }
          case "IncomingEnvelope": {
            return sendEnvelope(server, message)
          }
        }
      }),
      CurrentLogAnnotations,
      {}
    )
  }

  // Bind each handler fiber, including replays, before its body runs.
  const bindToCaller = (callerScope: Scope.Scope) => <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.withFiber<A, E, R>((fiber) => {
      if (callerScope.state._tag === "Closed") return Effect.interrupt
      const key = {}
      scopeAddFinalizerUnsafe(callerScope, key, () => Effect.sync(() => fiber.interruptUnsafe(fiber.id)))
      return Effect.ensuring(effect, Effect.sync(() => scopeRemoveFinalizerUnsafe(callerScope, key)))
    })

  const requestWriteOptions = (
    entry: {
      readonly message: Message.IncomingRequestLocal<any>
      readonly callerScope?: Scope.Scope | undefined
      transaction?: RequestTransaction | undefined
      beginFailure?: Cause.Cause<unknown> | undefined
    }
  ): Parameters<EntityState["write"]>[2] => {
    const onTransaction = !Context.get(entry.message.annotations, WithTransaction)
      ? undefined
      : <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        // Interrupts during commit must not hide the outcome from settle.
        Effect.uninterruptibleMask((restore) => {
          const transaction: RequestTransaction = {}
          entry.transaction = transaction
          entry.beginFailure = undefined
          let begun = false
          return Effect.onExit(
            options.storage.withTransaction(Effect.suspend(() => {
              begun = true
              return restore(effect)
            })),
            (outcome) => {
              if (entry.transaction === transaction) entry.transaction = undefined
              if (!begun && Exit.isFailure(outcome) && !Cause.hasInterrupts(outcome.cause)) {
                entry.beginFailure = outcome.cause
              }
              return transaction.settle ? transaction.settle(outcome) : Effect.void
            }
          )
        })
    const onCaller = entry.callerScope && bindToCaller(entry.callerScope)
    if (!onCaller) return onTransaction && { onRequest: onTransaction }
    return { onRequest: onTransaction ? (effect) => onCaller(onTransaction(effect)) : onCaller }
  }

  const decodeMessage = makeMessageDecode(entityRpcs)

  const runFork = Effect.runForkWith(context)

  return identity<EntityManager>({
    interruptShard: (shardId: ShardId, options) =>
      Effect.suspend(function loop(): Effect.Effect<void> {
        // Release the senders waiting on an entity that is still building, but
        // do not wait for its builder, which may never finish.
        entities.cancelPendingUnsafe(
          (address) => shardId[Equal.symbol](address.shardId),
          (scope, activation) => {
            activeTeardowns.acquireActivation(scope)
            activation.addObserver(() => activeTeardowns.releaseActivation(scope))
          }
        )
        const fibers = Arr.empty<Fiber.Fiber<void>>()
        if (options?.force === true) {
          serverCloseLatches.forEach((latches) => {
            if (shardId[Equal.symbol](latches.address.shardId)) {
              latches.force.openUnsafe()
            }
          })
        }
        // Look entities up by address: `activeServers` is keyed by entity id,
        // so an entity with the same id on another shard can hide this one.
        serverCloseLatches.forEach((latches) => {
          if (shardId[Equal.symbol](latches.address.shardId)) {
            if (!latches.closing) {
              fibers.push(runFork(entities.removeIgnore(latches.address)))
            }
            fibers.push(runFork(latches.closed.await))
          }
        })
        if (fibers.length === 0) return Effect.void
        return Effect.flatMap(Fiber.joinAll(fibers), loop)
      }),
    isProcessingFor(message, options) {
      if (
        options?.excludeReplies !== true && options?.excludeCompleted !== true &&
        processedRequestIds.has(message.envelope.requestId)
      ) {
        return true
      }
      const state = activeServers.get(message.envelope.address.entityId)
      if (!state) return false
      const request = state.activeRequests.get(message.envelope.requestId)
      if (request === undefined) {
        return false
      } else if (options?.excludeReplies && request.sentReply) {
        return false
      } else if (options?.excludeCompleted && request.sentExit) {
        return false
      }
      return true
    },
    clearProcessed() {
      processedRequestIds.clear()
    },
    hasServersUnsafe(shardId) {
      for (const { address } of serverCloseLatches) {
        if (shardId[Equal.symbol](address.shardId)) return true
      }
      return false
    },
    isResidentUnsafe: (address) => entities.hasUnsafe(address),
    residentAddressesUnsafe: () => entities.keysUnsafe(),
    sendLocal,
    send: (message) =>
      decodeMessage(message).pipe(
        Effect.matchEffect({
          onFailure: (cause) => {
            if (message._tag === "IncomingEnvelope") {
              return Effect.die(new MalformedMessage({ cause }))
            }
            return Effect.orDie(message.respond(
              new Reply.ReplyWithContext({
                reply: new Reply.WithExit({
                  id: snowflakeGen.nextUnsafe(),
                  requestId: message.envelope.requestId,
                  exit: Exit.die(new MalformedMessage({ cause }))
                }),
                rpc: entityRpcs.get(message.envelope.tag)!,
                context: context as any
              })
            ))
          },
          onSuccess: (decoded) => {
            if (decoded._tag === "IncomingEnvelope") {
              return sendLocal(decoded)
            }
            const request = message as Message.IncomingRequest<any>
            const rpc = entityRpcs.get(decoded.envelope.tag)!
            return sendLocal(
              new Message.IncomingRequestLocal({
                annotations: Context.get(rpc.annotations, ClusterSchema.Dynamic)(
                  rpc.annotations,
                  decoded.envelope as any
                ),
                envelope: decoded.envelope,
                lastSentReply: decoded.lastSentReply,
                callerScope: request.callerScope,
                respond: (reply) =>
                  request.respond(
                    new Reply.ReplyWithContext({
                      reply,
                      rpc,
                      context: context as any
                    })
                  )
              })
            )
          }
        }),
        Effect.provideContext(context as Context.Context<unknown>)
      ),
    activeEntityCount: Effect.sync(() => activeServers.size)
  })
})

const defaultRetryPolicy = Schedule.min([
  Schedule.exponential(500, 1.5),
  Schedule.spaced("10 seconds")
])

const makeMessageDecode = <Rpcs extends Rpc.Any>(entityRpcs: Map<string, Rpcs>) => {
  const decodeRequest = Effect.fnUntracedEager(function*(
    message: Message.IncomingRequest<Rpcs>,
    rpc: Rpc.AnyWithProps
  ) {
    const codecFor = message.codecFor
    const payload = yield* Schema.decodeEffect(codecFor(rpc.payloadSchema))(message.envelope.payload)
    const lastSentReply = Option.isNone(message.lastSentReply) ?
      message.lastSentReply :
      Option.some(yield* Schema.decodeEffect(Reply.Reply(rpc, codecFor))(message.lastSentReply.value))
    return {
      _tag: "IncomingRequest",
      envelope: {
        ...message.envelope,
        payload
      } as Envelope.Request.Any,
      lastSentReply
    } as const
  })

  return (message: Message.Incoming<Rpcs>): Effect.Effect<
    {
      readonly _tag: "IncomingRequest"
      readonly envelope: Envelope.Request.Any
      readonly lastSentReply: Option.Option<Reply.Reply<Rpcs>>
    } | Message.IncomingEnvelope,
    Schema.SchemaError,
    Rpc.ServicesServer<Rpcs>
  > => {
    if (message._tag === "IncomingEnvelope") {
      return Effect.succeed(message)
    }
    const rpc = entityRpcs.get(message.envelope.tag) as any as Rpc.AnyWithProps
    if (!rpc) {
      return Effect.fail(
        new Schema.SchemaError(
          new SchemaIssue.InvalidValue({
            message: "Expected a known entity RPC tag"
          })
        )
      )
    }
    return decodeRequest(message, rpc) as any as Effect.Effect<
      {
        readonly _tag: "IncomingRequest"
        readonly envelope: Envelope.Request.Any
        readonly lastSentReply: Option.Option<Reply.Reply<Rpcs>>
      },
      Schema.SchemaError,
      Rpc.ServicesServer<Rpcs>
    >
  }
}

const requestEnvelope = (entry: {
  readonly message: Message.IncomingRequestLocal<any>
  readonly lastSentChunk: Option.Option<Reply.Chunk<Rpc.Any>>
}): Parameters<EntityState["write"]>[1] => ({
  ...entry.message.envelope,
  id: entry.message.envelope.requestId as any,
  tag: entry.message.envelope.tag as any,
  payload: new Request({
    ...entry.message.envelope,
    lastSentChunk: entry.lastSentChunk
  } as any) as any
})

const interruptEnvelope = (entry: {
  readonly message: Message.IncomingRequestLocal<any>
}): Parameters<EntityState["write"]>[1] => ({
  _tag: "Interrupt",
  requestId: entry.message.envelope.requestId as any,
  interruptors: []
})

const isPersisted = (entry: { readonly message: Message.IncomingRequestLocal<any> }): boolean =>
  Context.get(entry.message.annotations, Persisted)

const hasExitReply = (replies: ReadonlyArray<Reply.Encoded>): boolean =>
  replies.some((reply) => reply._tag === "WithExit")

const isTransient = (cause: Cause.Cause<unknown>): boolean =>
  cause.reasons.length > 0 &&
  cause.reasons.every((reason) => {
    if (!Cause.isDieReason(reason)) return false
    const defect = reason.defect instanceof PersistenceError ? reason.defect.cause : reason.defect
    return isSqlError(defect) && defect.isRetryable
  })

const retryRespond = <A, E, R>(times: number, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  times === 0 ?
    effect :
    Effect.catch(effect, () => Effect.delay(retryRespond(times - 1, effect), 200))
