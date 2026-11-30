/**
 * The command line of the test runner: finds the configuration, discovers the
 * files of its projects, and runs or lists them.
 *
 * **Details**
 *
 * - The configuration is the default export of the first `test.config.ts`
 *   (or `.mts`, `.js`, `.mjs`) found from the working directory upwards, or
 *   the file given with `--config`. Its directory is the root its projects
 *   select files below. Without one, {@link defaultConfig} runs every
 *   `*.test.ts` file below the working directory, outside `node_modules` and
 *   `.git`.
 * - Arguments keep the files whose path, relative to the root, contains one of
 *   them. `--project` keeps the files of the projects named, and `--name`,
 *   `--tag` and `--exclude-tag` select the tests that run
 *   (`TestExecutor.Selection`).
 * - Results are written with `TestReporter.console`. The exit code is 0 when
 *   nothing failed, 1 when a test, suite or file failed ({@link TestsFailed}),
 *   and 2 when the configuration or arguments are wrong ({@link UsageError}).
 * - {@link run} is the command as a function, and {@link command} is the
 *   command, built with `effect/cli`. Both need the `TestRunner.Workers` that
 *   spawn the workers, such as `NodeTestRunner.layerWorkers`.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Argument from "effect/cli/Argument"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import * as Console from "effect/Console"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as PathFilter from "effect/PathFilter"
import type { PlatformError } from "effect/PlatformError"
import * as Runtime from "effect/Runtime"
import * as TestConfig from "effect/testing/TestConfig"
import type * as TestExecutor from "effect/testing/TestExecutor"
import * as TestReporter from "effect/testing/TestReporter"
import * as TestRunner from "effect/testing/TestRunner"

/**
 * The names of a configuration file, in the order they are looked for in each
 * directory.
 *
 * @stability unstable
 * @category configuration
 * @since 4.1.8
 */
export const configFileNames: ReadonlyArray<string> = [
  "test.config.ts",
  "test.config.mts",
  "test.config.js",
  "test.config.mjs"
]

/**
 * The configuration used when there is no configuration file: one project
 * that runs every `*.test.ts` file below the working directory, outside
 * `node_modules` and `.git` (`TestConfig.ignored`), each on a worker thread of
 * its own.
 *
 * @stability unstable
 * @category configuration
 * @since 4.1.8
 */
export const defaultConfig: TestConfig.Config = {
  projects: [{ name: "default", files: PathFilter.restrict("**/*.test.ts", TestConfig.ignored) }]
}

/**
 * Finds the first configuration file ({@link configFileNames}) in `directory`
 * or one of its ancestors.
 *
 * @stability unstable
 * @category configuration
 * @since 4.1.8
 */
export const findConfig = (
  directory: string
): Effect.Effect<Option.Option<string>, PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    let current = path.resolve(directory)
    while (true) {
      for (const name of configFileNames) {
        const file = path.join(current, name)
        if (yield* fs.exists(file)) return Option.some(file)
      }
      const parent = path.dirname(current)
      if (parent === current) return Option.none()
      current = parent
    }
  })

/**
 * Tests, suites or files failed. Exits with code 1, without logging: the
 * reporter has written the failures.
 *
 * @stability unstable
 * @category errors
 * @since 4.1.8
 */
export class TestsFailed extends Data.TaggedError("TestsFailed")<{ readonly failed: number }> {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
  override get message(): string {
    return `${this.failed} failed`
  }
}

/**
 * The configuration or the arguments are wrong, or they select no test files.
 * Exits with code 2. {@link command} writes its message to the standard
 * error, so the runtime does not log it.
 *
 * @stability unstable
 * @category errors
 * @since 4.1.8
 */
export class UsageError extends Data.TaggedError("UsageError")<{
  readonly message: string
  readonly cause?: unknown
}> {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/**
 * What to run, as the command line says it.
 *
 * **Details**
 *
 * - `cwd`: the working directory, where the configuration file is looked for.
 * - `config`: the configuration file, instead of looking for one.
 * - `filters`: keep the files whose path, relative to the root, contains one.
 * - `projects`: keep the files of these projects.
 * - `name`, `tags` and `excludeTags`: the tests that run
 *   (`TestExecutor.Selection`).
 * - `bail` and `maxWorkers`: instead of the configuration's.
 * - `list`: list the suites and tests instead of running them.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export interface Options {
  readonly cwd: string
  readonly config?: string | undefined
  readonly filters?: ReadonlyArray<string> | undefined
  readonly projects?: ReadonlyArray<string> | undefined
  readonly name?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly excludeTags?: ReadonlyArray<string> | undefined
  readonly bail?: number | undefined
  readonly maxWorkers?: number | undefined
  readonly list?: boolean | undefined
}

const nonEmpty = <A>(values: ReadonlyArray<A> | undefined): ReadonlyArray<A> | undefined =>
  values === undefined || values.length === 0 ? undefined : values

const selectionOf = (options: Options): TestExecutor.Selection | undefined => {
  const tags = nonEmpty(options.tags)
  const excludeTags = nonEmpty(options.excludeTags)
  if (options.name === undefined && tags === undefined && excludeTags === undefined) return undefined
  return {
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(tags === undefined ? {} : { tags }),
    ...(excludeTags === undefined ? {} : { excludeTags })
  }
}

const usage = (message: string) => (cause: unknown) =>
  new UsageError({ message: `${message}: ${String(cause)}`, cause })

/**
 * Runs or lists the test files of the configuration, as the command line
 * says ({@link Options}), and writes the results to the `Console`.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const run = (
  options: Options
): Effect.Effect<void, TestsFailed | UsageError, FileSystem.FileSystem | Path.Path | TestRunner.Workers> =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    const configFile = options.config !== undefined
      ? Option.some(path.resolve(options.cwd, options.config))
      : yield* Effect.mapError(findConfig(options.cwd), usage("could not look for a configuration file"))
    const config = Option.isSome(configFile)
      ? yield* Effect.mapError(TestConfig.load(configFile.value), usage(`invalid configuration ${configFile.value}`))
      : defaultConfig
    const root = Option.isSome(configFile) ? path.dirname(configFile.value) : path.resolve(options.cwd)

    const projects = nonEmpty(options.projects)
    for (const name of projects ?? []) {
      if (!config.projects.some((project) => project.name === name)) {
        return yield* new UsageError({ message: `there is no project named "${name}"` })
      }
    }
    const filters = nonEmpty(options.filters)
    const select = selectionOf(options)
    const jobs = (yield* Effect.mapError(TestConfig.jobs(config, { root }), usage("could not discover test files")))
      .filter((job) =>
        (projects === undefined || projects.includes(job.project!)) &&
        (filters === undefined || filters.some((filter) => path.relative(root, job.file).includes(filter)))
      )
      .map((job): TestRunner.Job =>
        select === undefined ? job : { ...job, run: { ...job.run, select: { ...job.run?.select, ...select } } }
      )
    if (jobs.length === 0) {
      return yield* new UsageError({ message: "no test files found" })
    }

    const maxWorkers = options.maxWorkers ?? config.maxWorkers
    if (options.list === true) {
      const listed = yield* Effect.mapError(TestRunner.list(jobs, { select, maxWorkers }), usage("could not list"))
      for (const { file, nodes } of listed) {
        for (const node of nodes) {
          if (node._tag === "Test") yield* Console.log(`${path.relative(root, file)} › ${node.labels.join(" › ")}`)
        }
      }
      return
    }

    const reporter = yield* TestReporter.console({ root })
    const summary = yield* TestReporter.run(jobs, [reporter], { maxWorkers, bail: options.bail ?? config.bail })
    if (summary.failed > 0) {
      return yield* new TestsFailed({ failed: summary.failed })
    }
  })

/**
 * The `effect-test` command, which reads its {@link Options} from the command
 * line and runs them ({@link run}) in the working directory.
 *
 * @stability unstable
 * @category commands
 * @since 4.1.8
 */
export const command = Command.make("effect-test", {
  filters: Argument.String("filter").pipe(
    Argument.withDescription("Run only the files whose path contains one of these"),
    Argument.variadic()
  ),
  config: Flag.String("config").pipe(
    Flag.withDescription("The configuration file, instead of the first test.config.ts found upwards"),
    Flag.optional
  ),
  projects: Flag.String("project").pipe(Flag.withDescription("Run only the files of this project"), Flag.atLeast(0)),
  name: Flag.String("name").pipe(Flag.withDescription("Run only the tests whose name contains this"), Flag.optional),
  tags: Flag.String("tag").pipe(Flag.withDescription("Run only the tests with one of these tags"), Flag.atLeast(0)),
  excludeTags: Flag.String("exclude-tag").pipe(
    Flag.withDescription("Do not run the tests with this tag"),
    Flag.atLeast(0)
  ),
  bail: Flag.Int("bail").pipe(Flag.withDescription("Start no new file after this many failures"), Flag.optional),
  maxWorkers: Flag.Int("max-workers").pipe(Flag.withDescription("How many workers run at once"), Flag.optional),
  list: Flag.Boolean("list").pipe(
    Flag.withDescription("List the tests instead of running them"),
    Flag.withDefault(false)
  )
}, (input) =>
  Effect.flatMap(Path.Path, (path) =>
    run({
      cwd: path.resolve("."),
      config: Option.getOrUndefined(input.config),
      filters: input.filters,
      projects: input.projects,
      name: Option.getOrUndefined(input.name),
      tags: input.tags,
      excludeTags: input.excludeTags,
      bail: Option.getOrUndefined(input.bail),
      maxWorkers: Option.getOrUndefined(input.maxWorkers),
      list: input.list
    }).pipe(
      Effect.tapError((error) =>
        error._tag === "UsageError" ? Console.error(`effect-test: ${error.message}`) : Effect.void
      )
    )))
