/**
 * The configuration of a test run: its projects, each a selection of test files
 * and what they need, and the limits of the run. {@link jobs} discovers what
 * every project runs, as `TestRunner.Job`s.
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
import * as Struct from "../Struct.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestDiscovery from "./TestDiscovery.ts"
import * as TestExecutor from "./TestExecutor.ts"
import type * as TestLoader from "./TestLoader.ts"
import type * as TestRunner from "./TestRunner.ts"
import * as TestSettings from "./TestSettings.ts"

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
 * - `name`: unique; shown in reports.
 * - `root`: the directory files are selected below, relative to the
 *   configuration.
 * - `files` or `discover`: what the project runs, as a `PathFilter` input or a
 *   `TestDiscovery.Discovery`.
 * - `workers` and `loader`: the layers of the workers files run on and of the
 *   loader of their modules, the configuration's by default.
 * - `isolate`: each file gets a worker of its own. On by default.
 * - `run` and `timeout`: the options its files run with, and how long one may
 *   take.
 * - `settings`: the settings its tests start with (`TestSettings`), over the
 *   configuration's, setting by setting.
 * - `env`: environment variables its tests read (`TestSystem`), over the
 *   configuration's, variable by variable.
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
  run: Schema.optional(TestExecutor.RunOptions.mapFields(Struct.omit(["settings", "env"]))),
  timeout: Schema.optional(Schema.DurationFromString),
  settings: Schema.optional(TestSettings.Overrides),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String))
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
 * - `workers` and `loader`: the layers for projects that don't name their own.
 * - `maxWorkers` and `bail`: the limits of the run.
 * - `failOnNoTests`: a file that defines no tests fails. On by default.
 * - `settings`: the settings every test starts with (`TestSettings`). A
 *   project's `settings` win over them, setting by setting.
 * - `env`: environment variables every test reads, over those of the
 *   process (`TestSystem`). A project's `env` wins over them.
 * - `annotations`: the annotations reporters show, besides the built-in ones.
 *   Only annotations listed here can be read on the host.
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
  settings: Schema.optional(TestSettings.Overrides),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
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

// The run options of a project's files: its own, with what the configuration
// sets for every project beneath them
const runOptionsOf = (config: Config, project: Project): TestExecutor.RunOptions | undefined => {
  const run = project.run
  const failOnNoTests = run?.failOnNoTests ?? config.failOnNoTests
  const settings = config.settings === undefined && project.settings === undefined
    ? undefined
    : { ...config.settings, ...project.settings }
  const env = config.env === undefined && project.env === undefined ? undefined : { ...config.env, ...project.env }
  if (run === undefined && failOnNoTests === undefined && settings === undefined && env === undefined) {
    return undefined
  }
  return {
    ...run,
    ...(failOnNoTests === undefined ? {} : { failOnNoTests }),
    ...(settings === undefined ? {} : { settings }),
    ...(env === undefined ? {} : { env })
  }
}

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
          run: runOptionsOf(config, project),
          timeout: project.timeout
        })
      }
    }
    return discovered
  })
