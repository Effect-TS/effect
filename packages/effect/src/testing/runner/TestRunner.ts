/**
 * Runs test files as jobs on workers, and merges what they report into one
 * stream. A {@link Job} says what a file needs, the platform spawns workers
 * ({@link Workers}), and {@link stream} schedules jobs on them, at most
 * `maxWorkers` at a time.
 *
 * **Example** (Running files on the workers provided)
 *
 * ```ts
 * import { Effect, type Layer } from "effect"
 * import { TestRunner } from "effect/testing/runner"
 *
 * declare const workers: Layer.Layer<TestRunner.Workers>
 *
 * const program = TestRunner.run([
 *   { id: "/repo/test/math.test.ts" },
 *   { id: "/repo/test/strings.test.ts", isolate: false }
 * ]).pipe(Effect.provide(workers))
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Cause from "../../Cause.ts"
import * as Clock from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import * as Layer from "../../Layer.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import * as Scope from "../../Scope.ts"
import * as Stream from "../../Stream.ts"
import type { WorkerError } from "../../workers/WorkerError.ts"
import { failureCauseOf, makeFailureCounter } from "../internal/eventFailures.ts"
import * as Location from "../internal/location.ts"
import { makeAccumulator } from "../internal/reportFold.ts"
import { checkLimits } from "../internal/runLimits.ts"
import * as RunTrace from "../internal/runTrace.ts"
import * as InternalTelemetry from "../internal/telemetry.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import * as TestFailure from "../TestFailure.ts"
import * as TestSnapshot from "../TestSnapshot.ts"
import type * as TestDiscovery from "./TestDiscovery.ts"
import type * as TestEvent from "./TestEvent.ts"
import type * as TestExecutor from "./TestExecutor.ts"
import * as TestLoader from "./TestLoader.ts"
import type * as TestReport from "./TestReport.ts"
import type * as TestRpc from "./TestRpc.ts"

// -----------------------------------------------------------------------------
// Jobs and workers
// -----------------------------------------------------------------------------

/**
 * Spawns workers. A worker is a `TestRpc.Client` connected to one worker that
 * serves `TestRpc.layerWorker`, closed with the scope it was spawned in.
 *
 * **Details**
 *
 * `loader` is the loader of the jobs the worker runs: it answers the modules
 * the worker asks its host for (`TestRpc.HostRpcs`). `snapshots` gives the
 * snapshot store of a job, by its position in the run. `capacity` is how many
 * workers the platform suggests running at once, the default of
 * `maxWorkers`.
 *
 * Set `loadDuringSpawn` only if starting a reusable worker is safe even
 * when its entry fails to load. The loader must also opt in. The runner
 * builds both layers before starting either operation.
 * A loader and workers service that set `loadDuringSpawnKey` must use the
 * same object. This lets a deferred loader pair with its own worker factory
 * without enabling the overlap when either half is replaced independently.
 *
 * `onOutput`, when it is given, is called with what the worker writes to its
 * stdout and stderr, in the order it wrote it on each, instead of that going
 * to the stdout and stderr of the host; the runner gives it when the run asks
 * for output ({@link RunOptions}), and says which file it belongs to. A
 * platform with asynchronous pipes should mark idle output and, when
 * `retire` is provided, call it if it cannot drain a file before reuse. A
 * platform that cannot tell a worker's output apart from the host's ignores
 * it. Set `isolatedOutput` only when worker output can be kept off the host
 * stdout, as required for JSONL. Without a sink, a worker writes where the platform lets it, such as the
 * host's own stdout and stderr.
 *
 * @stability unstable
 * @category workers
 * @since 4.3.0
 */
export class Workers extends Context.Service<Workers, {
  readonly loadDuringSpawn?: boolean | undefined
  readonly loadDuringSpawnKey?: object | undefined
  readonly isolatedOutput?: boolean | undefined
  readonly capacity: number | "unbounded"
  readonly spawn: (
    loader: TestLoader.Loader["Service"],
    snapshots?: (job: number) => TestSnapshot.Store | undefined,
    options?: {
      readonly onOutput?:
        | ((
          output: { readonly stream: "stdout" | "stderr"; readonly text: string },
          idle?: boolean
        ) => Effect.Effect<void>)
        | undefined
      readonly retire?: (() => void) | undefined
    }
  ) => Effect.Effect<TestRpc.Client["Service"], WorkerError, Scope.Scope>
}>()("effect/testing/runner/TestRunner/Workers") {}

/**
 * A test file to run, with what it needs.
 *
 * **Details**
 *
 * - `id`: what the loader loads (`TestDiscovery.Entry`).
 * - `file`: the path of the file it comes from, when there is one, reported
 *   with the file as it is given. `TestConfig.jobs` gives it relative to the
 *   root of the configuration. The suites and tests declared in the module
 *   its loader answers with have it as the file of their location
 *   (`TestFailure.Location`).
 * - `project`: reported with the file.
 * - `workers` and `loader`: the layers of the {@link Workers} it runs on and of
 *   its loader; those of the run, and `TestLoader.native`, by default.
 * - `snapshots`: the layer of the job's `TestSnapshot.Store`, if any. Built on
 *   the host in a scope of its own for the duration of the job so workers
 *   forward snapshot calls to it and the store closes when the job ends.
 * - `isolate`: the file gets a fresh worker of its own, closed when the file
 *   ends. On by default. Without it, the file runs on an idle worker of the
 *   same project, workers and loader when there is one, after the files it ran before,
 *   with the modules and globals they left; a worker whose file failed as a
 *   whole is not reused. On real workers (`TestRpc.layerWorkers`) a fresh
 *   worker is a fresh module graph and global state; on
 *   `TestRpc.layerWorkersInProcess` every file shares the process.
 * - `run` and `timeout`: the options it runs with, and how long it may take.
 *   The deadline includes host loading and worker acquisition. A file that
 *   takes longer fails, and its worker is closed.
 *
 * @stability unstable
 * @category jobs
 * @since 4.3.0
 */
export interface Job extends TestDiscovery.Entry {
  readonly project?: string | undefined
  readonly workers?: Layer.Layer<Workers, unknown> | undefined
  readonly isolate?: boolean | undefined
  readonly loader?: Layer.Layer<TestLoader.Loader, unknown> | undefined
  readonly snapshots?: Layer.Layer<never, unknown> | undefined
  readonly run?: TestExecutor.RunOptions | undefined
  readonly timeout?: Duration.Input | undefined
}

// -----------------------------------------------------------------------------
// Scheduling
// -----------------------------------------------------------------------------

/**
 * Options for {@link run} and {@link stream}.
 *
 * **Details**
 *
 * Numeric limits must be positive safe integers. Invalid limits cause a
 * `RangeError` defect before the first event.
 *
 * - `maxWorkers`: how many workers live at once, which is also how many jobs
 *   run at once. The `capacity` of the {@link Workers} provided by default.
 * - `bail`: after this many failed tests, suites and files, no new file
 *   starts. Files already running finish and are reported.
 * - `onOutput`: called with what the workers write to their stdout and
 *   stderr ({@link Output}), which then does not reach the host's own. Each
 *   worker is given a sink for it when it is spawned ({@link Workers}).
 *   Without it, workers write where their platform lets them.
 * - `codecFor`: the codec of the run. A run has one: the annotations of its
 *   events and of its `TestReport.Run` are serialized with it, and read with
 *   it (`TestAnnotation.decode`). The JSON one by default
 *   (`Schema.toCodecJson`, which every JSON `RpcSerialization` and the worker
 *   channel of `TestRpc` use). A file whose worker serializes with another
 *   codec (`TestRpc.Client`) fails with a {@link CodecMismatchError}: name
 *   the `codecFor` of the serialization of its workers.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export interface RunOptions {
  readonly maxWorkers?: number | "unbounded" | undefined
  readonly bail?: number | undefined
  readonly onOutput?: ((output: Output) => Effect.Effect<void>) | undefined
  readonly codecFor?: RpcSerialization.CodecFor | undefined
}

/**
 * Text a worker wrote to its `stdout` or `stderr` (`RunOptions.onOutput`),
 * as it came, which may be part of a line or several lines.
 *
 * **Details**
 *
 * When the worker was running a file then, `job` (its position in the run),
 * `id` and `file` are those of the file, as `TestEvent.FileStarted` has
 * them. What an isolated worker writes while it closes, such as the stack
 * trace of a crash, belongs to its file. What a worker writes while no file
 * runs on it, such as between two files of a worker that is reused, has none.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export interface Output {
  readonly stream: "stdout" | "stderr"
  readonly text: string
  readonly job?: number | undefined
  readonly id?: string | undefined
  readonly file?: string | undefined
}

// The file a worker runs, which its output belongs to
type Target = Pick<Output, "job" | "id" | "file">

// -----------------------------------------------------------------------------
// One codec per run: the caller names it (`RunOptions.codecFor`), JSON by
// default, and a file whose worker serializes annotations with another codec
// fails. Codecs compare as functions: a serialization has one `codecFor`
// whichever build of it gives it.
// -----------------------------------------------------------------------------

const defaultCodecFor = Schema.toCodecJson as RpcSerialization.CodecFor

/**
 * A worker serializes annotations with another codec than the codec of the
 * run (`RunOptions.codecFor`), so what its file reports could not be read
 * with it. The file fails with it, before it runs, and its worker stays
 * usable by other files.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class CodecMismatchError
  extends Schema.TaggedError<CodecMismatchError>("effect/testing/runner/TestRunner/CodecMismatchError")(
    "CodecMismatchError",
    { id: Schema.String }
  )
{
  override get message(): string {
    return `the worker of ${this.id} serializes annotations with another codec than the codec of the run; ` +
      "name the codec of the workers as the `codecFor` option of the run"
  }
}

const checkCodec = (
  id: string,
  worker: TestRpc.Client["Service"],
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<void, CodecMismatchError> =>
  worker.codecFor === codecFor ? Effect.void : Effect.fail(new CodecMismatchError({ id }))

interface Pooled {
  readonly key: string
  readonly client: TestRpc.Client["Service"]
  readonly close: Effect.Effect<void>
  // the file it runs, or none, which its output belongs to
  readonly running: { current: Target | undefined; retired: boolean }
  // for the trace of the run: its number in the run, how many files it ran,
  // and when it was spawned
  readonly id: number
  files: number
  spawned: { readonly start: bigint; readonly end: bigint; reason: string; evicted?: number | undefined }
}

// The live workers of a run: isolated jobs get a fresh worker, others reuse an
// idle one with the same project, workers and loader, as a worker keeps the modules it
// loaded. A job that needs a new worker when `maxWorkers`
// are alive closes the idle worker that waited longest. Jobs run at most
// `maxWorkers` at a time, so then there is one.
const makePool = Effect.fnUntraced(function*(
  maxWorkers: number | "unbounded",
  snapshots: (job: number) => TestSnapshot.Store | undefined,
  onOutput: ((output: Output) => Effect.Effect<void>) | undefined
) {
  const idle: Array<Pooled> = []
  let live = 0
  let spawned = 0
  const ids = new Map<object, number>()
  const idOf = (service: object): number => {
    let id = ids.get(service)
    if (id === undefined) {
      id = ids.size
      ids.set(service, id)
    }
    return id
  }
  yield* Effect.addFinalizer(() =>
    Effect.forEach(idle.splice(0), (worker) => worker.close, { discard: true, concurrency: "unbounded" })
  )

  const acquire = (
    { workers, loader, isolate, project, target, duringSpawn, onAcquire }: {
      readonly onAcquire: (worker: Pooled) => void
      readonly workers: Workers["Service"]
      readonly loader: TestLoader.Loader["Service"]
      readonly isolate: boolean
      readonly project: string | undefined
      readonly target: Target
      readonly duringSpawn: Effect.Effect<void, unknown> | undefined
    }
  ): Effect.Effect<Pooled, unknown> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function*() {
        const key = JSON.stringify([idOf(workers), idOf(loader), project])
        if (!isolate) {
          const index = idle.findIndex((worker) => worker.key === key && worker.client.isAlive?.() !== false)
          if (index >= 0) {
            const worker = idle.splice(index, 1)[0]
            onAcquire(worker)
            return worker
          }
        }
        // Reserve a slot before yielding, even when replacing a dead client.
        const expired = idle.findIndex((worker) => worker.client.isAlive?.() === false)
        const evicted = expired >= 0 ?
          idle.splice(expired, 1)[0] :
          maxWorkers !== "unbounded" && live >= maxWorkers
          ? idle.shift()
          : undefined
        live++
        const scope = yield* Scope.make()
        const start = liveClock.currentTimeNanosUnsafe()
        const released = Effect.sync(() => {
          live--
        })
        // the output of the worker goes with the file it runs at the time
        const running: Pooled["running"] = { current: target, retired: false }
        const options = onOutput === undefined ? undefined : {
          onOutput: (output: Pick<Output, "stream" | "text">, idle = false) =>
            onOutput(idle ? output : { ...output, ...running.current }),
          retire: isolate ? undefined : () => {
            running.retired = true
          }
        }
        const startWorker = Effect.map(
          Scope.provide(Effect.suspend(() => workers.spawn(loader, snapshots, options)), scope),
          (client) => ({ client, end: liveClock.currentTimeNanosUnsafe() })
        )
        // Transforming the entry and starting the worker are independent once
        // the loader layer exists. Wait for both before returning the client,
        // while preserving the worker scope and cancelling the sibling on a
        // failure.
        const { client, end } = yield* Effect.andThen(
          evicted?.close ?? Effect.void,
          restore(
            duringSpawn === undefined
              ? startWorker
              : Effect.zipWith(startWorker, duringSpawn, (started) => started, { concurrent: true })
          )
        ).pipe(
          Effect.onError((cause) => Effect.ensuring(Scope.close(scope, Exit.failCause(cause)), released))
        )
        const worker = {
          key,
          client,
          close: Effect.ensuring(Scope.close(scope, Exit.void), released),
          running,
          id: spawned++,
          files: 0,
          spawned: { start, end, reason: isolate ? "isolate" : "no idle worker", evicted: evicted?.id }
        }
        onAcquire(worker)
        return worker
      })
    )

  // A worker closed keeps its file, which what it writes while it closes
  // belongs to; one kept idle runs none
  const release = (worker: Pooled, isolate: boolean, reusable: boolean): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (isolate || !reusable || worker.running.retired || worker.client.isAlive?.() === false) return worker.close
      worker.running.current = undefined
      idle.push(worker)
      return Effect.void
    })

  return { acquire, release } as const
})

type Pool = Effect.Success<ReturnType<typeof makePool>>

type PreparedModule = {
  readonly loader: TestLoader.Loader["Service"]
  readonly module: TestLoader.Answer
}

type PreparedJob = {
  readonly fiber: Fiber.Fiber<PreparedModule, unknown>
}

// The layers of a run's jobs (workers, loaders) share one memo map, so each
// is built once, when a file first needs it, and closed with the run
const makeLayers = Effect.fnUntraced(function*() {
  const scope = yield* Effect.scope
  const memoMap = yield* Layer.makeMemoMap
  return {
    get: <I, S>(layer: Layer.Layer<I, unknown>, key: Context.Key<I, S>): Effect.Effect<S, unknown> =>
      Effect.suspend(() => {
        // A shared build already belongs to the run. Wait directly for it,
        // including when another file is still building it. Fresh layers
        // have no memo entry and must go through normal acquisition.
        const existing = memoMap.get(layer, scope)
        if (existing !== undefined) return Effect.map(existing, Context.get(key))
        // Build in the run's scope so the first file cannot interrupt it.
        return Effect.flatMap(
          Effect.forkIn(Layer.buildWithMemoMap(layer, memoMap, scope), scope),
          (fiber) => Effect.map(Fiber.join(fiber), Context.get(key))
        )
      })
  } as const
})

type Layers = Effect.Success<ReturnType<typeof makeLayers>>

// The tests and suites of a file that started without ending, to end them
// when the file fails.
const makeOpenEvents = (job: number, id: string) => {
  const suites: Array<TestEvent.SuiteStarted> = []
  const tests = new Map<string, TestEvent.TestStarted<TestAnnotation.Encoded>>()
  return {
    unfinished: () => suites.length > 0 || tests.size > 0,
    record: (event: TestEvent.PartialEvent): void => {
      switch (event._tag) {
        case "SuiteStarted":
          suites.push(event)
          break
        case "SuiteEnded": {
          for (let index = suites.length - 1; index >= 0; index--) {
            if (suites[index].id === event.id) {
              suites.splice(index, 1)
              break
            }
          }
          break
        }
        case "TestStarted":
          tests.set(event.id, event)
          break
        case "TestEnded":
          tests.delete(event.id)
          break
      }
    },
    // The tests fail as unfinished, at `timestamp`; the file reports the cause
    end: (timestamp: number): Array<TestEvent.FileEvent> => [
      ...Array.from(tests.values(), (event): TestEvent.FileEvent => ({
        _tag: "FileEvent",
        job,
        id,
        event: {
          _tag: "TestEnded",
          id: event.id,
          labels: event.labels,
          result: { _tag: "Failed", cause: Cause.fail(new TestFailure.IncompleteError()) },
          duration: Duration.zero,
          annotations: event.annotations,
          attempts: [],
          timestamp
        }
      })),
      ...suites.reverse().map((event): TestEvent.FileEvent => ({
        _tag: "FileEvent",
        job,
        id,
        event: { _tag: "SuiteEnded", id: event.id, labels: event.labels, annotations: {}, timestamp }
      }))
    ]
  }
}

const liveClock = Clock.Clock.defaultValue()

// `node` with the locations in `from`, the path of the module of a job, in
// `to`, the job's `file`, as the run reports the file
const relocate = (
  node: TestEvent.Node<TestAnnotation.Encoded>,
  from: string,
  to: string
): TestEvent.Node<TestAnnotation.Encoded> => {
  const location = node.location?.file === from ? { location: { ...node.location, file: to } } : {}
  return node._tag === "Suite"
    ? { ...node, ...location, children: node.children.map((child) => relocate(child, from, to)) }
    : { ...node, ...location }
}

// Events of the runner itself, stamped with the live clock when they happen
const stamped = (make: (timestamp: number) => ReadonlyArray<TestEvent.RunEvent>) =>
  Stream.fromIterableEffect(Effect.sync(() => make(liveClock.currentTimeMillisUnsafe())))

// An event of the runner that ends a span of the trace of the run, with the
// payload of that span as its annotations
const stampedWith = (
  end: Effect.Effect<TestAnnotation.Encoded>,
  make: (timestamp: number, annotations: TestAnnotation.Encoded) => TestEvent.RunEvent
) =>
  Stream.fromIterableEffect(Effect.suspend(() => {
    const timestamp = liveClock.currentTimeMillisUnsafe()
    return Effect.map(end, (annotations) => [make(timestamp, annotations)])
  }))

// When a finalizer dies, Effect can promote a simultaneous typed failure
// to a defect. A timeout still governs worker reuse in either representation.
const hasTimeout = (
  cause: Cause.Cause<unknown>,
  matches: (error: TestFailure.TimeoutError) => boolean
): boolean =>
  cause.reasons.some((reason) => {
    const value = Cause.isFailReason(reason) ? reason.error : Cause.isDieReason(reason) ? reason.defect : undefined
    return value instanceof TestFailure.TimeoutError && matches(value)
  })

const prefetch = (loader: TestLoader.Loader["Service"], entry: TestLoader.Answer, reused: boolean) =>
  entry._tag === "Fetch" && loader.prefetch ? loader.prefetch(entry, { reused }) : Effect.succeed(entry)

const runJob = (
  pool: Pool,
  layers: Layers,
  defaultWorkers: Workers["Service"],
  snapshots: Map<number, TestSnapshot.Store>,
  job: Job,
  // the position of the job in the run
  index: number,
  codecFor: RpcSerialization.CodecFor,
  runTrace: RunTrace.RunTrace,
  takePrepared: (index: number) => PreparedJob | undefined,
  prepareNext: (() => void) | undefined
): Stream.Stream<TestEvent.RunEvent> => {
  const { id } = job
  const isolate = job.isolate ?? true
  const open = makeOpenEvents(index, id)
  // the file's spans in the trace of the run, from when it starts
  let trace!: RunTrace.FileTrace
  let leased: Pooled | undefined
  let loading: Fiber.Fiber<unknown, unknown> | undefined
  let closeSnapshots: Effect.Effect<void> = Effect.void
  let reusable = true
  // A job owns its in-flight load and both resources from acquisition through
  // stream completion. Only a successful flush permits a worker to go idle.
  const finish = (success: boolean) =>
    Effect.uninterruptible(Effect.suspend(() => {
      const worker = leased
      const load = loading
      const close = closeSnapshots
      leased = undefined
      loading = undefined
      closeSnapshots = Effect.void
      const cleanup = load === undefined ? close : Effect.ensuring(Fiber.interrupt(load), close)
      return worker === undefined ?
        cleanup :
        Effect.onExit(cleanup, (exit) =>
          trace.phase(
            InternalTelemetry.PHASE_RELEASE,
            pool.release(worker, isolate, success && reusable && Exit.isSuccess(exit))
          ))
    }))
  const events = Stream.unwrap(Effect.gen(function*() {
    const preparedJob = takePrepared(index)
    loading = preparedJob?.fiber
    const deadline = job.timeout === undefined ?
      undefined :
      liveClock.currentTimeMillisUnsafe() + Duration.toMillis(Duration.fromInputUnsafe(job.timeout))
    const workers = job.workers === undefined
      ? defaultWorkers
      : yield* trace.phase(InternalTelemetry.PHASE_LAYERS, layers.get(job.workers, Workers))
    let loader: TestLoader.Loader["Service"]
    let module!: TestLoader.Answer
    if (preparedJob !== undefined) {
      const loaded = yield* Fiber.join(preparedJob.fiber)
      loading = undefined
      loader = loaded.loader
      module = loaded.module
    } else {
      loader = job.loader === undefined
        ? TestLoader.native
        : yield* trace.phase(InternalTelemetry.PHASE_LAYERS, layers.get(job.loader, TestLoader.Loader))
    }
    let moduleFiber: Fiber.Fiber<TestLoader.Answer, TestLoader.LoadError> | undefined
    let duringSpawn: Effect.Effect<void, unknown> | undefined
    const concurrent = Boolean(
      workers.loadDuringSpawn && loader.loadDuringSpawn && (
        workers.loadDuringSpawnKey === undefined && loader.loadDuringSpawnKey === undefined ||
        workers.loadDuringSpawnKey !== undefined && workers.loadDuringSpawnKey === loader.loadDuringSpawnKey
      )
    )
    // Only a matched, reusable pair may defer configuration into pool
    // acquisition. In particular, isolated workers normally start alongside
    // the entry load even when the worker has no overlap capability.
    const ready = preparedJob === undefined && loader.ready !== undefined
      ? trace.phase(InternalTelemetry.PHASE_LAYERS, loader.ready)
      : undefined
    const deferred = ready !== undefined && concurrent && !isolate && loader.loadDuringSpawnKey !== undefined
    if (ready !== undefined && !deferred) yield* ready
    const snapshotScope = job.snapshots === undefined ? undefined : yield* Scope.make()
    if (snapshotScope !== undefined) {
      closeSnapshots = Effect.suspend(() => {
        snapshots.delete(index)
        const release = Scope.close(snapshotScope, Exit.void)
        if (deadline === undefined) return release
        // Seal the RPC route first. The file may stop waiting, but an atomic
        // write must keep its reservation through the end of scope release.
        return Effect.uninterruptible(Effect.gen(function*() {
          const cleanup = yield* Effect.forkDetach(
            Effect.onError(release, (cause) => Effect.logWarning(`Snapshot cleanup failed for ${id}`, cause)),
            { startImmediately: true, uninterruptible: true }
          )
          yield* Fiber.join(cleanup).pipe(
            Effect.interruptible,
            Effect.timeout(Math.max(0, deadline - liveClock.currentTimeMillisUnsafe())),
            Effect.provideService(Clock.Clock, liveClock),
            Effect.catchTag("TimeoutError", () =>
              Effect.die(
                new TestFailure.TimeoutError({
                  timeout: Duration.fromInputUnsafe(job.timeout!),
                  phase: "file"
                })
              ))
          )
        }))
      })
    }
    const openSnapshots = job.snapshots === undefined || snapshotScope === undefined ?
      undefined :
      Effect.map(
        trace.phase(InternalTelemetry.PHASE_SNAPSHOTS, Scope.provide(Layer.build(job.snapshots), snapshotScope)),
        (built) => {
          snapshots.set(index, Context.get(built, TestSnapshot.Store))
        }
      )
    const loadEntry = (reused: boolean) =>
      trace.phase(
        InternalTelemetry.PHASE_LOAD,
        Effect.suspend(() => {
          if (!isolate && !concurrent) return prefetch(loader, module, reused)
          const load = loader.load(id)
          return loader.prefetch ? Effect.flatMap(load, (entry) => prefetch(loader, entry, reused)) : load
        })
      )
    const prepare = (reused: boolean) => {
      const entry = loadEntry(reused)
      if (!deferred) return entry
      // The same ordering applies when acquire returns an idle worker.
      return Effect.andThen(ready, openSnapshots === undefined ? entry : Effect.andThen(openSnapshots, entry))
    }
    if (preparedJob === undefined && isolate) {
      moduleFiber = yield* Effect.forkIn(loadEntry(false), yield* Effect.scope)
      loading = moduleFiber
    } else if (preparedJob === undefined) {
      if (!concurrent) module = yield* trace.phase(InternalTelemetry.PHASE_LOAD, loader.load(id))
      if (concurrent || (module._tag === "Fetch" && loader.prefetch)) {
        duringSpawn = Effect.map(prepare(false), (entry) => {
          module = entry
        })
      }
    }
    if (!deferred && openSnapshots !== undefined) {
      yield* openSnapshots
    }
    const worker = yield* trace.phase(
      InternalTelemetry.PHASE_ACQUIRE,
      pool.acquire({
        workers,
        loader,
        isolate,
        project: job.project,
        target: { job: index, id, file: job.file },
        duringSpawn,
        onAcquire(worker) {
          leased = worker
          trace.worker({
            id: worker.id,
            filesBefore: worker.files,
            spawned: worker.files === 0 ? worker.spawned : undefined
          })
          worker.files++
        }
      })
    )
    if (moduleFiber !== undefined || (duringSpawn !== undefined && worker.files > 1)) {
      // An idle worker needs no startup fiber. Its loader can omit any
      // transforms the worker may already have in its evaluation cache.
      const ready = moduleFiber !== undefined
        ? Fiber.join(moduleFiber)
        : prepare(true)
      module = yield* ready
      loading = undefined
    }
    worker.running.current = { job: index, id, file: job.file }
    // A mismatched codec is rejected before dispatch. The client is still healthy.
    yield* Effect.catchTag(
      checkCodec(id, worker.client, codecFor),
      "CodecMismatchError",
      (error) => Effect.andThen(finish(true), Effect.fail(error))
    )
    trace.sent()
    const run = worker.client.Run({
      module,
      options: job.run,
      job: index,
      link: { traceId: trace.span.traceId, spanId: trace.span.spanId }
    })
    const from = Location.pathOf(module.url)
    const file = job.file
    let rootId: string | undefined
    const pending = !job.run?.checkReplay && job.run?.regressions?.length
      ? new Set(job.run.regressions.map((item) => item.id))
      : undefined
    const discover = (node: TestEvent.Node<TestAnnotation.Encoded>) => {
      if (node._tag === "Test") pending?.delete(node.id)
      if (node._tag === "Suite") { for (const child of node.children) discover(child) }
    }
    return run.pipe(
      Stream.map((received): TestEvent.RunEvent => {
        const partial = trace.onEvent(received)
        if (partial._tag === "Discovered") {
          if (pending) {
            if (!partial.replaces && !partial.regressions) throw new Error("Worker does not support saved regressions")
            discover(partial.root)
          }
          rootId ??= partial.root.id
        }
        if (partial._tag === "SuiteEnded" && partial.id === rootId) {
          prepareNext?.()
          prepareNext = undefined
        }
        const event = partial._tag === "Discovered" && file !== undefined
          ? { ...partial, root: relocate(partial.root, from, file) }
          : partial
        const fileEvent: TestEvent.FileEvent = { _tag: "FileEvent", job: index, id, event }
        const cause = failureCauseOf(fileEvent)
        if (cause !== undefined && hasTimeout(cause, (error) => error.unsettled === true)) reusable = false
        open.record(event)
        return fileEvent
      }),
      Stream.onEnd(Effect.suspend(() => {
        if (open.unfinished()) return Effect.die(new Error("Worker ended with unfinished tests or suites"))
        if (pending?.size) return Effect.die(new Error("Stale regression: missing test " + [...pending].join(", ")))
        return Effect.void
      }))
    )
  })).pipe(
    // Run successful cleanup before EOF so a failed release fails the file.
    Stream.onEnd(finish(true)),
    Stream.onExit(() => finish(false))
  )
  const timeout = job.timeout
  // Start one live-clock deadline before host loading and worker acquisition.
  // Events from a busy worker do not reset it.
  const timed = timeout === undefined ? events : Stream.interruptWhen(
    events,
    Effect.andThen(
      Effect.sleep(timeout),
      Effect.fail(new TestFailure.TimeoutError({ timeout: Duration.fromInputUnsafe(timeout), phase: "file" }))
    ).pipe(Effect.provideService(Clock.Clock, liveClock))
  )
  return stamped((timestamp) => {
    trace = runTrace.file(index, job)
    return [
      job.project === undefined
        ? { _tag: "FileStarted", job: index, id, file: job.file, timestamp }
        : { _tag: "FileStarted", job: index, id, file: job.file, project: job.project, timestamp }
    ]
  }).pipe(
    Stream.concat(
      Stream.catchCause(timed, (cause: Cause.Cause<unknown>) =>
        // an interruption has no errors, and stops the run rather than failing the file
        Cause.hasInterruptsOnly(cause) ?
          Stream.failCause(cause as Cause.Cause<never>) :
          stamped((timestamp) => {
            trace.fail(cause, hasTimeout(cause, (error) => error.phase === "file"))
            return [
              ...open.end(timestamp),
              { _tag: "FileFailed", job: index, id, cause, timestamp }
            ]
          }))
    ),
    Stream.concat(Stream.suspend(() =>
      stampedWith(
        trace.end(codecFor),
        (timestamp, annotations) => ({ _tag: "FileEnded", job: index, id, timestamp, annotations })
      )
    ))
  )
}

/**
 * Runs jobs as a stream of their `TestEvent.RunEvent`s, on workers spawned by the
 * {@link Workers} provided, or by a job's own.
 *
 * **Details**
 *
 * Jobs start in the order given, as workers are free. The events of files
 * that run at once are interleaved; the events of one file keep their order.
 * Stopping the stream stops every file still running and closes every
 * worker.
 *
 * It keeps a trace of its own work, whatever the `telemetry` setting of the
 * tests: the root span of the run on `TestEvent.RunEnded`, and the span of
 * each file, with its phases and the worker it ran on, on its
 * `TestEvent.FileEnded` (`TestTelemetry.runTrace`). A worker sends the times
 * of its own phases on the end of the file's root suite, which the stream
 * takes off the event. When a worker dies or a file times out, the spans of
 * the file end then, failed or marked timed out.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const stream = (jobs: Iterable<Job>, options?: RunOptions): Stream.Stream<TestEvent.RunEvent, never, Workers> =>
  Stream.unwrap(Effect.gen(function*() {
    const workers = yield* Workers
    const maxWorkers = options?.maxWorkers ?? workers.capacity
    checkLimits(maxWorkers, options?.bail)
    const snapshots = new Map<number, TestSnapshot.Store>()
    const pool = yield* makePool(maxWorkers, (job) => snapshots.get(job), options?.onOutput)
    const layers = yield* makeLayers()
    const bail = options?.bail
    const codecFor = options?.codecFor ?? defaultCodecFor
    const failuresOf = makeFailureCounter()
    let failures = 0
    const all = Array.from(jobs)
    const listed = all.map(({ file, id, project }) => ({ id, file, project }))
    const prepared = new Map<number, PreparedJob>()
    // The first wave is already scheduled. A job can start before an
    // earlier one finishes, so claim its slot before doing any async work.
    let nextPreparation = maxWorkers === "unbounded" ? all.length : maxWorkers
    const takePrepared = (index: number) => {
      if (nextPreparation <= index) nextPreparation = index + 1
      const entry = prepared.get(index)
      if (entry !== undefined) prepared.delete(index)
      return entry
    }
    const scope = yield* Effect.scope
    const services = yield* Effect.context<never>()
    const runFork = Effect.runForkWith(services)
    const prepare = (): void => {
      if (nextPreparation >= all.length || (bail !== undefined && failures >= bail)) return
      const index = nextPreparation++
      const job = all[index]
      // Native loading has no host work to overlap. Avoid changing its import
      // timing and only prepare jobs with an explicit loader.
      if (job.loader === undefined) return
      const fiber = Fiber.runIn(
        runFork(Effect.gen(function*() {
          const loader = yield* layers.get(job.loader!, TestLoader.Loader)
          if (loader.ready !== undefined) yield* loader.ready
          const entry = yield* loader.load(job.id)
          const module = yield* prefetch(loader, entry, false)
          return { loader, module }
        })),
        scope
      )
      prepared.set(index, { fiber })
    }
    yield* Effect.addFinalizer(() =>
      Effect.forEach(Array.from(prepared.values()), ({ fiber }) => Fiber.interrupt(fiber), {
        concurrency: "unbounded",
        discard: true
      })
    )
    // the trace of the run, from when it starts
    let runTrace!: RunTrace.RunTrace
    return stamped((timestamp) => {
      runTrace = RunTrace.makeRunTrace({ jobs: all.length, maxWorkers })
      return [{ _tag: "RunStarted", jobs: listed, timestamp }]
    }).pipe(
      Stream.concat(Stream.flatMap(
        Stream.fromIterable(all.map((job, index) => [job, index] as const)),
        ([job, index]) =>
          Stream.suspend(() => {
            if (bail !== undefined && failures >= bail) return Stream.empty
            const events = runJob(
              pool,
              layers,
              workers,
              snapshots,
              job,
              index,
              codecFor,
              runTrace,
              takePrepared,
              nextPreparation < all.length ? prepare : undefined
            )
            // Preserve the worker's batches through the concurrent merge.
            // A per-event tap would turn every batch into singleton chunks.
            if (bail === undefined) return events
            return Stream.tap(events, (event) =>
              Effect.sync(() => {
                failures += failuresOf(event)
              }))
          }),
        { concurrency: maxWorkers }
      )),
      Stream.concat(
        Stream.suspend(() =>
          stampedWith(
            runTrace.end(codecFor),
            (timestamp, annotations) => ({ _tag: "RunEnded", timestamp, annotations })
          )
        )
      )
    )
  }))

/**
 * Runs jobs on workers spawned by the {@link Workers} provided and returns
 * their `TestReport.Run`: every file with the tree of its suites and tests
 * and how each ended, as their events built it (`TestReport.update`).
 * `onEvent` sees each `TestEvent.RunEvent` as it happens.
 *
 * **Details**
 *
 * The run holds its annotations as its workers serialized them, with the
 * codec of the run (`RunOptions`), so it can be encoded and stored as it is
 * (`TestReport.Run`). `TestReport.summarize` counts what passed and failed.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const run = (
  jobs: Iterable<Job>,
  options?: RunOptions & { readonly onEvent?: ((event: TestEvent.RunEvent) => Effect.Effect<void>) | undefined }
): Effect.Effect<TestReport.Run<TestAnnotation.Encoded>, never, Workers> => {
  const events = stream(jobs, options)
  const onEvent = options?.onEvent
  return Effect.suspend(() => {
    const report = makeAccumulator()
    return Stream.runForEachArray(
      events,
      Effect.fnUntraced(function*(batch) {
        for (const event of batch) {
          if (onEvent !== undefined) yield* onEvent(event)
          report.push(event)
        }
      })
    ).pipe(Effect.map(() => report.snapshot()))
  })
}

/**
 * Builds the jobs to rerun an earlier result. For each rerun
 * (`TestReport.reruns`), selects every job of the same project and the same `file`
 * (or the same `id`, when the rerun has no file), selecting the ids of the
 * rerun (`TestExecutor.Selection`) over its own selection, with the per-test
 * `seeds` of the rerun merged into its run options. Jobs no rerun names are
 * left out.
 *
 * **Details**
 *
 * Jobs match by `file` first, the path relative to the root of the
 * configuration, so a run stored on one machine reruns on another. Because
 * seeds are keyed by test id, each file stays one job.
 *
 * @stability unstable
 * @category jobs
 * @since 4.3.0
 */
export const rerunJobs = (jobs: Iterable<Job>, reruns: Iterable<TestReport.Rerun>): Array<Job> => {
  const all = Array.from(jobs)
  const result: Array<Job> = []
  for (const rerun of reruns) {
    for (const job of all) {
      if (rerun.project !== undefined && job.project !== rerun.project) continue
      if (rerun.file !== undefined ? job.file !== rerun.file : job.id !== rerun.id) continue
      if (rerun.ids === undefined && rerun.seeds === undefined) {
        result.push(job)
        continue
      }
      result.push({
        ...job,
        run: {
          ...job.run,
          ...(rerun.ids === undefined ? {} : { select: { ...job.run?.select, ids: rerun.ids } }),
          ...(rerun.seeds === undefined ? {} : { seeds: { ...job.run?.seeds, ...rerun.seeds } })
        }
      })
    }
  }
  return result
}

// -----------------------------------------------------------------------------
// Sharding
// -----------------------------------------------------------------------------

/**
 * One slice of a run split across machines, such as `2/4`: `index`, from 1,
 * of `count`. Both are integers, `count` is at least 1, and `index` is
 * between 1 and `count`.
 *
 * @stability unstable
 * @category sharding
 * @since 4.3.0
 */
export const Shard = Schema.Struct({
  index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
}).check(
  Schema.makeFilter((shard) =>
    shard.index <= shard.count ? undefined : `the shard ${shard.index} of ${shard.count} does not exist`
  )
)

/**
 * One slice of a run split across machines.
 *
 * @stability unstable
 * @category sharding
 * @since 4.3.0
 */
export interface Shard extends Schema.Schema.Type<typeof Shard> {}

// 32-bit FNV-1a over the UTF-8 bytes of `key`
const fnv1a = (key: string): number => {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(key)) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/**
 * Returns one shard of a run for a CI matrix. Each relative file belongs
 * to exactly one shard, even when several modules come from that file.
 *
 * **Details**
 *
 * Jobs are grouped by their relative `file`, falling back to `id` when absent.
 * Distinct keys are sorted by the 32-bit FNV-1a hash of their UTF-8 bytes,
 * then by the key itself. Groups are dealt to shards in that order, starting
 * at shard 1 and wrapping after shard `count`. Membership is independent of
 * input order. Shards differ in size by at most one group. Their jobs keep
 * the order they are given in. `count: 1` is every job, and a shard can be
 * empty when there are fewer groups than shards. It expects a valid
 * {@link Shard}; an `index` outside `1..count` has no jobs.
 *
 * @stability unstable
 * @category sharding
 * @since 4.3.0
 */
export const shard = (jobs: Iterable<Job>, shard: Shard): Array<Job> => {
  const all = Array.from(jobs)
  const keyOf = (job: Job) => job.file ?? job.id
  const keyed = Array.from(new Set(all.map(keyOf)), (key) => ({ key, hash: fnv1a(key) }))
  keyed.sort((a, b) => a.hash - b.hash || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const keep = new Set<string>()
  keyed.forEach((entry, dealt) => {
    if (dealt % shard.count === shard.index - 1) keep.add(entry.key)
  })
  return all.filter((job) => keep.has(keyOf(job)))
}
