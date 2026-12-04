/**
 * The protocol between a test host and its workers. A worker serves
 * {@link WorkerRpcs}, whose `Run` runs a test file as a stream of events, and
 * the host serves {@link HostRpcs}, whose `FetchModule` answers for the modules
 * fetched modules import (`TestLoader.Fetch`). {@link layerWorker} and {@link layerClientWorker} are
 * the two sides of a worker's channel, and {@link layerWorkersInProcess} runs
 * both in this process.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Fiber from "../Fiber.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as Queue from "../Queue.ts"
import * as Result from "../Result.ts"
import * as Rpc from "../rpc/Rpc.ts"
import * as RpcClient from "../rpc/RpcClient.ts"
import * as RpcClientError from "../rpc/RpcClientError.ts"
import * as RpcGroup from "../rpc/RpcGroup.ts"
import type { FromClientEncoded, FromServerEncoded } from "../rpc/RpcMessage.ts"
import type * as RpcSerialization from "../rpc/RpcSerialization.ts"
import * as RpcServer from "../rpc/RpcServer.ts"
import * as Schema from "../Schema.ts"
import type * as Scope from "../Scope.ts"
import * as Stream from "../Stream.ts"
import * as Worker from "../workers/Worker.ts"
import type { WorkerError } from "../workers/WorkerError.ts"
import * as WorkerRunner from "../workers/WorkerRunner.ts"
import * as TestEvent from "./TestEvent.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestLoader from "./TestLoader.ts"
import * as TestRunner from "./TestRunner.ts"

/**
 * The requests a worker serves, sent by its host: `Run` runs a test file, as
 * `TestExecutor.stream` does, and streams its events.
 *
 * **Details**
 *
 * `module` is how the worker gets the file, as the host's loader answered
 * (`TestLoader.Answer`); the worker's `TestLoader.Importer` takes it.
 *
 * @stability unstable
 * @category rpcs
 * @since 4.1.8
 */
export class WorkerRpcs extends RpcGroup.make(
  Rpc.make("Run", {
    payload: {
      module: TestLoader.Answer,
      options: Schema.optional(TestExecutor.RunOptions)
    },
    success: TestEvent.PartialEvent,
    error: TestLoader.LoadError,
    stream: true
  })
) {}

/**
 * The requests the host serves, sent by its workers: `FetchModule` answers
 * how a worker gets a module that a fetched module imports
 * (`TestLoader.Fetch`), as the host's loader answers (`TestLoader.Loader`).
 *
 * @stability unstable
 * @category rpcs
 * @since 4.1.8
 */
export class HostRpcs extends RpcGroup.make(
  Rpc.make("FetchModule", {
    payload: {
      specifier: Schema.String,
      importer: Schema.optional(Schema.String)
    },
    success: TestLoader.Answer,
    error: TestLoader.LoadError
  })
) {}

/**
 * The handlers of {@link WorkerRpcs}, which run the files the
 * `TestLoader.Importer` gets, and serialize annotations with the codec of the
 * `RpcServer.Protocol` provided to them.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerHandlers: Layer.Layer<
  Rpc.ToHandler<RpcGroup.Rpcs<typeof WorkerRpcs>>,
  never,
  TestLoader.Importer | RpcServer.Protocol
> = WorkerRpcs
  .toLayer(Effect.gen(function*() {
    const importer = yield* TestLoader.Importer
    const { codecFor } = yield* RpcServer.Protocol
    return WorkerRpcs.of({
      Run: ({ module, options }) =>
        Stream.unwrap(Effect.map(importer.import(module), (specs) => {
          return Stream.mapEffect(
            TestExecutor.stream(specs, options),
            (event) => Effect.orDie(TestEvent.serializeEvent(event, codecFor))
          )
        }))
    })
  }))

/**
 * A worker: serves {@link WorkerRpcs} over the `RpcServer.Protocol` provided to
 * it, running the files the `TestLoader.Importer` gets, with annotations serialized
 * with the codec of the protocol.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerServer: Layer.Layer<never, never, RpcServer.Protocol | TestLoader.Importer> = RpcServer.layer(
  WorkerRpcs
).pipe(
  Layer.provide(layerHandlers)
)

// One channel carries both directions: the requests this side serves and the
// responses to the requests it makes. A message's tag says which it is.
const isResponse = (message: FromClientEncoded | FromServerEncoded): message is FromServerEncoded => {
  switch (message._tag) {
    case "Chunk":
    case "Exit":
    case "Defect":
    case "Pong":
    case "ClientProtocolError":
      return true
    default:
      return false
  }
}

// Workers pass messages by structured clone, as the RPC worker protocols do
const workerCodecFor = Schema.toCodecJson as RpcSerialization.CodecFor

type Message = FromClientEncoded | FromServerEncoded

type Channel = Effect.Success<ReturnType<typeof makeChannel>>

// The two protocols of one side of a worker channel: a client for the requests
// it makes and a server for the requests it serves, over `send`, with what the
// channel receives passed to `receive`
const makeChannel = Effect.fnUntraced(function*(
  send: (message: Message, transfers?: ReadonlyArray<globalThis.Transferable>) => Effect.Effect<void>
) {
  let toClient: (message: FromServerEncoded) => Effect.Effect<void> = () => Effect.void
  let clientId = 0
  const client = yield* RpcClient.Protocol.make((writeResponse) => {
    toClient = (message) => writeResponse(clientId, message)
    return Effect.succeed({
      send: (id: number, request: FromClientEncoded, transfers?: ReadonlyArray<globalThis.Transferable>) => {
        clientId = id
        return send(request, transfers)
      },
      supportsAck: true,
      supportsTransferables: true,
      codecFor: workerCodecFor
    })
  })
  let toServer: (message: FromClientEncoded) => Effect.Effect<void> = () => Effect.void
  const disconnects = yield* Queue.make<number>()
  const server = yield* RpcServer.Protocol.make((writeRequest) => {
    toServer = (message) => writeRequest(0, message)
    return Effect.succeed({
      disconnects,
      send: (_id: number, response: FromServerEncoded, transfers?: ReadonlyArray<globalThis.Transferable>) =>
        send(response, transfers),
      end: () => Effect.void,
      clientIds: Effect.succeed(new Set([0])),
      initialMessage: Effect.succeed(Option.none()),
      supportsAck: true,
      supportsTransferables: true,
      supportsSpanPropagation: true,
      supportsNotifications: true,
      codecFor: workerCodecFor
    })
  })
  return {
    client,
    server,
    receive: (message: Message): Effect.Effect<void> => isResponse(message) ? toClient(message) : toServer(message),
    // The other side is gone: the requests waiting for it fail
    fail: (cause: Cause.Cause<WorkerError>): Effect.Effect<void> => {
      const found = Cause.findError(cause)
      const error = new RpcClientError.RpcClientError({
        reason: Result.isSuccess(found)
          ? found.success.reason
          : new RpcClientError.RpcClientDefect({ message: "Error in worker", cause: Cause.squash(cause) })
      })
      return toClient({ _tag: "ClientProtocolError", error })
    }
  } as const
})

/**
 * A worker's entry point, over the `WorkerRunnerPlatform` provided to it:
 * serves {@link WorkerRpcs} to the host and asks the host {@link HostRpcs},
 * both over the worker's one channel, and gets files with
 * `TestLoader.layerImport`. The worker stops when the channel closes.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerWorker: Layer.Layer<never, WorkerError, WorkerRunner.WorkerRunnerPlatform> = Layer.effectDiscard(
  Effect.gen(function*() {
    const fiber = Fiber.getCurrent()!
    const platform = yield* WorkerRunner.WorkerRunnerPlatform
    const backing = yield* platform.start<Message, Message>()
    let port = 0
    const channel = yield* makeChannel((message, transfers) => backing.send(port, message, transfers))
    yield* backing.run((id, message) => {
      port = id
      return channel.receive(message)
    }).pipe(
      Effect.tapCause(Effect.logError),
      Effect.onExit(() =>
        Effect.sync(() => {
          fiber.currentDispatcher.scheduleTask(() => fiber.interruptUnsafe(fiber.id), 0)
        })
      ),
      Effect.forkScoped
    )
    yield* serveWorker(channel)
  })
)

// The worker's end of a channel: serves `WorkerRpcs`, with files got by
// `TestLoader.layerImport`, which asks the host for what fetched modules import
const serveWorker = Effect.fnUntraced(function*(channel: Channel) {
  const client = yield* RpcClient.make(HostRpcs).pipe(Effect.provideService(RpcClient.Protocol, channel.client))
  // the host's loader, asked over the channel
  const loader = TestLoader.Loader.of({
    load: (specifier, importer) =>
      client.FetchModule({ specifier, importer }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TestLoader.LoadError ? cause : new TestLoader.LoadError({ specifier, cause })
        )
      )
  })
  yield* Layer.build(
    layerServer.pipe(
      Layer.provide(TestLoader.layerImport),
      Layer.provide(Layer.succeed(TestLoader.Loader, loader)),
      Layer.provide(Layer.succeed(RpcServer.Protocol, channel.server))
    )
  )
})

// The host's end of a channel: answers the worker's `HostRpcs` with `loader`,
// and is the client of its `WorkerRpcs`
const connectHost = Effect.fnUntraced(function*(channel: Channel, loader: TestLoader.Loader["Service"]) {
  yield* RpcServer.make(HostRpcs).pipe(
    Effect.provideService(RpcServer.Protocol, channel.server),
    Effect.provide(HostRpcs.toLayer(HostRpcs.of({
      FetchModule: ({ importer, specifier }) => loader.load(specifier, importer)
    }))),
    Effect.forkScoped
  )
  return yield* makeClient.pipe(Effect.provideService(RpcClient.Protocol, channel.client))
})

/**
 * A host's client for {@link WorkerRpcs}. `Run` streams the events of a file as
 * they crossed from the worker, and `codecFor` is the codec that reads their
 * annotations (`TestAnnotation.decode`).
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class Client extends Context.Service<Client, {
  readonly codecFor: RpcSerialization.CodecFor
  readonly Run: (payload: {
    readonly module: TestLoader.Answer
    readonly options?: TestExecutor.RunOptions | undefined
  }) => Stream.Stream<TestEvent.PartialEvent, TestLoader.LoadError | RpcClientError.RpcClientError>
}>()("effect/testing/TestRpc/Client") {}

/**
 * Makes a {@link Client} over the `RpcClient.Protocol` provided to it, whose
 * `codecFor` is the codec of the protocol.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const makeClient: Effect.Effect<Client["Service"], never, RpcClient.Protocol | Scope.Scope> = Effect.gen(
  function*() {
    const { codecFor } = yield* RpcClient.Protocol
    const client = yield* RpcClient.make(WorkerRpcs)
    return Client.of({ codecFor, Run: client.Run })
  }
)

/**
 * A {@link Client} over the `RpcClient.Protocol` provided to it. The worker
 * cannot ask the host {@link HostRpcs} over it, so its files must load
 * natively (`TestLoader.Native`).
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClient: Layer.Layer<Client, never, RpcClient.Protocol> = Layer.effect(Client, makeClient)

/**
 * A {@link Client} connected to one worker, spawned with the `Worker.Spawner`
 * provided to it, which serves {@link layerWorker}. The host answers the
 * worker's {@link HostRpcs} with `loader`. The worker closes with the layer.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClientWorker = (
  loader: TestLoader.Loader["Service"]
): Layer.Layer<Client, WorkerError, Worker.WorkerPlatform | Worker.Spawner> =>
  Layer.effect(
    Client,
    Effect.gen(function*() {
      const platform = yield* Worker.WorkerPlatform
      const backing = yield* platform.spawn<Message, Message>(0)
      const channel = yield* makeChannel((message, transfers) => Effect.orDie(backing.send(message, transfers)))
      yield* backing.run(channel.receive).pipe(
        Effect.catchCause(channel.fail),
        Effect.interruptible,
        Effect.forkScoped
      )
      return yield* connectHost(channel, loader)
    })
  )

/**
 * Workers that run in this process (`TestRunner.Workers`): each is a
 * {@link layerWorker} on the other end of an in-memory channel, which copies
 * what crosses it as a worker channel does (`structuredClone`), so a run goes
 * through the same protocol as on worker threads. Their files load in this
 * process too, so isolated jobs share its modules and globals.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerWorkersInProcess: Layer.Layer<TestRunner.Workers> = Layer.succeed(
  TestRunner.Workers,
  TestRunner.Workers.of({
    capacity: "unbounded",
    spawn: Effect.fnUntraced(function*(loader) {
      const ends: { host?: Channel; worker?: Channel } = {}
      // what one end sends, the other receives, copied, after the sender goes on
      const sendTo = (end: "host" | "worker") => (message: Message) =>
        Effect.andThen(Effect.yieldNow, Effect.suspend(() => ends[end]!.receive(structuredClone(message))))
      const host = yield* makeChannel(sendTo("worker"))
      const worker = yield* makeChannel(sendTo("host"))
      ends.host = host
      ends.worker = worker
      yield* serveWorker(worker)
      return yield* connectHost(host, loader)
    })
  })
)
