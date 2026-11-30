/**
 * The protocol between a test host and the workers that run test files.
 *
 * **Details**
 *
 * - {@link TestRpcs} is the contract: `Run` runs a test file as a stream of
 *   `TestExecutor.Event`s. The host says how the worker gets the file with a
 *   `TestLoader.Answer`. Requests, events and errors are Schemas, so they
 *   cross any RPC transport.
 * - A worker serves {@link layerHandlers} with `RpcServer`, over any
 *   `RpcServer.Protocol` (worker threads, Web Workers, stdio, sockets, HTTP).
 *   {@link layerServer} does both. It gets files with an {@link Importer}.
 * - A host uses a {@link Client}: {@link layerClient} over the matching
 *   `RpcClient.Protocol`, or {@link layerClientInProcess} to run files in the
 *   same process, with the same contract and nothing serialized.
 * - Annotations cross as cluster request payloads do: the worker serializes
 *   them with the codec of its transport (`TestExecutor.serializeEvent`), and the host
 *   records the codec they were serialized with (`TestExecutor.deserializeEvent`).
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as Rpc from "../rpc/Rpc.ts"
import * as RpcClient from "../rpc/RpcClient.ts"
import type * as RpcClientError from "../rpc/RpcClientError.ts"
import * as RpcGroup from "../rpc/RpcGroup.ts"
import * as RpcServer from "../rpc/RpcServer.ts"
import * as RpcTest from "../rpc/RpcTest.ts"
import * as Schema from "../Schema.ts"
import type * as Scope from "../Scope.ts"
import * as Stream from "../Stream.ts"
import type * as Worker from "../workers/Worker.ts"
import type { WorkerError } from "../workers/WorkerError.ts"
import type * as WorkerRunner from "../workers/WorkerRunner.ts"
import type * as Test from "./Test.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestLoader from "./TestLoader.ts"

/**
 * The requests a host sends to a worker: `Run` runs a test file, as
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
export class TestRpcs extends RpcGroup.make(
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

/**
 * An {@link Importer} that imports an `External` module with `import()` and
 * keeps every spec it exports (`TestExecutor.fromModule`).
 *
 * **Details**
 *
 * The URL is a module specifier, as `import()` takes it: a URL, or a path the
 * runtime can import. The module is imported once and kept, as `import()`
 * keeps it. `Code` cannot be evaluated yet.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerImport: Layer.Layer<Importer> = Layer.succeed(
  Importer,
  Importer.of({
    import: (module) =>
      module._tag === "Code"
        ? Effect.fail(
          new TestLoader.LoadError({ specifier: module.url, cause: new Error("evaluating code is not supported yet") })
        )
        : Effect.tryPromise({
          try: () => import(/* @vite-ignore */ module.url),
          catch: (cause) => new TestLoader.LoadError({ specifier: module.url, cause })
        }).pipe(Effect.map(TestExecutor.fromModule))
  })
)

/**
 * The handlers of {@link TestRpcs}, which run files got by the {@link Importer}.
 *
 * **Details**
 *
 * When an `RpcServer.Protocol` is provided, as {@link layerServer} provides
 * it, the handlers serialize annotations with its codec (`TestExecutor.serializeEvent`),
 * as a cluster runner serializes request payloads. Without one, as with
 * `RpcTest`, nothing is serialized.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerHandlers: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof TestRpcs>>, never, Importer> = TestRpcs
  .toLayer(Effect.gen(function*() {
    const importer = yield* Importer
    const protocol = yield* Effect.serviceOption(RpcServer.Protocol)
    const codecFor = Option.getOrUndefined(Option.map(protocol, (protocol) => protocol.codecFor))
    return TestRpcs.of({
      Run: ({ module, options }) =>
        Stream.unwrap(Effect.map(importer.import(module), (specs) => {
          const events = TestExecutor.stream(specs, options)
          return codecFor === undefined
            ? events
            : Stream.mapEffect(events, (event) => Effect.orDie(TestExecutor.serializeEvent(event, codecFor)))
        }))
    })
  }))

/**
 * A worker: serves {@link TestRpcs} over the `RpcServer.Protocol` provided to
 * it, running the files the {@link Importer} gets, with annotations serialized
 * with the codec of the protocol.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerServer: Layer.Layer<never, never, RpcServer.Protocol | Importer> = RpcServer.layer(TestRpcs).pipe(
  Layer.provide(layerHandlers)
)

/**
 * A worker's entry point: serves {@link TestRpcs} from inside a worker, over
 * the `WorkerRunnerPlatform` provided to it (`RpcServer.layerProtocolWorkerRunner`),
 * running the files the {@link Importer} gets.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerWorker: Layer.Layer<never, WorkerError, WorkerRunner.WorkerRunnerPlatform | Importer> = layerServer
  .pipe(Layer.provide(RpcServer.layerProtocolWorkerRunner))

/**
 * A host's client for {@link TestRpcs}: runs the files of a worker, or of the
 * same process ({@link layerClientInProcess}).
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
 * (`TestExecutor.deserializeEvent`), as cluster keeps the codec of an incoming
 * request, so the annotations a worker serialized can be read.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const makeClient: Effect.Effect<Client["Service"], never, RpcClient.Protocol | Scope.Scope> = Effect.gen(
  function*() {
    const { codecFor } = yield* RpcClient.Protocol
    const client = yield* RpcClient.make(TestRpcs)
    return Client.of({
      Run: (payload) => Stream.map(client.Run(payload), (event) => TestExecutor.deserializeEvent(event, codecFor))
    })
  }
)

/**
 * A {@link Client} over the `RpcClient.Protocol` provided to it, such as
 * `RpcClient.layerProtocolWorker`.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClient: Layer.Layer<Client, never, RpcClient.Protocol> = Layer.effect(Client, makeClient)

/**
 * A {@link Client} that runs files in the same process, with the
 * {@link Importer} provided to it: the same contract as a worker, with nothing
 * serialized (`RpcTest`).
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClientInProcess: Layer.Layer<Client, never, Importer> = Layer.effect(
  Client,
  Effect.gen(function*() {
    const client = yield* RpcTest.makeClient(TestRpcs)
    return Client.of({
      Run: (payload) => client.Run(payload)
    })
  })
).pipe(Layer.provide(layerHandlers))

/**
 * A {@link Client} connected to one worker, spawned with the `Worker.Spawner`
 * provided to it, which serves {@link layerWorker}. The worker closes with the
 * layer.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClientWorker: Layer.Layer<Client, WorkerError, Worker.WorkerPlatform | Worker.Spawner> = layerClient
  .pipe(Layer.provide(RpcClient.layerProtocolWorker({ size: 1, concurrency: 1 })))
