/**
 * Runs test files as jobs on workers, and merges what they report into one
 * stream.
 *
 * **Details**
 *
 * - A {@link Job} is a file to run and what it needs: the {@link Workers} it
 *   runs on (a worker thread, a child process, …), whether it needs a worker
 *   of its own (`isolate`), and the loader that answers how the worker gets
 *   the file (`TestLoader.Loader`). Jobs usually come from the projects of a
 *   `TestConfig`.
 * - {@link Workers} spawns workers. The platform provides it, such as
 *   `NodeTestRunner.layerThreads`; a job may name a layer of its own.
 * - {@link stream} schedules jobs on workers, at most `maxWorkers` at a time:
 *   an isolated job gets a fresh worker that is closed after it, and other
 *   jobs reuse an idle worker with the same {@link Workers} and loader. The
 *   layers of a run share one memo map: a layer is built when a file first
 *   needs it, once however many jobs use it, and stays open until the run
 *   ends. Each file's events come in a `TestEvent.FileEvent`, between a
 *   `TestEvent.FileStarted` and a `TestEvent.FileEnded`. A file that can't be loaded,
 *   times out, or whose worker fails reports a `TestEvent.FileFailed`.
 * - {@link run} returns the `TestState.Summary` of a run.
 *
 * **Example** (Running files on the workers provided)
 *
 * ```ts
 * import { Effect, type Layer } from "effect"
 * import { TestRunner } from "effect/testing"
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
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as Layer from "../Layer.ts"
import * as Scope from "../Scope.ts"
import * as Stream from "../Stream.ts"
import type { WorkerError } from "../workers/WorkerError.ts"
import type * as TestAnnotation from "./TestAnnotation.ts"
import type * as TestDiscovery from "./TestDiscovery.ts"
import type * as TestEvent from "./TestEvent.ts"
import type * as TestExecutor from "./TestExecutor.ts"
import * as TestLoader from "./TestLoader.ts"
import type * as TestRpc from "./TestRpc.ts"
import * as TestState from "./TestState.ts"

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
    loader: TestLoader.Loader["Service"]
  ) => Effect.Effect<TestRpc.Client["Service"], WorkerError, Scope.Scope>
}>()("effect/testing/TestRunner/Workers") {}

/**
 * A test file to run, with what it needs.
 *
 * **Details**
 *
 * - `id`: what the loader loads, such as the path of a test file, and
 *   `file`, the file it comes from, when there is one: its entry
 *   (`TestDiscovery.Entry`).
 * - `project`: the project the file belongs to, reported with it.
 * - `workers`: the layer of the {@link Workers} it runs on. The
 *   {@link Workers} provided to the run without one.
 * - `isolate`: the file gets a fresh worker, closed after it, so nothing one
 *   file does to its worker reaches another. On by default; without it, files
 *   with the same workers and loader share workers.
 * - `loader`: the layer of the loader that answers how the worker gets the
 *   file (`TestLoader.Loader`). `TestLoader.native` without one.
 * - `run`: the options the file runs with (`TestExecutor.RunOptions`).
 * - `timeout`: the longest the file may take. When it passes, the file fails
 *   and its worker is closed.
 *
 * @stability unstable
 * @category jobs
 * @since 4.1.8
 */
export interface Job extends TestDiscovery.Entry {
  readonly project?: string | undefined
  readonly workers?: Layer.Layer<Workers, unknown> | undefined
  readonly isolate?: boolean | undefined
  readonly loader?: Layer.Layer<TestLoader.Loader, unknown> | undefined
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
 * - `maxWorkers`: how many workers live at once, which is also how many jobs
 *   run at once. The `capacity` of the {@link Workers} provided by default.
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
// idle one with the same workers and loader, as a worker keeps the modules it
// loaded. A job that needs a new worker when `maxWorkers`
// are alive closes the idle worker that waited longest. Jobs run at most
// `maxWorkers` at a time, so then there is one.
const makePool = Effect.fnUntraced(function*(maxWorkers: number | "unbounded") {
  const idle: Array<Pooled> = []
  let live = 0
  const ids = new Map<object, number>()
  const idOf = (service: object): number => {
    let id = ids.get(service)
    if (id === undefined) {
      id = ids.size
      ids.set(service, id)
    }
    return id
  }
  yield* Effect.addFinalizer(() => Effect.forEach(idle.splice(0), (worker) => worker.close, { discard: true }))

  const spawn = (
    workers: Workers["Service"],
    loader: TestLoader.Loader["Service"],
    key: string
  ): Effect.Effect<Pooled, WorkerError> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function*() {
        const scope = yield* Scope.make()
        const released = Effect.sync(() => {
          live--
        })
        const client = yield* restore(Scope.provide(workers.spawn(loader), scope)).pipe(
          Effect.onError((cause) => Effect.andThen(Scope.close(scope, Exit.failCause(cause)), released))
        )
        return { key, client, close: Effect.andThen(Scope.close(scope, Exit.void), released) }
      })
    )

  const acquire = (
    workers: Workers["Service"],
    loader: TestLoader.Loader["Service"],
    isolate: boolean
  ): Effect.Effect<Pooled, WorkerError> =>
    Effect.suspend(() => {
      const key = `${idOf(workers)}:${idOf(loader)}`
      if (!isolate) {
        const index = idle.findIndex((worker) => worker.key === key)
        if (index >= 0) return Effect.succeed(idle.splice(index, 1)[0])
      }
      const evict = maxWorkers !== "unbounded" && live >= maxWorkers ? idle.shift()?.close ?? Effect.void : Effect.void
      live++
      return Effect.andThen(evict, spawn(workers, loader, key))
    })

  const release = (worker: Pooled, isolate: boolean, reusable: boolean): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (isolate || !reusable) return worker.close
      idle.push(worker)
      return Effect.void
    })

  return { acquire, release } as const
})

type Pool = Effect.Success<ReturnType<typeof makePool>>

// The layers of a run's jobs (workers, loaders) share one memo map, so each
// is built once, when a file first needs it, and closed with the run
const makeLayers = Effect.fnUntraced(function*() {
  const scope = yield* Effect.scope
  const memoMap = yield* Layer.makeMemoMap
  return {
    get: <I, S>(layer: Layer.Layer<I, unknown>, key: Context.Key<I, S>): Effect.Effect<S, unknown> =>
      // built in the run's scope, so the file that first needs it can't interrupt it
      Effect.flatMap(
        Effect.forkIn(Layer.buildWithMemoMap(layer, memoMap, scope), scope),
        (fiber) => Effect.map(Fiber.join(fiber), Context.get(key))
      )
  } as const
})

type Layers = Effect.Success<ReturnType<typeof makeLayers>>

// The tests and suites of a file that started without ending, to end them
// when the file fails.
const makeOpenEvents = () => {
  const suites: Array<TestEvent.FileEvent & { readonly event: TestEvent.SuiteStarted }> = []
  const tests = new Map<
    string,
    TestEvent.FileEvent & { readonly event: TestEvent.TestStarted<TestAnnotation.Encoded> }
  >()
  return {
    record: (fileEvent: TestEvent.FileEvent): void => {
      const event = fileEvent.event
      switch (event._tag) {
        case "SuiteStarted":
          suites.push({ ...fileEvent, event })
          break
        case "SuiteEnded": {
          for (let index = suites.length - 1; index >= 0; index--) {
            if (suites[index].event.id === event.id) {
              suites.splice(index, 1)
              break
            }
          }
          break
        }
        case "TestStarted":
          tests.set(event.id, { ...fileEvent, event })
          break
        case "TestEnded":
          tests.delete(event.id)
          break
      }
    },
    // The tests fail as unfinished, at `timestamp`; the file reports the cause
    end: (timestamp: number): Array<TestEvent.FileEvent> => [
      ...Array.from(tests.values(), ({ event, ...started }): TestEvent.FileEvent => ({
        ...started,
        event: {
          _tag: "TestEnded",
          id: event.id,
          labels: event.labels,
          result: { _tag: "Failed", cause: Cause.die(new Error("did not finish: its file failed")) },
          duration: Duration.zero,
          annotations: event.annotations,
          timestamp
        }
      })),
      ...suites.reverse().map(({ event, ...started }): TestEvent.FileEvent => ({
        ...started,
        event: { _tag: "SuiteEnded", id: event.id, labels: event.labels, timestamp }
      }))
    ]
  }
}

const liveClock = Clock.Clock.defaultValue()

// Events of the runner itself, stamped with the live clock when they happen
const stamped = (make: (timestamp: number) => ReadonlyArray<TestEvent.RunEvent>) =>
  Stream.fromIterableEffect(Effect.sync(() => make(liveClock.currentTimeMillisUnsafe())))

const runJob = (
  pool: Pool,
  layers: Layers,
  defaultWorkers: Workers["Service"],
  job: Job,
  // the position of the job in the run
  index: number
): Stream.Stream<TestEvent.RunEvent> => {
  const { id } = job
  const isolate = job.isolate ?? true
  const open = makeOpenEvents()
  const events = Stream.unwrap(Effect.gen(function*() {
    const workers = job.workers === undefined ? defaultWorkers : yield* layers.get(job.workers, Workers)
    const loader = job.loader === undefined ? TestLoader.native : yield* layers.get(job.loader, TestLoader.Loader)
    const module = yield* loader.load(id)
    const worker = yield* pool.acquire(workers, loader, isolate)
    const run = worker.client.Run({ module, options: job.run })
    const timeout = job.timeout
    const timed = timeout === undefined ? run : Stream.timeoutOrElse(run, {
      duration: timeout,
      orElse: () =>
        Stream.fail(
          new Cause.TimeoutError(`${id} took longer than ${Duration.format(Duration.fromInputUnsafe(timeout))}`)
        )
    })
    return timed.pipe(
      Stream.map((event): TestEvent.RunEvent => {
        const fileEvent: TestEvent.FileEvent = {
          _tag: "FileEvent",
          job: index,
          id,
          event,
          codecFor: worker.client.codecFor
        }
        open.record(fileEvent)
        return fileEvent
      }),
      // a worker whose file failed or timed out may be broken or still busy
      Stream.onExit((exit) => pool.release(worker, isolate, Exit.isSuccess(exit)))
    )
  }))
  return stamped((timestamp) => [
    job.project === undefined
      ? { _tag: "FileStarted", job: index, id, file: job.file, timestamp }
      : { _tag: "FileStarted", job: index, id, file: job.file, project: job.project, timestamp }
  ]).pipe(
    Stream.concat(
      Stream.catchCause(events, (cause: Cause.Cause<unknown>) =>
        // an interruption has no errors, and stops the run rather than failing the file
        Cause.hasInterruptsOnly(cause) ?
          Stream.failCause(cause as Cause.Cause<never>) :
          stamped((timestamp) => [...open.end(timestamp), { _tag: "FileFailed", job: index, id, cause, timestamp }]))
    ),
    Stream.concat(stamped((timestamp) => [{ _tag: "FileEnded", job: index, id, timestamp }]))
  )
}

// What failed with `event`: a test, a suite as a whole, or a file
const failuresOf = (event: TestEvent.RunEvent): number => {
  switch (event._tag) {
    case "FileFailed":
      return 1
    case "FileEvent":
      return event.event._tag === "SuiteFailed" ||
          (event.event._tag === "TestEnded" && event.event.result._tag === "Failed")
        ? 1
        : 0
    default:
      return 0
  }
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
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const stream = (jobs: Iterable<Job>, options?: RunOptions): Stream.Stream<TestEvent.RunEvent, never, Workers> =>
  Stream.unwrap(Effect.gen(function*() {
    const workers = yield* Workers
    const maxWorkers = options?.maxWorkers ?? workers.capacity
    const pool = yield* makePool(maxWorkers)
    const layers = yield* makeLayers()
    const bail = options?.bail
    let failures = 0
    const all = Array.from(jobs)
    const listed = all.map(({ file, id, project }) => ({ id, file, project }))
    return stamped((timestamp) => [{ _tag: "RunStarted", jobs: listed, timestamp }]).pipe(
      Stream.concat(Stream.flatMap(
        Stream.fromIterable(all.map((job, index) => [job, index] as const)),
        ([job, index]) =>
          Stream.unwrap(Effect.sync(() =>
            bail !== undefined && failures >= bail
              ? Stream.empty
              : Stream.tap(runJob(pool, layers, workers, job, index), (event) =>
                Effect.sync(() => {
                  failures += failuresOf(event)
                }))
          )),
        { concurrency: maxWorkers }
      )),
      Stream.concat(stamped((timestamp) => [{ _tag: "RunEnded", timestamp }]))
    )
  }))

/**
 * Runs jobs on workers spawned by the {@link Workers} provided and returns
 * their `TestState.Summary`, of the state their events built
 * (`TestState.update`). `onEvent` sees each `TestEvent.RunEvent` as it
 * happens.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const run = (
  jobs: Iterable<Job>,
  options?: RunOptions & { readonly onEvent?: ((event: TestEvent.RunEvent) => Effect.Effect<void>) | undefined }
): Effect.Effect<TestState.Summary, never, Workers> => {
  const events = stream(jobs, options)
  const onEvent = options?.onEvent
  return Stream.runFold(
    onEvent === undefined ? events : Stream.tap(events, onEvent),
    () => TestState.empty,
    TestState.update
  ).pipe(Effect.map(TestState.summarize))
}
