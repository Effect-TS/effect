/**
 * Spawns the workers `TestRunner` runs test files on: worker threads
 * ({@link layerThreads}) or child processes ({@link layerProcesses}).
 *
 * **Details**
 *
 * - A worker serves `TestRpc.layerWorker`: it imports files its loader
 *   answers `External` for with `import()`, so as any module Node can
 *   import, and evaluates `Code`, asking the host for what it imports. A run
 *   is given the workers most files run on; a project or a job can name other
 *   ones.
 * - What a worker writes to its stdout and stderr is not written out: the
 *   host's output is its reporters'. The last of it is kept, and when a file
 *   fails because its worker did, such as when it exits, it is added to the
 *   error, to tell why.
 *
 * **Example** (Running test files on worker threads, and some in child processes)
 *
 * ```ts
 * import { NodeTestRunner } from "@effect/platform-node"
 * import { Effect } from "effect"
 * import { TestRunner } from "effect/testing"
 *
 * const program = TestRunner.run([
 *   { file: "/path/to/math.test.ts" },
 *   { file: "/path/to/server.test.ts", workers: NodeTestRunner.layerProcesses }
 * ]).pipe(
 *   Effect.provide(NodeTestRunner.layerThreads)
 * )
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { RpcClientDefect, RpcClientError } from "effect/rpc/RpcClientError"
import * as Stream from "effect/Stream"
import type * as TestLoader from "effect/testing/TestLoader"
import * as TestRpc from "effect/testing/TestRpc"
import * as TestRunner from "effect/testing/TestRunner"
import * as ChildProcess from "node:child_process"
import * as Os from "node:os"
import type * as Readable from "node:stream"
import * as WorkerThreads from "node:worker_threads"
import * as NodeWorker from "./NodeWorker.ts"

// The entry point of a worker, next to this module, in source or built form
const workerEntry = new URL(
  `./internal/testWorker.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
  import.meta.url
)

// How much of what a worker wrote to each stream is kept
const outputLimit = 4096

// The last of what a worker writes to a stream, which is read so it goes no further
const keepTail = (stream: Readable.Readable | null) => {
  let tail = ""
  stream?.setEncoding("utf8")
  stream?.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-outputLimit)
  })
  return () => tail
}

// An error of a worker, with the last of what it wrote, to tell why it failed
const withOutput = (error: RpcClientError, output: { readonly stdout: string; readonly stderr: string }) => {
  const sections = (["stderr", "stdout"] as const)
    .filter((stream) => output[stream].length > 0)
    .map((stream) => `The worker wrote to ${stream}, last:\n${output[stream].trimEnd()}`)
  return sections.length === 0 ? error : new RpcClientError({
    reason: new RpcClientDefect({ message: ["The worker failed", ...sections].join("\n"), cause: error })
  })
}

const layer = (spawn: () => WorkerThreads.Worker | ChildProcess.ChildProcess): Layer.Layer<TestRunner.Workers> =>
  Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: Os.availableParallelism(),
      spawn: Effect.fnUntraced(function*(loader: TestLoader.Loader["Service"]) {
        let stdout = () => ""
        let stderr = () => ""
        const workers = NodeWorker.layer(() => {
          const worker = spawn()
          stdout = keepTail(worker.stdout)
          stderr = keepTail(worker.stderr)
          return worker
        })
        const client = Context.get(
          yield* Layer.build(TestRpc.layerClientWorker(loader).pipe(Layer.provide(workers))),
          TestRpc.Client
        )
        return TestRpc.Client.of({
          codecFor: client.codecFor,
          Run: (payload) =>
            Stream.mapError(
              client.Run(payload),
              (error) =>
                error._tag === "RpcClientError" ? withOutput(error, { stdout: stdout(), stderr: stderr() }) : error
            )
        })
      })
    })
  )

/**
 * Spawns the workers of `TestRunner` as worker threads.
 *
 * **Details**
 *
 * Its `capacity`, the default `maxWorkers` of a run, is
 * `os.availableParallelism()`.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerThreads: Layer.Layer<TestRunner.Workers> = layer(() =>
  new WorkerThreads.Worker(workerEntry, { stdout: true, stderr: true })
)

/**
 * Spawns the workers of `TestRunner` as child processes, for files that need
 * a process of their own, such as to change its working directory or
 * environment, or to exit.
 *
 * **Details**
 *
 * Its `capacity`, the default `maxWorkers` of a run, is
 * `os.availableParallelism()`.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerProcesses: Layer.Layer<TestRunner.Workers> = layer(() =>
  ChildProcess.fork(workerEntry, { stdio: ["ignore", "pipe", "pipe", "ipc"] })
)
