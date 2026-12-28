/**
 * Choose a worker platform and environment independently of the project's
 * module loader. {@link layer} uses the packaged bootstrap. Use {@link node} when
 * configuring the platform directly.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as NodeTestWorker from "@effect/platform-node/NodeTestWorker"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as TestLoader from "effect/testing/runner/TestLoader"
import * as TestRpc from "effect/testing/runner/TestRpc"
import * as TestRunner from "effect/testing/runner/TestRunner"
import { isNode, plainNode, viteFormat } from "./internal/workerRuntime.ts"

// `.ts` in the sources of the package, `.js` where it is built
const extension = import.meta.url.slice(import.meta.url.lastIndexOf("."))

// The regular worker entry loads the Vite evaluator in the worker. The
// in-process platform is the only host path that needs it, so keep its import
// lazy. Native in-process tests avoid loading Vite's module-runner entirely.
let inProcessEvaluator: typeof TestLoader.Evaluator["Service"] | undefined
const lazyInProcessEvaluator: typeof TestLoader.Evaluator["Service"] = {
  format: viteFormat,
  makeStackReader: () => inProcessEvaluator?.makeStackReader?.(),
  make: (loader: TestLoader.Loader["Service"]) =>
    Effect.flatMap(
      Effect.promise(async () => inProcessEvaluator ??= (await import("./internal/viteEvaluator.ts")).evaluator),
      (evaluator) => evaluator.make(loader)
    )
}

/**
 * The entry of plain workers.
 *
 * @stability unstable
 * @category entries
 * @since 4.3.0
 */
export const node: URL = new URL(`./workers/node${extension}`, import.meta.url)

/**
 * The default export of a worker environment module. A self-contained
 * layer can acquire resources, install globals and register cleanup.
 * Use `satisfies WorkerEntry.Environment` to check its dependencies locally.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Environment = Layer.Layer<never, unknown>

/**
 * Runs files in child processes by default, or worker threads. A worker
 * installs its environment, builds each setup module's default Effect layer
 * in order, then imports test files through their project loader.
 *
 * **Details**
 *
 * Pass `environment: new URL("./environment.ts", import.meta.url)` for a
 * module that default exports an {@link Environment}. The worker imports it
 * natively before setup. A package specifier uses the same contract. Node needs no
 * additional layer. Setup and globals live for one worker. Files
 * share them only when isolation is disabled and a worker is reused in
 * the same project.
 *
 * Native and Vite loading work on every platform. The opt-in `in-process`
 * platform shares the caller's globals and native module cache, even when
 * files are isolated. It cannot install an environment, run setup or enforce
 * a worker startup timeout. Use it only for trusted tests.
 *
 * **Example** (Running DOM tests on threads)
 *
 * ```ts
 * import { WorkerEntry } from "@effect/testing"
 * import { TestConfig } from "effect/testing/runner"
 *
 * export default TestConfig.make({
 *   projects: [{
 *     name: "dom",
 *     files: "test/**\/*.dom.ts",
 *     workers: WorkerEntry.layer({ platform: "threads", environment: "@effect/testing/environments/jsdom" })
 *   }]
 * })
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = (
  options?:
    | {
      readonly platform: "in-process"
      readonly capacity?: number | undefined
      readonly environment?: "node" | undefined
      readonly setup?: never
      readonly startTimeout?: never
    }
    | (NodeTestWorker.WorkersOptions & {
      readonly platform?: "threads" | "processes" | undefined
      readonly environment?: string | URL | undefined
      readonly setup?: ReadonlyArray<URL> | undefined
    })
): Layer.Layer<TestRunner.Workers> => {
  // JavaScript configuration does not go through the TypeScript checker.
  if (options?.platform === "in-process") {
    if (
      (options.environment !== undefined && options.environment !== "node") ||
      options.setup !== undefined || options.startTimeout !== undefined
    ) {
      throw new TypeError("In-process tests cannot install an environment, run worker setup or set a startup timeout")
    }
    return TestRpc.layerWorkersInProcess({ capacity: options.capacity, evaluator: lazyInProcessEvaluator })
  }
  const { environment, platform, setup, ...worker } = options ?? {}
  if (platform !== undefined && platform !== "threads" && platform !== "processes") {
    throw new TypeError(`Unknown test worker platform: ${platform}`)
  }
  const args: Array<string> = []
  if (environment !== undefined && environment !== "node") {
    if (environment instanceof URL) {
      args.push(`--etest-environment=${environment.href}`)
    } else if (typeof environment === "string" && environment.length > 0 && !/^[./]|[:\s\\\0]/.test(environment)) {
      args.push(`--etest-environment=${environment}`)
    } else {
      throw new TypeError("Worker environments must be package specifiers or URLs")
    }
  }
  for (const url of setup ?? []) {
    if (!(url instanceof URL)) throw new TypeError("Worker setup modules must be URLs")
    args.push(`--etest-setup=${url.href}`)
  }
  const workers = platform === "threads"
    ? NodeTestWorker.layerThreads(node, { ...worker, argv: args })
    : NodeTestWorker.layerProcesses(node, { ...worker, args })
  // Do not start user setup or environment modules speculatively.
  if (args.length > 0 || !isNode) return workers
  // The pool keys reuse by service identity. Share the wrapper for the run
  // while checking inherited Node options each time a worker starts.
  return Layer.effect(
    TestRunner.Workers,
    Effect.map(TestRunner.Workers, (platform) => ({
      ...platform,
      get loadDuringSpawn() {
        return plainNode()
      }
    }))
  ).pipe(Layer.provide(workers))
}
