/**
 * The protocol between a test host and the workers that run test files.
 *
 * **Details**
 *
 * - Each group is named after the side that serves it. {@link WorkerRpcs},
 *   served by a worker: `Run` runs a test file as a stream of
 *   `TestExecutor.Event`s, the file given as the host's loader answered for
 *   it (`TestLoader.Answer`). {@link HostRpcs}, served by the host:
 *   `FetchModule` answers for a module that evaluated code imports. Requests, events and errors are Schemas, so they cross any RPC
 *   transport.
 * - A worker gets files with an {@link Importer}: {@link layerImport} imports
 *   `External` answers and evaluates `Code`, asking the {@link Host} for what
 *   it imports.
 * - {@link layerWorker} is a worker's entry point: it serves {@link WorkerRpcs}
 *   to its host and asks it {@link HostRpcs}, both over the one channel of a
 *   worker (`WorkerRunnerPlatform`). {@link layerClientWorker} is the host's
 *   side of it.
 * - A host uses a {@link Client}: {@link layerClientWorker} for a worker, or
 *   {@link layerClient} over any other `RpcClient.Protocol`, for files that
 *   load natively. A worker served with {@link layerServer} over any
 *   `RpcServer.Protocol` serves the same contract.
 * - Annotations cross as cluster request payloads do: the worker serializes
 *   them with the codec of its transport (`TestAnnotation.serialize`), and the
 *   host records the codec they were serialized with
 *   (`TestAnnotation.deserialize`).
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as ModuleRunner from "../internal/moduleRunner.ts"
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
import type * as Test from "./Test.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestLoader from "./TestLoader.ts"

// Serializes the annotations of an event with `codecFor`, the codec of the
// transport it will cross (`TestAnnotation.serialize`)
const serializeEvent = (
  event: TestExecutor.Event,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<TestExecutor.Event, Schema.SchemaError> => {
  switch (event._tag) {
    case "TestStarted":
      return Effect.map(
        TestAnnotation.serialize(event.annotations, codecFor),
        (annotations) => ({ ...event, annotations })
      )
    case "TestEnded":
      return Effect.map(
        TestAnnotation.serialize(event.result.annotations, codecFor),
        (annotations) => ({ ...event, result: { ...event.result, annotations } })
      )
    default:
      return Effect.succeed(event)
  }
}

// Records `codecFor`, the codec of the transport an event was received over, as
// the codec its annotations were serialized with (`TestAnnotation.deserialize`)
const deserializeEvent = (event: TestExecutor.Event, codecFor: RpcSerialization.CodecFor): TestExecutor.Event => {
  switch (event._tag) {
    case "TestStarted":
      return { ...event, annotations: TestAnnotation.deserialize(event.annotations, codecFor) }
    case "TestEnded":
      return {
        ...event,
        result: { ...event.result, annotations: TestAnnotation.deserialize(event.result.annotations, codecFor) }
      }
    default:
      return event
  }
}

/**
 * The requests a worker serves, sent by its host: `Run` runs a test file, as
 * `TestExecutor.stream` does, and streams its events.
 *
 * **Details**
 *
 * `module` is how the worker gets the file, as the host's loader answered
 * (`TestLoader.Answer`); the worker's {@link Importer} takes it.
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
    success: TestExecutor.Event,
    error: TestLoader.LoadError,
    stream: true
  })
) {}

/**
 * The requests the host serves, sent by its workers: `FetchModule` answers
 * how a worker gets a module that evaluated code imports, as the host's
 * loader answers (`TestLoader.Loader`).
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
 * The host's loader, as a worker sees it: answers how the worker gets the
 * modules that evaluated code imports, by asking the host ({@link HostRpcs}).
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class Host extends Context.Service<Host, TestLoader.Loader["Service"]>()("effect/testing/TestRpc/Host") {}

/**
 * Gets the specs of a test file, on the worker, the way the host's loader
 * answered (`TestLoader.Answer`).
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class Importer extends Context.Service<Importer, {
  readonly import: (
    module: TestLoader.Answer
  ) => Effect.Effect<{ readonly [name: string]: Test.Spec<never> }, TestLoader.LoadError>
}>()("effect/testing/TestRpc/Importer") {}

const toLoadError = (specifier: string, cause: unknown): TestLoader.LoadError =>
  cause instanceof TestLoader.LoadError ? cause : new TestLoader.LoadError({ specifier, cause })

/**
 * Makes an {@link Importer} that gets a file as the host answered, and keeps
 * every spec it exports (`TestExecutor.fromModule`).
 *
 * **Details**
 *
 * - `External`: imports the URL with `import()`, which takes a URL or a path
 *   the runtime can import. Everything it imports loads the same way.
 * - `Code`: evaluates the code, in the format of Vite's module runner, and
 *   asks the {@link Host} how to get each module it imports.
 *
 * A module is got once and kept, by its URL.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const makeImporter: Effect.Effect<Importer["Service"], never, Host> = Effect.gen(function*() {
  const host = yield* Host
  const runPromise = Effect.runPromiseExitWith(yield* Effect.context<never>())
  const runner = ModuleRunner.make(async (specifier, importer) => {
    const exit = await runPromise(host.load(specifier, importer))
    if (Exit.isSuccess(exit)) return exit.value
    throw Cause.squash(exit.cause)
  })
  return Importer.of({
    import: (module) =>
      Effect.tryPromise({
        try: () => runner.import(module),
        catch: (cause) => toLoadError(module.url, cause)
      }).pipe(Effect.map(TestExecutor.fromModule))
  })
})

/**
 * An {@link Importer} that gets files as {@link makeImporter} does.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerImport: Layer.Layer<Importer, never, Host> = Layer.effect(Importer, makeImporter)

/**
 * The handlers of {@link WorkerRpcs}, which run files got by the {@link Importer}.
 *
 * **Details**
 *
 * The handlers serialize annotations with the codec of the `RpcServer.Protocol`
 * provided to them (`TestAnnotation.serialize`), as a cluster runner
 * serializes request payloads.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerHandlers: Layer.Layer<
  Rpc.ToHandler<RpcGroup.Rpcs<typeof WorkerRpcs>>,
  never,
  Importer | RpcServer.Protocol
> = WorkerRpcs
  .toLayer(Effect.gen(function*() {
    const importer = yield* Importer
    const { codecFor } = yield* RpcServer.Protocol
    return WorkerRpcs.of({
      Run: ({ module, options }) =>
        Stream.unwrap(Effect.map(importer.import(module), (specs) => {
          // the worker's own services are not the tests'
          const events = TestExecutor.stream(specs, options).pipe(
            Stream.updateContext((context: Context.Context<never>) =>
              Context.omit(Host, Importer, RpcServer.Protocol)(context)
            )
          )
          return Stream.mapEffect(events, (event) => Effect.orDie(serializeEvent(event, codecFor)))
        }))
    })
  }))

/**
 * A worker: serves {@link WorkerRpcs} over the `RpcServer.Protocol` provided to
 * it, running the files the {@link Importer} gets, with annotations serialized
 * with the codec of the protocol.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerServer: Layer.Layer<never, never, RpcServer.Protocol | Importer> = RpcServer.layer(WorkerRpcs).pipe(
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
 * both over the worker's one channel, and gets files as {@link makeImporter}
 * does. The worker stops when the channel closes.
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
    const client = yield* RpcClient.make(HostRpcs).pipe(Effect.provideService(RpcClient.Protocol, channel.client))
    const host = Host.of({
      load: (specifier, importer) =>
        client.FetchModule({ specifier, importer }).pipe(
          Effect.mapError((cause) => toLoadError(specifier, cause))
        )
    })
    yield* Layer.build(
      layerServer.pipe(
        Layer.provide(Layer.effect(Importer, makeImporter)),
        Layer.provide(Layer.succeed(Host, host)),
        Layer.provide(Layer.succeed(RpcServer.Protocol, channel.server))
      )
    )
  })
)

/**
 * A host's client for {@link WorkerRpcs}: runs the files of a worker.
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class Client extends Context.Service<Client, {
  readonly Run: (payload: {
    readonly module: TestLoader.Answer
    readonly options?: TestExecutor.RunOptions | undefined
  }) => Stream.Stream<TestExecutor.Event, TestLoader.LoadError | RpcClientError.RpcClientError>
}>()("effect/testing/TestRpc/Client") {}

/**
 * Makes a {@link Client} over the `RpcClient.Protocol` provided to it.
 *
 * **Details**
 *
 * Responses are deserialized with the codec of the protocol
 * (`TestAnnotation.deserialize`), as cluster keeps the codec of an incoming
 * request, so the annotations a worker serialized can be read.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const makeClient: Effect.Effect<Client["Service"], never, RpcClient.Protocol | Scope.Scope> = Effect.gen(
  function*() {
    const { codecFor } = yield* RpcClient.Protocol
    const client = yield* RpcClient.make(WorkerRpcs)
    return Client.of({
      Run: (payload) => Stream.map(client.Run(payload), (event) => deserializeEvent(event, codecFor))
    })
  }
)

/**
 * A {@link Client} over the `RpcClient.Protocol` provided to it. The worker
 * cannot ask the host {@link HostRpcs} over it, so its files must load
 * natively (`TestLoader.External`).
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
      yield* RpcServer.make(HostRpcs).pipe(
        Effect.provideService(RpcServer.Protocol, channel.server),
        Effect.provide(HostRpcs.toLayer(HostRpcs.of({
          FetchModule: ({ importer, specifier }) => loader.load(specifier, importer)
        }))),
        Effect.forkScoped
      )
      return yield* makeClient.pipe(Effect.provideService(RpcClient.Protocol, channel.client))
    })
  )
