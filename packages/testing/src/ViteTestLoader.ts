/**
 * Loads test files through Vite, as `effect/testing` loaders do
 * (`TestLoader`): on the host, a {@link ViteServer.ViteServer} transforms each
 * module with the project's Vite config (its plugins, aliases, `define`,
 * resolve conditions, JSX), and workers evaluate what it transformed with
 * Vite's module runner.
 *
 * - {@link layer}: the loader over a provided {@link ViteServer.ViteServer},
 *   so multiple projects or tools can share one Vite server.
 * - {@link layerConfig}: self-contained loader for a project or job `loader`
 *   that starts a headless {@link ViteServer.ViteServer} for the run.
 * - {@link prewarm}: start reusable Node processes while a private loader configures Vite.
 * - {@link plugin}: Vite plugin to add to your own {@link ViteServer.ViteServer}
 *   so `effect` is externalized and top-level `resolve.conditions` apply to
 *   the loader's environment.
 * - {@link layerEvaluator}: the evaluator of fetched modules
 *   (`TestLoader.Evaluator`), in the entry of the workers those files run on.
 *
 * **Details**
 *
 * A module Vite externalizes is imported by the worker with its own module
 * loader (`TestLoader.Native`), as dependencies in `node_modules` are by
 * default. Every other module is fetched (`TestLoader.Fetch`): its code is
 * the output of Vite's module runner transform, which the worker evaluates
 * with Vite's `ModuleRunner`, asking the host for imports that were not
 * already sent with the test file.
 *
 * `vite` is an optional peer dependency, imported when a layer is built.
 *
 * **Example** (A project whose files load through Vite)
 *
 * ```ts
 * import { WorkerEntry } from "@effect/testing"
 * import { layerConfig } from "@effect/testing/ViteTestLoader"
 * import { TestConfig } from "effect/testing/runner"
 *
 * export const config = TestConfig.make({
 *   projects: [{
 *     name: "web",
 *     root: "packages/web",
 *     files: "test/*.etest.tsx",
 *     loader: layerConfig({ config: { root: "packages/web" } }),
 *     workers: WorkerEntry.layer({ environment: "@effect/testing/environments/jsdom" })
 *   }]
 * })
 * ```
 *
 * **Example** (Sharing one ViteServer layer across loaders)
 *
 * ```ts
 * import { layer as serverLayer } from "@effect/testing/ViteServer"
 * import { layer, plugin } from "@effect/testing/ViteTestLoader"
 * import { Layer } from "effect"
 *
 * const vite = serverLayer({
 *   root: "packages/web",
 *   appType: "custom",
 *   server: { middlewareMode: true, hmr: false, ws: false },
 *   plugins: [plugin()]
 * })
 *
 * const loader = layer().pipe(Layer.provide(vite))
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as TestLoader from "effect/testing/runner/TestLoader"
import type * as TestRunner from "effect/testing/runner/TestRunner"
import { fileURLToPath } from "node:url"
import type * as Vite from "vite"
import type * as ViteModuleRunner from "vite/module-runner"
import * as Prewarm from "./internal/prewarm.ts"
import * as ViteEvaluator from "./internal/viteEvaluator.ts"
import * as ViteServer from "./ViteServer.ts"

// Vite splits these delimiters before opening a file. An encoded pathname
// must never select a different module by turning part of the name into a query.
const entryId = (specifier: string): string => {
  const url = specifier.startsWith("file:") ? new URL(specifier) : undefined
  if (!url && /^(?:\0|virtual:|\/@(?:id|fs)\/)/.test(specifier)) return specifier
  const path = url ? fileURLToPath(url).replaceAll("\\", "/") : specifier
  if (/[?#]/.test(path)) {
    throw new TypeError("Vite cannot load a test filename containing ? or #. Use the native loader for " + specifier)
  }
  return path + (url?.search ?? "")
}

/**
 * Vite plugin configuring an environment for {@link layer}: externalizes
 * `effect` so tests share the worker's `effect` instance, and forwards
 * top-level `resolve.conditions` to the chosen environment's `conditions` and
 * `externalConditions`.
 *
 * **When to use**
 *
 * Use when composing your own {@link ViteServer.layer} with {@link layer}.
 * {@link layerConfig} includes it automatically.
 *
 * **Details**
 *
 * Vite copies top-level `resolve.conditions` to the `client` environment only,
 * leaving SSR/module-runner environments and their externalized dependencies
 * on Node's default conditions. Forwarding them ensures conditions such as
 * `"browser"` apply to both transformed and externalized packages.
 *
 * @stability unstable
 * @category plugins
 * @since 4.3.0
 */
export const plugin = (options?: {
  readonly environment?: string | undefined
}): Vite.Plugin => {
  const environment = options?.environment ?? "ssr"
  let topConditions: ReadonlyArray<string> | undefined
  return {
    name: "effect:testing",
    enforce: "pre",
    // Vite rewrites linked TypeScript exports to source paths even when
    // the package is external. Preserve the bare import for our loader
    // without changing how other consumers of the same server resolve it.
    resolveId: {
      filter: { id: /^effect(?:$|\/[^?#]+$)/ },
      async handler(id, importer) {
        if (this.environment.name !== environment) return
        const resolved = await this.resolve(id, importer, { skipSelf: true })
        if (resolved === null || !resolved.id.endsWith(".ts")) return resolved
        return { ...resolved, meta: { ...resolved.meta, "effect:testing": id } }
      }
    },
    config: {
      order: "post",
      handler(config) {
        topConditions = config.resolve?.conditions
      }
    },
    configEnvironment(name, config) {
      if (name !== environment) return
      const external = config.resolve?.external === true ? undefined : ["effect"]
      const conditions = topConditions !== undefined && topConditions.length > 0 ? topConditions : undefined
      if (external === undefined && conditions === undefined) return
      return {
        resolve: {
          ...(external !== undefined ? { external } : {}),
          ...(conditions !== undefined
            ? {
              conditions: [...conditions],
              externalConditions: [...conditions]
            }
            : {})
        }
      }
    }
  }
}

// Used by `layerConfig`, where nothing is transformed twice in a run.
const privateServerPlugin = (environment: string): Vite.Plugin => ({
  name: "effect:testing-private-server",
  // A headless SSR run never requests the default client graph. Wait for
  // config files and plugins to declare any client optimization they need.
  configEnvironment: {
    order: "post",
    handler(name, config) {
      if (name !== "client" || environment === "client") return
      if (config.optimizeDeps && Object.keys(config.optimizeDeps).length > 0) return
      return { optimizeDeps: { noDiscovery: true } }
    }
  },
  configResolved(config) {
    ;(config.server as { watch: unknown }).watch = null
  }
})

/**
 * Makes the loader of the Vite environment given, on the host: what it
 * externalizes is {@link TestLoader.Native}, and everything else is
 * {@link TestLoader.Fetch}, with the code it transformed.
 *
 * **Details**
 *
 * A test file is a path or a `file:` URL. Vite reserves `?` and `#` in
 * filenames. Use a file URL to pass an intentional query and use the native
 * loader for literal delimiters. Use this loader with a Vite environment of
 * your own; {@link layer} reads one from {@link ViteServer.ViteServer} and
 * {@link layerConfig} starts a headless server. Tests share the worker's
 * `effect` only when the environment externalizes it, as {@link plugin} and
 * {@link layerConfig} make sure.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make: (environment: Vite.DevEnvironment) => Effect.Effect<TestLoader.Loader["Service"]> = (environment) =>
  makeLoader(environment, false)

const makeLoader = Effect.fnUntraced(function*(environment: Vite.DevEnvironment, share: boolean) {
  const { ESModulesEvaluator } = yield* Effect.promise(() => import("vite/module-runner"))
  // the lines the worker's evaluator adds above the code, which the source
  // map skips: those of this runtime
  const startOffset = new ESModulesEvaluator().startOffset

  // Only the private, unwatched server shares requests. Vite already
  // deduplicates transformRequest, but each fetch still enters the graph
  // and prepares the module runner response. Share only that pending work.
  const pending = new WeakMap<Vite.EnvironmentModuleNode, {
    readonly specifier: string
    readonly importer: string
    readonly result: Promise<ViteModuleRunner.FetchResult>
  }>()
  const fetchModule = (specifier: string, importer: string | undefined) => {
    if (importer === undefined) {
      return environment.fetchModule(entryId(specifier), importer, {
        startOffset
      })
    }
    const node = environment.moduleGraph.urlToModuleMap.get(specifier)
    const external = node?.meta?.["effect:testing"]
    if (typeof external === "string") return environment.fetchModule(external, importer, { startOffset })
    // Keep aliases, virtual modules, bundles and invalidated graph nodes
    // on Vite's normal path, even when an earlier request is still running.
    if (
      !share || !node || node.url !== specifier || !specifier.startsWith("/") || specifier.startsWith("/@") ||
      !node.file || node.transformResult || node.lastInvalidationTimestamp !== 0 || node.lastHMRTimestamp !== 0 ||
      environment.bundledDev
    ) return environment.fetchModule(specifier, importer, { startOffset })
    const active = pending.get(node)
    if (active !== undefined) {
      return active.specifier === specifier && active.importer === importer
        ? active.result
        : environment.fetchModule(specifier, importer, { startOffset })
    }
    const result = environment.fetchModule(specifier, importer, { startOffset }).finally(() => {
      pending.delete(node)
    })
    pending.set(node, { specifier, importer, result })
    return result
  }

  const toAnswer = (
    specifier: string,
    result: ViteModuleRunner.FetchResult
  ): Effect.Effect<TestLoader.Answer, TestLoader.LoadError> => {
    if ("externalize" in result) {
      return Effect.succeed(TestLoader.Native.make({ url: result.externalize, metadata: result.type }))
    }
    if ("code" in result) {
      const { code, id, ...metadata } = result
      return Effect.succeed(TestLoader.Fetch.make({ url: id, code, format: ViteEvaluator.format, metadata }))
    }
    return Effect.fail(
      new TestLoader.LoadError({ specifier, cause: new Error("Vite answered with a cached module") })
    )
  }
  const load: TestLoader.Loader["Service"]["load"] = (specifier, importer) =>
    Effect.tryPromise({
      try: () => fetchModule(specifier, importer),
      catch: (cause) => new TestLoader.LoadError({ specifier, cause })
    }).pipe(Effect.flatMap((result) => toAnswer(specifier, result)))
  if (!share || environment.bundledDev) return TestLoader.Loader.of({ load })

  // Only the private, unwatched server can send a snapshot. Vite's static
  // deps are the exact specifiers the transformed code asks for. Never walk
  // dynamic imports, virtual ids or query-dependent nodes. Resolve bare
  // packages from the exact importing file, even for a reused worker.
  const graph = environment.moduleGraph
  const current = (node: Vite.EnvironmentModuleNode) =>
    node.id === node.file && !!node.file && node.lastInvalidationTimestamp === 0 &&
    node.lastHMRTimestamp === 0 && graph.urlToModuleMap.get(node.url) === node
  const encode = Schema.encodeSync(ViteEvaluator.prefetched)
  // Bound each entry independently, including fan-out at any one time.
  const maxDependencies = 64
  const batchSize = 8
  const maxCodeLength = 512 * 1024
  const prefetch = Effect.fnUntraced(function*(entry: TestLoader.Fetch, { reused }: { readonly reused: boolean }) {
    const root = graph.getModuleById(entry.url)
    if (
      !root || !current(root) || !root.transformResult?.deps?.length || !entry.metadata ||
      typeof entry.metadata !== "object"
    ) return entry
    const seen = new Set([root])
    const queue: Array<{ importer: string; url: string; node?: Vite.EnvironmentModuleNode }> = []
    const enqueue = (parent: Vite.EnvironmentModuleNode) => {
      const importer = parent.file
      if (!importer) return
      for (const url of parent.transformResult?.deps ?? []) {
        if (queue.length >= maxDependencies) break
        if (url.includes("?") || url.includes("#")) continue
        if (/^[@a-zA-Z0-9_-]/.test(url) && !url.includes(":")) {
          queue.push({ importer, url })
          continue
        }
        if (reused || !url.startsWith("/") || url.startsWith("/@")) continue
        const node = graph.urlToModuleMap.get(url)
        if (
          !node || node.url !== url || seen.has(node) || !current(node) || !parent.importedModules.has(node) ||
          node.meta?.["effect:testing"] !== undefined
        ) continue
        seen.add(node)
        queue.push({ importer, url, node })
      }
    }
    enqueue(root)
    const answers: Array<typeof ViteEvaluator.prefetched.Type[number]> = []
    let remaining = maxCodeLength
    for (let offset = 0; offset < queue.length && remaining > 0;) {
      const batch = queue.slice(offset, offset + batchSize)
      offset += batch.length
      const results = yield* Effect.forEach(
        batch,
        ({ importer, url }) => Effect.catch(load(url, importer), Effect.succeed),
        { concurrency: "unbounded" }
      )
      for (const [index, answer] of results.entries()) {
        const { importer, url, node } = batch[index]
        // Defer errors to the original import site. Retrying a speculative
        // failure could hide a plugin that failed only on its first call.
        if (answer._tag === "Fetch") {
          remaining -= answer.code.length
          if (remaining < 0) continue
          if (node) enqueue(node)
        }
        answers.push([importer, url, answer])
      }
    }
    if (!answers.length) return entry
    for (const node of seen) if (!current(node)) return entry
    return TestLoader.Fetch.make({
      ...entry,
      metadata: { ...entry.metadata, prefetched: encode(answers) }
    })
  })
  return TestLoader.Loader.of({ load, prefetch, loadDuringSpawn: true })
})

/**
 * Provides a {@link TestLoader.Loader} backed by a {@link ViteServer.ViteServer}
 * from context, transforming modules through `options.environment` (`"ssr"` by
 * default).
 *
 * **When to use**
 *
 * Use with `Layer.provide(ViteServer.layer(...))` when sharing one Vite server
 * across multiple projects, watch mode, or non-testing services. For a
 * self-contained loader, use {@link layerConfig}.
 *
 * **Details**
 *
 * Fails with {@link ViteServer.ViteError} when the environment does not exist
 * on the server or does not transform for the module runner
 * (`dev.moduleRunnerTransform`).
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = (options?: {
  readonly environment?: string | undefined
}): Layer.Layer<TestLoader.Loader, ViteServer.ViteError, ViteServer.ViteServer> =>
  makeLayer(options?.environment ?? "ssr", false)

const makeLayer = (name: string, share: boolean) =>
  Layer.effect(
    TestLoader.Loader,
    Effect.gen(function*() {
      const vite = yield* ViteServer.ViteServer
      const environment = yield* vite.environment(name)
      if (!environment.config.dev.moduleRunnerTransform) {
        return yield* new ViteServer.ViteError({
          message: `The Vite environment ${
            JSON.stringify(name)
          } does not transform for the module runner (dev.moduleRunnerTransform)`
        })
      }
      return yield* makeLoader(environment, share)
    })
  )

/**
 * Self-contained loader that starts a headless {@link ViteServer.ViteServer}
 * for the run and closes it with the layer, transforming test modules through
 * `options.environment` (`"ssr"` by default).
 *
 * **Details**
 *
 * Composes {@link layer} over {@link ViteServer.layer} with middleware mode,
 * no HTTP server, HMR, WebSocket, or file watcher, and {@link plugin} so
 * `effect` is externalized and top-level `resolve.conditions` apply to the
 * environment. Vite loads the config file of `config.root` (the working
 * directory by default) and merges it beneath `config`, unless
 * `config.configFile` is `false`. When targeting another environment,
 * the server skips automatic client dependency discovery unless the project
 * configures client dependency optimization.
 *
 * The private server can transform the entry while a plain worker starts.
 * Set worker environment variables in configuration hooks, before transforms.
 * The private server prepares a bounded set of static dependencies while
 * a new worker starts. Reused workers only receive direct package resolutions.
 * Transforms can run in parallel. The worker evaluates modules in import
 * order, including reporting a failed transform at its original import site.
 * Dynamic imports stay on demand.
 *
 * Fails with {@link ViteServer.ViteError} when `vite` cannot be imported, the
 * server cannot start, or the environment does not exist or cannot transform
 * for the module runner.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerConfig = (options?: {
  readonly config?: Vite.InlineConfig | undefined
  readonly environment?: string | undefined
}): Layer.Layer<TestLoader.Loader, ViteServer.ViteError> => {
  const name = options?.environment ?? "ssr"
  const config = options?.config ?? {}
  return makeLayer(name, true).pipe(
    Layer.provide(
      ViteServer.layer({
        ...config,
        logLevel: config.logLevel ?? "warn",
        clearScreen: config.clearScreen ?? false,
        appType: "custom",
        server: { ...config.server, middlewareMode: true, hmr: false, ws: false },
        plugins: [...config.plugins ?? [], plugin({ environment: name }), privateServerPlugin(name)]
      })
    )
  )
}

/**
 * Pairs a self-contained Vite loader with plain reusable process workers.
 *
 * **When to use**
 *
 * Use with a private {@link layerConfig} when the worker launch environment
 * is stable. This opts into sharing modules and globals between files in the
 * same project. The worker cannot evaluate a file until Vite is ready. If
 * configuration changes the inherited environment, the runner closes the
 * speculative process before starting its replacement.
 *
 * **Details**
 *
 * Set `NODE_ENV` before starting Node. Without it, with Node options or
 * arguments, or on Bun or Deno, the loader configures Vite up front. Keep
 * both layers together. Replacing either one disables early startup.
 * Use {@link layerConfig} directly for isolation, worker setup, custom
 * environments or plugins with other launch-time side effects.
 *
 * **Example** (Overlapping Vite configuration and process startup)
 *
 * ```ts
 * import { layerConfig, prewarm } from "@effect/testing/ViteTestLoader"
 * import { TestConfig } from "effect/testing/runner"
 *
 * export default TestConfig.make({
 *   projects: [{ name: "unit", files: "test/*.etest.ts", ...prewarm(layerConfig()) }]
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const prewarm: <E>(loader: Layer.Layer<TestLoader.Loader, E>) => {
  readonly loader: Layer.Layer<TestLoader.Loader, E>
  readonly workers: Layer.Layer<TestRunner.Workers>
  readonly isolate: false
} = Prewarm.make

/**
 * Provides the evaluator of fetched modules of a worker
 * (`TestLoader.Evaluator`), in the entry of the worker, beneath
 * `TestRpc.layerWorker`: a `ModuleRunner` of Vite, with Vite's
 * `ESModulesEvaluator`, which evaluates what the host's {@link layer} or
 * {@link layerConfig} transformed.
 *
 * **Details**
 *
 * One module runner per worker, made when the worker is first sent a fetched
 * file: the files a worker runs share the modules it evaluated, as they share
 * natively imported ones. It imports only `vite/module-runner`, not Vite.
 *
 * **Example** (The entry of a worker)
 *
 * ```ts
 * import { NodeRuntime } from "@effect/platform-node"
 * import { layerRunner } from "@effect/platform-node/NodeTestWorker"
 * import { layerEvaluator } from "@effect/testing/ViteTestLoader"
 * import { Layer } from "effect"
 *
 * Layer.launch(layerRunner.pipe(Layer.provide(layerEvaluator))).pipe(
 *   NodeRuntime.runMain
 * )
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerEvaluator: Layer.Layer<never> = ViteEvaluator.layer
