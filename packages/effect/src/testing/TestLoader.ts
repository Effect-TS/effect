/**
 * Loads the modules of test files. On the host, the {@link Loader} answers how
 * a worker gets each module: by importing it ({@link External}) or by
 * evaluating code ({@link Code}). On a worker, an {@link Importer} gets each
 * test file as its loader answered, and a file's specs are what its default
 * export registers ({@link fromModule}).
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
import { identity } from "../Function.ts"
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
 * Builds the specs of a test file: what its default export, which
 * `Test.register` made, registers.
 *
 * **Details**
 *
 * Its other exports are not specs of the file, whatever they are. Fails as
 * building them fails, and with a `TypeError` when the default export is
 * missing or was not made by `Test.register`.
 *
 * **Example** (Running a test file)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { TestExecutor, TestLoader } from "effect/testing"
 *
 * const program = Effect.gen(function*() {
 *   const specs = yield* TestLoader.fromModule(yield* Effect.promise(() => import("./math.test.ts")))
 *   return yield* TestExecutor.run(specs)
 * })
 * ```
 *
 * @stability unstable
 * @category files
 * @since 4.1.8
 */
export const fromModule = (module: object): Effect.Effect<Test.Spec<never>, unknown> => {
  const registered: unknown = (module as { readonly default?: unknown }).default
  return Test.isRegistered(registered)
    ? registered.build
    : Effect.fail(new TypeError("The default export of a test file must be made by Test.register"))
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
  readonly import: (module: Answer) => Effect.Effect<Test.Spec<never>, LoadError>
}>()("effect/testing/TestLoader/Importer") {}

const toLoadError = (specifier: string, cause: unknown): LoadError =>
  cause instanceof LoadError ? cause : new LoadError({ specifier, cause })

/**
 * Makes an {@link Importer} that gets a file as its loader answered, and keeps
 * the specs it registers, built ({@link fromModule}). A file that registers
 * none, or fails to build them, fails to load.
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
      Effect.tryPromise({ try: () => runner.import(module), catch: identity }).pipe(
        Effect.flatMap(fromModule),
        Effect.catchCause((cause) => Effect.fail(toLoadError(module.url, Cause.squash(cause))))
      )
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
