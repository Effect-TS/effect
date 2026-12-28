/**
 * Loads the modules of test files. On the host, the {@link Loader} answers how
 * a worker gets each module: by importing it natively ({@link Native}) or by
 * fetching it from the host ({@link Fetch}). On a worker, an {@link Importer}
 * gets each test file as its loader answered, and a file's specs are its
 * default export, its root suite ({@link fromModule}). A worker evaluates
 * fetched modules with the {@link Evaluator} its entry provides.
 *
 * **Example** (A loader that fetches some modules from the host)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { TestLoader } from "effect/testing/runner"
 *
 * const fetching = Layer.succeed(TestLoader.Loader, {
 *   load: (specifier) =>
 *     Effect.succeed(
 *       specifier.startsWith("virtual:")
 *         ? TestLoader.Fetch.make({ url: specifier, code: "export const answer = 42" })
 *         : TestLoader.Native.make({ url: specifier })
 *     )
 * })
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Layer from "../../Layer.ts"
import * as Schema from "../../Schema.ts"
import * as Scope from "../../Scope.ts"
import { nativeSpecifier } from "../internal/nativeSpecifier.ts"
import * as Test from "../Test.ts"

/**
 * The worker imports the module at `url` with its own module loader, such as
 * `import()`, and so everything it imports. An adapter may attach JSON
 * metadata for external imports in its own module graph.
 *
 * @stability unstable
 * @category answers
 * @since 4.3.0
 */
export const Native = Schema.TaggedStruct("Native", { url: Schema.String, metadata: Schema.optional(Schema.Json) })

/**
 * The worker imports the module at `url` with its own module loader.
 *
 * @stability unstable
 * @category answers
 * @since 4.3.0
 */
export interface Native extends Schema.Schema.Type<typeof Native> {}

/**
 * The worker gets the module at `url` from the host: `code` is the module,
 * and the worker asks the host for each module it imports.
 *
 * **Details**
 *
 * The worker's {@link Evaluator} evaluates `code`, so its format is whatever
 * the loader and the evaluator agree on. A named `format` requires a matching
 * evaluator. Adapter-specific `metadata` travels with the code, such as a
 * module graph URL distinct from its resolved ID in Vite's module
 * runner transform. A worker without an evaluator fails to load the file.
 *
 * @stability unstable
 * @category answers
 * @since 4.3.0
 */
export const Fetch = Schema.TaggedStruct("Fetch", {
  url: Schema.String,
  code: Schema.String,
  format: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Json)
})

/**
 * The worker gets the module at `url` from the host.
 *
 * @stability unstable
 * @category answers
 * @since 4.3.0
 */
export interface Fetch extends Schema.Schema.Type<typeof Fetch> {}

/**
 * How a worker gets a module: {@link Native} or {@link Fetch}.
 *
 * @stability unstable
 * @category answers
 * @since 4.3.0
 */
export const Answer = Schema.Union([Native, Fetch])

/**
 * How a worker gets a module.
 *
 * @stability unstable
 * @category answers
 * @since 4.3.0
 */
export type Answer = typeof Answer.Type

/**
 * A module could not be loaded.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class LoadError
  extends Schema.TaggedError<LoadError>("effect/testing/runner/TestLoader/LoadError")("LoadError", {
    specifier: Schema.String,
    cause: Schema.Defect({ includeStack: true })
  })
{
  override readonly message = `could not load ${this.specifier}`
}

/**
 * Answers how a worker gets a module, on the host.
 *
 * **Details**
 *
 * `specifier` is what the importer imports, or a test file when there is no
 * `importer`. `importer` is the URL of the module that imports it.
 *
 * `prefetch` can attach static dependencies to the fetched
 * entry's metadata, overlapping worker startup. It must preserve the entry's
 * identity and evaluation order. The evaluator can still request any missing
 * module with `load`. A reused worker already has a module cache.
 *
 * `loadDuringSpawn` allows a reusable worker that also opts in to start
 * while the host loads its entry. Finish configuration that affects the
 * worker in the loader layer, before `load` runs.
 *
 * `loadDuringSpawnKey` is an internal pairing key for loaders whose deferred
 * setup must be coordinated with a matching worker factory. When it is set,
 * the runner only overlaps loading with workers carrying the same key.
 * A deferred loader supplies `ready` to wait for its shared configuration
 * before snapshot acquisition and loading. Only a matching reusable worker
 * may start before that succeeds. Waiting must be safe to interrupt and repeat.
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export class Loader extends Context.Service<Loader, {
  readonly loadDuringSpawn?: boolean | undefined
  readonly loadDuringSpawnKey?: object | undefined
  readonly ready?: Effect.Effect<void, unknown> | undefined
  readonly prefetch?:
    | ((entry: Fetch, options: { readonly reused: boolean }) => Effect.Effect<Fetch, LoadError>)
    | undefined
  readonly load: (specifier: string, importer?: string | undefined) => Effect.Effect<Answer, LoadError>
}>()("effect/testing/runner/TestLoader/Loader") {}

/**
 * The default {@link Loader}: every module is {@link Native}, so workers
 * import test files with their own module loader. Keeps the original specifier
 * as the module identity, including absolute file paths.
 *
 * @stability unstable
 * @category loaders
 * @since 4.3.0
 */
export const native: Loader["Service"] = Loader.of({
  load: (specifier) => Effect.succeed(Native.make({ url: specifier }))
})

/**
 * Provides the {@link native} loader.
 *
 * @stability unstable
 * @category loaders
 * @since 4.3.0
 */
export const layerNative: Layer.Layer<Loader> = Layer.succeed(Loader, native)

/**
 * The specs of a test file: its default export, the root suite `Test.root`
 * made.
 *
 * **Details**
 *
 * Its other exports are not specs of the file, whatever they are. Throws a
 * `TypeError` when the default export is missing or was not made by
 * `Test.root`.
 *
 * **Example** (Running a test file)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 * import { TestLoader, TestReport } from "effect/testing/runner"
 *
 * const program = Effect.gen(function*() {
 *   const specs = TestLoader.fromModule(yield* Effect.promise(() => import("../math.test.ts")))
 *   return TestReport.summarize(yield* Test.run(specs))
 * })
 * ```
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
 */
export const fromModule = (module: object): Test.Root => {
  const specs: unknown = (module as { readonly default?: unknown }).default
  if (Test.isRoot(specs)) return specs
  throw new TypeError("The default export of a test file must be made by Test.root")
}

/**
 * Gets the specs of a test file, on a worker, the way its loader answered
 * ({@link Answer}).
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export class Importer extends Context.Service<Importer, {
  readonly import: (module: Answer) => Effect.Effect<Test.Root, LoadError>
}>()("effect/testing/runner/TestLoader/Importer") {}

/**
 * Evaluates the modules a worker fetches from the host ({@link Fetch}).
 *
 * **Details**
 *
 * - `make` makes the evaluator of one worker, which lives as long as the
 *   worker. `loader` is the host's {@link Loader}, asked over the worker's
 *   channel: the evaluator asks it how to get each module a fetched module
 *   imports.
 * - The evaluator it makes evaluates a fetched module and gives its exports.
 *   A module it evaluates is kept, so files on one worker share it, as they
 *   share natively imported modules.
 *
 * The entry of a worker provides it, beneath `TestRpc.layerWorker`. The
 * default one evaluates nothing: a file answered with {@link Fetch} fails to
 * load.
 *
 * **Example** (A worker entry that evaluates fetched modules)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { TestLoader } from "effect/testing/runner"
 *
 * declare const evaluate: (code: string) => Promise<object>
 *
 * // modules that import nothing, evaluated by `evaluate`
 * const evaluator = Layer.succeed(TestLoader.Evaluator)({
 *   make: () =>
 *     Effect.succeed((module) =>
 *       Effect.tryPromise({
 *         try: () => evaluate(module.code),
 *         catch: (cause) => new TestLoader.LoadError({ specifier: module.url, cause })
 *       })
 *     )
 * })
 * ```
 *
 * @stability unstable
 * @category references
 * @since 4.3.0
 */
export const Evaluator = Context.Reference<{
  /** Creates a declaration stack reader after importing a file. Its cache belongs to that run alone. */
  readonly makeStackReader?: (() => ((site: Error) => string | undefined) | undefined) | undefined
  readonly format?: string | undefined
  readonly make: (
    loader: Loader["Service"]
  ) => Effect.Effect<(module: Fetch) => Effect.Effect<object, LoadError>, never, Scope.Scope>
}>("effect/testing/runner/TestLoader/Evaluator", {
  defaultValue: () => ({
    make: () =>
      Effect.succeed((module: Fetch) =>
        Effect.fail(
          new LoadError({
            specifier: module.url,
            cause: new Error(
              "This worker cannot evaluate fetched modules: provide a TestLoader.Evaluator in the entry of the worker"
            )
          })
        )
      )
  })
})

/**
 * Makes an {@link Importer} that gets a file as its loader answered, and keeps
 * its root suite ({@link fromModule}). A file without one fails to load.
 *
 * **Details**
 *
 * - `Native`: converts absolute filesystem paths to file URLs immediately
 *   before calling `import()`. Use an explicit URL for a query or fragment.
 *   Other specifiers are passed through to the runtime unchanged.
 * - `Fetch`: evaluates the module with the {@link Evaluator}, made the first
 *   time a file is fetched and kept until the scope closes. The evaluator asks
 *   the {@link Loader} how to get each module a fetched one imports.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const makeImporter: Effect.Effect<Importer["Service"], never, Loader | Scope.Scope> = Effect.gen(
  function*() {
    const loader = yield* Loader
    const evaluator = yield* Evaluator
    const scope = yield* Scope.Scope
    const evaluate = yield* Effect.cached(Scope.provide(evaluator.make(loader), scope))
    return Importer.of({
      import: (module) => {
        if (module._tag === "Fetch" && module.format !== undefined && module.format !== evaluator.format) {
          return Effect.fail(
            new LoadError({
              specifier: module.url,
              cause: new Error(
                `Expected TestLoader.Evaluator for ${module.format}, got ${evaluator.format ?? "unnamed evaluator"}`
              )
            })
          )
        }
        return module._tag === "Fetch"
          ? evaluate.pipe(
            Effect.flatMap((evaluate) => evaluate(module)),
            Effect.flatMap((exports) =>
              Effect.try({
                try: () => fromModule(exports),
                catch: (cause) => new LoadError({ specifier: module.url, cause })
              })
            )
          )
          : Effect.tryPromise({
            try: async () => fromModule(await import(/* @vite-ignore */ nativeSpecifier(module.url))),
            catch: (cause) => new LoadError({ specifier: module.url, cause })
          })
      }
    })
  }
)

/**
 * An {@link Importer} that gets files as {@link makeImporter} does.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerImport: Layer.Layer<Importer, never, Loader> = Layer.effect(Importer, makeImporter)
