import { describe, it } from "@effect/vitest"
import { Cause, Clock, DateTime, Effect, Exit, Fiber, Latch, Option, PrimaryKey, Schema, Stream } from "effect"
import { ClusterSchema, DeliverAt, Entity, EntityId, ShardId } from "effect/cluster"
import { Rpc, RpcSchema } from "effect/rpc"
import { Assert } from "effect/testing"
import { type Backend, make } from "./harness.ts"

class KeyedPayload extends Schema.Class<KeyedPayload>("ClusterPersistenceKeyedPayload")({
  id: Schema.String
}) {
  [PrimaryKey.symbol]() {
    return this.id
  }
}

class ScheduledPayload extends Schema.Class<ScheduledPayload>("ClusterPersistenceScheduledPayload")({
  deliverAt: Schema.Number,
  id: Schema.String
}) {
  [PrimaryKey.symbol]() {
    return this.id
  }

  [DeliverAt.symbol]() {
    return DateTime.makeUnsafe(this.deliverAt)
  }
}

const PersistedRpc = Rpc.make("Persisted", {
  payload: KeyedPayload,
  success: Schema.String
})

const StoredReplyRpc = Rpc.make("StoredReply", {
  payload: KeyedPayload,
  success: Schema.String
})

const UninterruptibleRpc = Rpc.make("Uninterruptible", {
  payload: KeyedPayload,
  success: Schema.String
}).annotate(ClusterSchema.Uninterruptible, true)

const VolatileRpc = Rpc.make("Volatile", {
  payload: KeyedPayload,
  success: Schema.String
}).annotate(ClusterSchema.Persisted, false)

const TypedFailureRpc = Rpc.make("TypedFailure", {
  error: Schema.String,
  payload: KeyedPayload,
  success: Schema.Never
})

const DefectRpc = Rpc.make("Defect", {
  payload: KeyedPayload,
  success: Schema.Never
})

const HealthyRpc = Rpc.make("Healthy", {
  payload: KeyedPayload,
  success: Schema.String
})

const UnencodableRpc = Rpc.make("Unencodable", {
  payload: KeyedPayload,
  success: Schema.Unknown
})

const NonJsonFailureRpc = Rpc.make("NonJsonFailure", {
  error: Schema.Unknown,
  payload: KeyedPayload,
  success: Schema.Never
})

const StreamedRpc = Rpc.make("Streamed", {
  payload: KeyedPayload,
  success: RpcSchema.Stream(Schema.Number, Schema.Never)
})

const ScheduledRpc = Rpc.make("Scheduled", {
  payload: ScheduledPayload,
  success: Schema.Number
})

const PersistenceEntity = Entity.make("ClusterIntegrationPersistence", [
  PersistedRpc,
  StoredReplyRpc,
  UninterruptibleRpc,
  VolatileRpc,
  TypedFailureRpc,
  DefectRpc,
  HealthyRpc,
  UnencodableRpc,
  NonJsonFailureRpc,
  StreamedRpc,
  ScheduledRpc
]).annotateRpcs(ClusterSchema.Persisted, true)

const freshState = () => ({
  completedUninterruptible: 0,
  completedVolatile: 0,
  counts: new Map<string, number>(),
  healthyEntered: Latch.makeUnsafe(),
  healthyGate: Latch.makeUnsafe(),
  scheduledDeliveries: [] as Array<number>,
  streamTerminalEntered: Latch.makeUnsafe(),
  streamTerminalGate: Latch.makeUnsafe(),
  streamThirdEntered: Latch.makeUnsafe(),
  streamThirdGate: Latch.makeUnsafe(),
  uninterruptibleEntered: Latch.makeUnsafe(),
  uninterruptibleGate: Latch.makeUnsafe(),
  volatileEntered: Latch.makeUnsafe(),
  volatileGate: Latch.makeUnsafe()
})

let state = freshState()

const resetState = () => {
  state = freshState()
}

const increment = (tag: string, id: string) => {
  const key = `${tag}:${id}`
  const next = (state.counts.get(key) ?? 0) + 1
  state.counts.set(key, next)
  return next
}

const count = (tag: string, id: string) => state.counts.get(`${tag}:${id}`) ?? 0

const assertStoredAsDefect = Effect.fnUntraced(function*<A, E>(
  request: Effect.Effect<A, E>,
  tag: string,
  id: string
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const exit = yield* request.pipe(Effect.exit)
    Assert.isExitFailure(exit)
    if (Exit.isFailure(exit)) {
      Assert.includes(Cause.pretty(exit.cause), "MalformedMessage")
    }
  }
  Assert.strictEquals(count(tag, id), 1)
})

const PersistenceEntityLayer = PersistenceEntity.toLayer({
  Defect: ({ payload }) =>
    Effect.sync(() => increment("Defect", payload.id)).pipe(
      Effect.andThen(Effect.die(`defect:${payload.id}`))
    ),
  Healthy: Effect.fnUntraced(function*({ payload }) {
    increment("Healthy", payload.id)
    if (payload.id.endsWith("-blocked")) {
      state.healthyEntered.openUnsafe()
      yield* state.healthyGate.await
    }
    return `healthy:${payload.id}`
  }),
  NonJsonFailure: ({ payload }) =>
    Effect.sync(() => increment("NonJsonFailure", payload.id)).pipe(
      Effect.andThen(Effect.fail(new Error(`non-json:${payload.id}`)))
    ),
  Persisted: ({ payload }) =>
    Effect.sync(() => {
      increment("Persisted", payload.id)
      return `persisted:${payload.id}`
    }),
  Scheduled: Effect.fnUntraced(function*({ payload }) {
    increment("Scheduled", payload.id)
    const deliveredAt = yield* Clock.currentTimeMillis
    state.scheduledDeliveries.push(deliveredAt)
    return deliveredAt
  }),
  StoredReply: ({ payload }) =>
    Effect.sync(() => {
      increment("StoredReply", payload.id)
      return `stored:${payload.id}`
    }),
  Streamed: (request) => {
    increment("Streamed", request.payload.id)
    const start = Option.match(request.lastSentChunkValue, {
      onNone: () => 0,
      onSome: (value) => value + 1
    })
    const values = request.payload.id.endsWith("-terminal-race") ? [0] : [0, 1, 2, 3, 4]
    const stream = Stream.fromIterable(values.slice(start)).pipe(
      Stream.mapEffect((value) => {
        if (request.payload.id.endsWith("-restart") && value === 2) {
          state.streamThirdEntered.openUnsafe()
          return Effect.as(state.streamThirdGate.await, value)
        }
        return Effect.succeed(value)
      }),
      Stream.rechunk(1)
    )
    if (!request.payload.id.endsWith("-terminal-race")) return stream
    return Stream.concat(
      stream,
      Stream.fromEffect(
        Effect.sync(() => state.streamTerminalEntered.openUnsafe()).pipe(
          Effect.andThen(state.streamTerminalGate.await)
        )
      ).pipe(Stream.drain)
    )
  },
  TypedFailure: ({ payload }) =>
    Effect.sync(() => increment("TypedFailure", payload.id)).pipe(
      Effect.andThen(Effect.fail(`typed:${payload.id}`))
    ),
  Uninterruptible: Effect.fnUntraced(function*({ payload }) {
    increment("Uninterruptible", payload.id)
    state.uninterruptibleEntered.openUnsafe()
    yield* state.uninterruptibleGate.await
    state.completedUninterruptible++
    return `uninterruptible:${payload.id}`
  }),
  Unencodable: ({ payload }) =>
    Effect.sync(() => {
      increment("Unencodable", payload.id)
      return new Error(`unencodable:${payload.id}`)
    }),
  Volatile: Effect.fnUntraced(function*({ payload }) {
    increment("Volatile", payload.id)
    state.volatileEntered.openUnsafe()
    yield* state.volatileGate.await
    state.completedVolatile++
    return `volatile:${payload.id}`
  })
}, { disableFatalDefects: true })

describe("cluster message persistence integration", () => {
  for (const backend of ["pg", "mysql"] satisfies ReadonlyArray<Backend>) {
    it.live(`${backend}: delivers a persisted request sent while its runner is down exactly once`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        const owner = yield* cluster.ownerOfEntity(PersistenceEntity, "restart")
        yield* cluster.kill(owner!)

        const client = yield* cluster.getClient(PersistenceEntity)
        const replyFiber = yield* client("restart").Persisted(
          new KeyedPayload({ id: `${backend}-restart` })
        ).pipe(Effect.forkChild({ startImmediately: true }))
        yield* cluster.waitUntil(
          "The request was not persisted while the runner was down",
          Effect.map(cluster.unprocessedMessageCount, (value) => value === 1)
        )

        yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        Assert.strictEquals(yield* Fiber.join(replyFiber), `persisted:${backend}-restart`)
        yield* cluster.waitUntil(
          "The persisted reply was not recorded",
          Effect.map(cluster.repliedMessageCount, (value) => value === 1)
        )
        Assert.strictEquals(count("Persisted", `${backend}-restart`), 1)
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 0,
          replied: 1,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: replays a request whose reply was fenced by a slow lock check`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({
          backend,
          config: { shardsPerGroup: 2 },
          entities: PersistenceEntityLayer
        })
        const [runner] = yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-fenced`
        yield* cluster.holdShardLockCheck(runner, yield* cluster.shardOfEntity(PersistenceEntity, "fence"))

        Assert.strictEquals(yield* client("fence").Persisted(new KeyedPayload({ id })), `persisted:${id}`)
        Assert.strictEquals(count("Persisted", id), 2)
      }))

    it.live(`${backend}: serves primary-key duplicates from the stored reply`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        yield* cluster.start(2)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-stored`
        const payload = new KeyedPayload({ id })

        Assert.strictEquals(yield* client("stored").StoredReply(payload), `stored:${id}`)
        const firstOwner = yield* cluster.ownerOfEntity(PersistenceEntity, "stored")
        yield* cluster.kill(firstOwner!)
        yield* cluster.waitForStableAssignments()

        Assert.strictEquals(yield* client("stored").StoredReply(payload), `stored:${id}`)
        Assert.strictEquals(count("StoredReply", id), 1)
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 0,
          replied: 1,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: does not lose an uninterruptible request during runner shutdown`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({
          backend,
          config: { entityTerminationTimeout: 100 },
          entities: PersistenceEntityLayer
        })
        const [owner] = yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-uninterruptible`
        const replyFiber = yield* client("uninterruptible").Uninterruptible(
          new KeyedPayload({ id })
        ).pipe(Effect.forkChild({ startImmediately: true }))
        yield* cluster.waitUntil(
          "The uninterruptible handler did not start",
          Effect.as(state.uninterruptibleEntered.await, true)
        )

        const stopping = yield* cluster.stop(owner).pipe(Effect.forkChild({ startImmediately: true }))
        yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        yield* cluster.waitUntil(
          "The uninterruptible request was not resumed by the replacement runner",
          Effect.sync(() => count("Uninterruptible", id) >= 2)
        )
        state.uninterruptibleGate.openUnsafe()
        yield* cluster.waitUntil(
          "The resumed uninterruptible request did not complete",
          Effect.sync(() => state.completedUninterruptible === 1)
        )

        Assert.strictEquals(yield* Fiber.join(replyFiber), `uninterruptible:${id}`)
        yield* Fiber.join(stopping)
        Assert.strictEquals(yield* cluster.repliedMessageCount, 1)
      }))

    it.live(`${backend}: does not store or redeliver a volatile request after runner failure`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({
          backend,
          config: { entityTerminationTimeout: 100 },
          entities: PersistenceEntityLayer
        })
        const [owner] = yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-volatile`
        const requestFiber = yield* client("volatile").Volatile(
          new KeyedPayload({ id }),
          { discard: true }
        ).pipe(Effect.forkChild({ startImmediately: true }))
        yield* cluster.waitUntil(
          "The volatile handler did not start",
          Effect.as(state.volatileEntered.await, true)
        )

        yield* cluster.kill(owner)
        yield* Fiber.interrupt(requestFiber)
        state.volatileGate.openUnsafe()
        yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        const observationDeadline = (yield* Clock.currentTimeMillis) + 1_000
        yield* cluster.waitUntil(
          "The volatile redelivery observation window did not elapse",
          Effect.map(Clock.currentTimeMillis, (now) => now >= observationDeadline),
          "2 seconds"
        )

        Assert.strictEquals(count("Volatile", id), 1)
        Assert.strictEquals(state.completedVolatile, 0)
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 0,
          replied: 0,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: completes a discarded volatile caller while the handler is still blocked`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({
          backend,
          config: { entityTerminationTimeout: 100 },
          entities: PersistenceEntityLayer
        })
        yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-discarded-volatile`
        const caller = yield* client("discarded-volatile").Volatile(
          new KeyedPayload({ id }),
          { discard: true }
        ).pipe(Effect.forkChild({ startImmediately: true }))
        yield* cluster.waitUntil(
          "The discarded volatile handler did not start",
          Effect.as(state.volatileEntered.await, true)
        )
        yield* cluster.waitUntil(
          "The discarded volatile caller waited for the blocked handler",
          Effect.sync(() => caller.pollUnsafe() !== undefined)
        )

        yield* Fiber.join(caller)
        Assert.strictEquals(count("Volatile", id), 1)
      }))

    it.live(`${backend}: stores an unencodable persisted reply as a defect and does not hang the caller`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        yield* cluster.start(2)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-unencodable`
        const payload = new KeyedPayload({ id })

        yield* assertStoredAsDefect(client("unencodable").Unencodable(payload), "Unencodable", id)
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 1,
          replied: 0,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: isolates a reply-encoding failure so a sibling request on the same connection succeeds`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const badEntityId = `${backend}-encoding-bad`
        const siblingEntityId = `${backend}-encoding-sibling`

        const healthyId = `${backend}-healthy-blocked`
        const healthy = yield* client(siblingEntityId).Healthy(
          new KeyedPayload({ id: healthyId })
        ).pipe(Effect.forkChild({ startImmediately: true }))
        yield* cluster.waitUntil(
          "The sibling request did not start",
          Effect.as(state.healthyEntered.await, true)
        )

        const badId = `${backend}-encoding-failure`
        const bad = yield* client(badEntityId).Unencodable(
          new KeyedPayload({ id: badId })
        ).pipe(Effect.exit)
        Assert.isExitFailure(bad)
        if (Exit.isFailure(bad)) {
          Assert.includes(Cause.pretty(bad.cause), "MalformedMessage")
        }

        state.healthyGate.openUnsafe()
        Assert.strictEquals(yield* Fiber.join(healthy), `healthy:${healthyId}`)
        Assert.strictEquals(count("Unencodable", badId), 1)
        Assert.strictEquals(count("Healthy", healthyId), 1)
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 1,
          replied: 1,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: persists a non-JSON Error as a serializable defect`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        yield* cluster.start(2)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-non-json-failure`
        const payload = new KeyedPayload({ id })

        yield* assertStoredAsDefect(
          client("non-json-failure").NonJsonFailure(payload),
          "NonJsonFailure",
          id
        )
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 1,
          replied: 0,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: persists typed failures and defects without wedging the mailbox`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        yield* cluster.start(2)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const typedId = `${backend}-typed`
        const defectId = `${backend}-defect`

        Assert.strictEquals(
          yield* client("failures").TypedFailure(new KeyedPayload({ id: typedId })).pipe(Effect.flip),
          `typed:${typedId}`
        )
        Assert.strictEquals(
          yield* client("failures").TypedFailure(new KeyedPayload({ id: typedId })).pipe(Effect.flip),
          `typed:${typedId}`
        )
        Assert.strictEquals(count("TypedFailure", typedId), 1)

        const firstDefect = yield* client("failures").Defect(
          new KeyedPayload({ id: defectId })
        ).pipe(Effect.exit)
        Assert.isExitFailure(firstDefect)
        if (Exit.isFailure(firstDefect)) {
          Assert.includes(Cause.pretty(firstDefect.cause), `defect:${defectId}`)
        }
        const storedDefect = yield* client("failures").Defect(
          new KeyedPayload({ id: defectId })
        ).pipe(Effect.exit)
        Assert.isExitFailure(storedDefect)
        if (Exit.isFailure(storedDefect)) {
          Assert.includes(Cause.pretty(storedDefect.cause), `defect:${defectId}`)
        }
        Assert.strictEquals(count("Defect", defectId), 1)

        Assert.strictEquals(
          yield* client("failures").Healthy(new KeyedPayload({ id: `${backend}-healthy` })),
          `healthy:${backend}-healthy`
        )
        yield* cluster.waitUntil(
          "The failure replies were not persisted",
          Effect.map(cluster.messageCounts(), (counts) => counts.failed === 2 && counts.replied === 1)
        )
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 2,
          replied: 1,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: defects a malformed persisted envelope without wedging the mailbox`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        const malformedId = `${backend}-malformed-stored`
        const entityId = EntityId.make(malformedId)
        const shardId = cluster.clientSharding.getShardId(entityId, PersistenceEntity.getShardGroup(entityId))
        yield* cluster.insertMessage({
          deliver_at: null,
          entity_id: malformedId,
          entity_type: PersistenceEntity.type,
          headers: JSON.stringify({ invalid: 1 }),
          id: "1",
          kind: 0,
          message_id: null,
          payload: JSON.stringify({ id: malformedId }),
          reply_id: null,
          request_id: "1",
          sampled: null,
          shard_id: ShardId.toString(shardId),
          span_id: null,
          tag: "Healthy",
          trace_id: null
        })

        yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        yield* cluster.waitUntil(
          "The malformed persisted envelope was not stored as a defect",
          Effect.map(cluster.failedMessageCount, (value) => value === 1)
        )
        Assert.strictEquals(count("Healthy", malformedId), 0)

        const client = yield* cluster.getClient(PersistenceEntity)
        const healthyId = `${backend}-malformed-stored-healthy`
        Assert.strictEquals(
          yield* client("malformed-stored-healthy").Healthy(new KeyedPayload({ id: healthyId })),
          `healthy:${healthyId}`
        )
        Assert.strictEquals(count("Healthy", healthyId), 1)
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 1,
          replied: 1,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: abandons a stream chunk acknowledgement during shutdown without stranding either runner`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        const runners = yield* cluster.start(2)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const entityId = `${backend}-shutdown-stream`
        const id = `${entityId}-restart`
        const owner = yield* cluster.ownerOfEntity(PersistenceEntity, entityId)
        Assert.defined(owner)
        const peer = runners.find((runner) => runner !== owner)
        Assert.defined(peer)
        const values = yield* client(entityId).Streamed(new KeyedPayload({ id })).pipe(
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true })
        )
        yield* cluster.waitUntil(
          "The stream handler did not reach its third chunk",
          Effect.as(state.streamThirdEntered.await, true)
        )

        const stopping = yield* cluster.stop(owner).pipe(Effect.forkChild({ startImmediately: true }))
        state.streamThirdGate.openUnsafe()
        yield* Fiber.join(stopping)
        yield* cluster.waitForStableAssignments()

        const healthyId = `${backend}-shutdown-stream-healthy`
        Assert.strictEquals(
          yield* client(entityId).Healthy(new KeyedPayload({ id: healthyId })),
          `healthy:${healthyId}`
        )
        Assert.equals(Array.from(yield* Fiber.join(values)), [0, 1, 2, 3, 4])
        Assert.strictEquals(yield* cluster.ownerOfEntity(PersistenceEntity, entityId), peer)
      }))

    it.live(`${backend}: round-trips a chunked reply through storage`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        yield* cluster.start(2)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-stream`
        const values = yield* client("stream").Streamed(new KeyedPayload({ id })).pipe(Stream.runCollect)
        Assert.equals(Array.from(values), [0, 1, 2, 3, 4])
        yield* cluster.waitUntil(
          "The terminal stream reply was not persisted",
          Effect.map(cluster.repliedMessageCount, (value) => value === 1)
        )
        Assert.strictEquals(count("Streamed", id), 1)
      }))

    it.live(`${backend}: resumes a persisted stream after its runner is killed`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        const [owner] = yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-stream-restart`
        const received: Array<number> = []
        const valuesFiber = yield* client("stream-restart").Streamed(new KeyedPayload({ id })).pipe(
          Stream.tap((value) => Effect.sync(() => received.push(value))),
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true })
        )
        yield* cluster.waitUntil(
          "The stream did not deliver two chunks before blocking the third",
          Effect.sync(() => received.length === 2 && received[0] === 0 && received[1] === 1)
        )
        yield* cluster.waitUntil(
          "The stream handler did not block before delivering its third chunk",
          Effect.as(state.streamThirdEntered.await, true)
        )

        yield* cluster.kill(owner)
        yield* cluster.start(1)
        yield* cluster.waitForStableAssignments()
        yield* cluster.waitUntil(
          "The replacement runner did not resume the persisted stream",
          Effect.sync(() => count("Streamed", id) === 2)
        )
        state.streamThirdGate.openUnsafe()

        Assert.equals(Array.from(yield* Fiber.join(valuesFiber)), [0, 1, 2, 3, 4])
        yield* cluster.waitUntil(
          "The terminal stream reply was not persisted after recovery",
          Effect.map(
            cluster.messageCounts(),
            (counts) => counts.replied === 1 && counts.unprocessed === 0
          )
        )
        Assert.equals(yield* cluster.messageCounts(), {
          failed: 0,
          replied: 1,
          unprocessed: 0
        })
      }))

    it.live(`${backend}: resumes a terminal stream on the replacement owner and persists exactly one reply`, () =>
      Effect.gen(function*() {
        resetState()
        yield* Effect.addFinalizer(() => Effect.sync(() => state.streamTerminalGate.openUnsafe()))
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        const runners = yield* cluster.start(2)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const entityId = `${backend}-terminal-race`
        const id = entityId
        const owner = yield* cluster.ownerOfEntity(PersistenceEntity, entityId)
        Assert.defined(owner)
        const peer = runners.find((runner) => runner !== owner)
        Assert.defined(peer)
        const received: Array<number> = []
        const payload = new KeyedPayload({ id })
        const values = yield* client(entityId).Streamed(payload).pipe(
          Stream.tap((value) => Effect.sync(() => received.push(value))),
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true })
        )
        yield* cluster.waitUntil(
          "The first owner did not reach terminal stream completion",
          Effect.as(state.streamTerminalEntered.await, true)
        )
        yield* cluster.waitUntil(
          "The client did not receive the final stream value before owner death",
          Effect.sync(() => received.length === 1)
        )
        Assert.equals(received, [0])

        yield* cluster.kill(owner)
        yield* cluster.waitForEntityOwner(PersistenceEntity, entityId, peer)
        yield* cluster.waitUntil(
          "The replacement owner did not resume the terminal stream",
          Effect.sync(() => count("Streamed", id) === 2)
        )
        state.streamTerminalGate.openUnsafe()

        Assert.equals(Array.from(yield* Fiber.join(values)), [0])
        yield* cluster.waitUntil(
          "The surviving terminal stream reply was not persisted",
          Effect.map(
            cluster.messageCounts(),
            (counts) => counts.replied === 1 && counts.unprocessed === 0
          )
        )
        Assert.strictEquals(count("Streamed", id), 2)
        Assert.strictEquals(yield* cluster.ownerOfEntity(PersistenceEntity, entityId), peer)
      }))

    it.live(`${backend}: delivers scheduled messages only after their deadline`, () =>
      Effect.gen(function*() {
        resetState()
        const cluster = yield* make({ backend, entities: PersistenceEntityLayer })
        yield* cluster.start(2)
        yield* cluster.waitForStableAssignments()
        const client = yield* cluster.getClient(PersistenceEntity)
        const id = `${backend}-scheduled`
        const deliverAt = (yield* Clock.currentTimeMillis) + 1_500
        const replyFiber = yield* client("scheduled").Scheduled(
          new ScheduledPayload({ deliverAt, id })
        ).pipe(Effect.forkChild({ startImmediately: true }))

        yield* cluster.waitUntil(
          "The early-delivery observation point was not reached",
          Effect.map(Clock.currentTimeMillis, (now) => now >= deliverAt - 500),
          "2 seconds"
        )
        Assert.strictEquals(count("Scheduled", id), 0)
        Assert.equals(state.scheduledDeliveries, [])

        yield* cluster.waitUntil(
          "The scheduled message was not delivered after its deadline",
          Effect.sync(() => state.scheduledDeliveries.length === 1),
          "5 seconds"
        )
        yield* cluster.waitUntil(
          "The scheduled reply was not persisted",
          Effect.map(cluster.repliedMessageCount, (value) => value === 1)
        )
        const deliveredAt = yield* Fiber.join(replyFiber)
        Assert.greaterThanOrEqualTo(deliveredAt, deliverAt)
        Assert.strictEquals(state.scheduledDeliveries[0], deliveredAt)
      }))
  }
})
