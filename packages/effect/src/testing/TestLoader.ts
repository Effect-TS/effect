/**
 * Loads the modules of test files, on the host: the {@link Loader} service
 * answers, for each module a worker needs, how the worker gets it.
 *
 * **Details**
 *
 * - An {@link Answer} is {@link External} or {@link Code}. For `External`, the
 *   worker imports the URL with its own module loader, and everything that
 *   module imports loads the same way, without asking the host again. For
 *   `Code`, the worker evaluates the code, and asks the host for each module
 *   it imports.
 * - The host answers for a test file before its worker runs it, so a file
 *   that loads natively ({@link native}, the default) costs nothing more than
 *   `import()`.
 * - Loaders run on the host, and come from layers: a project says which
 *   (`TestConfig`), or a job does (`TestRunner.Job`). The layers of a run share
 *   one memo map, so a layer used by several projects is built once, when a
 *   file first needs it, and stays open until the run ends. On a worker, the
 *   {@link Loader} asks the host (`TestRpc.HostRpcs`).
 * - A worker gets a test file with an {@link Importer}, as its loader
 *   answered: {@link layerImport} imports `External` answers and evaluates
 *   `Code`. A test file's specs are its exports ({@link fromModule}).
 *
 * **Example** (A loader that serves a module from memory)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { TestLoader } from "effect/testing"
 *
 * const inMemory = Layer.succeed(TestLoader.Loader, {
 *   load: (specifier) =>
 *     Effect.succeed(
 *       specifier === "virtual:answer"
 *         ? TestLoader.Code.make({
 *           url: specifier,
 *           code: `__vite_ssr_exportName__("answer", () => 42)`
 *         })
 *         : TestLoader.External.make({ url: specifier })
 *     )
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as ModuleRunner from "../internal/moduleRunner.ts"
import * as Layer from "../Layer.ts"
import * as Schema from "../Schema.ts"
import * as Test from "./Test.ts"

/**
 * The worker imports the module at `url` with its own module loader, such as
 * `import()`, and so everything it imports.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export const External = Schema.TaggedStruct("External", { url: Schema.String })

/**
 * The worker imports the module at `url` with its own module loader.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export interface External extends Schema.Schema.Type<typeof External> {}

/**
 * The worker evaluates `code` as the module at `url`, and asks the host for
 * each module it imports.
 *
 * **Details**
 *
 * The code is in the format of Vite's module runner (`moduleRunnerTransform`):
 * the body of an async function whose parameters are
 * `__vite_ssr_exports__`, `__vite_ssr_import_meta__`, `__vite_ssr_import__`,
 * `__vite_ssr_dynamic_import__`, `__vite_ssr_exportAll__` and
 * `__vite_ssr_exportName__`. Its source map, if any, is inline.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export const Code = Schema.TaggedStruct("Code", { url: Schema.String, code: Schema.String })

/**
 * The worker evaluates `code` as the module at `url`.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export interface Code extends Schema.Schema.Type<typeof Code> {}

/**
 * How a worker gets a module: {@link External} or {@link Code}.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export const Answer = Schema.Union([External, Code])

/**
 * How a worker gets a module.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export type Answer = typeof Answer.Type

/**
 * A module could not be loaded.
 *
 * @stability unstable
 * @category errors
 * @since 4.1.8
 */
export class LoadError extends Schema.TaggedError<LoadError>("effect/testing/TestLoader/LoadError")("LoadError", {
  specifier: Schema.String,
  cause: Schema.Defect({ includeStack: true })
}) {
  override get message(): string {
    return `could not load ${this.specifier}`
  }
}

/**
 * Answers how a worker gets a module, on the host.
 *
 * **Details**
 *
 * `specifier` is what the importer imports, or a test file when there is no
 * `importer`. `importer` is the URL of the module that imports it.
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class Loader extends Context.Service<Loader, {
  readonly load: (specifier: string, importer?: string | undefined) => Effect.Effect<Answer, LoadError>
}>()("effect/testing/TestLoader/Loader") {}

/**
 * The default {@link Loader}: every module is {@link External}, so workers
 * import test files with their own module loader, as `import()` takes them.
 *
 * @stability unstable
 * @category loaders
 * @since 4.1.8
 */
export const native: Loader["Service"] = Loader.of({
  load: (specifier) => Effect.succeed(External.make({ url: specifier }))
})

/**
 * Provides the {@link native} loader.
 *
 * @stability unstable
 * @category loaders
 * @since 4.1.8
 */
export const layerNative: Layer.Layer<Loader> = Layer.succeed(Loader, native)

/**
 * The specs a test file exports, by export name: every export that is a
 * `Test.Spec`, named or default.
 *
 * **Details**
 *
 * The specs come in the order of the module's keys, which for a module
 * namespace is the order of the export names. Their services can't be checked
 * here: a file's specs must provide everything they need themselves, which
 * `satisfies Test.Spec<never>` on each export checks.
 *
 * **Example** (Running a test file)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { TestExecutor, TestLoader } from "effect/testing"
 *
 * const program = Effect.gen(function*() {
 *   const specs = TestLoader.fromModule(yield* Effect.promise(() => import("./math.test.ts")))
 *   return yield* TestExecutor.run(specs)
 * })
 * ```
 *
 * @stability unstable
 * @category files
 * @since 4.1.8
 */
export const fromModule = (module: object): { readonly [name: string]: Test.Spec<never> } => {
  const specs: Record<string, Test.Spec<never>> = {}
  for (const [name, value] of Object.entries(module)) {
    if (Test.isSpec(value)) specs[name] = value as Test.Spec<never>
  }
  return specs
}

/**
 * Gets the specs of a test file, on a worker, the way its loader answered
 * ({@link Answer}).
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class Importer extends Context.Service<Importer, {
  readonly import: (module: Answer) => Effect.Effect<{ readonly [name: string]: Test.Spec<never> }, LoadError>
}>()("effect/testing/TestLoader/Importer") {}

const toLoadError = (specifier: string, cause: unknown): LoadError =>
  cause instanceof LoadError ? cause : new LoadError({ specifier, cause })

/**
 * Makes an {@link Importer} that gets a file as its loader answered, and keeps
 * every spec it exports ({@link fromModule}).
 *
 * **Details**
 *
 * - `External`: imports the URL with `import()`, which takes a URL or a path
 *   the runtime can import. Everything it imports loads the same way.
 * - `Code`: evaluates the code, in the format of Vite's module runner, and
 *   asks the {@link Loader} how to get each module it imports.
 *
 * A module is got once and kept, by its URL.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const makeImporter: Effect.Effect<Importer["Service"], never, Loader> = Effect.gen(function*() {
  const loader = yield* Loader
  const runPromise = Effect.runPromiseExitWith(yield* Effect.context<never>())
  const runner = ModuleRunner.make(async (specifier, importer) => {
    const exit = await runPromise(loader.load(specifier, importer))
    if (Exit.isSuccess(exit)) return exit.value
    throw Cause.squash(exit.cause)
  })
  return Importer.of({
    import: (module) =>
      Effect.tryPromise({
        try: () => runner.import(module),
        catch: (cause) => toLoadError(module.url, cause)
      }).pipe(Effect.map(fromModule))
  })
})

/**
 * An {@link Importer} that gets files as {@link makeImporter} does.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerImport: Layer.Layer<Importer, never, Loader> = Layer.effect(Importer, makeImporter)
