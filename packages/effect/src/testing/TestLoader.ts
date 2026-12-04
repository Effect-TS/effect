/**
 * Loads the modules of test files. On the host, the {@link Loader} answers how
 * a worker gets each module: by importing it natively ({@link Native}) or by
 * fetching it from the host ({@link Fetch}). On a worker, an {@link Importer}
 * gets each test file as its loader answered, and a file's specs are its
 * default export, its root suite ({@link fromModule}).
 *
 * **Example** (A loader that fetches some modules from the host)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { TestLoader } from "effect/testing"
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
 * @since 4.1.8
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Inspectable from "../Inspectable.ts"
import * as Layer from "../Layer.ts"
import * as Schema from "../Schema.ts"
import * as Test from "./Test.ts"
import * as TestFailure from "./TestFailure.ts"

const InvalidSpecMarker = "~effect/testing/TestFailure/InvalidSpec"
const LoadErrorMarker = "~effect/testing/TestLoader/LoadError"

/**
 * The worker imports the module at `url` with its own module loader, such as
 * `import()`, and so everything it imports.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export const Native = Schema.TaggedStruct("Native", { url: Schema.String })

/**
 * The worker imports the module at `url` with its own module loader.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export interface Native extends Schema.Schema.Type<typeof Native> {}

/**
 * The worker gets the module at `url` from the host: `code` is the module,
 * and the worker asks the host for each module it imports.
 *
 * **Details**
 *
 * Workers cannot evaluate fetched modules yet: a file answered with `Fetch`
 * fails to load.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export const Fetch = Schema.TaggedStruct("Fetch", { url: Schema.String, code: Schema.String })

/**
 * The worker gets the module at `url` from the host.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export interface Fetch extends Schema.Schema.Type<typeof Fetch> {}

/**
 * How a worker gets a module: {@link Native} or {@link Fetch}.
 *
 * @stability unstable
 * @category answers
 * @since 4.1.8
 */
export const Answer = Schema.Union([Native, Fetch])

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
  cause: TestFailure.FailureFromUnknown
}) {
  /**
   * Marks this value as a load error for failure classification.
   *
   * @stability unstable
   * @since 4.1.8
   */
  readonly [LoadErrorMarker] = LoadErrorMarker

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
 * The default {@link Loader}: every module is {@link Native}, so workers
 * import test files with their own module loader, as `import()` takes them.
 *
 * @stability unstable
 * @category loaders
 * @since 4.1.8
 */
export const native: Loader["Service"] = Loader.of({
  load: (specifier) => Effect.succeed(Native.make({ url: specifier }))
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
export const fromModule = (module: object): Test.Root => {
  const specs: unknown = (module as { readonly default?: unknown }).default
  if (Test.isRoot(specs)) return specs
  const error = new TypeError("The default export of a test file must be made by Test.root")
  Object.defineProperty(error, InvalidSpecMarker, {
    value: {
      rule: "DefaultExport",
      given: Test.isSpec(specs) ? `a ${specs._tag}` : Inspectable.toStringUnknown(specs)
    },
    enumerable: false,
    configurable: true
  })
  throw error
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
  readonly import: (module: Answer) => Effect.Effect<Test.Root, LoadError>
}>()("effect/testing/TestLoader/Importer") {}

const notEvaluated = (module: Fetch): LoadError =>
  new LoadError({ specifier: module.url, cause: new Error("Workers cannot evaluate fetched modules yet") })

/**
 * Makes an {@link Importer} that gets a file as its loader answered, and keeps
 * its root suite ({@link fromModule}). A file without one fails to load.
 *
 * **Details**
 *
 * - `Native`: imports the URL with `import()`, which takes a URL or a path
 *   the runtime can import. Everything it imports loads the same way.
 * - `Fetch`: fails to load, as workers cannot evaluate fetched modules yet.
 *   They will ask the {@link Loader} for each module a fetched one imports.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const makeImporter: Effect.Effect<Importer["Service"], never, Loader> = Effect.gen(function*() {
  // what fetched modules import, once workers evaluate them
  yield* Loader
  return Importer.of({
    import: (module) =>
      module._tag === "Fetch" ? Effect.fail(notEvaluated(module)) : Effect.tryPromise({
        try: async () => fromModule(await import(/* @vite-ignore */ module.url)),
        catch: (cause) => new LoadError({ specifier: module.url, cause })
      })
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
