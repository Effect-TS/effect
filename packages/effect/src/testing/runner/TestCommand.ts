/**
 * The command line of a test run: {@link run} runs the files of a
 * configuration as its {@link Options} say and prints what happened, and
 * {@link make} is an `effect/cli` command that reads those options from the
 * command line. {@link makeEffect} is the same command for a configuration
 * known only when it runs, such as one loaded from a file
 * (`TestConfig.find`, `TestConfig.load`): the `etest` binary of
 * `@effect/testing` is built on it, names it `etest`, and finds
 * `etest.config.ts`. The command is named `test` unless `makeEffect` is
 * given another name, and the usage below says `test`. A script of
 * yours can be the entry instead, holding the configuration and providing
 * the platform.
 *
 * **Details**
 *
 * - Positional arguments keep files whose path contains a fragment.
 *   `--file` selects an exact path or fileless module ID. `--project` selects a project.
 * - `--name`, `--tag`, `--exclude-tag` and `--id` select tests
 *   (`TestExecutor.Selection`), and `--seed` sets the seed of every test.
 * - `--bail` and `--max-workers` override the configuration.
 * - `--update-snapshots` says how missing and mismatched snapshots are
 *   handled (`none`, `new` or `all`, `TestExecutor.UpdateSnapshots`).
 * - `--format` says what is printed while the run goes and when it ends.
 *   `live`, the default on a terminal: each file as it ends, and the files
 *   running, one line each (a tree of what runs in it when there is one
 *   file), redrawn in place, with colour. `plain`, the default anywhere
 *   else, such as a pipe or a file: the same lines, each written once, with
 *   no escape codes. `jsonl`: every event of the run as one line of JSON
 *   (`TestEvent.RunEvent`), and nothing else. Requires isolated worker output.
 *   Configuration modules must keep stdout clear.
 * - `--tree` makes `live` draw the suites and tests running in each file
 *   beneath it, as it does when the run has one file.
 * - `--output` says what `live` and `plain` print of what the workers write:
 *   `failed`, the default, or `all`.
 * - `--report <file>` writes the run as JSON (`TestReport.Run`), and
 *   `--rerun <file>` runs what failed in the run such a file holds.
 * - `--save-regressions` explicitly promotes reduced failures into each
 *   project's configured regression directory. It also works with exact replay.
 * - `--replay <token>` or `--replay-file <file>` reproduces one property or model
 *   failure, including its shrink path, without updating snapshots. The file holds the printed token.
 *   Replay needs the same project, test and compatible generators. It cannot
 *   reproduce external I/O or state left by earlier samples.
 * - `--shard <index>/<count>`, such as `--shard 2/4`, runs one shard of the
 *   files (`TestRunner.shard`), for a CI matrix that splits a run across
 *   machines. A shard with no files prints so and exits with 0.
 * - `--junit <file>` writes the run as JUnit XML (`TestCiReport.junit`),
 *   which GitLab, Jenkins, Azure Pipelines, CircleCI and Buildkite read.
 * - `--github` prints the workflow commands that annotate each failure and
 *   flaky test on GitHub Actions (`TestCiReport.githubAnnotations`), and
 *   appends a summary of the run (`TestCiReport.githubSummary`) to the file
 *   `GITHUB_STEP_SUMMARY` names, when it is set. Nothing is switched on
 *   because the run is on a CI server: these are asked for by flag.
 *
 * The `merge` subcommand puts the runs of the shards back together: `test
 * merge <run.json>... [--report <file>]` reads the runs that `--report`
 * wrote, keeps sibling modules within each file, prints the failures and the counts
 * of the merged run, as a run ends, and writes it to `--report` when given,
 * and to `--junit` and for `--github` as a run does.
 *
 * `live` and `plain` start with a header naming the root, how many files
 * run and the shard, if any, and end with every failure in full, each with a code frame of where
 * it happened and the arguments that run it again, warnings for obsolete
 * snapshots with complete owner coverage, and a block of counts.
 *
 * What the workers write to their stdout and stderr is captured, where the
 * platform can (`TestRunner.RunOptions.onOutput`), so it does not tear what
 * is drawn. `live` and `plain` print the last lines a file wrote beneath it
 * when it failed, and nothing of a file that passed; with `--output all`
 * they print every line as it comes, under a header that names the stream
 * and the file. `jsonl` writes it to stderr, keeping stdout to JSON. A run
 * that is interrupted prints what the files still running wrote, what
 * failed until then and its counts.
 *
 * The exit code is 0 when nothing failed, flaky tests included, 1 when a
 * test, a suite or a file failed ({@link TestsFailedError}), and 2 for a
 * wrong configuration or argument, or when no file matched or no test was
 * selected ({@link UsageError}).
 *
 * **Example** (A script that runs the tests)
 *
 * ```ts
 * // test.ts, run as `node test.ts [arguments]`
 * import { Effect, type Layer } from "effect"
 * import { Command } from "effect/cli"
 * import { TestCommand, TestConfig, type TestRunner, type TestStore } from "effect/testing/runner"
 *
 * // the platform's services and workers, such as Node's
 * declare const platform: Layer.Layer<Command.Environment | TestRunner.Workers | TestStore.TestStore>
 *
 * const config = TestConfig.make({ projects: [{ name: "unit", files: "test/**\/*.test.ts" }] })
 *
 * const program = Command.run(TestCommand.make(config, { root: import.meta.dirname }), { version: "1.0.0" }).pipe(
 *   Effect.provide(platform)
 * )
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Argument from "../../cli/Argument.ts"
import * as CliError from "../../cli/CliError.ts"
import * as Command from "../../cli/Command.ts"
import * as Flag from "../../cli/Flag.ts"
import * as Effect from "../../Effect.ts"
import type * as FileSystem from "../../FileSystem.ts"
import * as Layer from "../../Layer.ts"
import * as Option from "../../Option.ts"
import type * as Path from "../../Path.ts"
import * as Runtime from "../../Runtime.ts"
import * as Schema from "../../Schema.ts"
import type * as Stdio from "../../Stdio.ts"
import { isPositiveLimit } from "../internal/runLimits.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import type * as TestConfig from "./TestConfig.ts"
import type * as TestEvent from "./TestEvent.ts"
import type * as TestExecutor from "./TestExecutor.ts"
import type * as TestReport from "./TestReport.ts"
import type * as TestRunner from "./TestRunner.ts"
import type * as TestStore from "./TestStore.ts"

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * Tests, suites or files failed. The process exits with code 1, and the
 * runtime does not log it, as the run printed the failures.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class TestsFailedError extends Schema.TaggedError<TestsFailedError>(
  "effect/testing/runner/TestCommand/TestsFailedError"
)("TestsFailedError", { failed: Schema.Number }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
  override get message(): string {
    return `${this.failed} failed`
  }
}

/**
 * The configuration or the arguments are wrong, no file matched them, or no
 * test was selected in the whole run. The process exits with code 2; the
 * command ({@link make}) prints the message (`CliError.userMessage`).
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class UsageError extends Schema.TaggedError<UsageError>("effect/testing/runner/TestCommand/UsageError")(
  "UsageError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect({ includeStack: true })) }
) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
  override get [CliError.userMessage](): string {
    return this.message
  }
}

const usage = (message: string) => (cause: unknown) => new UsageError({ message: `${message}: ${cause}`, cause })

// -----------------------------------------------------------------------------
// Running
// -----------------------------------------------------------------------------

/**
 * What a run prints.
 *
 * **Details**
 *
 * - `"live"`: for a terminal. Each file is printed as it ends
 *   (`TestReporter.file`), and beneath them the files running are redrawn
 *   in place (`TestReporter.progress`), each on one line, or with the suites
 *   and tests running in it with `Options.tree` or when the run has one
 *   file, through the `Terminal` provided. It is
 *   coloured where the terminal can colour (`TerminalCapabilities.canColor`,
 *   which follows `NO_COLOR` and `FORCE_COLOR`). Asked for by name, it draws
 *   even when the output is not a terminal, such as through `tee` to one,
 *   at 80 by 24 when the size is not known. Without a `Terminal` it prints
 *   as `"plain"`.
 * - `"plain"`: for a pipe or a file. The same lines, each written once to
 *   the `Console`, with no escape codes.
 * - `"jsonl"`: each `TestEvent.RunEvent` as it happens, encoded with its
 *   Schema, one JSON value per line, and nothing else.
 *
 * What the workers write (`TestRunner.RunOptions.onOutput`) is handled by
 * line. `"live"` and `"plain"` print it as their other lines, to the
 * `Console`'s log whether a worker wrote it to stdout or stderr, as
 * `Options.output` says: by default, the last 50 lines a file wrote, stdout
 * and stderr together in the order they came, beneath the line of the file
 * when it failed, under one dim header that names the file, such as
 * `output | test/a.test.ts`, followed by ` (last 50 of 312 lines)` when
 * lines were left out; nothing of a file that passed, nor what a worker
 * wrote while it ran no file. With `output: "all"`, each line once it ends
 * or its file ends, each group of lines under a dim header that names the
 * stream and the file, such as `stdout | test/a.test.ts` (or the stream
 * alone for what a worker wrote while it ran no file), printed again when
 * the source changes or another line came in between. `"jsonl"` writes the
 * lines to the `Console`'s error, as they are, whatever `output` says.
 *
 * `"live"` and `"plain"` start with a header (`TestReporter.header`), and
 * end with every failure in full (`TestReporter.failure`), between rules as
 * wide as the terminal (80 columns for `"plain"`), each with a code frame of
 * the source it points at, read through the `FileSystem` (none when the file
 * cannot be read), and the arguments that run it again
 * (`TestReporter.rerunArguments`). Warnings identify obsolete snapshots
 * only when the plan covers every module sharing a baseline. A partial
 * selection with custom discovery or storage can omit warnings. An interrupted
 * run prints `interrupted`. The counts come last (`TestReporter.summary`).
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export type Format = "live" | "plain" | "jsonl"

/**
 * What to run and how to report it, as the command line says it.
 *
 * **Details**
 *
 * - `root`: the root of the configuration, which the `file` of each job is
 *   relative to (`TestConfig.jobs`).
 * - `file`: match this exact relative path or fileless module ID.
 * - `paths`: keep the jobs whose `file` contains one of these, or whose `id`
 *   does when it has no file.
 * - `projects`: keep the jobs of these projects; a name no project has is a
 *   {@link UsageError}.
 * - `name`, `tags`, `excludeTags` and `ids`: which tests run
 *   (`TestExecutor.Selection`), over the selection of each job, field by
 *   field.
 * - `seed`: the seed of every test (`TestSettings`), as a failure printed it.
 * - `bail` and `maxWorkers`: instead of those of the configuration.
 * - `updateSnapshots`: how missing and mismatched snapshots are handled
 *   (`TestExecutor.UpdateSnapshots`).
 * - `format`: what is printed ({@link Format}). When it is not given, it is
 *   `"live"` on a terminal that can animate (`TerminalCapabilities`), and
 *   `"plain"` anywhere else.
 * - `tree`: `"live"` draws the suites and tests running in each file
 *   beneath it, not only its line (`TestReporter.progress`). A run of one
 *   file draws them anyway. The other formats ignore it.
 * - `output`: what `"live"` and `"plain"` print of what the workers write
 *   ({@link Format}). `"failed"`, the default: the last 50 lines of each
 *   file that failed, including a file whose worker crashed or that timed
 *   out, beneath its line, and of each file still running when the run is
 *   interrupted, before the failures. `"all"`: every line as it is written.
 *   `"jsonl"` ignores it.
 * - `onEvent`: sees each `TestEvent.RunEvent` as it happens, before it is
 *   printed.
 * - `report`: a file to write the run to, as JSON (`TestReport.Run`), also
 *   when the run failed or was interrupted.
 * - `rerun`: an earlier run, such as one a `report` holds: only what failed
 *   in it runs (`TestRequest.replay`), before the
 *   other options narrow it further. A run where nothing failed is a
 *   {@link UsageError}.
 * - `shard`: run only this shard of the files (`TestRequest.Request`,
 *   `TestRunner.shard`), after the other options narrowed them; with
 *   `rerun`, of the files where something failed. An invalid shard is a
 *   {@link UsageError}. A shard with no files prints one line saying so,
 *   writes an empty run that ended to `report`, and succeeds.
 * - `junit`: a file to write the run to, as JUnit XML
 *   (`TestCiReport.junit`), where `report` is written: also when the run
 *   failed or was interrupted.
 * - `github`: once the end of the run is printed, print the workflow
 *   commands that annotate it on GitHub Actions
 *   (`TestCiReport.githubAnnotations`), to the `Console`'s error with
 *   `"jsonl"`, whose log holds JSON only, and append its summary
 *   (`TestCiReport.githubSummary`) to the file the config
 *   `GITHUB_STEP_SUMMARY` names, when it is set. Paths are made relative to
 *   the config `GITHUB_WORKSPACE`, the checkout, when it is set.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export interface Options {
  readonly root: string
  readonly file?: string | undefined
  readonly paths?: ReadonlyArray<string> | undefined
  readonly projects?: ReadonlyArray<string> | undefined
  readonly name?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly excludeTags?: ReadonlyArray<string> | undefined
  readonly ids?: ReadonlyArray<string> | undefined
  readonly seed?: number | undefined
  readonly bail?: number | undefined
  readonly maxWorkers?: number | undefined
  readonly updateSnapshots?: TestExecutor.UpdateSnapshots | undefined
  readonly format?: Format | undefined
  readonly tree?: boolean | undefined
  readonly output?: "failed" | "all" | undefined
  readonly onEvent?: ((event: TestEvent.RunEvent) => Effect.Effect<void>) | undefined
  readonly report?: string | undefined
  readonly saveRegressions?: boolean | undefined
  readonly replay?: string | undefined
  /** Explicit configuration path for printed replay commands only. */
  readonly configFile?: string | undefined
  readonly rerun?: TestReport.Run<TestAnnotation.Encoded> | undefined
  readonly shard?: TestRunner.Shard | undefined
  readonly junit?: string | undefined
  readonly github?: boolean | undefined
}

/**
 * The arguments and flags of the command line of a run, as `effect/cli`
 * parameters: what {@link make} reads, for a command of your own that adds
 * flags to them. {@link options} turns what they parsed into {@link Options}.
 *
 * **Example** (A command with a flag of its own)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Command, Flag } from "effect/cli"
 * import { TestCommand, TestConfig } from "effect/testing/runner"
 *
 * const config = (slow: boolean) =>
 *   TestConfig.make({ projects: [{ name: "unit", files: slow ? "test/**\/*.ts" : "test/unit/**\/*.ts" }] })
 *
 * const command = Command.make(
 *   "test",
 *   { ...TestCommand.flags, slow: Flag.Boolean("slow") },
 *   Effect.fnUntraced(function*(input) {
 *     const options = yield* TestCommand.options(input, { root: import.meta.dirname })
 *     yield* TestCommand.run(config(input.slow), options)
 *   })
 * )
 * ```
 *
 * @stability unstable
 * @category commands
 * @since 4.3.0
 */
export const flags = {
  file: Flag.String("file").pipe(
    Flag.withDescription("Run this exact relative path or fileless module ID"),
    Flag.optional
  ),
  paths: Argument.String("path").pipe(
    Argument.withDescription("Run only the files whose path contains one of these"),
    Argument.variadic()
  ),
  projects: Flag.String("project").pipe(
    Flag.withDescription("Run only the files of this project (repeatable)"),
    Flag.atLeast(0)
  ),
  name: Flag.String("name").pipe(
    Flag.withDescription("Run only the tests whose labels contain this"),
    Flag.optional
  ),
  tags: Flag.String("tag").pipe(
    Flag.withDescription("Run only the tests with one of these tags (repeatable)"),
    Flag.atLeast(0)
  ),
  excludeTags: Flag.String("exclude-tag").pipe(
    Flag.withDescription("Do not run the tests with this tag (repeatable)"),
    Flag.atLeast(0)
  ),
  ids: Flag.String("id").pipe(
    Flag.withDescription("Run only the test, or the suite, with this id (repeatable)"),
    Flag.atLeast(0)
  ),
  seed: Flag.Int("seed").pipe(Flag.withDescription("The seed of every test"), Flag.optional),
  bail: Flag.Int("bail").pipe(Flag.withDescription("Start no new file after this many failures"), Flag.optional),
  maxWorkers: Flag.Int("max-workers").pipe(Flag.withDescription("How many workers run at once"), Flag.optional),
  updateSnapshots: Flag.Literals("update-snapshots", ["none", "new", "all"]).pipe(
    Flag.withDescription("How to handle missing and mismatched snapshots: none, new, or all"),
    Flag.optional
  ),
  format: Flag.Literals("format", ["live", "plain", "jsonl"]).pipe(
    Flag.withDescription(
      "live: files as they end and the files running, redrawn in place (the default on a terminal); " +
        "plain: the same lines, written once, with no escape codes (the default elsewhere); " +
        "jsonl: every event as a line of JSON"
    ),
    Flag.optional
  ),
  tree: Flag.Boolean("tree").pipe(
    Flag.withDescription(
      "With live, draw the suites and tests running in each file beneath it (always, with one file)"
    ),
    Flag.withDefault(false)
  ),
  output: Flag.Literals("output", ["failed", "all"]).pipe(
    Flag.withDescription(
      "What workers write to stdout and stderr: failed: the last lines of each file that failed, " +
        "beneath it (the default); all: every line, as it is written"
    ),
    Flag.optional
  ),
  report: Flag.String("report").pipe(
    Flag.withDescription("Write the run to this file, as JSON"),
    Flag.optional
  ),
  saveRegressions: Flag.Boolean("save-regressions").pipe(
    Flag.withDescription("Save reduced failures in the configured project regression store"),
    Flag.withDefault(false)
  ),
  replay: Flag.String("replay").pipe(
    Flag.withDescription("Reproduce one property or model failure from its check token"),
    Flag.optional
  ),
  replayFile: Flag.String("replay-file").pipe(
    Flag.withDescription("Read a property or model replay token from a file"),
    Flag.optional
  ),
  rerun: Flag.String("rerun").pipe(
    Flag.withDescription("Run what failed in the run this file holds, as --report wrote it"),
    Flag.optional
  ),
  shard: Flag.String("shard").pipe(
    Flag.withDescription("Run only this shard of the files, as <index>/<count>, such as 2/4"),
    Flag.optional
  ),
  junit: Flag.String("junit").pipe(
    Flag.withDescription("Write the run to this file, as JUnit XML"),
    Flag.optional
  ),
  github: Flag.Boolean("github").pipe(
    Flag.withDescription(
      "Print GitHub Actions annotations of the failures and flaky tests, " +
        "and append a summary to the file GITHUB_STEP_SUMMARY names"
    ),
    Flag.withDefault(false)
  )
}

const loadRun = Effect.tryPromise({
  try: () => import("./TestCommandRun.ts"),
  catch: usage("could not load test command")
})

/**
 * Parses command-line {@link flags} into {@link Options} relative to the
 * configuration root. It reads the run of `--rerun` from
 * its file, and the shard of `--shard`, and fails with a {@link UsageError}
 * when it cannot.
 *
 * @stability unstable
 * @category commands
 * @since 4.3.0
 */
export const options = (
  input: Command.Command.Config.Infer<typeof flags>,
  config: { readonly root: string }
): Effect.Effect<Options, UsageError, FileSystem.FileSystem | Path.Path> =>
  Effect.flatMap(loadRun, (module) => module.options(input, config))

/**
 * Discovers and runs the selected test files using the deferred command implementation.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const run = (
  config: TestConfig.Input,
  options_: Options
): Effect.Effect<
  TestReport.Run<TestAnnotation.Encoded>,
  TestsFailedError | UsageError,
  FileSystem.FileSystem | Path.Path | TestRunner.Workers
> => Effect.flatMap(loadRun, (module) => module.run(config, options_))

type MakeEffectCommand<E, R> = Command.Command<
  string,
  Command.Command.Config.Infer<typeof flags> | {},
  {},
  E | TestsFailedError | UsageError,
  R | FileSystem.FileSystem | Path.Path | Stdio.Stdio | TestRunner.Workers | TestStore.TestStore
>

type MakeEffectCommandWithLayer<E, R> = Command.Command<
  string,
  Command.Command.Config.Infer<typeof flags> | {},
  {},
  E | TestsFailedError | UsageError,
  R | FileSystem.FileSystem | Path.Path | Stdio.Stdio
>

/**
 * Creates a `test` command that reads its {@link Options} from the
 * command line ({@link flags}) and runs them ({@link run}), with `root`, the
 * root of the configuration. Its `mcp` subcommand serves the runner as an
 * MCP server over stdio (`TestMcp.layerStdio`). Its `merge` subcommand merges
 * disjoint runs written by `--report`, keeping all modules of each file.
 * It prints the failures and counts and can write the result with `--report`,
 * `--junit` and `--github`. It exits with 1 when something in the merged
 * run failed, and with 2 when a file cannot
 * be read, is unfinished, overlaps another input or belongs to an incomplete
 * shard matrix. Legacy inputs without shard metadata cannot prove completeness.
 *
 * @stability unstable
 * @category commands
 * @since 4.3.0
 */
export const make = (
  config: TestConfig.Input,
  options_: { readonly root: string }
) => makeEffect(Effect.succeed({ config, root: options_.root }))

/**
 * Creates a `test` command for the configuration that `resolve` gives when the
 * command runs, such as one loaded from a file a flag names
 * (`TestConfig.find`, `TestConfig.load`), with its root: {@link make}, but
 * the command line is parsed before the configuration is known. The command
 * and each of its subcommands run `resolve` once, before anything else; what
 * it fails with is what the command fails with. `name` names the command, as
 * its help prints it, `test` by default, such as the name of the binary that
 * runs it.
 *
 * **Example** (The configuration of a file the command line names)
 *
 * ```ts
 * import { Effect, Option, Path } from "effect"
 * import { Command, Flag, GlobalFlag } from "effect/cli"
 * import { TestCommand, TestConfig } from "effect/testing/runner"
 *
 * const configFile = GlobalFlag.Setting("config")({
 *   flag: Flag.String("config").pipe(Flag.withDefault("etest.config.ts"))
 * })
 *
 * const command = TestCommand.makeEffect(
 *   Effect.gen(function*() {
 *     const path = yield* Path.Path
 *     const file = path.resolve(yield* configFile)
 *     const config = yield* TestConfig.load(file)
 *     return { config, root: path.dirname(file) }
 *   }),
 *   { name: "my-test" }
 * ).pipe(Command.withGlobalFlags([configFile]))
 * ```
 *
 * @stability unstable
 * @category commands
 * @since 4.3.0
 *
 * When a worker and store layer is supplied, those services are provided to the
 * run and MCP handlers and are removed from the command's requirements.
 */
export function makeEffect<E, R>(
  resolve: Effect.Effect<
    { readonly config: TestConfig.Input; readonly root: string; readonly configFile?: string | undefined },
    E,
    R
  >,
  options_: {
    readonly name?: string | undefined
    /** Provides workers and the run store to the run and MCP handlers. */
    readonly layer: Layer.Layer<TestRunner.Workers | TestStore.TestStore>
  }
): MakeEffectCommandWithLayer<E, R>
export function makeEffect<E, R>(
  resolve: Effect.Effect<
    { readonly config: TestConfig.Input; readonly root: string; readonly configFile?: string | undefined },
    E,
    R
  >,
  options_?: {
    readonly name?: string | undefined
    /** Provides workers and the run store to the run and MCP handlers. */
    readonly layer?: Layer.Layer<TestRunner.Workers | TestStore.TestStore> | undefined
  }
): MakeEffectCommand<E, R>
export function makeEffect<E, R>(
  resolve: Effect.Effect<
    { readonly config: TestConfig.Input; readonly root: string; readonly configFile?: string | undefined },
    E,
    R
  >,
  options_?: {
    readonly name?: string | undefined
    /** Provides workers and the run store to the run and MCP handlers. */
    readonly layer?: Layer.Layer<TestRunner.Workers | TestStore.TestStore> | undefined
  }
): MakeEffectCommand<E, R> {
  return Command.make(
    options_?.name ?? "test",
    flags,
    (input) =>
      Effect.flatMap(
        resolve,
        ({ config, root, configFile }) =>
          Effect.flatMap(
            loadRun,
            (module) =>
              Effect.flatMap(module.options(input, { root }), (parsed) => {
                const effect = module.run(config, { ...parsed, configFile })
                return options_?.layer === undefined ? effect : Effect.provide(effect, options_.layer)
              })
          )
      )
  )
    .pipe(
      Command.withDescription("Runs the tests of the configuration, all of them or those the arguments select."),
      Command.withSubcommands([
        Command.make("mcp", {
          maxWorkers: Flag.Int("max-workers").pipe(
            Flag.filter(isPositiveLimit, () => "Expected a positive integer"),
            Flag.withDescription("How many workers run at once"),
            Flag.optional
          )
        }, (input) =>
          Effect.gen(function*() {
            const { config, root } = yield* resolve
            const TestMcp = yield* Effect.tryPromise({
              try: () => import("./TestMcp.ts"),
              catch: usage("could not load MCP server")
            })
            const server = Layer.launch(
              TestMcp.layerStdio(config, {
                root,
                maxWorkers: Option.getOrUndefined(input.maxWorkers)
              })
            ).pipe(Effect.mapError(usage("could not start MCP server")))
            return yield* options_?.layer === undefined ? server : Effect.provide(server, options_.layer)
          })).pipe(
            Command.withDescription("Serves the runner as an MCP server over stdio.")
          ),
        Command.make(
          "merge",
          {
            runs: Argument.String("run").pipe(
              Argument.withDescription("A run, as --report wrote it"),
              Argument.atLeast(1)
            ),
            report: Flag.String("report").pipe(
              Flag.withDescription("Write the merged run to this file, as JSON"),
              Flag.optional
            ),
            junit: flags.junit,
            github: flags.github
          },
          (input) =>
            Effect.flatMap(resolve, ({ root }) =>
              Effect.flatMap(loadRun, ({ mergeFiles }) =>
                mergeFiles(input.runs, {
                  root,
                  report: Option.getOrUndefined(input.report),
                  junit: Option.getOrUndefined(input.junit),
                  github: input.github
                })))
        )
          .pipe(
            Command.withDescription("Merges runs that --report wrote, such as those of the shards of a run.")
          )
      ])
    )
}
