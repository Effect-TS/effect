import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as TestLoader from "effect/testing/runner/TestLoader"
import type * as ViteModuleRunner from "vite/module-runner"
import { viteFormat as format } from "./workerRuntime.ts"

export { format }
export const prefetched = Schema.toCodecJson(Schema.Array(Schema.Tuple([
  Schema.String,
  Schema.String,
  Schema.Union([TestLoader.Answer, TestLoader.LoadError])
])))
const readPrefetched = Schema.decodeUnknownSync(prefetched)
const externalType = Schema.Literals(["module", "commonjs", "network", "builtin"])
const moduleInfo = Schema.Struct({
  file: Schema.NullOr(Schema.String),
  url: Schema.String,
  invalidate: Schema.Boolean,
  rolldownModuleId: Schema.optionalKey(Schema.String)
})

// Keep the transport independent of Vite. The adapter alone interprets its
// graph metadata, including the distinction between a resolved ID and a URL.
const toFetchResult = (answer: TestLoader.Answer): ViteModuleRunner.FetchResult => {
  if (answer._tag === "Native") {
    return { externalize: answer.url, type: Schema.decodeUnknownSync(externalType)(answer.metadata) }
  }
  if (answer.format !== format) throw new TypeError(`Expected a Vite transform for ${answer.url}`)
  return { ...Schema.decodeUnknownSync(moduleInfo)(answer.metadata), id: answer.url, code: answer.code }
}

// Vite installs a V8 formatter while its module runners are alive. Only
// optimize a formatter we saw Vite install. Other formatters may depend on
// the error itself, or deliberately return a different stack on every read.
const formatters = new WeakSet<typeof Error.prepareStackTrace>()

// Generated suites can alternate between several call sites. Keep only
// text, never V8 CallSites (which can retain the entire declaration scope).
// Compare every frame, including callers above helpers in other modules.
const makeStackReader = () => {
  const descriptor = Object.getOwnPropertyDescriptor(Error, "prepareStackTrace")
  const format: typeof Error.prepareStackTrace = descriptor?.value
  if (!descriptor?.writable || !formatters.has(format)) return undefined
  const recent: Array<{ key: string; mapped: string }> = []
  const capacity = 4
  let misses = 0
  const prepare: typeof Error.prepareStackTrace = (error, frames) => {
    Error.prepareStackTrace = format
    const key = frames.join("\n")
    for (const entry of recent) {
      if (entry.key === key) {
        misses = 0
        return entry.mapped
      }
    }
    const mapped = format(error, frames)
    if (recent.length === capacity) recent.shift()
    recent.push({ key, mapped })
    misses++
    return mapped
  }
  return (site: Error) => {
    // Handwritten suites mostly miss. Periodically sample for a new run of
    // generated specs instead of building a key for every distinct call site.
    if (misses > capacity) misses = -32
    if (misses < 0) {
      misses++
      return site.stack
    }
    const active = Object.getOwnPropertyDescriptor(Error, "prepareStackTrace")
    if (!active?.writable || active.value !== format) return site.stack
    // V8 invokes prepare synchronously on first access. Restore the original
    // before entering Vite, and also when the stack was already materialized.
    try {
      Error.prepareStackTrace = prepare
      return site.stack
    } finally {
      if (Error.prepareStackTrace === prepare) Error.prepareStackTrace = format
    }
  }
}

// The evaluator of one worker (`layerEvaluator`): a `ModuleRunner` of Vite,
// whose transport asks `loader`, the host's, for each module
const makeEvaluator: (
  loader: TestLoader.Loader["Service"]
) => Effect.Effect<
  (module: TestLoader.Fetch) => Effect.Effect<object, TestLoader.LoadError>,
  never,
  Scope.Scope
> = Effect.fnUntraced(function*(loader: TestLoader.Loader["Service"]) {
  const imported = yield* Effect.tryPromise({
    try: () => import("vite/module-runner"),
    catch: (cause) => new TestLoader.LoadError({ specifier: "vite/module-runner", cause })
  }).pipe(Effect.result)
  if (imported._tag === "Failure") {
    return (module: TestLoader.Fetch) =>
      Effect.fail(new TestLoader.LoadError({ specifier: module.url, cause: imported.failure }))
  }
  const { ESModulesEvaluator, ModuleRunner } = imported.success
  const runPromiseExit = Effect.runPromiseExitWith(yield* Effect.context<never>())
  // The host already transformed the entry. Vite owns the evaluated graph
  // and cache. Never reuse an importer-relative answer by specifier alone.
  const entries = new Map<string, TestLoader.Fetch>()
  // One import at a time per worker. Discard even unused edges on exit.
  const prepared = new Map<string, Map<string, TestLoader.Answer | TestLoader.LoadError>>()
  const fetchModule: ViteModuleRunner.FetchFunction = async (url, importer, options) => {
    const entry = importer === undefined ? entries.get(url) : undefined
    if (entry !== undefined) return toFetchResult(entry)
    if (options?.cached) {
      if (url.startsWith("/") || url.startsWith("file:")) return { cache: true }
      // Vite resolves builtins before consulting the importer. Reuse only
      // exact builtin identities, never aliases or bare package resolutions.
      const previous = runner.evaluatedModules.getModuleByUrl(url)?.meta
      if (previous && "externalize" in previous && previous.type === "builtin" && previous.externalize === url) {
        return { cache: true }
      }
    }
    const dependencies = importer === undefined ? undefined : prepared.get(importer)
    if (dependencies !== undefined) {
      const answer = dependencies.get(url)
      if (answer !== undefined) {
        dependencies.delete(url)
        if (answer._tag === "LoadError") throw answer
        return toFetchResult(answer)
      }
    }
    const exit = await runPromiseExit(loader.load(url, importer))
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause)
    return toFetchResult(exit.value)
  }
  const transport: ViteModuleRunner.ModuleRunnerTransport = {
    invoke: async (payload) => {
      if (payload.type !== "custom" || payload.event !== "vite:invoke") throw new Error("Unexpected Vite message")
      const { data, name } = payload.data as { name: string; data: Parameters<ViteModuleRunner.FetchFunction> }
      if (name === "getBuiltins") return { result: [] }
      if (name === "fetchModule") return { result: await fetchModule(...data) }
      throw new Error(`The module runner of a test worker cannot answer ${name}`)
    }
  }
  const runner = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const before = Error.prepareStackTrace
      const runner = new ModuleRunner({ transport, hmr: false }, new ESModulesEvaluator())
      if (Error.prepareStackTrace !== before && typeof Error.prepareStackTrace === "function") {
        formatters.add(Error.prepareStackTrace)
      }
      return runner
    }),
    (runner) => Effect.promise(() => runner.close())
  )
  return (module: TestLoader.Fetch) =>
    Effect.tryPromise({
      try: async () => {
        entries.set(module.url, module)
        try {
          const metadata = module.metadata
          if (metadata && typeof metadata === "object" && "prefetched" in metadata) {
            for (const [importer, url, answer] of readPrefetched(metadata.prefetched)) {
              let dependencies = prepared.get(importer)
              if (!dependencies) prepared.set(importer, dependencies = new Map())
              dependencies.set(url, answer)
            }
          }
          return await runner.import(module.url) as object
        } finally {
          prepared.clear()
          entries.delete(module.url)
        }
      },
      catch: (cause) => new TestLoader.LoadError({ specifier: module.url, cause })
    })
})

export const evaluator: typeof TestLoader.Evaluator["Service"] = { format, make: makeEvaluator, makeStackReader }

export const layer: Layer.Layer<never> = Layer.succeed(TestLoader.Evaluator)(evaluator)
