/**
 * Runs test files as jobs on workers, and merges what they report into one
 * stream.
 *
 * **Details**
 *
 * - A {@link Job} is a file to run and the {@link WorkerSpec} it needs: in the
 *   same process, on a worker thread or in a child process, and whether it
 *   needs a worker of its own (`isolate`). Its `TestLoader.Loader` answers how
 *   the worker gets the file. Jobs usually come from the projects of a
 *   `TestConfig`.
 * - {@link Workers} spawns a worker for a spec. The platform provides it, and
 *   {@link layerWorkersInProcess} runs files in the same process.
 * - {@link stream} schedules jobs on workers, at most `maxWorkers` at a time:
 *   an isolated job gets a fresh worker that is closed after it, and other
 *   jobs reuse an idle worker with the same spec and loader. Each loader
 *   serves the whole run, made when a file first needs it. Each file's events come in a
 *   {@link FileEvent}, between a {@link FileStarted} and a {@link FileEnded}.
 *   A file that can't be loaded, times out, or whose worker fails reports a
 *   {@link FileFailed}.
 * - {@link run} returns the {@link Summary} of a run.
 *
 * **Example** (Running files in the same process)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { Test, TestRpc, TestRunner } from "effect/testing"
 *
 * const files = {
 *   "math.ts": { adds: Test.test("adds", () => {}) }
 * }
 *
 * const importer = Layer.succeed(
 *   TestRpc.Importer,
 *   TestRpc.Importer.of({ import: (module) => Effect.succeed(files[module.url as keyof typeof files]) })
 * )
 *
 * const program = TestRunner.run([
 *   { file: "math.ts", worker: { kind: "inProcess", isolate: false } }
 * ]).pipe(
 *   Effect.provide(TestRunner.layerWorkersInProcess(importer))
 * )
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Deferred from "../Deferred.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Layer from "../Layer.ts"
import * as Schema from "../Schema.ts"
import * as Scope from "../Scope.ts"
import * as Stream from "../Stream.ts"
import { WorkerError, WorkerSpawnError } from "../workers/WorkerError.ts"
import * as Test from "./Test.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestLoader from "./TestLoader.ts"
import * as TestRpc from "./TestRpc.ts"

// -----------------------------------------------------------------------------
// Jobs and workers
// -----------------------------------------------------------------------------

/**
 * What a job needs from the worker it runs on.
 *
 * **Details**
 *
 * - `kind`: `"inProcess"` runs the file in the host's own process, `"thread"`
 *   on a worker thread, and `"process"` in a child process.
 * - `isolate`: the job gets a fresh worker, closed after it, so nothing one
 *   file does to its process reaches another. Without it, jobs with an equal
 *   spec share workers. In the same process nothing is isolated: files share
 *   the host's modules.
 *
 * Workers with equal specs are interchangeable.
 *
 * @stability unstable
 * @category jobs
 * @since 4.1.8
 */
export const WorkerSpec = Schema.Struct({
  kind: Schema.Literals(["inProcess", "thread", "process"]),
  isolate: Schema.Boolean
})

/**
 * What a job needs from the worker it runs on.
 *
 * @stability unstable
 * @category jobs
 * @since 4.1.8
 */
export type WorkerSpec = typeof WorkerSpec.Type

/**
 * A test file to run, with what it needs: the {@link WorkerSpec} of its
 * worker, the loader of its modules, the options it runs with, and how long it
 * may take.
 *
 * **Details**
 *
 * - `project`: the project the file belongs to, reported with it.
 * - `loader`: answers how the worker gets the file (`TestLoader.Loader`).
 *   `TestLoader.native` by default.
 * - `run`: the options the file runs with (`TestExecutor.RunOptions`).
 * - `timeout`: the longest the file may take. When it passes, the file fails
 *   and its worker is closed.
 *
 * @stability unstable
 * @category jobs
 * @since 4.1.8
 */
export interface Job {
  readonly file: string
  readonly project?: string | undefined
  readonly worker: WorkerSpec
  readonly loader?: TestLoader.Loader | undefined
  readonly run?: TestExecutor.RunOptions | undefined
  readonly timeout?: Duration.Input | undefined
}

/**
 * Spawns workers. A worker is a `TestRpc.Client` connected to one worker that
 * serves `TestRpc.layerWorker`, closed with the scope it was spawned in.
 *
 * **Details**
 *
 * `loader` is the loader of the jobs the worker runs: it answers the modules
 * the worker asks its host for (`TestRpc.HostRpcs`). `capacity` is how many
 * workers the platform suggests running at once, the default of
 * `maxWorkers`.
 *
 * @stability unstable
 * @category workers
 * @since 4.1.8
 */
export class Workers extends Context.Service<Workers, {
  readonly capacity: number | "unbounded"
  readonly spawn: (
    spec: WorkerSpec,
    loader: TestLoader.Instance
  ) => Effect.Effect<TestRpc.Client["Service"], WorkerError, Scope.Scope>
}>()("effect/testing/TestRunner/Workers") {}

/**
 * A `TestRpc.Client` that runs files in the same process, getting them with
 * the `TestRpc.Importer` that `importer` makes, given the loader of the
 * worker as its `TestRpc.Host`. Each worker has an importer of its own.
 *
 * @stability unstable
 * @category workers
 * @since 4.1.8
 */
export const spawnInProcess = <E, R>(
  importer: Layer.Layer<TestRpc.Importer, E, R | TestRpc.Host>,
  loader: TestLoader.Instance
): Effect.Effect<TestRpc.Client["Service"], E, Exclude<R, TestRpc.Host> | Scope.Scope> =>
  Effect.map(
    Layer.build(
      TestRpc.layerClientInProcess.pipe(
        Layer.provide(Layer.fresh(importer)),
        Layer.provide(Layer.succeed(TestRpc.Host, loader))
      )
    ),
    Context.get(TestRpc.Client)
  )

/**
 * Spawns `"inProcess"` workers only, which run files in the same process with
 * the `TestRpc.Importer` that `importer` makes ({@link spawnInProcess}), such
 * as `TestRpc.layerImport`. Other kinds fail to spawn.
 *
 * @stability unstable
 * @category workers
 * @since 4.1.8
 */
export const layerWorkersInProcess = <R>(
  importer: Layer.Layer<TestRpc.Importer, never, R | TestRpc.Host>
): Layer.Layer<Workers, never, Exclude<R, TestRpc.Host>> =>
  Layer.effect(
    Workers,
    Effect.gen(function*() {
      const context = yield* Effect.context<Exclude<R, TestRpc.Host>>()
      return Workers.of({
        capacity: "unbounded",
        spawn: (spec, loader) =>
          spec.kind === "inProcess"
            ? Effect.provideContext(spawnInProcess(importer, loader), context)
            : Effect.fail(
              new WorkerError({
                reason: new WorkerSpawnError({
                  message: `Only "inProcess" workers run in the same process, not "${spec.kind}"`
                })
              })
            )
      })
    })
  )

// -----------------------------------------------------------------------------
// Events
// -----------------------------------------------------------------------------

/**
 * A file started running.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileStarted = Schema.TaggedStruct("FileStarted", {
  file: Schema.String,
  project: Schema.optional(Schema.String)
})

/**
 * A file started running.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type FileStarted = typeof FileStarted.Type

/**
 * What a file reported while it ran. Ids in `event` are positions in the
 * file, so `file` and the id together name a suite or a test.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileEvent = Schema.TaggedStruct("FileEvent", { file: Schema.String, event: TestExecutor.Event })

/**
 * What a file reported while it ran.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type FileEvent = typeof FileEvent.Type

/**
 * A file could not run to its end: it could not be loaded, it timed out, or
 * its worker failed.
 *
 * **Details**
 *
 * Whatever the file reported before stays reported. Tests and suites it
 * started without ending them end first, the tests as failed because they did
 * not finish, so every start has an end.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileFailed = Schema.TaggedStruct("FileFailed", {
  file: Schema.String,
  cause: Test.FailureCause
})

/**
 * A file could not run to its end.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type FileFailed = typeof FileFailed.Type

/**
 * A file stopped running, after it ended or failed. Every {@link FileStarted}
 * has one.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileEnded = Schema.TaggedStruct("FileEnded", { file: Schema.String })

/**
 * A file stopped running.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type FileEnded = typeof FileEnded.Type

/**
 * What happens while files run.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const Event = Schema.Union([FileStarted, FileEvent, FileFailed, FileEnded])

/**
 * What happens while files run.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type Event = typeof Event.Type

// -----------------------------------------------------------------------------
// Summary
// -----------------------------------------------------------------------------

/**
 * The counts of a run of files, and what failed.
 *
 * **Details**
 *
 * `failed` counts failed tests and suites, as `TestExecutor.Summary` does, and
 * files that failed ({@link FileFailed}). `failures` holds each of them.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export const Summary = Schema.Struct({
  passed: Schema.Number,
  failed: Schema.Number,
  ignored: Schema.Number,
  failures: Schema.Array(Schema.Union([FileEvent, FileFailed]))
})

/**
 * The counts of a run of files, and what failed.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export type Summary = typeof Summary.Type

/**
 * The summary of a run before anything ran.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export const emptySummary: Summary = { passed: 0, failed: 0, ignored: 0, failures: [] }

/**
 * Adds an event to a summary.
 *
 * @stability unstable
 * @category summary
 * @since 4.1.8
 */
export const summarize = (summary: Summary, event: Event): Summary => {
  switch (event._tag) {
    case "FileEvent": {
      const counted = TestExecutor.summarize(TestExecutor.emptySummary, event.event)
      return {
        passed: summary.passed + counted.passed,
        failed: summary.failed + counted.failed,
        ignored: summary.ignored + counted.ignored,
        failures: counted.failures.length === 0 ? summary.failures : [...summary.failures, event]
      }
    }
    case "FileFailed":
      return { ...summary, failed: summary.failed + 1, failures: [...summary.failures, event] }
    default:
      return summary
  }
}

// -----------------------------------------------------------------------------
// Scheduling
// -----------------------------------------------------------------------------

/**
 * Options for {@link run} and {@link stream}.
 *
 * **Details**
 *
 * - `maxWorkers`: how many workers live at once, which is also how many jobs
 *   run at once. The `capacity` of the {@link Workers} by default.
 * - `bail`: after this many failed tests, suites and files, no new file
 *   starts. Files already running finish and are reported.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export interface RunOptions {
  readonly maxWorkers?: number | "unbounded" | undefined
  readonly bail?: number | undefined
}

interface Pooled {
  readonly key: string
  readonly client: TestRpc.Client["Service"]
  readonly close: Effect.Effect<void>
}

// The live workers of a run: isolated jobs get a fresh worker, others reuse an
// idle one with the same spec and loader, as a worker keeps the modules it
// loaded. A job that needs a new worker when `maxWorkers`
// are alive closes the idle worker that waited longest. Jobs run at most
// `maxWorkers` at a time, so then there is one.
const makePool = Effect.fnUntraced(function*(workers: Workers["Service"], maxWorkers: number | "unbounded") {
  const idle: Array<Pooled> = []
  let live = 0
  const loaderIds = new Map<TestLoader.Loader, number>()
  const keyOf = (spec: WorkerSpec, loader: TestLoader.Loader): string => {
    let id = loaderIds.get(loader)
    if (id === undefined) {
      id = loaderIds.size
      loaderIds.set(loader, id)
    }
    return `${spec.kind}:${spec.isolate}:${id}`
  }
  yield* Effect.addFinalizer(() => Effect.forEach(idle.splice(0), (worker) => worker.close, { discard: true }))

  const spawn = (spec: WorkerSpec, loader: TestLoader.Instance, key: string): Effect.Effect<Pooled, WorkerError> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function*() {
        const scope = yield* Scope.make()
        const released = Effect.sync(() => {
          live--
        })
        const client = yield* restore(Scope.provide(workers.spawn(spec, loader), scope)).pipe(
          Effect.onError((cause) => Effect.andThen(Scope.close(scope, Exit.failCause(cause)), released))
        )
        return { key, client, close: Effect.andThen(Scope.close(scope, Exit.void), released) }
      })
    )

  const acquire = (
    spec: WorkerSpec,
    loader: TestLoader.Loader,
    instance: TestLoader.Instance
  ): Effect.Effect<Pooled, WorkerError> =>
    Effect.suspend(() => {
      const key = keyOf(spec, loader)
      if (!spec.isolate) {
        const index = idle.findIndex((worker) => worker.key === key)
        if (index >= 0) return Effect.succeed(idle.splice(index, 1)[0])
      }
      const evict = maxWorkers !== "unbounded" && live >= maxWorkers ? idle.shift()?.close ?? Effect.void : Effect.void
      live++
      return Effect.andThen(evict, spawn(spec, instance, key))
    })

  const release = (worker: Pooled, spec: WorkerSpec, reusable: boolean): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (spec.isolate || !reusable) return worker.close
      idle.push(worker)
      return Effect.void
    })

  return { acquire, release } as const
})

type Pool = Effect.Success<ReturnType<typeof makePool>>

// The loader instances of a run, each made when a file first needs it and
// closed with the run
const makeLoaders = Effect.fnUntraced(function*() {
  const scope = yield* Effect.scope
  const instances = new Map<TestLoader.Loader, Deferred.Deferred<TestLoader.Instance, TestLoader.LoadError>>()
  return {
    get: (loader: TestLoader.Loader): Effect.Effect<TestLoader.Instance, TestLoader.LoadError> =>
      Effect.suspend(() => {
        const made = instances.get(loader)
        if (made !== undefined) return Deferred.await(made)
        const deferred = Deferred.makeUnsafe<TestLoader.Instance, TestLoader.LoadError>()
        instances.set(loader, deferred)
        // made in the run's scope, so the file that first needs it can't interrupt it
        return Effect.andThen(
          Effect.forkIn(Deferred.into(Scope.provide(loader.make, scope), deferred), scope),
          Deferred.await(deferred)
        )
      })
  } as const
})

type Loaders = Effect.Success<ReturnType<typeof makeLoaders>>

// The tests and suites of a file that started without ending, to end them
// when the file fails.
const makeOpenEvents = () => {
  const suites: Array<TestExecutor.SuiteStarted> = []
  const tests = new Map<string, TestExecutor.TestStarted>()
  return {
    record: (event: TestExecutor.Event): void => {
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
    // The tests fail as unfinished; the file reports the cause
    end: (): Array<TestExecutor.Event> => [
      ...Array.from(tests.values(), (test): TestExecutor.Event => ({
        _tag: "TestEnded",
        id: test.id,
        labels: test.labels,
        result: Test.failed(Cause.die(new Error("did not finish: its file failed")), test.annotations),
        duration: Duration.zero
      })),
      ...suites.reverse().map((suite): TestExecutor.Event => ({
        _tag: "SuiteEnded",
        id: suite.id,
        labels: suite.labels
      }))
    ]
  }
}

const runJob = (pool: Pool, loaders: Loaders, job: Job): Stream.Stream<Event> => {
  const { file } = job
  const loader = job.loader ?? TestLoader.native
  const open = makeOpenEvents()
  const events = Stream.unwrap(Effect.gen(function*() {
    const instance = yield* loaders.get(loader)
    const module = yield* instance.load(file)
    const worker = yield* pool.acquire(job.worker, loader, instance)
    const run = worker.client.Run({ module, options: job.run })
    const timeout = job.timeout
    const timed = timeout === undefined ? run : Stream.timeoutOrElse(run, {
      duration: timeout,
      orElse: () =>
        Stream.fail(
          new Cause.TimeoutError(`${file} took longer than ${Duration.format(Duration.fromInputUnsafe(timeout))}`)
        )
    })
    return timed.pipe(
      Stream.map((event): Event => {
        open.record(event)
        return { _tag: "FileEvent", file, event }
      }),
      // a worker whose file failed or timed out may be broken or still busy
      Stream.onExit((exit) => pool.release(worker, job.worker, Exit.isSuccess(exit)))
    )
  }))
  return Stream.make<Array<Event>>(
    job.project === undefined ? { _tag: "FileStarted", file } : { _tag: "FileStarted", file, project: job.project }
  ).pipe(
    Stream.concat(
      Stream.catchCause(events, (cause: Cause.Cause<unknown>) =>
        // an interruption has no errors, and stops the run rather than failing the file
        Cause.hasInterruptsOnly(cause) ? Stream.failCause(cause as Cause.Cause<never>) : Stream.fromIterable<Event>([
          ...open.end().map((event): Event => ({ _tag: "FileEvent", file, event })),
          { _tag: "FileFailed", file, cause }
        ]))
    ),
    Stream.concat(Stream.make<Array<Event>>({ _tag: "FileEnded", file }))
  )
}

const failuresOf = (event: Event): number => summarize(emptySummary, event).failed

/**
 * Runs jobs on workers spawned by the {@link Workers} provided, as a stream of
 * their {@link Event}s.
 *
 * **Details**
 *
 * Jobs start in the order given, as workers are free. The events of files
 * that run at once are interleaved; the events of one file keep their order.
 * Stopping the stream stops every file still running and closes every
 * worker.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const stream = (jobs: Iterable<Job>, options?: RunOptions): Stream.Stream<Event, never, Workers> =>
  Stream.unwrap(Effect.gen(function*() {
    const workers = yield* Workers
    const maxWorkers = options?.maxWorkers ?? workers.capacity
    const pool = yield* makePool(workers, maxWorkers)
    const loaders = yield* makeLoaders()
    const bail = options?.bail
    let failures = 0
    return Stream.flatMap(
      Stream.fromIterable(jobs),
      (job) =>
        Stream.unwrap(Effect.sync(() =>
          bail !== undefined && failures >= bail
            ? Stream.empty
            : Stream.tap(runJob(pool, loaders, job), (event) =>
              Effect.sync(() => {
                failures += failuresOf(event)
              }))
        )),
      { concurrency: maxWorkers }
    )
  }))

/**
 * Runs jobs on workers spawned by the {@link Workers} provided and returns
 * their {@link Summary}. `onEvent` sees each {@link Event} as it happens.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const run = (
  jobs: Iterable<Job>,
  options?: RunOptions & { readonly onEvent?: ((event: Event) => Effect.Effect<void>) | undefined }
): Effect.Effect<Summary, never, Workers> => {
  const events = stream(jobs, options)
  const onEvent = options?.onEvent
  return Stream.runFold(onEvent === undefined ? events : Stream.tap(events, onEvent), () => emptySummary, summarize)
}
