/**
 * Runs test files on Node workers, as `TestRunner` runs them on the workers of
 * a `TestRpc.Client`.
 *
 * **Details**
 *
 * Each worker is a worker thread, or a child process, that serves
 * `TestRpc.layerWorker` and imports test files with `import()`, so a file is
 * any module Node can import, given as a path or a URL.
 *
 * **Example** (Running test files on worker threads)
 *
 * ```ts
 * import { NodeTestRunner } from "@effect/platform-node"
 * import { Effect } from "effect"
 * import { TestRunner } from "effect/testing"
 *
 * const program = TestRunner.run(["/path/to/math.test.ts"]).pipe(
 *   Effect.provide(NodeTestRunner.layer())
 * )
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Layer from "effect/Layer"
import * as TestRpc from "effect/testing/TestRpc"
import type { WorkerError } from "effect/workers/WorkerError"
import * as ChildProcess from "node:child_process"
import * as Os from "node:os"
import * as WorkerThreads from "node:worker_threads"
import * as NodeWorker from "./NodeWorker.ts"

// The entry point of a worker, next to this module, in source or built form
const workerEntry = new URL(
  `./internal/testWorker.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
  import.meta.url
)

/**
 * Provides a `TestRpc.Client` that runs test files on Node workers.
 *
 * **Details**
 *
 * - `workers`: `"threads"` (the default) runs each worker as a worker thread,
 *   and `"processes"` as a child process.
 * - `size`: how many workers run at once, `os.availableParallelism()` by
 *   default.
 * - `isolate` (the default): each file runs on a worker of its own. With
 *   `isolate: false`, files share `size` workers that live as long as the
 *   layer (`TestRpc.layerClientWorkers`).
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer = (options?: {
  readonly workers?: "threads" | "processes" | undefined
  readonly size?: number | undefined
  readonly isolate?: boolean | undefined
}): Layer.Layer<TestRpc.Client, WorkerError> =>
  TestRpc.layerClientWorkers({ size: options?.size ?? Os.availableParallelism(), isolate: options?.isolate }).pipe(
    Layer.provide(NodeWorker.layer(() =>
      options?.workers === "processes"
        ? ChildProcess.fork(workerEntry)
        : new WorkerThreads.Worker(workerEntry)
    ))
  )
