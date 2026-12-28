/**
 * The protocol between a test host and its workers. A worker serves
 * {@link WorkerRpcs}, whose `Run` runs a test file as a stream of events, and
 * the host serves {@link HostRpcs}, whose `FetchModule` answers for the modules
 * fetched modules import (`TestLoader.Fetch`). {@link layerWorker} and {@link layerClientWorker} are
 * the two sides of a worker's channel, and {@link layerWorkersInProcess} runs
 * both in this process.
 *
 * @stability unstable
 * @since 4.3.0
 */
import type * as Arr from "../../Array.ts"
import * as Cause from "../../Cause.ts"
import * as Clock from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as Deferred from "../../Deferred.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Fiber from "../../Fiber.ts"
import * as FiberDiagnostics from "../../FiberDiagnostics.ts"
import * as Layer from "../../Layer.ts"
import * as Option from "../../Option.ts"
import * as Queue from "../../Queue.ts"
import * as Result from "../../Result.ts"
import * as Rpc from "../../rpc/Rpc.ts"
import * as RpcClient from "../../rpc/RpcClient.ts"
import * as RpcClientError from "../../rpc/RpcClientError.ts"
import * as RpcGroup from "../../rpc/RpcGroup.ts"
import type { FromClientEncoded, FromServerEncoded } from "../../rpc/RpcMessage.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as RpcServer from "../../rpc/RpcServer.ts"
import * as Schema from "../../Schema.ts"
import type * as Scope from "../../Scope.ts"
import * as Stream from "../../Stream.ts"
import * as Supervisor from "../../Supervisor.ts"
import * as Tracer from "../../Tracer.ts"
import * as Worker from "../../workers/Worker.ts"
import { WorkerError, WorkerReceiveError } from "../../workers/WorkerError.ts"
import * as WorkerRunner from "../../workers/WorkerRunner.ts"
import * as Fibers from "../internal/fibers.ts"
import * as Leaks from "../internal/leaks.ts"
import * as RunTrace from "../internal/runTrace.ts"
import * as WorkerEvents from "../internal/workerEvents.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as TestFailure from "../TestFailure.ts"
import * as TestSnapshot from "../TestSnapshot.ts"
import * as TestEvent from "./TestEvent.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestLoader from "./TestLoader.ts"
import * as TestRunner from "./TestRunner.ts"

/**
 * A span of another process, by its ids, such as the span of a file in the
 * trace of a run on the host, which a worker's spans link to.
 *
 * @stability unstable
 * @category rpcs
 * @since 4.3.0
 */
export const SpanContext = Schema.Struct({
  traceId: Schema.String,
  spanId: Schema.String
})

/**
 * A span of another process, by its ids.
 *
 * @stability unstable
 * @category rpcs
 * @since 4.3.0
 */
export interface SpanContext extends Schema.Schema.Type<typeof SpanContext> {}

const runPayload = {
  module: TestLoader.Answer,
  options: Schema.optional(TestExecutor.RunOptions),
  job: Schema.optional(Schema.Number),
  link: Schema.optional(SpanContext)
}
const runError = Schema.Union([TestLoader.LoadError, TestFailure.WorkerStartupError])

/**
 * The requests a worker serves, sent by its host: `Run` runs a test file, as
 * `TestExecutor.stream` does, and streams its events.
 *
 * **Details**
 *
 * `module` is how the worker gets the file, as the host's loader answered
 * (`TestLoader.Answer`); the worker's `TestLoader.Importer` takes it.
 * `link` is the span of the file in the trace of the run on the host, which
 * the root spans of its top suites link to (`TestExecutor.FileOptions`).
 *
 * @stability unstable
 * @category rpcs
 * @since 4.3.0
 */
export class WorkerRpcs extends RpcGroup.make(
  Rpc.make("Run", {
    payload: runPayload,
    success: TestEvent.PartialEvent,
    error: runError,
    stream: true
  })
) {}

// Only the built-in channel negotiates packed passes. A host that doesn't
// request them still receives the public WorkerRpcs event stream.
const ChannelRpcs = RpcGroup.make(
  Rpc.make("Run", {
    payload: { ...runPayload, compact: Schema.optional(Schema.Boolean), outputToken: Schema.optional(Schema.String) },
    success: WorkerEvents.Event,
    error: runError,
    stream: true
  })
)

/**
 * The requests the host serves, sent by its workers: `FetchModule` answers
 * how a worker gets a module that a fetched module imports
 * (`TestLoader.Fetch`), as the host's loader answers (`TestLoader.Loader`),
 * and the `Snapshot*` requests forward a job's `TestSnapshot.Store` operations
 * to the host.
 *
 * @stability unstable
 * @category rpcs
 * @since 4.3.0
 */
export class HostRpcs extends RpcGroup.make(
  Rpc.make("FetchModule", {
    payload: {
      specifier: Schema.String,
      importer: Schema.optional(Schema.String)
    },
    success: TestLoader.Answer,
    error: TestLoader.LoadError
  }),
  Rpc.make("SnapshotGet", {
    payload: {
      job: Schema.Number,
      key: Schema.String
    },
    success: Schema.Option(Schema.String),
    error: TestSnapshot.SnapshotError
  }),
  Rpc.make("SnapshotSet", {
    payload: {
      job: Schema.Number,
      key: Schema.String,
      text: Schema.String
    },
    success: Schema.Void,
    error: TestSnapshot.SnapshotError
  }),
  Rpc.make("SnapshotRemove", {
    payload: {
      job: Schema.Number,
      key: Schema.String
    },
    success: Schema.Void,
    error: TestSnapshot.SnapshotError
  }),
  Rpc.make("SnapshotKeys", {
    payload: {
      job: Schema.Number
    },
    success: Schema.Array(Schema.String),
    error: TestSnapshot.SnapshotError
  }),
  Rpc.make("SnapshotGetFile", {
    payload: {
      job: Schema.Number,
      path: Schema.String
    },
    success: Schema.Option(Schema.Uint8Array),
    error: TestSnapshot.SnapshotError
  }),
  Rpc.make("SnapshotSetFile", {
    payload: {
      job: Schema.Number,
      path: Schema.String,
      bytes: Schema.Uint8Array
    },
    success: Schema.Void,
    error: TestSnapshot.SnapshotError
  })
) {}

const HostSnapshots = Context.Reference<((job: number) => TestSnapshot.Store) | undefined>(
  "effect/testing/runner/TestRpc/HostSnapshots",
  { defaultValue: () => undefined }
)

// What the host answered for the modules a worker fetched, counted by the
// worker's loader, for the trace of the run
const HostFetches = Context.Reference<RunTrace.Fetches>(
  "effect/testing/runner/TestRpc/HostFetches",
  { defaultValue: RunTrace.makeFetches }
)

/**
 * What the platform of a worker has open, such as timers and sockets, as the
 * type of each resource (`["Timeout", "TCPWrap"]`). A worker compares it
 * before a file and when the file's root suite ends: what is new is what the
 * file left open (`TestAnnotation.leaks`). None by default, so a worker of a
 * platform that does not provide it reports nothing.
 *
 * **Details**
 *
 * On Node, it is `process.getActiveResourcesInfo()`, provided in the entry of
 * a worker.
 *
 * **Example** (What Node has open, in the entry of a worker)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { TestRpc } from "effect/testing/runner"
 *
 * const activeResources = Layer.succeed(TestRpc.ActiveResources)({
 *   current: Effect.sync(() => process.getActiveResourcesInfo())
 * })
 * ```
 *
 * @stability unstable
 * @category references
 * @since 4.3.0
 */
export const ActiveResources = Context.Reference<{
  readonly current: Effect.Effect<ReadonlyArray<string>>
}>("effect/testing/runner/TestRpc/ActiveResources", { defaultValue: () => ({ current: Effect.succeed([]) }) })

/**
 * What the process of a worker has used so far, as its platform measures it
 * ({@link ResourceUsage}): `cpuMs`, its CPU time, user and system, in
 * milliseconds; `rss`, the memory it holds now, and `maxRss`, the most it
 * held, in bytes.
 *
 * @stability unstable
 * @category references
 * @since 4.3.0
 */
export interface ResourceUsageSample {
  readonly cpuMs: number
  readonly rss?: number | undefined
  readonly maxRss?: number | undefined
}

/**
 * What the process of a worker has used so far ({@link ResourceUsageSample}),
 * which a worker samples when a file starts and when it ends, for the trace
 * of the run on the host (`TestTelemetry.runFiles`). `undefined` by default,
 * so a worker of a platform that does not provide it reports nothing.
 *
 * **Details**
 *
 * Node child processes report CPU time, RSS and peak RSS. Threads report
 * CPU time alone when `process.threadCpuUsage` is available. Otherwise
 * they omit the sample.
 *
 * @stability unstable
 * @category references
 * @since 4.3.0
 */
export const ResourceUsage = Context.Reference<{
  readonly current: Effect.Effect<ResourceUsageSample | undefined>
}>("effect/testing/runner/TestRpc/ResourceUsage", { defaultValue: () => ({ current: Effect.undefined }) })

/**
 * Bootstrap failures travel over the regular worker channel before any
 * test module is evaluated. The host closes a failed worker.
 *
 * @stability unstable
 * @category references
 * @since 4.3.0
 */
export const StartupFailure = Context.Reference<TestFailure.WorkerStartupError | undefined>(
  "effect/testing/runner/TestRpc/StartupFailure",
  { defaultValue: () => undefined }
)

const makeHandlers = Effect.gen(
  function*() {
    const startupFailure = yield* StartupFailure
    const importer = yield* TestLoader.Importer
    const evaluator = yield* TestLoader.Evaluator
    const { codecFor } = yield* RpcServer.Protocol
    const resources = yield* ActiveResources
    const hostSnapshots = yield* HostSnapshots
    const fetches = yield* HostFetches
    const usage = yield* ResourceUsage
    // The root suite's end, with what the file left: resources open now that
    // were not before it, and fibers still alive once they had a few turns to
    // end. A failure of the root suite before it, when the run asks.
    const endRoot = Effect.fnUntraced(function*(
      event: TestEvent.SuiteEnded,
      before: ReadonlyArray<string>,
      diagnostics: FiberDiagnostics.FiberDiagnostics | undefined,
      options: TestExecutor.RunOptions | undefined
    ) {
      let fibers: ReadonlyArray<TestAnnotation.LeakedFiber> = []
      if (diagnostics !== undefined) {
        yield* FiberDiagnostics.settle(diagnostics)
        fibers = (yield* FiberDiagnostics.snapshot(diagnostics)).map(Fibers.describe)
      }
      const left = Leaks.subtract(yield* resources.current, before)
      if (left.length === 0 && fibers.length === 0) return [event]
      const leaks: TestAnnotation.Leaks = { resources: left, fibers }
      const ended: TestEvent.Event = {
        ...event,
        annotations: TestAnnotation.add(event.annotations, TestAnnotation.leaks, leaks)
      }
      if (options?.failOnLeaks !== true) return [ended]
      const failed: TestEvent.Event = {
        _tag: "SuiteFailed",
        id: event.id,
        labels: event.labels,
        cause: Cause.fail(new TestFailure.LeakError(leaks)),
        timestamp: event.timestamp
      }
      return [failed, ended]
    })

    return WorkerRpcs.of({
      Run: ({ job, link, module, options }) =>
        Stream.unwrap(Effect.gen(function*() {
          if (startupFailure !== undefined) return yield* startupFailure
          RunTrace.resetFetches(fetches)
          const usageBefore = yield* usage.current
          const before = yield* resources.current
          const importStart = RunTrace.nowMillis()
          const specs = yield* importer.import(module)
          const importEnd = RunTrace.nowMillis()
          let discovered: number | undefined
          // sees every fiber the specs start, alongside a supervisor in place,
          // unless the run opts out
          const diagnostics = options?.trackFibers === false
            ? undefined
            : yield* FiberDiagnostics.make({ trackDefects: false })
          const outer = yield* Supervisor.Supervisor
          const supervisor = diagnostics === undefined
            ? outer
            : outer === undefined
            ? diagnostics
            : Supervisor.combine(outer, diagnostics)
          // The root suite ends last. Its event waits for the run to end, so
          // that what is still alive then is what the file left.
          let root: string | undefined
          let rootEnded: TestEvent.SuiteEnded | undefined
          const rawEvents = TestExecutor.stream(specs, {
            ...options,
            // Bound pending events while the previous batch awaits the host.
            bufferSize: 512,
            file: module.url,
            readStack: module._tag === "Fetch" ? evaluator.makeStackReader?.() : undefined,
            ...(link === undefined ? {} : { link: Tracer.externalSpan(link) })
          })
          const withSnapshots = hostSnapshots !== undefined && job !== undefined
            ? Stream.provideService(rawEvents, TestSnapshot.Store, hostSnapshots(job))
            : rawEvents
          const events = withSnapshots.pipe(
            Stream.filter((event) => {
              // when it happened, as the executor stamped it: a test that
              // fakes the clock may run before the event is read
              if (event._tag === "Discovered" && root === undefined) {
                root = event.root.id
                discovered = event.timestamp
              }
              if (event._tag === "SuiteEnded" && event.id === root) {
                rootEnded = event
                return false
              }
              return true
            }),
            Stream.provideService(Supervisor.Supervisor, supervisor)
          )
          const ending = Stream.fromIterableEffect(Effect.suspend(() => {
            if (rootEnded === undefined) return Effect.succeed([])
            const ended = rootEnded
            const endedAt = ended.timestamp
            // every event before the root suite's end has been sent
            const sent = RunTrace.nowMillis()
            return Effect.map(Effect.zip(endRoot(ended, before, diagnostics, options), usage.current), ([
              events,
              usageAfter
            ]) => {
              const timed: RunTrace.WorkerPhases = {
                ...(usageBefore === undefined || usageAfter === undefined ? {} : {
                  cpuStart: usageBefore.cpuMs,
                  cpuEnd: usageAfter.cpuMs,
                  ...(usageAfter.rss === undefined ? {} : { rss: usageAfter.rss }),
                  ...(usageAfter.maxRss === undefined ? {} : { maxRss: usageAfter.maxRss })
                }),
                importStart,
                importEnd,
                ...(discovered === undefined ? {} : { discovered }),
                rootEnded: endedAt,
                sent,
                settled: RunTrace.nowMillis(),
                fetches: fetches.count,
                fetchTime: fetches.millis,
                fetchBytes: fetches.bytes,
                fetchModules: fetches.modules.size
              }
              return events.map((event) =>
                event._tag === "SuiteEnded"
                  ? { ...event, annotations: TestAnnotation.add(event.annotations, RunTrace.phases, timed) }
                  : event
              )
            })
          }))
          // the events that are there when the host acknowledged the last
          // ones go together, in one message
          const serialize = (events: Arr.NonEmptyReadonlyArray<TestEvent.Event>) =>
            Effect.orDie(Effect.gen(function*() {
              const out: Array<TestEvent.PartialEvent> = []
              for (const event of events) {
                // Empty maps have no codecs to run. Allocate fresh wire
                // values just as TestEvent.serializeEvent does.
                if (event._tag === "TestStarted" && event.annotations.values.size === 0) {
                  out.push({ ...event, annotations: {} })
                } else if (
                  event._tag === "TestEnded" && event.attempts.length === 0 && event.annotations.values.size === 0
                ) {
                  out.push({ ...event, annotations: {}, attempts: [] })
                } else {
                  out.push(yield* TestEvent.serializeEvent(event, codecFor))
                }
              }
              return out as Arr.NonEmptyArray<TestEvent.PartialEvent>
            }))
          return Stream.concat(events, ending).pipe(Stream.mapArrayEffect(serialize))
        }))
    })
  }
)

/**
 * The handlers of {@link WorkerRpcs}, which run the files the
 * `TestLoader.Importer` gets, and serialize annotations with the codec of the
 * `RpcServer.Protocol` provided to them. The `url` of a file is the file its
 * specs come from (`TestExecutor.FileOptions`), where their locations are.
 *
 * **Details**
 *
 * When a file's run ends, what it left is recorded on its root suite
 * (`TestAnnotation.leaks`): what the platform has open that it did not
 * before the file started ({@link ActiveResources}), and the fibers its
 * specs started that are still alive after a few turns of the scheduler
 * (`FiberDiagnostics`, installed alongside a `Supervisor` in place, unless
 * the run opts out with `trackFibers: false`). The
 * root suite fails with a `TestFailure.LeakError` when the run asks
 * (`failOnLeaks`). The root suite's end is reported once the run has ended.
 *
 * It also carries, for the trace of the run on the host, when the worker
 * imported the file, planned it, ran its specs and settled what they left,
 * and how many modules it fetched from the host. The host takes that off the
 * event (`TestRunner.stream`).
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerHandlers: Layer.Layer<
  Rpc.ToHandler<RpcGroup.Rpcs<typeof WorkerRpcs>>,
  never,
  TestLoader.Importer | RpcServer.Protocol
> = WorkerRpcs.toLayer(makeHandlers)

/**
 * Writes a file boundary on each captured output stream of a worker.
 * Only the private worker channel requests boundaries, for reuse.
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export const OutputBoundary = Context.Reference<
  ((token: string, phase: "start" | "end") => Effect.Effect<void>) | undefined
>("effect/testing/runner/TestRpc/OutputBoundary", { defaultValue: () => undefined })

/**
 * Fatal errors reported by a worker environment outside the executing
 * fiber. Completing this deferred with a defect fails the active file over
 * the worker channel. A failed worker must not serve another file.
 *
 * @stability unstable
 * @category references
 * @since 4.3.0
 */
export const EnvironmentFailure = Context.Reference<Deferred.Deferred<never> | undefined>(
  "effect/testing/runner/TestRpc/EnvironmentFailure",
  { defaultValue: () => undefined }
)

const channelServer = RpcServer.layer(ChannelRpcs, { disableTracing: true }).pipe(
  Layer.provide(ChannelRpcs.toLayer(Effect.gen(function*() {
    const handlers = yield* makeHandlers
    const boundary = yield* OutputBoundary
    const fatal = yield* EnvironmentFailure
    return ChannelRpcs.of({
      Run: (payload) => {
        const run = handlers.Run(payload)
        // A failure between files must prevent the next import. Recheck at
        // EOF in case the stream completes before the interrupting fiber runs.
        const events = fatal === undefined ? run : Deferred.isDoneUnsafe(fatal)
          ? Stream.fromEffect(Deferred.await(fatal))
          : run.pipe(
            Stream.interruptWhen(Deferred.await(fatal)),
            Stream.onEnd(Effect.suspend(() => Deferred.isDoneUnsafe(fatal) ? Deferred.await(fatal) : Effect.void))
          )
        const stream = payload.compact ? Stream.mapArray(events, WorkerEvents.pack) : events
        const token = payload.outputToken
        return token === undefined || boundary === undefined ? stream : stream.pipe(
          Stream.onStart(boundary(token, "start")),
          Stream.onEnd(boundary(token, "end"))
        )
      }
    })
  })))
)

/**
 * A worker: serves {@link WorkerRpcs} over the `RpcServer.Protocol` provided to
 * it, running the files the `TestLoader.Importer` gets, with annotations serialized
 * with the codec of the protocol.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerServer: Layer.Layer<never, never, RpcServer.Protocol | TestLoader.Importer> = RpcServer.layer(
  WorkerRpcs,
  // A span around a request would be the parent span of every test it runs
  { disableTracing: true }
).pipe(
  Layer.provide(layerHandlers)
)

// Validate the JSON envelope before dispatch. The RPC codecs handle the
// application payloads. ClientProtocolError is local and never on the wire.
const isRequestId = (id: unknown) => typeof id === "string" || typeof id === "number"

// Worker messages use the JSON-compatible RPC codec. The underlying transport
// may use structured clone or JSON IPC.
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
    receive: (message: Message): Effect.Effect<void, WorkerError> =>
      Effect.suspend(() => {
        switch (message?._tag) {
          case "Request":
            if (
              isRequestId(message.id) && typeof message.tag === "string" && Array.isArray(message.headers) &&
              message.headers.every((pair) =>
                Array.isArray(pair) && pair.length === 2 &&
                typeof pair[0] === "string" && typeof pair[1] === "string"
              )
            ) return toServer(message)
            break
          case "Ack":
          case "Interrupt":
            if (isRequestId(message.requestId)) return toServer(message)
            break
          case "Ping":
          case "Eof":
            return toServer(message)
          case "Chunk":
            if (
              isRequestId(message.requestId) && Array.isArray(message.values) && message.values.length > 0
            ) return toClient(message)
            break
          case "Exit":
            if (
              isRequestId(message.requestId) && (message.exit?._tag === "Success" ||
                (message.exit?._tag === "Failure" && Array.isArray(message.exit.cause)))
            ) return toClient(message)
            break
          case "Defect":
          case "Pong":
            return toClient(message)
        }
        return Effect.fail(
          new WorkerError({ reason: new WorkerReceiveError({ message: "Invalid test worker RPC envelope" }) })
        )
      }),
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
 * **Details**
 *
 * A worker's entry launches it over its platform's runner layer, with the
 * platform's main runner, which ends the thread or process when the host
 * closes the worker, whatever timers its tests left running. On Node, that is
 * `NodeWorkerRunner.layer` and `NodeRuntime.runMain` of
 * `@effect/platform-node`, for worker threads and child processes alike.
 *
 * Files fetched from the host (`TestLoader.Fetch`) are evaluated with the
 * `TestLoader.Evaluator` provided to it, which the entry provides beneath it.
 *
 * **Example** (The entry of a worker)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { TestRpc } from "effect/testing/runner"
 * import type { WorkerRunner } from "effect/workers"
 *
 * // the platform's: `NodeWorkerRunner.layer` and `NodeRuntime.runMain` on Node
 * declare const runner: Layer.Layer<WorkerRunner.WorkerRunnerPlatform>
 * declare const runMain: <E, A>(effect: Effect.Effect<A, E>) => void
 *
 * Layer.launch(TestRpc.layerWorker.pipe(Layer.provide(runner))).pipe(runMain)
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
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

const mapSnapshotError = (
  cause: TestSnapshot.SnapshotError | RpcClientError.RpcClientError
): TestSnapshot.SnapshotError =>
  cause instanceof TestSnapshot.SnapshotError
    ? cause
    : new TestSnapshot.SnapshotError({ message: cause.message, cause })

// The worker's end of a channel: serves `WorkerRpcs`, with files got by
// `TestLoader.layerImport`, whose evaluator asks the host for what fetched
// modules import
const serveWorker = Effect.fnUntraced(function*(channel: Channel) {
  const client = yield* RpcClient.make(HostRpcs).pipe(Effect.provideService(RpcClient.Protocol, channel.client))
  const fetches = RunTrace.makeFetches()
  // the host's loader, asked over the channel, counting what it answers
  const loader = TestLoader.Loader.of({
    load: (specifier, importer) =>
      Effect.suspend(() => {
        const start = RunTrace.nowMillis()
        return client.FetchModule({ specifier, importer }).pipe(
          Effect.mapError((cause) =>
            cause instanceof TestLoader.LoadError ? cause : new TestLoader.LoadError({ specifier, cause })
          ),
          Effect.onExit((exit) =>
            Effect.sync(() => {
              fetches.count++
              fetches.millis += RunTrace.nowMillis() - start
              if (exit._tag === "Success") {
                fetches.modules.add(exit.value.url)
                if (exit.value._tag === "Fetch") fetches.bytes += exit.value.code.length
              }
            })
          )
        )
      })
  })
  const snapshots = (job: number): TestSnapshot.Store => ({
    get: (key) => client.SnapshotGet({ job, key }).pipe(Effect.mapError(mapSnapshotError)),
    set: (key, text) => client.SnapshotSet({ job, key, text }).pipe(Effect.mapError(mapSnapshotError)),
    remove: (key) => client.SnapshotRemove({ job, key }).pipe(Effect.mapError(mapSnapshotError)),
    keys: client.SnapshotKeys({ job }).pipe(Effect.mapError(mapSnapshotError)),
    getFile: (path) => client.SnapshotGetFile({ job, path }).pipe(Effect.mapError(mapSnapshotError)),
    setFile: (path, bytes) => client.SnapshotSetFile({ job, path, bytes }).pipe(Effect.mapError(mapSnapshotError))
  })
  yield* Layer.build(
    channelServer.pipe(
      Layer.provide(TestLoader.layerImport),
      Layer.provide(Layer.succeed(TestLoader.Loader, loader)),
      Layer.provide(Layer.succeed(HostSnapshots, snapshots)),
      Layer.provide(Layer.succeed(HostFetches, fetches)),
      Layer.provide(Layer.succeed(RpcServer.Protocol, channel.server))
    )
  )
})

// The host's end of a channel: answers the worker's `HostRpcs` with `loader`
// and `snapshots`, and is the client of its `WorkerRpcs`
const connectHost = Effect.fnUntraced(function*(
  channel: Channel,
  loader: TestLoader.Loader["Service"],
  snapshots?: (job: number) => TestSnapshot.Store | undefined,
  outputToken?: string
) {
  const storeOf = (job: number): Effect.Effect<TestSnapshot.Store, TestSnapshot.SnapshotError> => {
    const store = snapshots?.(job)
    return store === undefined ? Effect.fail(TestSnapshot.noStoreError) : Effect.succeed(store)
  }
  yield* RpcServer.make(HostRpcs).pipe(
    Effect.provideService(RpcServer.Protocol, channel.server),
    Effect.provide(HostRpcs.toLayer(HostRpcs.of({
      FetchModule: ({ importer, specifier }) => loader.load(specifier, importer),
      SnapshotGet: ({ job, key }) => Effect.flatMap(storeOf(job), (store) => store.get(key)),
      SnapshotSet: ({ job, key, text }) => Effect.flatMap(storeOf(job), (store) => store.set(key, text)),
      SnapshotRemove: ({ job, key }) => Effect.flatMap(storeOf(job), (store) => store.remove(key)),
      SnapshotKeys: ({ job }) => Effect.flatMap(storeOf(job), (store) => store.keys),
      SnapshotGetFile: ({ job, path }) => Effect.flatMap(storeOf(job), (store) => store.getFile(path)),
      SnapshotSetFile: ({ bytes, job, path }) => Effect.flatMap(storeOf(job), (store) => store.setFile(path, bytes))
    }))),
    Effect.forkScoped
  )
  const client = yield* RpcClient.make(ChannelRpcs, { disableTracing: true }).pipe(
    Effect.provideService(RpcClient.Protocol, channel.client)
  )
  return Client.of({
    codecFor: workerCodecFor,
    Run: (payload) => Stream.mapArray(client.Run({ ...payload, compact: true, outputToken }), WorkerEvents.unpack)
  })
})

/**
 * A host's client for {@link WorkerRpcs}. `Run` streams the events of a file as
 * they crossed from the worker, and `codecFor` is the codec that reads their
 * annotations (`TestAnnotation.decode`). A transport can expose `isAlive` so
 * the pool can discard disconnected clients before assigning another file.
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export class Client extends Context.Service<Client, {
  readonly isAlive?: (() => boolean) | undefined
  readonly codecFor: RpcSerialization.CodecFor
  readonly Run: (payload: {
    readonly module: TestLoader.Answer
    readonly options?: TestExecutor.RunOptions | undefined
    readonly job?: number | undefined
    readonly link?: SpanContext | undefined
  }) => Stream.Stream<
    TestEvent.PartialEvent,
    TestLoader.LoadError | TestFailure.WorkerStartupError | RpcClientError.RpcClientError
  >
}>()("effect/testing/runner/TestRpc/Client") {}

/**
 * Makes a {@link Client} over the `RpcClient.Protocol` provided to it, whose
 * `codecFor` is the codec of the protocol.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const makeClient: Effect.Effect<Client["Service"], never, RpcClient.Protocol | Scope.Scope> = Effect.gen(
  function*() {
    const { codecFor } = yield* RpcClient.Protocol
    // A span around a request would be the parent span of every test it runs
    const client = yield* RpcClient.make(WorkerRpcs, { disableTracing: true })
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
 * @since 4.3.0
 */
export const layerClient: Layer.Layer<Client, never, RpcClient.Protocol> = Layer.effect(Client, makeClient)

/**
 * Provides a {@link Client} connected to one worker, spawned with the `Worker.Spawner`
 * provided to it, which serves {@link layerWorker}. The host answers the
 * worker's {@link HostRpcs} with `loader`. The worker closes with the layer.
 * `started` completes at readiness or terminal startup failure.
 * `outputToken` asks for an {@link OutputBoundary} around each file.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerClientWorker = (
  loader: TestLoader.Loader["Service"],
  snapshots?: (job: number) => TestSnapshot.Store | undefined,
  options?: {
    readonly started?: Deferred.Deferred<void> | undefined
    readonly outputToken?: string | undefined
  }
): Layer.Layer<Client, WorkerError, Worker.WorkerPlatform | Worker.Spawner> =>
  Layer.effect(
    Client,
    Effect.flatMap(Worker.WorkerPlatform, (platform) => spawnClient(platform, loader, 0, snapshots, options))
  )

const liveClock = Clock.Clock.defaultValue()
const ackInterval = Duration.millis(1)
const ackIntervalNanos = Duration.toNanosUnsafe(ackInterval)
const waitForBatch = liveClock.sleep(ackInterval)

// A client of a worker spawned on `platform` with the id `id`, closed with the scope
const spawnClient = Effect.fnUntraced(function*(
  platform: Worker.WorkerPlatform["Service"],
  loader: TestLoader.Loader["Service"],
  id: number,
  snapshots?: (job: number) => TestSnapshot.Store | undefined,
  options?: Parameters<typeof layerClientWorker>[2]
) {
  const backing = yield* platform.spawn<Message, Message>(id)
  // Once the worker is gone, a request fails at once: the platform would keep
  // it for a worker that never comes back
  let gone: Cause.Cause<WorkerError> | undefined
  // Only Run streams chunks to the host. Acknowledge the first response
  // immediately. In a burst, give the bounded worker queue one live timer
  // turn to collect more events before granting the next credit. The
  // current chunk has already been delivered. Never wait for a matching
  // end, or delay requests, cancellation or snapshot replies.
  let lastRequest: string | number | undefined
  let lastAck = BigInt(0)
  const channel: Channel = yield* makeChannel((message, transfers) => {
    const send = () => gone === undefined ? Effect.orDie(backing.send(message, transfers)) : channel.fail(gone)
    if (message._tag !== "Ack") return send()
    const now = liveClock.monotonicTimeNanosUnsafe()
    const burst = message.requestId === lastRequest && now - lastAck < ackIntervalNanos
    lastRequest = message.requestId
    lastAck = now
    return burst ? Effect.andThen(waitForBatch, send) : send()
  })
  const signal = options?.started === undefined
    ? undefined
    : Effect.asVoid(Deferred.succeed(options.started, undefined))
  yield* backing.run(channel.receive, { onSpawn: signal }).pipe(
    Effect.catchCause((cause) => {
      gone = cause
      return Effect.andThen(signal ?? Effect.void, channel.fail(cause))
    }),
    Effect.interruptible,
    Effect.forkScoped
  )
  const client = yield* connectHost(channel, loader, snapshots, options?.outputToken)
  return Client.of({ ...client, isAlive: () => gone === undefined })
})

/**
 * How many workers {@link layerWorkers} and {@link layerWorkersInProcess}
 * suggest running at once when no `capacity` is given: 4.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const defaultCapacity = 4

/**
 * Provides `TestRunner.Workers` on the given platform. Each spawns a
 * worker with the `Worker.Spawner` provided, which serves
 * {@link layerWorker}, and is the {@link Client} of it, as
 * {@link layerClientWorker} is. The host answers the worker's
 * {@link HostRpcs} with the loader of its job. A worker closes with the scope
 * it was spawned in.
 *
 * **Details**
 *
 * Each worker is a thread or a process of its own, as the platform spawns
 * it, so the files it runs have their own modules and globals, and the host
 * outlives them:
 *
 * - A worker that dies while it runs a file (a crash, an uncaught error or
 *   unhandled rejection, `process.exit`) fails that file: its tests that
 *   started end as unfinished (`TestFailure.IncompleteError`), and the file
 *   fails with the worker's error (`WorkerError`). A request to a worker
 *   that is gone fails at once.
 * - A file whose `timeout` passes (`TestRunner.Job`) closes its worker, which
 *   stops even a test stuck in a synchronous loop: a worker still running
 *   after `Worker.CloseTimeout` (5 seconds by default) is terminated.
 * - `capacity` is how many workers, threads or processes, live at once.
 *
 * On Node, the platform is `NodeWorker.layer(spawn)` of
 * `@effect/platform-node`. Worker threads: `spawn` is
 * `() => new Worker(entry)`. Child processes use JSON IPC by default. An
 * explicit `serialization: "advanced"` option remains available through the
 * Node child-process adapter for legacy callers. The `entry` is a module that
 * launches {@link layerWorker}. Threads start faster; a process also has its
 * own environment (`process.env.TZ` takes effect), working directory and signal
 * handlers.
 *
 * Workers get the ids 0, 1, 2… in the order they are spawned, the id the
 * `Worker.Spawner` is given.
 *
 * The `onOutput` of a spawn (`TestRunner.Workers`) is ignored: a worker
 * writes to the stdout and stderr the `Worker.Spawner` gives it, such as the
 * host's own. `NodeTestWorker` of `@effect/platform-node` captures it.
 *
 * **Example** (Workers on the threads of a platform)
 *
 * ```ts
 * import { Effect, type Layer } from "effect"
 * import { TestRpc, TestRunner } from "effect/testing/runner"
 * import type { Worker } from "effect/workers"
 *
 * // the platform's layer, spawning workers whose entry launches `TestRpc.layerWorker`:
 * // `NodeWorker.layer(() => new Worker(entry))` on Node
 * declare const platform: Layer.Layer<Worker.WorkerPlatform | Worker.Spawner>
 *
 * const program = TestRunner.run([{ id: "/repo/test/math.test.ts" }]).pipe(
 *   Effect.provide(TestRpc.layerWorkers({ capacity: 8 })),
 *   Effect.provide(platform)
 * )
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerWorkers = (
  options?: { readonly capacity?: number | "unbounded" | undefined }
): Layer.Layer<TestRunner.Workers, never, Worker.WorkerPlatform | Worker.Spawner> =>
  Layer.effect(
    TestRunner.Workers,
    Effect.gen(function*() {
      const platform = yield* Worker.WorkerPlatform
      const spawner = yield* Worker.Spawner
      let next = 0
      return TestRunner.Workers.of({
        capacity: options?.capacity ?? defaultCapacity,
        spawn: (loader, snapshots) =>
          Effect.suspend(() => spawnClient(platform, loader, next++, snapshots)).pipe(
            Effect.provideService(Worker.Spawner, spawner)
          )
      })
    })
  )

/**
 * Provides workers that run in this process (`TestRunner.Workers`). Each is a
 * {@link layerWorker} on the other end of an in-memory channel, which copies
 * what crosses it as a worker channel does (`structuredClone`), so a run goes
 * through the same protocol as on worker threads. Their files load in this
 * process too, so isolated jobs share its modules and globals.
 *
 * **Details**
 *
 * An optional `evaluator` handles transformed modules for these workers only.
 * By default they use the surrounding `TestLoader.Evaluator`.
 *
 * They run in one thread, so `capacity` (by default {@link defaultCapacity})
 * bounds how many files are loaded and running at once, not how many run in
 * parallel.
 *
 * The `onOutput` of a spawn (`TestRunner.Workers`) is ignored: files write to
 * the stdout and stderr of this process, which cannot be told apart from
 * the host's own.
 *
 * **Gotchas**
 *
 * Nothing separates a file from the run: an unhandled rejection or an
 * uncaught error ends the process by the runtime's default, `process.exit`
 * ends the run without a report, a timer a test leaves running keeps the
 * process alive, and a file `timeout` cannot stop a synchronous loop. Use
 * {@link layerWorkers} over real workers for files that need isolation.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerWorkersInProcess = (
  options?: {
    readonly capacity?: number | "unbounded" | undefined
    readonly evaluator?: typeof TestLoader.Evaluator["Service"] | undefined
  }
): Layer.Layer<TestRunner.Workers> =>
  Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: options?.capacity ?? defaultCapacity,
      spawn: Effect.fnUntraced(function*(loader, snapshots) {
        const ends: { host?: Channel; worker?: Channel } = {}
        // what one end sends, the other receives, copied, after the sender goes on
        const sendTo = (end: "host" | "worker") => (message: Message) =>
          Effect.andThen(
            Effect.yieldNow,
            Effect.suspend(() => Effect.orDie(ends[end]!.receive(structuredClone(message))))
          )
        const host = yield* makeChannel(sendTo("worker"))
        const worker = yield* makeChannel(sendTo("host"))
        ends.host = host
        ends.worker = worker
        yield* options?.evaluator === undefined
          ? serveWorker(worker)
          : Effect.provideService(serveWorker(worker), TestLoader.Evaluator, options.evaluator)
        return yield* connectHost(host, loader, snapshots)
      })
    })
  )
