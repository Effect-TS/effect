/**
 * Loads the modules of test files, on the host: a {@link Loader} answers, for
 * each module a worker needs, how the worker gets it.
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
 * - Loaders run on the host only. Each project of a run may have its own, and
 *   one {@link Instance} of each serves the whole run: it is made when a file
 *   first needs it and closed with the run.
 *
 * **Example** (A loader that serves a module from memory)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { TestLoader } from "effect/testing"
 *
 * const inMemory = TestLoader.make(Effect.succeed({
 *   load: (specifier) =>
 *     Effect.succeed(
 *       specifier === "virtual:answer"
 *         ? TestLoader.Code.make({
 *           url: specifier,
 *           code: `__vite_ssr_exportName__("answer", () => 42)`
 *         })
 *         : TestLoader.External.make({ url: specifier })
 *     )
 * }))
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Effect from "../Effect.ts"
import * as Predicate from "../Predicate.ts"
import * as Schema from "../Schema.ts"
import type * as Scope from "../Scope.ts"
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
export type External = typeof External.Type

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
export type Code = typeof Code.Type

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
  cause: Test.FailureValue
}) {
  override get message(): string {
    return `could not load ${this.specifier}`
  }
}

/**
 * A loader of a run: answers how a worker gets a module.
 *
 * **Details**
 *
 * `specifier` is what the importer imports, or a test file when there is no
 * `importer`. `importer` is the URL of the module that imports it.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Instance {
  readonly load: (specifier: string, importer?: string | undefined) => Effect.Effect<Answer, LoadError>
}

const TypeId = "~effect/testing/TestLoader" as const

/**
 * Makes the {@link Instance} that serves a run, in the scope of the run.
 *
 * **Details**
 *
 * A loader is known by its value: projects with the same loader share its
 * instance, and workers that loaded modules with one loader are not used for
 * another.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Loader {
  readonly [TypeId]: typeof TypeId
  readonly make: Effect.Effect<Instance, LoadError, Scope.Scope>
}

/**
 * Makes a {@link Loader} from the effect that makes its {@link Instance}.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const make = (make: Effect.Effect<Instance, LoadError, Scope.Scope>): Loader => ({ [TypeId]: TypeId, make })

/**
 * Returns `true` if a value is a {@link Loader}.
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isLoader = (u: unknown): u is Loader => Predicate.hasProperty(u, TypeId)

/**
 * The default loader: every module is {@link External}, so workers import test
 * files with their own module loader, as `import()` takes them.
 *
 * @stability unstable
 * @category loaders
 * @since 4.1.8
 */
export const native: Loader = make(Effect.succeed({
  load: (specifier) => Effect.succeed(External.make({ url: specifier }))
}))
