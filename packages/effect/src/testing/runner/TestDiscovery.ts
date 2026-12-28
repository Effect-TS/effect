/**
 * Discovers what a project runs, before the run starts. {@link files} lists the
 * files a `PathFilter` selects, and {@link make} lists whatever an `Effect`
 * finds. Each {@link Entry} is the module of a job, which the project's loader
 * loads.
 *
 * **Example** (A project of the examples of Markdown files)
 *
 * ```ts
 * import { Effect, FileSystem } from "effect"
 * import { TestDiscovery } from "effect/testing/runner"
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
 * @since 4.3.0
 */
import * as Effect from "../../Effect.ts"
import * as FileSystem from "../../FileSystem.ts"
import * as Path from "../../Path.ts"
import * as PathFilter from "../../PathFilter.ts"
import * as Predicate from "../../Predicate.ts"
import * as Schema from "../../Schema.ts"

const TypeId = "~effect/testing/runner/TestDiscovery"

/**
 * Something a project runs: the module of a job.
 *
 * **Details**
 *
 * - `id` is what the project's loader loads (`TestLoader.Loader`), such as
 *   the absolute path of a test file. Ids are unique in a run, across
 *   projects.
 * - `file` is the absolute path of the file it comes from, when there is one.
 *   `TestConfig.jobs` makes it relative to the root of the configuration for
 *   the job of the entry, which is what a run reports.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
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
 * @since 4.3.0
 */
export class DiscoveryError
  extends Schema.TaggedError<DiscoveryError>("effect/testing/runner/TestDiscovery/DiscoveryError")(
    "DiscoveryError",
    { root: Schema.String, cause: Schema.Defect({ includeStack: true }) }
  )
{
  override get message(): string {
    return `could not discover the tests below ${this.root}${
      this.cause instanceof Error ? ": " + this.cause.message : ""
    }`
  }
}

/**
 * Lists the entries of a project below `root`, an absolute path.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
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
 * @since 4.3.0
 */
export const isDiscovery = (u: unknown): u is Discovery => Predicate.hasProperty(u, TypeId)

/**
 * Creates a {@link Discovery} from a function of the root of a project. Both
 * synchronous throws and failures of its Effect become a {@link DiscoveryError}.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make = <E>(
  discover: (root: string) => Effect.Effect<ReadonlyArray<Entry>, E, FileSystem.FileSystem | Path.Path>
): Discovery => ({
  [TypeId]: TypeId,
  discover: (root) => {
    const failure = (cause: unknown) => cause instanceof DiscoveryError ? cause : new DiscoveryError({ root, cause })
    return Effect.flatMap(
      Effect.try({ try: () => discover(root), catch: failure }),
      (effect) => Effect.mapError(effect, failure)
    )
  }
})

// Exclude directory entries during traversal without pruning their children.
const filesOnly = PathFilter.make([PathFilter.exclude("**", { directoryOnly: true, subtree: "self", dot: true })])

/**
 * Discovers the files `input` selects below the root of a project, as any
 * `PathFilter.Input`, sorted by path: each is the entry of a job, by its
 * absolute path. A single absolute glob must select files inside the project root.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const files = (input: PathFilter.Input): Discovery =>
  make((root) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const absolute = typeof input === "string" && path.isAbsolute(input)
      const found = yield* fs.glob(absolute ? input : PathFilter.restrict(input, filesOnly), { root })
      // Only a standalone absolute pattern bypasses the PathFilter API.
      const files = absolute
        ? yield* Effect.filter(found, (file) => Effect.map(fs.stat(file), (info) => info.type === "File"), {
          concurrency: 16
        })
        : found
      const entries: Array<Entry> = []
      for (const match of files.sort()) {
        const file = path.resolve(root, match)
        if (absolute) {
          const relative = path.relative(root, file)
          if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            return yield* new DiscoveryError({ root, cause: new Error(`File outside project root: ${file}`) })
          }
        }
        entries.push({ id: file, file })
      }
      return entries
    })
  )
