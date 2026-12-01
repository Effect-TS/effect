/**
 * Discovers what a project runs, on the host, before the run starts: its
 * {@link Entry}s, each the module of a job.
 *
 * **Details**
 *
 * - A {@link Discovery} lists entries below the root of a project. {@link files}
 *   lists the files a `PathFilter` selects, and {@link make} lists whatever
 *   an `Effect` finds, such as the examples in Markdown files or the
 *   operations of an API description.
 * - An entry's `id` is what the project's loader loads for its job
 *   (`TestLoader.Loader`): the path of a test file, or anything the loader
 *   understands. `file` is the file it comes from, when there is one, which
 *   filters and reporters show.
 * - Discovery pairs with a loader: entries that are not modules a worker can
 *   import need a loader that answers them (`TestLoader.Code`).
 *
 * **Example** (A project of the examples of Markdown files)
 *
 * ```ts
 * import { Effect, FileSystem } from "effect"
 * import { TestDiscovery } from "effect/testing"
 *
 * // Markdown files with a runnable example, each the entry of a job
 * const examples = TestDiscovery.make((root) =>
 *   Effect.gen(function*() {
 *     const fs = yield* FileSystem.FileSystem
 *     const found = []
 *     for (const file of yield* fs.glob("**\/*.md", { root })) {
 *       const path = `${root}/${file}`
 *       if ((yield* fs.readFileString(path)).includes("```ts test")) {
 *         found.push({ id: path, file: path })
 *       }
 *     }
 *     return found
 *   })
 * )
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Effect from "../Effect.ts"
import * as FileSystem from "../FileSystem.ts"
import * as Path from "../Path.ts"
import type * as PathFilter from "../PathFilter.ts"
import * as Predicate from "../Predicate.ts"
import * as Schema from "../Schema.ts"

const TypeId = "~effect/testing/TestDiscovery"

/**
 * Something a project runs: the module of a job.
 *
 * **Details**
 *
 * - `id` is what the project's loader loads (`TestLoader.Loader`), such as
 *   the absolute path of a test file. Ids are unique in a run, across
 *   projects.
 * - `file` is the absolute path of the file it comes from, when there is one.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Entry {
  readonly id: string
  readonly file?: string | undefined
}

/**
 * A discovery failed, such as when a directory could not be read.
 *
 * @stability unstable
 * @category errors
 * @since 4.1.8
 */
export class DiscoveryError extends Schema.TaggedError<DiscoveryError>("effect/testing/TestDiscovery/DiscoveryError")(
  "DiscoveryError",
  { root: Schema.String, cause: Schema.Defect({ includeStack: true }) }
) {
  override get message(): string {
    return `could not discover the tests below ${this.root}`
  }
}

/**
 * Lists the entries of a project below `root`, an absolute path.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Discovery {
  readonly [TypeId]: typeof TypeId
  readonly discover: (
    root: string
  ) => Effect.Effect<ReadonlyArray<Entry>, DiscoveryError, FileSystem.FileSystem | Path.Path>
}

/**
 * Checks whether a value is a {@link Discovery}.
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isDiscovery = (u: unknown): u is Discovery => Predicate.hasProperty(u, TypeId)

/**
 * Creates a {@link Discovery} from a function of the root of a project. Its
 * failures become a {@link DiscoveryError}.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const make = <E>(
  discover: (root: string) => Effect.Effect<ReadonlyArray<Entry>, E, FileSystem.FileSystem | Path.Path>
): Discovery => ({
  [TypeId]: TypeId,
  discover: (root) =>
    Effect.mapError(
      discover(root),
      (cause) => cause instanceof DiscoveryError ? cause : new DiscoveryError({ root, cause })
    )
})

/**
 * Discovers the files `input` selects below the root of a project, as any
 * `PathFilter.Input`, sorted by path: each is the entry of a job, by its
 * absolute path.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const files = (input: PathFilter.Input): Discovery =>
  make((root) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const found = yield* fs.glob(input, { root })
      return found.map((relative) => {
        const file = path.join(root, relative)
        return { id: file, file }
      })
    })
  )
