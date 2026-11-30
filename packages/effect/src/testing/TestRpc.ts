/**
 * The protocol between a test host and the workers that run test files.
 *
 * **Details**
 *
 * - {@link TestRpcs} is the contract: `List` lists the tests of a file without
 *   running them, and `Run` runs a file as a stream of `TestExecutor.Event`s. Requests,
 *   events and errors are Schemas, so they cross any RPC transport.
 * - A worker serves {@link layerHandlers} with `RpcServer`, over any
 *   `RpcServer.Protocol` (worker threads, Web Workers, stdio, sockets, HTTP).
 *   {@link layerServer} does both. It reads files with a {@link Loader}.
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
import * as Exit from "../Exit.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as Rpc from "../rpc/Rpc.ts"
import * as RpcClient from "../rpc/RpcClient.ts"
import type * as RpcClientError from "../rpc/RpcClientError.ts"
import * as RpcGroup from "../rpc/RpcGroup.ts"
import type * as RpcSerialization from "../rpc/RpcSerialization.ts"
import * as RpcServer from "../rpc/RpcServer.ts"
import * as RpcTest from "../rpc/RpcTest.ts"
import * as Schema from "../Schema.ts"
import * as Scope from "../Scope.ts"
import * as Semaphore from "../Semaphore.ts"
import * as Stream from "../Stream.ts"
import type * as Worker from "../workers/Worker.ts"
import type { WorkerError } from "../workers/WorkerError.ts"
import type * as WorkerRunner from "../workers/WorkerRunner.ts"
import type * as Test from "./Test.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestExecutor from "./TestExecutor.ts"

/**
 * A test file could not be loaded.
 *
 * @stability unstable
 * @category errors
 * @since 4.1.8
 */
export class LoadError extends Schema.TaggedError<LoadError>("effect/testing/TestRpc/LoadError")("LoadError", {
  file: Schema.String,
  cause: Schema.Defect({ includeStack: true })
}) {}

/**
 * The requests a host sends to a worker.
 *
 * **Details**
 *
 * - `List` returns the suites and tests of a file, as `TestExecutor.list` does, without
 *   running anything.
 * - `Run` runs a file, as `TestExecutor.stream` does, and streams its events.
 *
 * A file is whatever the worker's {@link Loader} takes, such as a module path.
 *
 * @stability unstable
 * @category rpcs
 * @since 4.1.8
 */
export class TestRpcs extends RpcGroup.make(
  Rpc.make("List", {
    payload: {
      file: Schema.String,
      select: Schema.optional(TestExecutor.Selection)
    },
    success: Schema.Array(TestExecutor.Node),
    error: LoadError
  }),
  Rpc.make("Run", {
    payload: {
      file: Schema.String,
      options: Schema.optional(TestExecutor.RunOptions)
    },
    success: TestExecutor.Event,
    error: LoadError,
    stream: true
  })
) {}

/**
 * Reads the specs of a test file, on the worker.
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class Loader extends Context.Service<Loader, {
  readonly load: (file: string) => Effect.Effect<{ readonly [name: string]: Test.Spec<never> }, LoadError>
}>()("effect/testing/TestRpc/Loader") {}

/**
 * A {@link Loader} that imports a file with `import()` and keeps every spec it
 * exports (`TestExecutor.fromModule`).
 *
 * **Details**
 *
 * The file is a module specifier, as `import()` takes it: a URL, or a path the
 * runtime can import. The module is imported once and kept, as `import()`
 * keeps it.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerImport: Layer.Layer<Loader> = Layer.succeed(
  Loader,
  Loader.of({
    load: (file) =>
      Effect.tryPromise({
        try: () => import(/* @vite-ignore */ file),
        catch: (cause) => new LoadError({ file, cause })
      }).pipe(Effect.map(TestExecutor.fromModule))
  })
)

const serializeNode = (
  node: TestExecutor.Node,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<TestExecutor.Node, Schema.SchemaError> =>
  node._tag === "Test"
    ? Effect.map(TestAnnotation.serialize(node.annotations, codecFor), (annotations) => ({ ...node, annotations }))
    : Effect.succeed(node)

const deserializeNode = (node: TestExecutor.Node, codecFor: RpcSerialization.CodecFor): TestExecutor.Node =>
  node._tag === "Test" ? { ...node, annotations: TestAnnotation.deserialize(node.annotations, codecFor) } : node

/**
 * The handlers of {@link TestRpcs}, which run files read by the {@link Loader}.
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
export const layerHandlers: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof TestRpcs>>, never, Loader> = TestRpcs
  .toLayer(Effect.gen(function*() {
    const loader = yield* Loader
    const protocol = yield* Effect.serviceOption(RpcServer.Protocol)
    const codecFor = Option.getOrUndefined(Option.map(protocol, (protocol) => protocol.codecFor))
    return TestRpcs.of({
      List: ({ file, select }) =>
        Effect.flatMap(loader.load(file), (specs) => {
          const nodes = TestExecutor.list(specs, { select })
          return codecFor === undefined
            ? Effect.succeed(nodes)
            : Effect.orDie(Effect.forEach(nodes, (node) => serializeNode(node, codecFor)))
        }),
      Run: ({ file, options }) =>
        Stream.unwrap(Effect.map(loader.load(file), (specs) => {
          const events = TestExecutor.stream(specs, options)
          return codecFor === undefined
            ? events
            : Stream.mapEffect(events, (event) => Effect.orDie(TestExecutor.serializeEvent(event, codecFor)))
        }))
    })
  }))

/**
 * A worker: serves {@link TestRpcs} over the `RpcServer.Protocol` provided to
 * it, running the files the {@link Loader} reads, with annotations serialized
 * with the codec of the protocol.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerServer: Layer.Layer<never, never, RpcServer.Protocol | Loader> = RpcServer.layer(TestRpcs).pipe(
  Layer.provide(layerHandlers)
)

/**
 * A worker's entry point: serves {@link TestRpcs} from inside a worker, over
 * the `WorkerRunnerPlatform` provided to it (`RpcServer.layerProtocolWorkerRunner`),
 * running the files the {@link Loader} reads.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerWorker: Layer.Layer<never, WorkerError, WorkerRunner.WorkerRunnerPlatform | Loader> = layerServer
  .pipe(Layer.provide(RpcServer.layerProtocolWorkerRunner))

/**
 * A host's client for {@link TestRpcs}: lists and runs the files of a worker,
 * or of the same process ({@link layerClientInProcess}).
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class Client extends Context.Service<Client, {
  readonly List: (payload: {
    readonly file: string
    readonly select?: TestExecutor.Selection | undefined
  }) => Effect.Effect<ReadonlyArray<TestExecutor.Node>, LoadError | RpcClientError.RpcClientError>
  readonly Run: (payload: {
    readonly file: string
    readonly options?: TestExecutor.RunOptions | undefined
  }) => Stream.Stream<TestExecutor.Event, LoadError | RpcClientError.RpcClientError>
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
      List: (payload) =>
        Effect.map(client.List(payload), (nodes) => nodes.map((node) => deserializeNode(node, codecFor))),
      Run: (payload) => Stream.map(client.Run(payload), (event) => TestExecutor.deserializeEvent(event, codecFor))
    })
  }
)

/**
 * A {@link Client} over the `RpcClient.Protocol` provided to it, such as
 * `RpcClient.layerProtocolWorker`, which spreads requests over a pool of
 * workers.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClient: Layer.Layer<Client, never, RpcClient.Protocol> = Layer.effect(Client, makeClient)

/**
 * A {@link Client} that runs files in the same process, with the
 * {@link Loader} provided to it: the same contract as a worker, with nothing
 * serialized (`RpcTest`).
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClientInProcess: Layer.Layer<Client, never, Loader> = Layer.effect(
  Client,
  Effect.gen(function*() {
    const client = yield* RpcTest.makeClient(TestRpcs)
    return Client.of({
      List: (payload) => client.List(payload),
      Run: (payload) => client.Run(payload)
    })
  })
).pipe(Layer.provide(layerHandlers))

/**
 * A {@link Client} that runs files on workers spawned with the
 * `Worker.Spawner` provided to it, each serving {@link layerWorker}.
 *
 * **Details**
 *
 * - `size`: how many workers run at once.
 * - `isolate` (the default): each file runs on a worker of its own, which is
 *   closed when the file ends, so nothing one file does to its process reaches
 *   another. With `isolate: false`, files run on a pool of `size` workers that
 *   live as long as the layer, which is faster but shares module state.
 *
 * A worker that fails to spawn fails the file it was spawned for.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClientWorkers = (options: {
  readonly size: number
  readonly isolate?: boolean | undefined
}): Layer.Layer<Client, WorkerError, Worker.WorkerPlatform | Worker.Spawner> => {
  if (options.isolate === false) {
    return layerClient.pipe(Layer.provide(RpcClient.layerProtocolWorker({ size: options.size, concurrency: 1 })))
  }
  const oneWorker = layerClient.pipe(Layer.provide(RpcClient.layerProtocolWorker({ size: 1, concurrency: 1 })))
  return Layer.effect(
    Client,
    Effect.gen(function*() {
      const permits = yield* Semaphore.make(options.size)
      const services = yield* Effect.context<Worker.WorkerPlatform | Worker.Spawner>()
      // A client on a worker of its own, with the scope that closes the worker
      // and releases its permit
      const isolated = Effect.gen(function*() {
        const scope = yield* Scope.make()
        const client = yield* Effect.gen(function*() {
          yield* Semaphore.takeScoped(permits, 1)
          return Context.get(yield* Layer.build(oneWorker), Client)
        }).pipe(
          Scope.provide(scope),
          Effect.onExit((exit) => Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)
        )
        return { client, close: Scope.close(scope, Exit.void) }
      }).pipe(Effect.orDie, Effect.provide(services))
      return Client.of({
        List: (payload) =>
          Effect.acquireUseRelease(isolated, ({ client }) => client.List(payload), ({ close }) => close),
        // the worker closes when the file's stream ends
        Run: (payload) =>
          Stream.unwrap(Effect.map(isolated, ({ client, close }) => Stream.ensuring(client.Run(payload), close)))
      })
    })
  )
}
