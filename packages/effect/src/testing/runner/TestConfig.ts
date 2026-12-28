/**
 * The configuration of a test run: its projects, each a selection of test files
 * and what they need, and the limits of the run. {@link jobs} discovers what
 * every project runs, as `TestRunner.Job`s.
 *
 * A configuration file, such as `etest.config.ts`, holds a configuration as
 * its default export: {@link find} finds the file of a directory and
 * {@link load} loads it.
 *
 * **Example** (A configuration with two projects)
 *
 * ```ts
 * // etest.config.ts
 * import { type Layer, PathFilter } from "effect"
 * import { TestConfig, type TestRunner } from "effect/testing/runner"
 *
 * // workers of a platform, such as child processes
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
 * @since 4.3.0
 */
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as FileSystem from "../../FileSystem.ts"
import * as Layer from "../../Layer.ts"
import * as Option from "../../Option.ts"
import * as Path from "../../Path.ts"
import * as PathFilter from "../../PathFilter.ts"
import type * as PlatformError from "../../PlatformError.ts"
import * as Predicate from "../../Predicate.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import * as Struct from "../../Struct.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as TestSettings from "../TestSettings.ts"
import * as TestSnapshot from "../TestSnapshot.ts"
import * as TestDiscovery from "./TestDiscovery.ts"
import * as TestExecutor from "./TestExecutor.ts"
import type * as TestLoader from "./TestLoader.ts"
import * as TestRegression from "./TestRegression.ts"
import type * as TestRunner from "./TestRunner.ts"

const isRule = (u: unknown): u is PathFilter.Rule =>
  Predicate.hasProperty(u, "_tag") && (u._tag === "Include" || u._tag === "Exclude") &&
  Predicate.hasProperty(u, "matcher") &&
  Predicate.hasProperty(u.matcher, "match") && typeof u.matcher.match === "function" &&
  (!Predicate.hasProperty(u.matcher, "matchesBelow") || u.matcher.matchesBelow === undefined ||
    typeof u.matcher.matchesBelow === "function") &&
  Predicate.hasProperty(u, "directoryOnly") && typeof u.directoryOnly === "boolean" &&
  Predicate.hasProperty(u, "scope") && Array.isArray(u.scope) && u.scope.every((part) => typeof part === "string") &&
  Predicate.hasProperty(u, "subtree") &&
  (u.subtree === "self" || u.subtree === "inherit" || (u._tag === "Exclude" && u.subtree === "barrier"))

// Module imports are cached. A second load can see the very same exhausted iterator.
const iterators = new WeakMap<Iterable<unknown>, ReadonlyArray<unknown> | null>()
const materialize = (input: Iterable<unknown>): ReadonlyArray<unknown> | null => {
  if (Array.isArray(input)) return input
  const cached = iterators.get(input)
  if (cached !== undefined) return cached
  let items: ReadonlyArray<unknown> | null
  try {
    items = Array.from(input)
  } catch {
    items = null
  }
  if (Predicate.hasProperty(input, "next")) iterators.set(input, items)
  return items
}

const Files = Schema.declareConstructor<PathFilter.Input>()(
  [],
  () => (input, ast, options) => {
    if (typeof input === "string" || PathFilter.isPathFilter(input)) return Effect.succeed(input)
    if (Predicate.isIterable(input)) {
      const items = materialize(input)
      if (items !== null && items.every((item) => typeof item === "string" || isRule(item))) {
        return Effect.succeed(items)
      }
    }
    return Effect.fail(new SchemaIssue.InvalidType(ast, input, options))
  },
  { expected: "a PathFilter input: a pattern, a list of patterns and rules, or a PathFilter" }
)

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

const isPlainRecord = (u: unknown): u is Record<string, unknown> => {
  if (typeof u !== "object" || u === null || Array.isArray(u)) return false
  const proto = Object.getPrototypeOf(u)
  return proto === Object.prototype || proto === null
}

/**
 * How snapshots are stored for a project or configuration.
 *
 * **Details**
 *
 * - `true`: uses `TestSnapshot.layerFileSystem` for each test file (default).
 * - `false`: disables snapshots (no store is attached).
 * - `TestSnapshot.FileSystemOptions`: uses `TestSnapshot.layerFileSystem` with
 *   custom `path` or `directory` resolvers.
 * - `(file: string) => Layer.Layer<never, unknown>`: builds a custom store
 *   layer per entry (for example `() => TestSnapshot.layerMemory(...)`).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Snapshots =
  | boolean
  | TestSnapshot.FileSystemOptions
  | ((file: string) => Layer.Layer<never, unknown>)

const isSnapshots = (u: unknown): u is Snapshots => {
  if (typeof u === "boolean" || typeof u === "function") return true
  if (!isPlainRecord(u)) return false
  for (const key of Object.keys(u)) {
    if (key !== "path" && key !== "directory") return false
    const value = u[key]
    if (value !== undefined && typeof value !== "function") return false
  }
  return true
}

/**
 * Schema for {@link Snapshots}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Snapshots = Schema.declare(isSnapshots, {
  expected: "a boolean, TestSnapshot.FileSystemOptions, or a (file: string) => Layer function"
})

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
 * - `snapshots`: how snapshots are stored for the project ({@link Snapshots}),
 *   overriding the configuration's `snapshots` when defined.
 * - `regressions`: read saved cases from a dedicated configuration-relative directory.
 * - `isolate`: each file gets a worker of its own. On by default.
 * - `run` and `timeout`: the options its files run with, and how long one may
 *   take.
 * - `settings`: the settings its tests start with (`TestSettings`), over the
 *   configuration's, setting by setting.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Project = Schema.Struct({
  name: Schema.String,
  root: Schema.optional(Schema.String),
  files: Schema.optional(Files),
  discover: Schema.optional(Discover),
  workers: Schema.optional(WorkersLayer),
  isolate: Schema.optional(Schema.Boolean),
  loader: Schema.optional(LoaderLayer),
  snapshots: Schema.optional(Snapshots),
  regressions: Schema.optional(Schema.Struct({
    directory: Schema.NonEmptyString,
    readOnly: Schema.optional(Schema.Boolean)
  })),
  run: Schema.optional(TestExecutor.RunOptions.mapFields(Struct.omit(["settings", "checkReplay", "regressions"]))),
  timeout: Schema.optional(Schema.DurationFromString),
  settings: Schema.optional(TestSettings.Overrides)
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
 * @since 4.3.0
 */
export interface Project extends Schema.Schema.Type<typeof Project> {}

/**
 * The configuration of a test run.
 *
 * **Details**
 *
 * - `projects`: the projects whose files run.
 * - `workers` and `loader`: the layers for projects that don't name their own.
 * - `snapshots`: how snapshots are stored for projects that don't name their
 *   own ({@link Snapshots}). Defaults to `true` (file-backed store per test
 *   file).
 * - `maxWorkers` and `bail`: the limits of the run.
 * - `failOnNoTests`: a file that defines no tests fails. On by default.
 * - `settings`: the settings every test starts with (`TestSettings`). A
 *   project's `settings` win over them, setting by setting.
 * - `annotations`: the annotations reporters show, besides the built-in ones.
 *   Only annotations listed here can be read on the host.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Config = Schema.Struct({
  projects: Schema.Array(Project).check(Schema.makeFilter((projects) => {
    const names = new Set<string>()
    const directories = new Set<string>()
    for (const { name, regressions } of projects) {
      if (regressions) {
        if (directories.has(regressions.directory)) return "each project needs a separate regression directory"
        directories.add(regressions.directory)
      }
      if (names.has(name)) return `the project name "${name}" is used more than once`
      names.add(name)
    }
    return undefined
  })),
  workers: Schema.optional(WorkersLayer),
  loader: Schema.optional(LoaderLayer),
  snapshots: Schema.optional(Snapshots),
  maxWorkers: Schema.optional(Schema.Union([Schema.Int.check(Schema.isGreaterThan(0)), Schema.Literal("unbounded")])),
  bail: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  failOnNoTests: Schema.optional(Schema.Boolean),
  settings: Schema.optional(TestSettings.Overrides),
  annotations: Schema.optional(Schema.Array(Annotation))
})

/**
 * The configuration of a test run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Config extends Schema.Schema.Type<typeof Config> {}

/**
 * A configuration as it is written, before it is validated.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Input = typeof Config.Encoded

/**
 * Returns a configuration as it is written, typed as one.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make = (input: Input): Input => input

/**
 * Validates a configuration as it is written.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const decode: (input: unknown) => Effect.Effect<Config, Schema.SchemaError> = Schema.decodeUnknownEffect(
  Config
)

// -----------------------------------------------------------------------------
// Configuration files
// -----------------------------------------------------------------------------

/**
 * The names of a configuration file, in the order {@link find} looks for
 * them in a directory.
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
 */
export const fileNames: ReadonlyArray<string> = [
  "etest.config.ts",
  "etest.config.mts",
  "etest.config.js",
  "etest.config.mjs"
]

/**
 * Finds the configuration file of a directory: the first of
 * {@link fileNames} that exists in `directory`, or else in its parent, and
 * so on up to the root of the file system. Returns its absolute path, or
 * `Option.none()` when there is none.
 *
 * **Example** (Finding and loading the configuration of the current directory)
 *
 * ```ts
 * import { Effect, Option } from "effect"
 * import { TestConfig } from "effect/testing/runner"
 *
 * const program = Effect.gen(function*() {
 *   const file = yield* TestConfig.find(".")
 *   if (Option.isNone(file)) return yield* Effect.die("no configuration file")
 *   return yield* TestConfig.load(file.value)
 * })
 * ```
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
 */
export const find = Effect.fnUntraced(function*(
  directory: string
): Effect.fn.Return<Option.Option<string>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  let current = path.resolve(directory)
  while (true) {
    for (const name of fileNames) {
      const file = path.join(current, name)
      if (yield* fs.exists(file)) return Option.some(file)
    }
    const parent = path.dirname(current)
    if (parent === current) return Option.none()
    current = parent
  }
})

/**
 * A configuration file could not be loaded ({@link load}).
 *
 * **Details**
 *
 * `reason` says why:
 *
 * - `"ImportFailed"`: importing the file failed, such as for a file that does
 *   not exist or throws when it is evaluated; `cause` is what it failed with.
 * - `"NoDefaultExport"`: the file has no default export.
 * - `"Invalid"`: its default export is not a valid configuration; `cause` is
 *   the `Schema.SchemaError`, whose message names the offending field.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class ConfigFileError
  extends Schema.TaggedError<ConfigFileError>("effect/testing/runner/TestConfig/ConfigFileError")(
    "ConfigFileError",
    {
      file: Schema.String,
      reason: Schema.Literals(["ImportFailed", "NoDefaultExport", "Invalid"]),
      cause: Schema.optional(Schema.Defect({ includeStack: true }))
    }
  )
{
  override get message(): string {
    const cause = this.cause instanceof Error ? this.cause.message : String(this.cause)
    switch (this.reason) {
      case "ImportFailed":
        return `could not import ${this.file}: ${cause}`
      case "NoDefaultExport":
        return `${this.file} has no default export: export the configuration with export default TestConfig.make({ ... })`
      case "Invalid":
        return `${this.file} does not export a valid configuration: ${cause}`
    }
  }
}

/**
 * Loads a configuration file: imports it by its file URL, takes its default
 * export, and validates it ({@link decode}). Returns the configuration as it
 * is written, with iterable file rules materialized for reuse, or fails with
 * a {@link ConfigFileError}.
 *
 * **Details**
 *
 * The default export of the file is the configuration, written with
 * {@link make}. The runtime imports it as it imports any module, so a
 * TypeScript file needs a runtime that runs TypeScript, such as Node with
 * type stripping, Bun or Deno. A relative `file` is resolved against the
 * current directory.
 *
 * **Example** (A configuration file)
 *
 * ```ts
 * // etest.config.ts
 * import { TestConfig } from "effect/testing/runner"
 *
 * export default TestConfig.make({ projects: [{ name: "unit", files: "test/**\/*.test.ts" }] })
 * ```
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
 */
export const load = Effect.fnUntraced(function*(
  file: string
): Effect.fn.Return<Input, ConfigFileError, Path.Path> {
  const path = yield* Path.Path
  const absolute = path.resolve(file)
  const failure = (reason: ConfigFileError["reason"]) => (cause?: unknown) =>
    new ConfigFileError({ file: absolute, reason, cause })
  const url = yield* Effect.mapError(path.toFileUrl(absolute), failure("ImportFailed"))
  const module: unknown = yield* Effect.tryPromise({
    try: () => import(/* @vite-ignore */ url.href),
    catch: failure("ImportFailed")
  })
  if (!Predicate.hasProperty(module, "default") || module.default === undefined) {
    return yield* failure("NoDefaultExport")()
  }
  const decoded = yield* Effect.mapError(decode(module.default), failure("Invalid"))
  const input = module.default as Input
  // Keep the encoded durations and other options exactly as written.
  if (input.projects.every((project, index) => project.files === decoded.projects[index].files)) return input
  return {
    ...input,
    projects: input.projects.map((project, index) => ({ ...project, files: decoded.projects[index].files }))
  }
})

/**
 * An entry was discovered by more than one project.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class ProjectOverlapError
  extends Schema.TaggedError<ProjectOverlapError>("effect/testing/runner/TestConfig/ProjectOverlapError")(
    "ProjectOverlapError",
    { id: Schema.String, projects: Schema.Array(Schema.String) }
  )
{
  override get message(): string {
    return `${this.id} is discovered by the projects ${this.projects.join(" and ")}; an entry belongs to one project`
  }
}

/**
 * The directories test files are rarely in: `node_modules`, `.git`, and
 * `__snapshots__`, at any depth, with everything inside them.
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
 * import { TestConfig } from "effect/testing/runner"
 *
 * const files = PathFilter.restrict("**\/*.test.ts", TestConfig.ignored)
 * PathFilter.excludes(files, "src/a.test.ts") // => false
 * PathFilter.excludes(files, "node_modules/x/a.test.ts") // => true
 * ```
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
 */
export const ignored: PathFilter.PathFilter = PathFilter.make([
  PathFilter.exclude("**/node_modules"),
  PathFilter.exclude("**/.git"),
  PathFilter.exclude("**/__snapshots__")
])

/**
 * Resolves the `TestSnapshot.Store` layer for an entry according to `config`
 * and `options.root`, or `undefined` when snapshots are disabled or cannot be
 * backed by the file system.
 *
 * **Details**
 *
 * Looks up `entry.project` in `config.projects` when present and resolves
 * `project?.snapshots ?? config.snapshots ?? true`. A function setting is
 * called with the resolved absolute file path (or `entry.id` when `entry.file`
 * is omitted). Otherwise a file-backed store (`TestSnapshot.layerFileSystem`)
 * is built for entries with a `file` path.
 *
 * @stability unstable
 * @category jobs
 * @since 4.3.0
 */
export const snapshotLayer = (
  config: Config,
  entry: {
    readonly id: string
    readonly file?: string | undefined
    readonly project?: string | undefined
  },
  options: { readonly root: string }
): Effect.Effect<Layer.Layer<never, unknown> | undefined, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const project = entry.project === undefined
      ? undefined
      : config.projects.find((candidate) => candidate.name === entry.project)
    const setting = project?.snapshots ?? config.snapshots ?? true
    if (setting === false) return undefined
    const absoluteFile = entry.file !== undefined ? path.resolve(options.root, entry.file) : undefined
    if (typeof setting === "function") return setting(absoluteFile ?? entry.id)
    if (absoluteFile === undefined) return undefined
    // Both services are already acquired. Only the file store needs a scope.
    const fsLayer = Layer.succeedContext(Context.add(Context.make(FileSystem.FileSystem, fs), Path.Path, path))
    return TestSnapshot.layerFileSystem(absoluteFile, setting === true ? undefined : setting).pipe(
      Layer.provide(fsLayer)
    )
  })

// The run options of a project's files: its own, with what the configuration
// sets for every project beneath them
const runOptionsOf = (config: Config, project: Project): TestExecutor.RunOptions | undefined => {
  const run = project.run
  const failOnNoTests = run?.failOnNoTests ?? config.failOnNoTests
  const settings = config.settings === undefined
    ? project.settings
    : TestSettings.override(config.settings, project.settings)
  if (run === undefined && failOnNoTests === undefined && settings === undefined) return undefined
  return {
    ...run,
    ...(failOnNoTests === undefined ? {} : { failOnNoTests }),
    ...(settings === undefined ? {} : { settings })
  }
}

/**
 * Discovers the entries of every project of a configuration as jobs, in
 * project order, each project's in the order its discovery lists them
 * (`TestDiscovery`), below `root`, the root of the configuration.
 *
 * **Details**
 *
 * The `id` of a job is that of its entry, which its loader loads. Its `file`
 * is the file of its entry relative to `root`, with `/` between its
 * segments, such as `"src/math.test.ts"`, so what a run reports and stores
 * about a file reads the same on another machine.
 *
 * @stability unstable
 * @category jobs
 * @since 4.3.0
 */
export const jobs = (
  config: Config,
  options: {
    readonly root: string
    readonly projects?: ReadonlyArray<string> | undefined
    readonly skipRegressions?: boolean | undefined
  }
): Effect.Effect<
  Array<TestRunner.Job>,
  TestDiscovery.DiscoveryError | ProjectOverlapError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    const base = path.resolve(options.root)
    const owners = new Map<string, string>()
    const discovered: Array<TestRunner.Job> = []
    // File-based discovery is independent between projects. Discover each
    // contiguous run of built-in projects together, while keeping custom
    // discovery effects in their declared sequence. Results are processed in
    // project order below, so ids, overlap errors and report ordering remain
    // deterministic.
    const selectedProjects = options.projects === undefined ? undefined : new Set(options.projects)
    const projectsToDiscover = selectedProjects === undefined
      ? config.projects
      : config.projects.filter((project) => selectedProjects.has(project.name))
    let projectIndex = 0
    while (projectIndex < projectsToDiscover.length) {
      const first = projectsToDiscover[projectIndex]
      let projects: ReadonlyArray<Project>
      if (first.discover !== undefined) {
        projects = [first]
      } else {
        const start = projectIndex
        while (projectIndex < projectsToDiscover.length && projectsToDiscover[projectIndex].discover === undefined) {
          projectIndex++
        }
        projects = projectsToDiscover.slice(start, projectIndex)
      }
      if (first.discover !== undefined) projectIndex++
      let projectEntries: ReadonlyArray<ReadonlyArray<TestDiscovery.Entry>>
      if (projects.length === 1) {
        projectEntries = [
          yield* (projects[0].discover ?? TestDiscovery.files(projects[0].files!)).discover(
            path.resolve(options.root, projects[0].root ?? ".")
          )
        ]
      } else {
        const results = yield* Effect.forEach(
          projects,
          (project) =>
            Effect.exit(
              (project.discover ?? TestDiscovery.files(project.files!)).discover(
                path.resolve(options.root, project.root ?? ".")
              )
            ),
          { concurrency: "unbounded" }
        )
        const entries: Array<ReadonlyArray<TestDiscovery.Entry>> = []
        for (const result of results) {
          if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause)
          entries.push(result.value)
        }
        projectEntries = entries
      }
      for (const [projectOffset, project] of projects.entries()) {
        const entries = projectEntries[projectOffset]
        const relative = (file: string) => path.relative(base, file).split(path.sep).join("/")
        let byFile: Map<string, Array<TestRegression.Case>> | undefined
        if (project.regressions && !options.skipRegressions) {
          const saved = yield* TestRegression.load({ root: base, project: project.name, ...project.regressions }).pipe(
            Effect.mapError((cause) => new TestDiscovery.DiscoveryError({ root: base, cause }))
          )
          byFile = new Map()
          const files = new Set(entries.map((entry) => entry.file && relative(entry.file)))
          for (const item of saved) {
            if (!files.has(item.file)) {
              return yield* new TestDiscovery.DiscoveryError({
                root: base,
                cause: new Error("Stale regression: missing file " + item.file)
              })
            }
            const cases = byFile.get(item.file) ?? []
            cases.push(item)
            byFile.set(item.file, cases)
          }
        }
        for (const { id, file } of entries) {
          const owner = owners.get(id)
          if (owner !== undefined) {
            return yield* new ProjectOverlapError({ id, projects: [owner, project.name] })
          }
          owners.set(id, project.name)
          const relativeFile = file === undefined ? undefined : relative(file)
          const regressions = relativeFile && byFile?.get(relativeFile)
          const snapshots = yield* snapshotLayer(
            config,
            { id, file: relativeFile, project: project.name },
            { root: base }
          )
          discovered.push({
            id,
            file: relativeFile,
            project: project.name,
            workers: project.workers ?? config.workers,
            isolate: project.isolate,
            loader: project.loader ?? config.loader,
            ...(snapshots === undefined ? {} : { snapshots }),
            run: regressions ? { ...runOptionsOf(config, project), regressions } : runOptionsOf(config, project),
            timeout: project.timeout
          })
        }
      }
    }
    return discovered
  })
