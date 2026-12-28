/**
 * Node.js workers for `effect/testing`: test files run on worker threads or
 * child processes, each with its own modules and globals.
 *
 * The host runs files on {@link layerThreads} or {@link layerProcesses},
 * `TestRunner.Workers` whose workers are `TestRpc.layerClientWorker` over
 * `NodeWorker`. Each spawns the entry module it is given, which launches
 * {@link layerRunner}.
 *
 * **Output**
 *
 * A worker writes to the stdout and stderr of the host, unless the run asks
 * for its output (`TestRunner.RunOptions.onOutput`): then its stdout and
 * stderr are piped, read as UTF-8 text in the order written on each, and
 * given to the run. What a worker writes just before it ends, such as the
 * stack trace of a crash, is waited for, up to a second after the worker
 * ended or was terminated. For captured, reusable workers the host waits
 * for a file boundary on both pipes before assigning another file. Without
 * both boundaries within a second of completion, it closes the worker.
 *
 * **Example** (The entry module of a worker)
 *
 * ```ts
 * // test-worker.ts
 * import { NodeRuntime } from "@effect/platform-node"
 * import { layerRunner } from "@effect/platform-node/NodeTestWorker"
 * import { Layer } from "effect"
 *
 * Layer.launch(layerRunner).pipe(NodeRuntime.runMain)
 * ```
 *
 * **Threads or processes**
 *
 * Threads start faster. A process also has its own environment (setting
 * `process.env.TZ` takes effect), working directory and signal handlers.
 * Either way, a worker that crashes, exits or has an unhandled rejection
 * fails its file only, and `NodeRuntime.runMain` ends the worker when the
 * host closes it, whatever timers its tests left running.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as NodeTestWorker from "@effect/platform-node-shared/NodeTestWorker"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import * as TestRpc from "effect/testing/runner/TestRpc"
import * as TestRunner from "effect/testing/runner/TestRunner"
import { WorkerError, WorkerSpawnError } from "effect/workers/WorkerError"
import * as ChildProcess from "node:child_process"
import { randomUUID } from "node:crypto"
import * as Os from "node:os"
import type { Readable } from "node:stream"
import * as WorkerThreads from "node:worker_threads"
import { Shutdown } from "./internal/worker.ts"
import * as NodeWorker from "./NodeWorker.ts"
import * as NodeWorkerRunner from "./NodeWorkerRunner.ts"

/**
 * Provides `TestRpc.ActiveResources` from `process.getActiveResourcesInfo()`,
 * so a worker reports what a test file left open when it ended.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerActiveResources: Layer.Layer<never> = NodeTestWorker.layerActiveResources

/**
 * Provides `TestRpc.ResourceUsage` for file traces. Child processes report
 * CPU time, RSS and peak RSS. Threads report CPU time alone when
 * `process.threadCpuUsage` is available and omit the sample otherwise.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerResourceUsage: Layer.Layer<never> = NodeTestWorker.layerResourceUsage

// A separate RPC acknowledgement cannot order writes on two other pipes.
// Keep the original writers even if a spec replaces process.stdout.write.
const outputBoundary = Layer.effect(
  TestRpc.OutputBoundary,
  Effect.sync(() => {
    const stdout = process.stdout.write.bind(process.stdout)
    const stderr = process.stderr.write.bind(process.stderr)
    return (token: string, phase: "start" | "end") =>
      Effect.sync(() => {
        const marker = "\0" + token + (phase === "start" ? "+" : "-")
        if (!process.stdout.destroyed && !process.stdout.writableEnded) stdout(marker)
        if (!process.stderr.destroyed && !process.stderr.writableEnded) stderr(marker)
      })
  })
)

/**
 * The worker side, for the entry module of a worker thread or child
 * process: serves `TestRpc.layerWorker` over `NodeWorkerRunner.layer`, and
 * reports what each file left open ({@link layerActiveResources}) and what
 * its process used ({@link layerResourceUsage}).
 *
 * **Example** (The entry of a worker)
 *
 * ```ts
 * import { NodeRuntime } from "@effect/platform-node"
 * import { layerRunner } from "@effect/platform-node/NodeTestWorker"
 * import { Layer } from "effect"
 *
 * Layer.launch(layerRunner).pipe(NodeRuntime.runMain)
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerRunner: Layer.Layer<never, WorkerError> = TestRpc.layerWorker.pipe(
  Layer.provide([NodeWorkerRunner.layer, layerActiveResources, layerResourceUsage, outputBoundary])
)

/**
 * How long {@link layerThreads} and {@link layerProcesses} wait for a worker
 * to start when no `startTimeout` is given: 30 seconds.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const defaultStartTimeout: Duration.Duration = Duration.seconds(30)

/**
 * Options of {@link layerThreads} and {@link layerProcesses}, besides those
 * of the thread or process.
 *
 * **Details**
 *
 * - `capacity`: how many workers live at once, {@link defaultCapacity} by
 *   default.
 * - `startTimeout`: how long a worker has to start, that is, to launch
 *   {@link layerRunner} and complete its handshake with the host,
 *   {@link defaultStartTimeout} by default, on the live clock. A worker that
 *   has not started by then is terminated, and its spawn fails with a
 *   `WorkerError` (`WorkerSpawnError`) naming the entry: the file it was
 *   spawned for fails.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface WorkersOptions {
  readonly capacity?: number | undefined
  readonly startTimeout?: Duration.Input | undefined
}

/**
 * Returns the default capacity of {@link layerThreads} and {@link layerProcesses},
 * one less than the parallelism of the
 * machine (`os.availableParallelism()`), at least 1.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const defaultCapacity = (): number => Math.max(1, Os.availableParallelism() - 1)

type Sink = (
  output: { readonly stream: "stdout" | "stderr"; readonly text: string },
  idle?: boolean
) => Effect.Effect<void>

// What one stream of a worker writes, as text: a character split across
// chunks is decoded whole
const textOf = (readable: Readable | null, stream: "stdout" | "stderr") => {
  if (readable === null) return Stream.empty
  readable.setEncoding("utf8")
  return Stream.fromAsyncIterable(readable as AsyncIterable<string>, (cause) => cause).pipe(
    Stream.map((text) => ({ stream, text })),
    // a stream that breaks ends what is read of it
    Stream.catchCause(() => Stream.empty)
  )
}

// How long a worker's output is waited for, once the worker ended or was
// terminated, on the live clock
const outputGrace = 1000
const liveClock = Clock.Clock.defaultValue()

// Only reusable, captured workers need framing. Each stream has an
// independent cursor. Acknowledge the end *after* the sink has consumed
// all preceding text, even when a marker spans several reads.
const framedOutput = (sink: Sink, retire: () => void) => {
  const token = randomUUID()
  const prefix = "\0" + token
  const reader = (stream: "stdout" | "stderr") => {
    let pending = ""
    let idle = false // startup output belongs to the first job
    let started = false
    let ended = Deferred.makeUnsafe<void>()
    const write = (text: string) => text.length === 0 ? Effect.void : sink({ stream, text }, idle)
    const read = Effect.fnUntraced(function*(chunk: string) {
      let text = pending + chunk
      pending = ""
      while (true) {
        const at = text.indexOf(prefix)
        if (at < 0 || at + prefix.length === text.length) {
          const last = text.lastIndexOf("\0")
          if (last >= 0 && prefix.startsWith(text.slice(last))) {
            pending = text.slice(last)
            text = text.slice(0, last)
          }
          return yield* write(text)
        }
        yield* write(text.slice(0, at))
        const phase = text[at + prefix.length]
        if (phase === "+") {
          started = true
          idle = false
        } else if (phase === "-") {
          if (started) Deferred.doneUnsafe(ended, Exit.void)
          started = false
          idle = true
        } else {
          yield* write(text.slice(at, at + prefix.length + 1))
        }
        text = text.slice(at + prefix.length + 1)
      }
    })
    return {
      read,
      finish: Effect.suspend(() => write(pending)),
      drain: Effect.suspend(() => Deferred.await(ended)),
      reset: () => {
        ended = Deferred.makeUnsafe()
      }
    }
  }
  const stdout = reader("stdout")
  const stderr = reader("stderr")
  const drain = Effect.andThen(stdout.drain, stderr.drain).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        stdout.reset()
        stderr.reset()
      })
    ),
    Effect.timeout(outputGrace),
    Effect.provideService(Clock.Clock, liveClock),
    // An old entry, broken pipe or stalled sink cannot confirm a boundary.
    Effect.catchTag("TimeoutError", () => Effect.sync(retire))
  )
  return {
    token,
    onOutput: ({ stream, text }: Parameters<Sink>[0]) => (stream === "stdout" ? stdout : stderr).read(text),
    finish: Effect.andThen(stdout.finish, stderr.finish),
    wrap: (client: TestRpc.Client["Service"]) =>
      TestRpc.Client.of({
        ...client,
        Run: (payload) => Stream.onEnd(client.Run(payload), drain)
      })
  }
}

// Workers that spawn with `make`, piping their stdout and stderr when
// `capture` is true. Each is a client of its own (`TestRpc.layerClientWorker`)
// over `NodeWorker`, built in the scope of its spawn.
//
// The platform signals readiness only on the handshake frame. A worker
// that exits or errors before then is left to the client,
// which fails its file with the worker's error. One that has not started
// within `startTimeout`, on the live clock, is terminated at once (it cannot
// be asked to close), and the spawn fails.
const makeWorkers = (
  entry: string | URL,
  options: WorkersOptions,
  output: "isolated" | "mirrored" | "inherited",
  make: (capture: boolean) => WorkerThreads.Worker | ChildProcess.ChildProcess
): Layer.Layer<TestRunner.Workers> => {
  const capacity = options.capacity ?? defaultCapacity()
  const startTimeout = Duration.fromInputUnsafe(options.startTimeout ?? defaultStartTimeout)
  const notStarted = new WorkerError({
    reason: new WorkerSpawnError({
      message: `The test worker ${String(entry)} did not start within ${Duration.format(startTimeout)}`
    })
  })
  // The client of the worker `spawn` spawns, once the worker started
  const build = Effect.fnUntraced(function*(
    client: ReturnType<typeof TestRpc.layerClientWorker>,
    started: Deferred.Deferred<void>,
    spawn: () => WorkerThreads.Worker | ChildProcess.ChildProcess
  ) {
    let worker: WorkerThreads.Worker | ChildProcess.ChildProcess | undefined
    const platform = NodeWorker.layer(() => {
      worker = spawn()
      return worker
    })
    const context = yield* Layer.build(client.pipe(Layer.provide(platform))).pipe(
      Effect.provideService(Shutdown, { clock: liveClock, disconnectTimeout: Duration.millis(100) })
    )
    const ready = yield* Effect.raceFirst(
      Effect.as(Deferred.await(started), true),
      Effect.sleep(startTimeout).pipe(Effect.provideService(Clock.Clock, liveClock), Effect.as(false))
    )
    // Termination can synchronously emit exit on some runtimes. Decide the
    // race first so that exit cannot turn a startup timeout into success.
    if (!ready) {
      if (worker !== undefined) {
        if ("terminate" in worker) void worker.terminate()
        else worker.kill("SIGKILL")
      }
      return yield* Effect.fail(notStarted)
    }
    return Context.get(context, TestRpc.Client)
  })
  return Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity,
      isolatedOutput: output === "isolated",
      spawn: Effect.fnUntraced(function*(loader, snapshots, options) {
        const onOutput: Sink | undefined = options?.onOutput
        // Deno forwards a thread's writes to the terminal even with both
        // pipes enabled. Keep capture but never print private markers there.
        if (output === "mirrored" && onOutput !== undefined) options?.retire?.()
        const framed = output !== "isolated" || onOutput === undefined || options?.retire === undefined
          ? undefined
          : framedOutput(onOutput, options.retire)
        const started = Deferred.makeUnsafe<void>()
        const client = TestRpc.layerClientWorker(loader, snapshots, {
          started,
          outputToken: framed?.token
        })
        if (output === "inherited" || onOutput === undefined) return yield* build(client, started, () => make(false))
        const services = yield* Effect.context<never>()
        let reading: Fiber.Fiber<void> | undefined
        // Added before the worker is, so it runs after the worker was told to
        // end, or terminated: what it wrote until then is read, for a while
        yield* Effect.addFinalizer(() =>
          reading === undefined ? Effect.void : Fiber.join(reading).pipe(
            Effect.timeout(outputGrace),
            Effect.provideService(Clock.Clock, liveClock),
            Effect.ignore,
            Effect.andThen(Fiber.interrupt(reading))
          )
        )
        const built = yield* build(client, started, () => {
          const worker = make(true)
          reading = Effect.runForkWith(services)(
            Stream.runForEach(
              Stream.merge(textOf(worker.stdout, "stdout"), textOf(worker.stderr, "stderr")),
              framed?.onOutput ?? onOutput
            ).pipe(Effect.andThen(framed?.finish ?? Effect.void))
          )
          return worker
        })
        return framed === undefined ? built : framed.wrap(built)
      })
    })
  )
}

/**
 * Provides test workers on Node threads. Each worker is a
 * `Worker` of `node:worker_threads` running `entry`, a module that launches
 * {@link layerRunner}, with the other `options` given to it.
 *
 * **Details**
 *
 * `capacity` is how many threads live at once, {@link defaultCapacity} by
 * default, and `startTimeout` how long a thread has to start
 * ({@link WorkersOptions}). When the run asks for the output of its workers
 * (`TestRunner.RunOptions.onOutput`), each thread is given `stdout: true`
 * and `stderr: true`, and what it writes goes to the run. Bun before 1.4
 * ignores those flags. Deno mirrors the captured text to the terminal,
 * so captured threads on Deno run one file each and cannot isolate output
 * for JSONL. Use processes for isolated output on those runtimes.
 *
 * **Example** (Running test files on worker threads)
 *
 * ```ts
 * import { layerThreads } from "@effect/platform-node/NodeTestWorker"
 * import { Effect } from "effect"
 * import { TestRunner } from "effect/testing/runner"
 *
 * const workers = layerThreads(new URL("./test-worker.ts", import.meta.url))
 *
 * const program = TestRunner.run([{ id: "/repo/test/math.test.ts" }]).pipe(Effect.provide(workers))
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerThreads = (
  entry: string | URL,
  options?: WorkerThreads.WorkerOptions & WorkersOptions
): Layer.Layer<TestRunner.Workers> => {
  const { capacity, startTimeout, ...workerOptions } = options ?? {}
  return makeWorkers(
    entry,
    { capacity, startTimeout },
    /^1\.[0-3]\./.test(process.versions.bun ?? "") ? "inherited" : "Deno" in globalThis ? "mirrored" : "isolated",
    (capture) =>
      new WorkerThreads.Worker(entry, capture ? { ...workerOptions, stdout: true, stderr: true } : workerOptions)
  )
}

/**
 * Provides test workers in Node child processes. Each worker is a
 * process forked (`child_process.fork`) to run `entry`, a module that
 * launches {@link layerRunner}, with `args` passed to the entry and the other
 * `options` given to the child and
 * messages passed as JSON (`serialization: "json"`) unless they say
 * otherwise.
 *
 * **Details**
 *
 * `capacity` is how many processes live at once, {@link defaultCapacity} by
 * default, and `startTimeout` how long a process has to start
 * ({@link WorkersOptions}). When the run asks for the output of its workers
 * (`TestRunner.RunOptions.onOutput`), each process is forked with its stdout
 * and stderr piped (`stdio: ["inherit", "pipe", "pipe", "ipc"]`), and what it
 * writes goes to the run.
 *
 * If a process loses IPC unexpectedly, allow up to 100 ms of live time for its exit
 * status before terminating it. A shorter `Worker.CloseTimeout` still applies.
 * Host-initiated shutdown keeps its full grace period.
 *
 * JSON is the default because the messages of the protocol (`TestRpc`) are
 * encoded as JSON already and work across runtimes. The existing
 * `serialization: "advanced"` option remains available as a legacy escape
 * hatch through `ChildProcess.ForkOptions`. Its behavior depends on the child
 * runtime, so JSON is the portable choice for mixed-runtime launches.
 *
 * **Example** (Running test files on child processes)
 *
 * ```ts
 * import { layerProcesses } from "@effect/platform-node/NodeTestWorker"
 * import { Effect } from "effect"
 * import { TestRunner } from "effect/testing/runner"
 *
 * const workers = layerProcesses(new URL("./test-worker.ts", import.meta.url))
 *
 * const program = TestRunner.run([{ id: "/repo/test/math.test.ts" }]).pipe(Effect.provide(workers))
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerProcesses = (
  entry: string | URL,
  options?: ChildProcess.ForkOptions & WorkersOptions & { readonly args?: ReadonlyArray<string> | undefined }
): Layer.Layer<TestRunner.Workers> => {
  const { args, capacity, startTimeout, ...forkOptions } = options ?? {}
  return makeWorkers(
    entry,
    { capacity, startTimeout },
    "isolated",
    (capture) =>
      ChildProcess.fork(entry, args === undefined ? [] : [...args], {
        serialization: "json",
        ...forkOptions,
        ...(capture ? { stdio: ["inherit", "pipe", "pipe", "ipc"] } : {})
      })
  )
}
