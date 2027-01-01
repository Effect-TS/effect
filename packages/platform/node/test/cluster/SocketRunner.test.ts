import { NodeClusterSocket, NodeSocketServer } from "@effect/platform-node"
import { assert, describe, it } from "@effect/vitest"
import {
  BigDecimal,
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PrimaryKey,
  Schema,
  Scope,
  Stream
} from "effect"
import type { Sharding } from "effect/cluster"
import {
  ClusterSchema,
  Entity,
  MessageStorage,
  RunnerAddress,
  RunnerHealth,
  RunnerStorage,
  ShardingConfig,
  SocketRunner
} from "effect/cluster"
import { Rpc, RpcClientError, RpcSerialization } from "effect/rpc"
import * as SocketServer from "effect/socket/SocketServer"

const HOST = "127.0.0.1"

class TestPayload extends Schema.Class<TestPayload>("TestPayload")({
  id: Schema.String,
  amount: Schema.BigDecimal
}) {
  [PrimaryKey.symbol]() {
    return this.id
  }
}

const TestEntity = Entity
  .make("TestEntity", [
    Rpc.make("Process", {
      payload: TestPayload,
      success: Schema.Void
    }).annotate(ClusterSchema.Persisted, true),
    Rpc.make("ProcessVolatile", {
      payload: TestPayload,
      success: Schema.Void
    }).annotate(ClusterSchema.Persisted, false)
  ])
  .annotateRpcs(ClusterSchema.Uninterruptible, true)

// Build shared storage instances once, so runner and client see the same state.
// MessageStorage.layerMemory requires ShardingConfig, so we provide a minimal one.
const SharedStorage = Layer.mergeAll(
  RunnerStorage.layerMemory,
  MessageStorage.layerMemory
).pipe(
  Layer.provide(ShardingConfig.layerDefaults)
)

const startRunner = Effect.fnUntraced(function*(
  entities: Layer.Layer<never, never, Sharding.Sharding>,
  serialization: Layer.Layer<RpcSerialization.RpcSerialization> = RpcSerialization.layerSchemaBinary()
) {
  const socketServer = yield* NodeSocketServer.make({ host: HOST, port: 0 })
  if (socketServer.address._tag !== "InetAddressV4") {
    return yield* Effect.die("Expected a TCP socket server")
  }
  const port = socketServer.address.port
  yield* entities.pipe(
    Layer.provideMerge(SocketRunner.layer),
    Layer.provide(RunnerHealth.layerNoop),
    Layer.provide(Layer.succeed(SocketServer.SocketServer, socketServer)),
    Layer.provide(NodeClusterSocket.layerClientProtocol),
    Layer.provide(ShardingConfig.layer({
      runnerAddress: Option.some(RunnerAddress.make(HOST, port)),
      entityTerminationTimeout: 0,
      entityMessagePollInterval: 5000,
      sendRetryInterval: 100
    })),
    Layer.provide(serialization),
    Layer.build
  )
  return port
})

const makeClientLayer = (port: number) =>
  SocketRunner.layerClientOnly.pipe(
    Layer.provide(NodeClusterSocket.layerClientProtocol),
    Layer.provide(ShardingConfig.layer({
      runnerAddress: Option.some(RunnerAddress.make(HOST, port)),
      runnerListenAddress: Option.some(RunnerAddress.make(HOST, port)),
      entityTerminationTimeout: 0,
      entityMessagePollInterval: 5000,
      sendRetryInterval: 100
    })),
    Layer.provide(RpcSerialization.layerSchemaBinary())
  )

const makeConfiguredClientLayer = (
  port: number,
  serialization?: "binary" | "ndjson",
  serializationMaxBufferSize?: number | "unbounded"
) =>
  NodeClusterSocket.layer({
    clientOnly: true,
    storage: "byo",
    ...(serialization === undefined ? undefined : { serialization }),
    ...(serializationMaxBufferSize === undefined ? undefined : { serializationMaxBufferSize }),
    shardingConfig: {
      runnerAddress: Option.some(RunnerAddress.make(HOST, port)),
      runnerListenAddress: Option.some(RunnerAddress.make(HOST, port)),
      entityTerminationTimeout: 0,
      entityMessagePollInterval: 5000,
      sendRetryInterval: 100
    }
  })

const SerializationEntity = Entity
  .make("SerializationEntity", [
    Rpc.make("Ping", {
      success: Schema.String
    })
  ])
  .annotateRpcs(ClusterSchema.Persisted, false)

const SerializationEntityLayer = SerializationEntity.toLayer(
  Effect.succeed({ Ping: () => Effect.succeed("pong") })
)

const assertSerialization = Effect.fnUntraced(function*(
  serverSerialization: Layer.Layer<RpcSerialization.RpcSerialization>,
  clientSerialization?: "binary" | "ndjson"
) {
  const port = yield* startRunner(SerializationEntityLayer, serverSerialization)

  const result = yield* Effect.gen(function*() {
    const makeClient = yield* SerializationEntity.client
    return yield* makeClient("serialization-entity").Ping()
  }).pipe(
    Effect.provide(makeConfiguredClientLayer(port, clientSerialization)),
    Effect.scoped
  )

  assert.strictEqual(result, "pong")
}, Effect.provide(SharedStorage))

// An entity whose reply cannot be serialized: the handler returns a
// non-integer for a `Schema.Int` success schema, so `Reply.serialize` fails
// on the host runner when encoding the reply for the wire.
const IsolationEntity = Entity
  .make("IsolationEntity", [
    Rpc.make("BadReply", {
      payload: { id: Schema.Number },
      success: Schema.Int
    }),
    Rpc.make("Slow", {
      success: Schema.String
    })
  ])
  .annotateRpcs(ClusterSchema.Persisted, false)

const big = "x".repeat(2048)

const FrameEntity = Entity
  .make("FrameEntity", [
    Rpc.make("Big", { success: Schema.String }),
    Rpc.make("Echo", { payload: { text: Schema.String }, success: Schema.String })
  ])
  .annotateRpcs(ClusterSchema.Persisted, false)

const FrameEntityLayer = FrameEntity.toLayer(Effect.succeed({
  Big: () => Effect.succeed(big),
  Echo: ({ payload }) => Effect.succeed(payload.text)
}))

// Retrying would send the same frame again, so the call fails instead of stalling.
const failsWithFrameTooLarge = Effect.fnUntraced(function*<A, E, R>(effect: Effect.Effect<A, E, R>) {
  const exit = yield* effect.pipe(
    Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.die("the call stalled") }),
    Effect.exit
  )
  assert(Exit.isFailure(exit))
  const error = Cause.squash(exit.cause)
  // A frame the gateway rejects fails as an RpcClientError carrying the serialization error.
  const reason = error instanceof RpcClientError.RpcClientError && error.reason._tag === "SocketReadError"
    ? error.reason.cause
    : error
  assert.include(String(reason), "maximum size of 1024")
})

const HandoffEntity = Entity
  .make("HandoffEntity", [
    Rpc.make("Hold", { success: Schema.String }),
    Rpc.make("Read", { success: Schema.String })
  ])
  .annotateRpcs(ClusterSchema.Persisted, false)

const HandoffStreamEntity = Entity
  .make("HandoffStreamEntity", [
    Rpc.make("Items", { success: Schema.Int, stream: true })
  ])
  .annotateRpcs(ClusterSchema.Persisted, false)
  .annotateRpcs(ClusterSchema.InterruptOnTermination, true)

// BigDecimal.normalize creates a circular `normalized` self-reference.
// When a persisted message is sent with discard: true, the notify path in Runners.makeRpc
// passes the raw envelope (with circular BigDecimal payload) to the runner,
// causing RangeError: Maximum call stack size exceeded.
//
// Volatile discard should complete after the request is sent, without waiting for the
// host runner to finish handling it.
describe("SocketRunner", () => {
  it.live(
    "uses SchemaBinary by default for TCP connections",
    () => assertSerialization(RpcSerialization.layerSchemaBinary()),
    15_000
  )

  it.live(
    "preserves an explicit binary selection",
    () => assertSerialization(RpcSerialization.layerSchemaBinary(), "binary"),
    15_000
  )

  it.live(
    "applies serializationMaxBufferSize to the default SchemaBinary parser",
    () =>
      Effect.gen(function*() {
        const port = yield* startRunner(SerializationEntityLayer)

        yield* Effect.gen(function*() {
          const makeClient = yield* SerializationEntity.client
          assert.strictEqual(yield* makeClient("serialization-limit-entity").Ping(), "pong")
        }).pipe(
          Effect.provide(makeConfiguredClientLayer(port)),
          Effect.scoped
        )

        const exit = yield* Effect.gen(function*() {
          const makeClient = yield* SerializationEntity.client
          return yield* makeClient("serialization-limit-entity").Ping().pipe(Effect.timeout("1 second"))
        }).pipe(
          Effect.provide(makeConfiguredClientLayer(port, undefined, 1)),
          Effect.scoped,
          Effect.exit
        )

        assert.isTrue(Exit.isFailure(exit), "the configured frame limit must reject the response")
      }).pipe(Effect.provide(SharedStorage)),
    15_000
  )

  it.live(
    "discarded persisted requests serialize circular values and volatile requests do not wait for replies",
    () =>
      Effect.gen(function*() {
        const volatileStarted = yield* Deferred.make<void>()
        const releaseVolatile = yield* Deferred.make<void>()
        const TestEntityLayer = TestEntity.toLayer(
          Effect.succeed({
            Process: () => Effect.void,
            ProcessVolatile: () =>
              Deferred.succeed(volatileStarted, void 0).pipe(
                Effect.andThen(Deferred.await(releaseVolatile))
              )
          })
        )

        // Start the runner (with socket server and entity handler)
        const port = yield* startRunner(TestEntityLayer)
        yield* Effect.log("Before starting the client")

        // Send a message from the client with discard: true.
        // The BigDecimal is normalized to trigger the circular `normalized` self-reference.
        yield* Effect.gen(function*() {
          yield* Effect.log("Starting the client")
          const makeClient = yield* TestEntity.client
          const client = makeClient("entity-1")

          const amount = BigDecimal.fromStringUnsafe("123.45")

          yield* client.Process(
            TestPayload.make({ id: "req-1", amount }),
            { discard: true }
          )

          const volatileFiber = yield* client.ProcessVolatile(
            TestPayload.make({ id: "req-2", amount }),
            { discard: true }
          ).pipe(Effect.forkChild)

          yield* Deferred.await(volatileStarted).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.die("the volatile request never reached its handler")
            })
          )
          yield* Fiber.join(volatileFiber).pipe(
            Effect.timeoutOrElse({
              duration: "1 second",
              orElse: () => Effect.die("volatile discard waited for the entity reply")
            })
          )
          yield* Deferred.succeed(releaseVolatile, void 0)
        }).pipe(
          Effect.provide(makeClientLayer(port)),
          Effect.scoped
        )
      }).pipe(Effect.provide(
        SharedStorage
      )),
    30_000
  )

  it.live(
    "volatile requests on a stopping runner are answered by the next owner",
    () =>
      Effect.gen(function*() {
        const holding = yield* Deferred.make<void>()
        const building = yield* Deferred.make<void>()
        const stopping = HandoffEntity.toLayer(
          Effect.gen(function*() {
            const address = yield* Entity.CurrentAddress
            if (address.entityId === "building") {
              yield* Deferred.succeed(building, void 0)
              return yield* Effect.never
            }
            return {
              Hold: () => Effect.andThen(Deferred.succeed(holding, void 0), Effect.never),
              Read: () => Effect.succeed("stopping")
            }
          }),
          { concurrency: 1 }
        )
        const next = HandoffEntity.toLayer({
          Hold: () => Effect.succeed("next"),
          Read: () => Effect.succeed("next")
        })

        const scope = yield* Scope.make()
        const port = yield* startRunner(stopping).pipe(Scope.provide(scope))
        const makeClient = yield* HandoffEntity.client.pipe(
          Effect.provide(yield* Layer.build(makeClientLayer(port)))
        )
        const held = yield* makeClient("held").Hold().pipe(Effect.forkChild)
        yield* Deferred.await(holding)
        const queued = yield* makeClient("held").Read().pipe(Effect.forkChild)
        const activating = yield* makeClient("building").Read().pipe(Effect.forkChild)
        yield* Deferred.await(building)

        yield* Scope.close(scope, Exit.void)
        yield* startRunner(next)
        assert.deepStrictEqual(
          yield* Fiber.joinAll([held, queued, activating]),
          ["next", "next", "next"]
        )
      }).pipe(Effect.provide(SharedStorage)),
    30_000
  )

  it.live(
    "a volatile stream restarts on the next owner when its runner stops before a chunk is acknowledged",
    () =>
      Effect.gen(function*() {
        const first = yield* Deferred.make<void>()
        const scope = yield* Scope.make()
        const port = yield* startRunner(HandoffStreamEntity.toLayer({
          Items: () => Stream.concat(Stream.make(1), Stream.never)
        })).pipe(Scope.provide(scope))
        const makeClient = yield* HandoffStreamEntity.client.pipe(
          Effect.provide(yield* Layer.build(makeClientLayer(port)))
        )
        const items = yield* makeClient("stream").Items().pipe(
          Stream.tap(() => Deferred.succeed(first, void 0)),
          Stream.runCollect,
          Effect.forkChild
        )
        // Stop at once, while the chunk's acks are still on their way.
        yield* Deferred.await(first)
        yield* Scope.close(scope, Exit.void)
        yield* startRunner(HandoffStreamEntity.toLayer({ Items: () => Stream.make(1, 2) }))
        assert.deepStrictEqual(yield* Fiber.join(items), [1, 1, 2])
      }).pipe(Effect.provide(SharedStorage)),
    30_000
  )

  it.live(
    "a reply serialization failure fails only its own request",
    () =>
      Effect.gen(function*() {
        const slowStarted = yield* Deferred.make<void>()
        const releaseSlow = yield* Deferred.make<void>()
        const IsolationEntityLayer = IsolationEntity.toLayer(
          Effect.succeed({
            BadReply: () => Effect.succeed(1.5),
            Slow: () =>
              Deferred.succeed(slowStarted, void 0).pipe(
                Effect.andThen(Deferred.await(releaseSlow)),
                Effect.as("done")
              )
          })
        )
        const port = yield* startRunner(IsolationEntityLayer)

        yield* Effect.gen(function*() {
          const makeClient = yield* IsolationEntity.client

          // a sibling request in flight on the same runner-to-runner connection
          const slowFiber = yield* makeClient("slow-entity").Slow().pipe(Effect.forkChild)
          yield* Deferred.await(slowStarted).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.die("the Slow request never reached its handler")
            })
          )

          const badExit = yield* makeClient("bad-entity").BadReply({ id: 1 }).pipe(
            Effect.exit,
            Effect.ensuring(Deferred.succeed(releaseSlow, void 0))
          )
          assert.isTrue(Exit.isFailure(badExit), "the unencodable reply must fail the request")
          const failure = Exit.isFailure(badExit) ? String(Cause.squash(badExit.cause)) : ""
          assert.include(failure, "MalformedMessage", "the caller must receive the real encode error")
          assert.notInclude(
            failure,
            "AlreadyProcessingMessage",
            "the request must not be re-sent into the entity's dedup guard"
          )

          const slowExit = yield* Fiber.await(slowFiber)
          assert.isTrue(
            Exit.isSuccess(slowExit),
            "a sibling in-flight request on the same connection must be unaffected"
          )
          if (Exit.isSuccess(slowExit)) {
            assert.strictEqual(slowExit.value, "done")
          }
        }).pipe(
          Effect.provide(makeClientLayer(port)),
          Effect.scoped
        )
      }).pipe(Effect.provide(
        SharedStorage
      )),
    30_000
  )

  it.live(
    "a frame the other end of the runner link rejects fails the call",
    () =>
      Effect.forEach(
        [{ runner: "unbounded", client: 1024 }, { runner: 1024, client: "unbounded" }] as const,
        (limits) =>
          Effect.gen(function*() {
            const port = yield* startRunner(
              FrameEntityLayer,
              RpcSerialization.layerSchemaBinary({ maxFrameSize: limits.runner })
            )
            yield* Effect.gen(function*() {
              const client = (yield* FrameEntity.client)("frame-entity")
              yield* failsWithFrameTooLarge(limits.client === 1024 ? client.Big() : client.Echo({ text: big }))
            }).pipe(
              Effect.provide(makeConfiguredClientLayer(port, undefined, limits.client)),
              Effect.scoped
            )
          }).pipe(Effect.provide(SharedStorage), Effect.scoped),
        { discard: true }
      ),
    30_000
  )
})
