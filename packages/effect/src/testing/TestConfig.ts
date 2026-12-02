/**
 * The configuration of a test run: projects, each a selection of test files
 * with what its files need, and the limits of the run.
 *
 * **Details**
 *
 * - A {@link Project} selects files below its `root` with a `PathFilter`
 *   input (`files`), or discovers what it runs some other way
 *   (`discover`, a `TestDiscovery.Discovery`), and says what its jobs need:
 *   the layer of the workers they run on (`TestRunner.Workers`), whether each
 *   needs a worker of its own, the layer of the loader of their modules
 *   (`TestLoader.Loader`), the options they run with, and how long one may
 *   take. Compose `files` with `PathFilter`, such as restricting it with
 *   {@link ignored} to leave out `node_modules` and `.git`.
 * - {@link jobs} discovers the entries of every project as
 *   `TestRunner.Job`s. An entry may belong to one project only. Run them with
 *   `TestRunner.run`, within the limits of the configuration (`maxWorkers`,
 *   `bail`).
 * - A configuration is data, validated with the {@link Config} schema, so it
 *   can come from a module ({@link load}), a file or a command line.
 *
 * **Example** (A configuration with two projects)
 *
 * ```ts
 * import { type Layer, PathFilter } from "effect"
 * import { TestConfig, type TestRunner } from "effect/testing"
 *
 * // such as NodeTestRunner.layerProcesses
 * declare const processes: Layer.Layer<TestRunner.Workers>
 *
 * export default TestConfig.make({
 *   projects: [
 *     { name: "unit", files: PathFilter.restrict("**\/*.test.ts", TestConfig.ignored) },
 *     {
 *       name: "integration",
 *       root: "test",
 *       files: ["**\/*.test.ts", "!fixtures/**"],
 *       workers: processes,
 *       timeout: "1 minute"
 *     }
 *   ],
 *   bail: 10
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Effect from "../Effect.ts"
import type * as FileSystem from "../FileSystem.ts"
import * as Layer from "../Layer.ts"
import * as Path from "../Path.ts"
import * as PathFilter from "../PathFilter.ts"
import * as Predicate from "../Predicate.ts"
import * as Schema from "../Schema.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestDiscovery from "./TestDiscovery.ts"
import * as TestExecutor from "./TestExecutor.ts"
import type * as TestLoader from "./TestLoader.ts"
import type * as TestRunner from "./TestRunner.ts"

const isRule = (u: unknown): u is PathFilter.Rule =>
  Predicate.hasProperty(u, "_tag") && (u._tag === "Include" || u._tag === "Exclude") &&
  Predicate.hasProperty(u, "matcher")

const isFilesInput = (u: unknown): u is PathFilter.Input =>
  typeof u === "string" || PathFilter.isPathFilter(u) ||
  (Predicate.isIterable(u) && Array.from(u).every((item) => typeof item === "string" || isRule(item)))

// The files of a project, as any PathFilter input
const Files = Schema.declare(isFilesInput, {
  expected: "a PathFilter input: a pattern, a list of patterns and rules, or a PathFilter"
})

// How a project discovers what it runs
const Discover = Schema.declare(TestDiscovery.isDiscovery, { expected: "a TestDiscovery.Discovery" })

const Annotation = Schema.declare(
  (u: unknown): u is TestAnnotation.TestAnnotation<any> => TestAnnotation.isTestAnnotation(u),
  { expected: "a TestAnnotation" }
)

// The layer of a loader, built on the host when a file first needs it
const LoaderLayer = Schema.declare(
  (u: unknown): u is Layer.Layer<TestLoader.Loader, unknown> => Layer.isLayer(u),
  { expected: "a Layer of TestLoader.Loader" }
)

// The layer of the workers files run on, built on the host when a file first needs it
const WorkersLayer = Schema.declare(
  (u: unknown): u is Layer.Layer<TestRunner.Workers, unknown> => Layer.isLayer(u),
  { expected: "a Layer of TestRunner.Workers" }
)

/**
 * A selection of test files and what they need.
 *
 * **Details**
 *
 * - `name`: names the project in what it reports. Names are unique.
 * - `root`: the directory files are selected below, relative to the root of
 *   the configuration. The root of the configuration by default.
 * - `files`: the files of the project, relative to `root`, as any
 *   `PathFilter.Input`: a pattern such as `"**\/*.test.ts"`, a list of
 *   patterns and rules (`"!"` excludes), or a `PathFilter`. Nothing is
 *   excluded unless it says so; restrict it with {@link ignored} to leave out
 *   `node_modules` and `.git`. The same as `discover:
 *   TestDiscovery.files(files)`.
 * - `discover`: how the project discovers what it runs, below `root`, when
 *   it is not files (`TestDiscovery.Discovery`). A project has either
 *   `files` or `discover`.
 * - `workers`: the layer of the workers its files run on
 *   (`TestRunner.Workers`), such as `NodeTestRunner.layerProcesses`. The
 *   configuration's `workers` by default, else the workers the run is
 *   given. Shared as layers are, like `loader`.
 * - `isolate`: each file gets a worker of its own. On by default; turn it off
 *   to let files share workers.
 * - `loader`: the layer of the loader that answers how workers get its files
 *   and the modules they import (`TestLoader.Loader`). The configuration's
 *   `loader` by default, else `TestLoader.native`. Layers are built on the
 *   host, when a file first needs them, and shared as layers are: projects
 *   with the same layer share one loader for the whole run (`Layer.fresh`
 *   opts out).
 * - `run`: the options its files run with (`TestExecutor.RunOptions`).
 * - `timeout`: the longest one of its files may take, such as `"30 seconds"`.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export const Project = Schema.Struct({
  name: Schema.String,
  root: Schema.optional(Schema.String),
  files: Schema.optional(Files),
  discover: Schema.optional(Discover),
  workers: Schema.optional(WorkersLayer),
  isolate: Schema.optional(Schema.Boolean),
  loader: Schema.optional(LoaderLayer),
  run: Schema.optional(TestExecutor.RunOptions),
  timeout: Schema.optional(Schema.DurationFromString)
}).check(Schema.makeFilter((project) =>
  (project.files === undefined) === (project.discover === undefined)
    ? `the project "${project.name}" needs either files or discover`
    : undefined
))

/**
 * A selection of test files and what they need.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Project extends Schema.Schema.Type<typeof Project> {}

/**
 * The configuration of a test run.
 *
 * **Details**
 *
 * - `projects`: the projects whose files run.
 * - `workers`: the layer of the workers of projects that don't say which
 *   (`TestRunner.Workers`). The workers the run is given without one.
 * - `loader`: the layer of the loader of projects that don't say which
 *   (`TestLoader.Loader`). `TestLoader.native` without one.
 * - `maxWorkers` and `bail`: the limits of the run (`TestRunner.RunOptions`).
 * - `failOnNoTests`: a file that defines no tests fails
 *   (`TestExecutor.RunOptions`). On by default; a project's `run` options can
 *   set it for its own files.
 * - `annotations`: the annotations of the tests that reporters read and show
 *   (`TestReporter.console`), besides the built-in ones. A test's
 *   annotations cross from its worker as ids and encoded values, so the
 *   host reads only those it is given here.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export const Config = Schema.Struct({
  projects: Schema.Array(Project).check(Schema.makeFilter((projects) => {
    const names = new Set<string>()
    for (const { name } of projects) {
      if (names.has(name)) return `the project name "${name}" is used more than once`
      names.add(name)
    }
    return undefined
  })),
  workers: Schema.optional(WorkersLayer),
  loader: Schema.optional(LoaderLayer),
  maxWorkers: Schema.optional(Schema.Union([Schema.Number, Schema.Literal("unbounded")])),
  bail: Schema.optional(Schema.Number),
  failOnNoTests: Schema.optional(Schema.Boolean),
  annotations: Schema.optional(Schema.Array(Annotation))
})

/**
 * The configuration of a test run.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Config extends Schema.Schema.Type<typeof Config> {}

/**
 * A configuration as it is written, before it is validated.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Input = typeof Config.Encoded

/**
 * Returns a configuration as it is written, typed as one. Use it for the
 * default export of a configuration module ({@link load}).
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const make = (input: Input): Input => input

/**
 * Validates a configuration as it is written.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const decode: (input: unknown) => Effect.Effect<Config, Schema.SchemaError> = Schema.decodeUnknownEffect(
  Config
)

/**
 * A configuration module could not be loaded, or its default export is not a
 * configuration.
 *
 * @stability unstable
 * @category errors
 * @since 4.1.8
 */
export class LoadError extends Schema.TaggedError<LoadError>("effect/testing/TestConfig/LoadError")("LoadError", {
  file: Schema.String,
  cause: Schema.Defect({ includeStack: true })
}) {
  override get message(): string {
    return `could not load the configuration ${this.file}`
  }
}

/**
 * Loads a configuration from the default export of a module, imported with
 * `import()`, and validates it.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const load = (file: string): Effect.Effect<Config, LoadError> =>
  Effect.tryPromise({
    try: () => import(/* @vite-ignore */ file),
    catch: (cause) => new LoadError({ file, cause })
  }).pipe(
    Effect.flatMap((module: { readonly default?: unknown }) => decode(module.default)),
    Effect.mapError((cause) => cause instanceof LoadError ? cause : new LoadError({ file, cause }))
  )

/**
 * An entry was discovered by more than one project.
 *
 * @stability unstable
 * @category errors
 * @since 4.1.8
 */
export class ProjectOverlapError
  extends Schema.TaggedError<ProjectOverlapError>("effect/testing/TestConfig/ProjectOverlapError")(
    "ProjectOverlapError",
    { id: Schema.String, projects: Schema.Array(Schema.String) }
  )
{
  override get message(): string {
    return `${this.id} is discovered by the projects ${this.projects.join(" and ")}; an entry belongs to one project`
  }
}

/**
 * The directories test files are rarely in: `node_modules` and `.git`, at any
 * depth, with everything inside them.
 *
 * **Details**
 *
 * Projects select only what their `files` select. Restrict `files` with this
 * filter to leave these directories out, which also keeps discovery from
 * reading them.
 *
 * **Example** (Leaving out dependencies)
 *
 * ```ts
 * import { PathFilter } from "effect"
 * import { TestConfig } from "effect/testing"
 *
 * const files = PathFilter.restrict("**\/*.test.ts", TestConfig.ignored)
 * PathFilter.excludes(files, "src/a.test.ts") // => false
 * PathFilter.excludes(files, "node_modules/x/a.test.ts") // => true
 * ```
 *
 * @stability unstable
 * @category files
 * @since 4.1.8
 */
export const ignored: PathFilter.PathFilter = PathFilter.make([
  PathFilter.exclude("**/node_modules"),
  PathFilter.exclude("**/.git")
])

/**
 * Discovers the entries of every project of a configuration as jobs, in
 * project order, each project's in the order its discovery lists them
 * (`TestDiscovery`), below `root`, the root of the configuration.
 *
 * @stability unstable
 * @category jobs
 * @since 4.1.8
 */
export const jobs = (
  config: Config,
  options: { readonly root: string }
): Effect.Effect<
  Array<TestRunner.Job>,
  TestDiscovery.DiscoveryError | ProjectOverlapError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    const owners = new Map<string, string>()
    const discovered: Array<TestRunner.Job> = []
    for (const project of config.projects) {
      const root = path.resolve(options.root, project.root ?? ".")
      const discovery = project.discover ?? TestDiscovery.files(project.files!)
      for (const { id, file } of yield* discovery.discover(root)) {
        const owner = owners.get(id)
        if (owner !== undefined) {
          return yield* new ProjectOverlapError({ id, projects: [owner, project.name] })
        }
        owners.set(id, project.name)
        discovered.push({
          id,
          file,
          project: project.name,
          workers: project.workers ?? config.workers,
          isolate: project.isolate,
          loader: project.loader ?? config.loader,
          run: config.failOnNoTests === undefined || project.run?.failOnNoTests !== undefined
            ? project.run
            : { ...project.run, failOnNoTests: config.failOnNoTests },
          timeout: project.timeout
        })
      }
    }
    return discovered
  })
