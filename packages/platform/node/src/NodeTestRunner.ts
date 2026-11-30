/**
 * Spawns the workers `TestRunner` runs test files on, as worker threads, child
 * processes, or in the same process.
 *
 * **Details**
 *
 * A worker thread or child process serves `TestRpc.layerWorker` and imports
 * test files with `import()`, so a file is any module Node can import, given
 * as a path or a URL. Which kind a file runs on is the `WorkerSpec` of its
 * job, usually from its project.
 *
 * **Example** (Running test files on worker threads)
 *
 * ```ts
 * import { NodeTestRunner } from "@effect/platform-node"
 * import { Effect } from "effect"
 * import { TestRunner } from "effect/testing"
 *
 * const program = TestRunner.run([
 *   { file: "/path/to/math.test.ts", worker: { kind: "thread", isolate: true } }
 * ]).pipe(
 *   Effect.provide(NodeTestRunner.layerWorkers)
 * )
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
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

const spawnClient = (spawn: () => WorkerThreads.Worker | ChildProcess.ChildProcess) =>
  Effect.map(
    Layer.build(TestRpc.layerClientWorker.pipe(Layer.provide(NodeWorker.layer(spawn)))),
    Context.get(TestRpc.Client)
  )

/**
 * Spawns the workers of `TestRunner` on Node: `"thread"` workers as worker
 * threads, `"process"` workers as child processes, and `"inProcess"` workers in
 * the host's own process. Every worker imports test files with `import()`.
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
export const layerWorkers: Layer.Layer<TestRunner.Workers> = Layer.effect(
  TestRunner.Workers,
  Effect.sync(() =>
    TestRunner.Workers.of({
      capacity: Os.availableParallelism(),
      spawn: (spec) => {
        switch (spec.kind) {
          case "inProcess":
            return Effect.map(
              Layer.build(TestRpc.layerClientInProcess.pipe(Layer.provide(TestRpc.layerImport))),
              Context.get(TestRpc.Client)
            )
          case "thread":
            return spawnClient(() => new WorkerThreads.Worker(workerEntry))
          case "process":
            return spawnClient(() => ChildProcess.fork(workerEntry))
        }
      }
    })
  )
)
