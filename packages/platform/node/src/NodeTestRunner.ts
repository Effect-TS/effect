/**
 * Spawns the workers `TestRunner` runs test files on: worker threads
 * ({@link layerThreads}) or child processes ({@link layerProcesses}).
 *
 * **Details**
 *
 * A worker serves `TestRpc.layerWorker`: it imports files its loader answers
 * `External` for with `import()`, so as any module Node can import, and
 * evaluates `Code`, asking the host for what it imports. A run is given the
 * workers most files run on; a project or a job can name other ones.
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
import type * as TestLoader from "effect/testing/TestLoader"
import * as TestRpc from "effect/testing/TestRpc"
import * as TestRunner from "effect/testing/TestRunner"
import * as ChildProcess from "node:child_process"
import * as Os from "node:os"
import * as WorkerThreads from "node:worker_threads"
import * as NodeWorker from "./NodeWorker.ts"

// The entry point of a worker, next to this module, in source or built form
const workerEntry = new URL(
  `./internal/testWorker.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
  import.meta.url
)

const layer = (spawn: () => WorkerThreads.Worker | ChildProcess.ChildProcess): Layer.Layer<TestRunner.Workers> =>
  Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: Os.availableParallelism(),
      spawn: (loader: TestLoader.Loader["Service"]) =>
        Effect.map(
          Layer.build(TestRpc.layerClientWorker(loader).pipe(Layer.provide(NodeWorker.layer(spawn)))),
          Context.get(TestRpc.Client)
        )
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
export const layerThreads: Layer.Layer<TestRunner.Workers> = layer(() => new WorkerThreads.Worker(workerEntry))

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
export const layerProcesses: Layer.Layer<TestRunner.Workers> = layer(() => ChildProcess.fork(workerEntry))
