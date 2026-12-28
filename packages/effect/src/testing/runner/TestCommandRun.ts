/**
 * Runs the test command after parsing arguments and resolving configuration.
 * Help, version and configuration failures skip loading this module.
 *
 * @stability unstable
 * @since 4.3.0
 */
import type * as Command from "../../cli/Command.ts"
import * as TerminalCapabilities from "../../cli/TerminalCapabilities.ts"
import * as Clock from "../../Clock.ts"
import * as Config from "../../Config.ts"
import * as Console from "../../Console.ts"
import * as Context from "../../Context.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as FileSystem from "../../FileSystem.ts"
import * as Layer from "../../Layer.ts"
import * as Option from "../../Option.ts"
import * as Path from "../../Path.ts"
import * as CommandLine from "../../process/CommandLine.ts"
import * as Result from "../../Result.ts"
import * as Schema from "../../Schema.ts"
import * as Semaphore from "../../Semaphore.ts"
import * as Stream from "../../Stream.ts"
import * as Terminal from "../../Terminal.ts"
import * as CheckReplay from "../internal/checkReplay.ts"
import * as Ids from "../internal/ids.ts"
import { makeAccumulator, outcome as outcomeFromCounts } from "../internal/reportFold.ts"
import { isPositiveLimit } from "../internal/runLimits.ts"
import { makeKeptOutput, makeOutput, type Printer } from "../internal/workerOutput.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import * as TestProperty from "../TestProperty.ts"
import { type flags, type Format, type Options, TestsFailedError, UsageError } from "./TestCommand.ts"
import * as TestConfig from "./TestConfig.ts"
import * as TestEvent from "./TestEvent.ts"
import type * as TestExecutor from "./TestExecutor.ts"
import * as TestRegression from "./TestRegression.ts"
import * as TestReport from "./TestReport.ts"
import * as TestReporter from "./TestReporter.ts"
import * as TestRequest from "./TestRequest.ts"
import * as TestRunner from "./TestRunner.ts"

const nonEmpty = <A>(values: ReadonlyArray<A> | undefined): ReadonlyArray<A> | undefined =>
  values === undefined || values.length === 0 ? undefined : values

const requestOf = (options: Options): TestRequest.Request => {
  const projects = nonEmpty(options.projects)
  const paths = nonEmpty(options.paths)
  const ids = nonEmpty(options.ids)
  const tags = nonEmpty(options.tags)
  const excludeTags = nonEmpty(options.excludeTags)
  const select: TestExecutor.Selection | undefined =
    ids === undefined && tags === undefined && excludeTags === undefined && options.name === undefined
      ? undefined
      : {
        ...(ids === undefined ? {} : { ids }),
        ...(tags === undefined ? {} : { tags }),
        ...(excludeTags === undefined ? {} : { excludeTags }),
        ...(options.name === undefined ? {} : { name: options.name })
      }
  return {
    ...(projects === undefined ? {} : { projects }),
    ...(options.file === undefined ? {} : { file: options.file }),
    ...(paths === undefined ? {} : { paths }),
    ...(select === undefined ? {} : { select }),
    ...(options.seed === undefined ? {} : { settings: { seed: options.seed } }),
    ...(options.bail === undefined ? {} : { bail: options.bail }),
    ...(options.updateSnapshots === undefined ? {} : { updateSnapshots: options.updateSnapshots })
  }
}

const usage = (message: string) => (cause: unknown) => new UsageError({ message: `${message}: ${cause}`, cause })

const mapRequestError = (
  error:
    | TestRequest.UnknownProjectError
    | TestRequest.NoFilesMatchedError
    | TestRequest.NothingToReplayError
    | { readonly _tag: string; readonly message: string }
): UsageError => {
  if (
    error._tag === "SchemaError" ||
    error._tag === "UnknownProjectError" ||
    error._tag === "NoFilesMatchedError" ||
    error._tag === "NothingToReplayError"
  ) {
    return new UsageError({ message: error.message, cause: error })
  }
  return new UsageError({ message: `could not discover test files: ${error}`, cause: error })
}

// Check the actual selected workers before evaluating any test. Reuse the
// services we checked, including project overrides, for the entire run.
const jsonlJobs = Effect.fnUntraced(function*(jobs: ReadonlyArray<TestRunner.Job>) {
  const defaults = yield* TestRunner.Workers
  const memo = yield* Layer.makeMemoMap
  const scope = yield* Effect.scope
  // A shared layer must meet the shortest deadline of its consumers,
  // regardless of discovery order.
  const limits = new Map<TestRunner.Job["workers"], TestRunner.Job>()
  for (const job of jobs) {
    const previous = limits.get(job.workers)
    if (
      previous?.timeout === undefined || (job.timeout !== undefined &&
        Duration.isLessThan(Duration.fromInputUnsafe(job.timeout), Duration.fromInputUnsafe(previous.timeout)))
    ) {
      limits.set(job.workers, job)
    }
  }
  const checked = new Map<TestRunner.Job["workers"], { layer: Layer.Layer<TestRunner.Workers>; elapsed: number }>()
  for (const [key, job] of limits) {
    const name = job.project ?? job.id
    const start = liveClock.currentTimeMillisUnsafe()
    const build = key === undefined ? Effect.succeed(defaults) : Layer.buildWithMemoMap(key, memo, scope).pipe(
      Effect.map(Context.get(TestRunner.Workers)),
      Effect.mapError(usage(`could not build workers for ${name}`))
    )
    const workers = yield* job.timeout === undefined ? build : build.pipe(
      Effect.timeoutOrElse({
        duration: job.timeout,
        orElse: () => new UsageError({ message: `worker setup timed out for ${name}` })
      }),
      Effect.provideService(Clock.Clock, liveClock)
    )
    if (!workers.isolatedOutput) {
      return yield* new UsageError({ message: `--format jsonl requires isolated worker output for ${name}` })
    }
    checked.set(key, {
      layer: Layer.succeed(TestRunner.Workers, workers),
      elapsed: liveClock.currentTimeMillisUnsafe() - start
    })
  }
  return jobs.map((job) => {
    const { layer, elapsed } = checked.get(job.workers)!
    return {
      ...job,
      workers: layer,
      // Loaders remain lazy and share the checked workers' memo map.
      loader: job.loader === undefined
        ? undefined
        : Layer.effectContext(Layer.buildWithMemoMap(job.loader, memo, scope)),
      timeout: job.timeout === undefined
        ? undefined
        : Duration.max(
          Duration.zero,
          Duration.subtract(Duration.fromInputUnsafe(job.timeout), Duration.millis(elapsed))
        )
    }
  })
})

// Ordinary console runs never need the JSON report codecs.
const makeReportCodecs = () => {
  const codec = Schema.toCodecJson(TestReport.Run)
  return {
    encode: Schema.encodeEffect(codec),
    decode: Schema.decodeUnknownEffect(Schema.fromJsonString(codec))
  }
}
let reportCodecs: ReturnType<typeof makeReportCodecs> | undefined
const codecs = () => reportCodecs ??= makeReportCodecs()
const decodeShard = Schema.decodeUnknownEffect(TestRunner.Shard)

// The events of a run carry timestamps of the live clock, whatever clock the
// run is given, so what is printed about them reads it too
const liveClock = Clock.Clock.defaultValue()

// -----------------------------------------------------------------------------
// Printing
// -----------------------------------------------------------------------------

const printerPlain: Printer = {
  style: TestReporter.plain,
  columns: Effect.succeed(80),
  line: (text) => Console.log(text),
  redraw: undefined,
  close: Effect.void
}

// a terminal that supports it shows a redraw at once, never half of it
const synchronized = (text: string): string => `\x1b[?2026h${text}\x1b[?2026l`

// moves to the start of the line `lines` up and erases from there down
const erase = (lines: number): string => lines === 0 ? "" : `\x1b[${lines}F\x1b[J`

const hideCursor = "\x1b[?25l"
const showCursor = "\x1b[?25h"

// `current` is the run as it is now, which each draw shows
const printerLive = (
  terminal: Terminal.Terminal,
  style: TestReporter.Style,
  tree: boolean,
  current: () => TestReport.Run<TestAnnotation.Encoded>
): Printer => {
  const lock = Semaphore.makeUnsafe(1)
  // the lines of the frame on screen, which the next write erases
  let shown = 0
  let closed = false
  // the cursor is hidden while a frame is on screen
  let hidden = false
  const write = (permanent: string, frame: string) =>
    Effect.suspend(() => {
      const cursor = frame.length > 0 && !hidden ? hideCursor : frame.length === 0 && hidden ? showCursor : ""
      const text = `${erase(shown)}${permanent}${frame}${cursor}`
      shown = frame.length === 0 ? 0 : frame.split("\n").length - 1
      hidden = frame.length > 0
      return text.length === 0 ? Effect.void : Effect.ignore(terminal.display(synchronized(text)))
    })
  const frame = Effect.gen(function*() {
    if (closed) return ""
    // a size of 0 is one the terminal does not know, such as a pipe's
    const columns = yield* terminal.columns
    const rows = yield* terminal.rows
    const text = TestReporter.progress(current(), {
      now: liveClock.currentTimeMillisUnsafe(),
      tree,
      columns: columns > 0 ? columns : undefined,
      rows: rows > 0 ? rows : undefined,
      style
    })
    return `${text}\n`
  })
  return {
    style,
    columns: Effect.map(terminal.columns, (columns) => columns > 0 ? columns : 80),
    line: (text) => Semaphore.withPermit(lock, Effect.flatMap(frame, (frame) => write(`${text}\n`, frame))),
    redraw: Semaphore.withPermit(lock, Effect.flatMap(frame, (frame) => write("", frame))),
    close: Semaphore.withPermit(
      lock,
      Effect.suspend(() => {
        closed = true
        return write("", "")
      })
    )
  }
}

// The printer of a format: a live one needs a terminal
const makePrinter = Effect.fnUntraced(function*(
  format: Format | undefined,
  tree: boolean,
  current: () => TestReport.Run<TestAnnotation.Encoded>
) {
  const capabilities = yield* TerminalCapabilities.TerminalCapabilities
  const terminal = yield* Effect.serviceOption(Terminal.Terminal)
  const live = format === undefined ? capabilities.canAnimate : format === "live"
  return live && Option.isSome(terminal)
    ? printerLive(terminal.value, capabilities.canColor ? TestReporter.ansi : TestReporter.plain, tree, current)
    : printerPlain
})

// The arguments that run a failure again, as a shell reads them back
const rerunLine = (failure: TestReport.FailureDigest): string | undefined => {
  const args = TestReporter.rerunArguments(failure)
  if (args.length === 0) return undefined
  return `rerun: ${Result.getOrElse(CommandLine.join(args), () => args.join(" "))}`
}

const replayLine = (failure: TestReport.FailureDigest, options?: Options): string | undefined => {
  const { check, replay } = failure.error
  if (replay === undefined) return undefined
  if (check === undefined) {
    return "exact replay unavailable: expected a single failure from a direct or uniquely named check"
  }
  if (failure.project === undefined || failure.id === undefined) return undefined
  const token = failure.error.reproduced && options?.replay !== undefined ? options.replay : CheckReplay.encode({
    version: 1,
    project: failure.project,
    file: failure.file,
    id: failure.id,
    seed: failure.seed,
    check,
    recipe: replay
  })
  const decoded = CheckReplay.decode(token)
  if (typeof decoded === "string") return `exact replay unavailable: ${decoded}`
  const config = options?.configFile
  const executable = config === undefined ? "etest" : Result.getOrElse(
    CommandLine.join(["etest", "--config", config]),
    () => "etest"
  )
  const label = [check.kind, check.name === undefined ? undefined : JSON.stringify(check.name), check.phase].filter(
    Boolean
  ).join(" ")
  return token.length <= 8192
    ? `${label}: ${executable} --replay ${token}`
    : `${label}: save this token to replay.txt and run ${executable} --replay-file replay.txt\n${token}`
}

// A successful exact reproduction is a failed test with a worker-confirmed
// CheckError. Do not confuse setup/cleanup failures with reproduced inputs.
const replayIssue = (run: TestReport.Run<TestAnnotation.Encoded>, target: CheckReplay.Target): string | undefined => {
  const test = TestReport.tests(run).find((test) => test.id === target.id)
  const failures = TestReport.summarize(run).failures
  if (failures.some((failure) => failure._tag !== "Test")) return undefined
  if (test === undefined || test.status === "excluded") return "test not found or worker does not support check replay"
  if (test.result?._tag !== "Failed") return `check was not reached or did not fail (test ${test.status})`
  const reasons = test.result.cause.reasons
  if (reasons.length !== 1 || reasons[0]._tag !== "Fail") return undefined
  const error = reasons[0].error
  if (!(error instanceof TestProperty.CheckError)) return undefined
  if (error.result._tag === "ReplayMismatch") return error.result.reason
  if (
    !error.reproduced || error.result._tag !== "Falsified" || error.result.replay !== target.recipe ||
    error.check?.fingerprint !== target.check.fingerprint || error.check.evidence !== CheckReplay.evidenceVersion ||
    target.check.evidence !== CheckReplay.evidenceVersion ||
    (target.check.inputHash !== undefined && error.check.inputHash !== target.check.inputHash)
  ) return "a different check failed before replay completed"
  return undefined
}

// A warning line for each file whose snapshot store holds snapshots that no
// test of it checked, or whose store could not be read
const obsoleteWarnings = Effect.fnUntraced(function*(
  config: TestConfig.Config,
  run: TestReport.Run<TestAnnotation.Encoded>,
  root: string,
  jobs: ReadonlyArray<TestRunner.Job>
) {
  const lines: Array<string> = []
  if (!jobs.some((job) => job.snapshots !== undefined)) return lines
  const cleanup = yield* Effect.tryPromise({
    try: () => import("../internal/snapshotCleanup.ts"),
    catch: usage("could not load snapshot support")
  })
  const groups = yield* cleanup.groups(config, root, jobs, run.files)
  for (const group of groups) {
    const file = group.files[0]
    const name = file.file ?? file.id
    const dead = yield* cleanup.obsolete(group, false).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          lines.push(`! ${name}: ${error instanceof Error ? error.message : String(error)}`)
          return [] as ReadonlyArray<string>
        })
      )
    )
    if (dead.length > 0) {
      lines.push(`! ${name}: ${dead.length} obsolete snapshot${dead.length === 1 ? "" : "s"}: ${dead.join(", ")}`)
    }
  }
  return lines
})

// The text of the files the code frames of `failures` point at, by the path
// the failures name them with, relative to `root` or absolute; a file that
// cannot be read has none
const sourcesOf = Effect.fnUntraced(function*(
  failures: ReadonlyArray<TestReport.FailureDigest>,
  root: string
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sources = new Map<string, string | undefined>()
  for (const failure of failures) {
    const at = TestReporter.location(failure)
    if (at === undefined || sources.has(at.file)) continue
    sources.set(at.file, yield* Effect.orElseSucceed(fs.readFileString(path.resolve(root, at.file)), () => undefined))
  }
  return sources
})

// What a run prints when it ends: the output of the files an interruption
// stopped, its failures in full between rules, each with how to run it
// again, the warnings of the run, and its counts
const printEnd = Effect.fnUntraced(function*(
  printer: Printer,
  run: TestReport.Run<TestAnnotation.Encoded>,
  root: string,
  interrupted: boolean,
  warnings: ReadonlyArray<string>,
  outputs: ReadonlyArray<string>,
  options?: Options
) {
  const style = printer.style
  const columns = yield* printer.columns
  const digest = TestReport.digest(run)
  const sources = yield* sourcesOf(digest.failures, root)
  const blocks: Array<string> = ["", ...outputs.map((block) => `${block}\n`)]
  const total = digest.failures.length + (digest.omittedFailures ?? 0)
  if (total > 0) {
    blocks.push(
      `${
        style.failed(
          TestReporter.rule(`Failed ${total === 1 ? "Test" : "Tests"} ${total}`, { align: "centre", columns })
        )
      }\n`
    )
  }
  digest.failures.forEach((failure, index) => {
    const rerun = rerunLine(failure)
    const replay = replayLine(failure, options)
    blocks.push(
      [
        TestReporter.failure(failure, { style, columns, source: (file) => sources.get(file) }),
        ...(replay === undefined ? [] : [`   ${replay}`]),
        ...(rerun === undefined ? [] : [`   ${style.dim(rerun)}`]),
        style.dim(TestReporter.rule(`[${index + 1}/${total}]`, { align: "end", columns }))
      ].join("\n") + "\n"
    )
  })
  if (digest.omittedFailures !== undefined && digest.omittedFailures > 0) {
    blocks.push(`… and ${digest.omittedFailures} more failure${digest.omittedFailures === 1 ? "" : "s"}\n`)
  }
  if (warnings.length > 0) blocks.push(warnings.map(style.flaky).join("\n"))
  if (interrupted) blocks.push(style.flaky("interrupted"))
  if (warnings.length > 0 || interrupted) blocks.push("")
  blocks.push(TestReporter.summary(run, { style }))
  yield* printer.line(blocks.join("\n"))
  return digest.counts
})

// What a run writes for CI servers, as `options` ask: the JUnit XML of the
// run to `junit`, and, with `github`, the workflow commands that annotate it,
// through `print`, and its summary, appended to the file
// `GITHUB_STEP_SUMMARY` names. `root` is the absolute root of the
// configuration, which the paths of the run are relative to.
const writeCiReports = Effect.fnUntraced(function*(
  run: TestReport.Run<TestAnnotation.Encoded>,
  options: { readonly junit?: string | undefined; readonly github?: boolean | undefined },
  root: string,
  print: (text: string) => Effect.Effect<void>
) {
  if (options.junit === undefined && options.github !== true) return
  const TestCiReport = yield* Effect.tryPromise({
    try: () => import("./TestCiReport.ts"),
    catch: usage("could not load CI report support")
  })
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (options.junit !== undefined) {
    const file = path.resolve(options.junit)
    yield* Effect.mapError(
      fs.writeFileString(file, TestCiReport.junit(run, { root })),
      usage(`could not write ${file}`)
    )
  }
  if (options.github !== true) return
  const read = (name: string) => Effect.mapError(Config.option(Config.String(name)), usage(`could not read ${name}`))
  const workspace = yield* read("GITHUB_WORKSPACE")
  const summary = yield* read("GITHUB_STEP_SUMMARY")
  const directory = Option.match(workspace, {
    onNone: () => undefined,
    onSome: (workspace) => path.relative(path.resolve(workspace), root).replaceAll("\\", "/")
  })
  const annotations = TestCiReport.githubAnnotations(run, { root, directory })
  if (annotations.length > 0) yield* print(annotations)
  if (Option.isSome(summary)) {
    const file = path.resolve(summary.value)
    yield* Effect.mapError(
      fs.writeFileString(file, TestCiReport.githubSummary(run, { root, directory }), { flag: "a" }),
      usage(`could not write ${file}`)
    )
  }
})

/**
 * Discovers the files of a configuration (`TestConfig.jobs`), keeps those
 * the options select (`TestRequest.jobs` / `TestRequest.replay`), runs them
 * on the `TestRunner.Workers` provided, and prints what happens, in the
 * `format` of the options ({@link Format}). Returns the run, or fails when
 * something failed or the options are wrong.
 *
 * **Details**
 *
 * The run uses the JSON codec (`TestRunner.RunOptions`), so the report
 * written to `report` reads back with `Schema.toCodecJson(TestReport.Run)`.
 * It is written before the run fails, as are `junit` and what `github` writes.
 *
 * When the run is interrupted, what failed until then and the counts are
 * printed, and the report, `junit` and what `github` writes are written,
 * with the run stopped (`TestReport.stop`).
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const run = Effect.fnUntraced(function*(
  config: TestConfig.Input,
  options: Options
): Effect.fn.Return<
  TestReport.Run<TestAnnotation.Encoded>,
  TestsFailedError | UsageError,
  FileSystem.FileSystem | Path.Path | TestRunner.Workers
> {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  for (const [name, value] of [["--bail", options.bail], ["--max-workers", options.maxWorkers]] as const) {
    if (value !== undefined && !isPositiveLimit(value)) {
      return yield* new UsageError({ message: `${name} requires a positive integer` })
    }
  }
  const decoded = yield* Effect.mapError(TestConfig.decode(config), usage("invalid configuration"))
  const root = path.resolve(options.root)
  if (options.shard !== undefined) yield* Effect.mapError(decodeShard(options.shard), usage("invalid shard"))
  const request = requestOf(options)
  const target = options.replay === undefined ? undefined : CheckReplay.decode(options.replay)
  if (typeof target === "string") return yield* new UsageError({ message: target })
  if (
    target !== undefined && (options.rerun !== undefined || options.shard !== undefined ||
      request.file !== undefined || request.paths || request.projects || request.select || request.settings ||
      request.updateSnapshots)
  ) {
    return yield* new UsageError({
      message: "check replay cannot be combined with selectors, --seed, --rerun, --shard or --update-snapshots"
    })
  }
  const allJobs = options.rerun === undefined
    ? yield* Effect.mapError(TestRequest.jobs(decoded, request, { root, checkReplay: target }), mapRequestError)
    : (yield* Effect.mapError(
      TestRequest.replay(decoded, options.rerun, { root, replay: { failedOnly: true, ...request } }),
      mapRequestError
    )).jobs

  if (options.saveRegressions) {
    for (const job of allJobs) {
      const store = decoded.projects.find((p) => p.name === job.project)?.regressions
      if (!store || store.readOnly) {
        return yield* new UsageError({
          message: `--save-regressions requires a writable regression directory for ${job.project}`
        })
      }
    }
  }
  const shard = options.shard === undefined ? undefined : {
    ...options.shard,
    selection: Ids.idOf([
      JSON.stringify(request),
      ...allJobs.map((job) => JSON.stringify([job.project, job.file ?? job.id, job.run?.select, job.run?.seeds])).sort()
    ])
  }
  const jobs = shard === undefined ? allJobs : TestRunner.shard(allJobs, shard)
  const report = makeAccumulator()
  // a run of one file shows every test of it, and what runs in it as a tree
  const expand = jobs.length === 1
  const jsonl = options.format === "jsonl"
  const encodeEvent = jsonl ? Schema.encodeEffect(Schema.toCodecJson(TestEvent.RunEvent)) : undefined
  const basePrinter = jsonl
    ? printerPlain
    : yield* makePrinter(options.format, expand || options.tree === true, () => report.current)
  const output = jsonl || options.output === "all"
    ? makeOutput(basePrinter, jsonl)
    : makeKeptOutput(basePrinter)
  const printer = output.printer
  const onEvent = options.onEvent

  const writeReport = (result: TestReport.Run<TestAnnotation.Encoded>) =>
    Effect.suspend(() => {
      if (options.report === undefined) return Effect.void
      const file = path.resolve(options.report)
      return Effect.flatMap(
        Effect.orDie(codecs().encode(shard === undefined ? result : { ...result, shard })),
        (json) => Effect.mapError(fs.writeFileString(file, JSON.stringify(json)), usage(`could not write ${file}`))
      )
    })

  // the workflow commands of GitHub are read from stdout and stderr alike
  const writeCi = (result: TestReport.Run<TestAnnotation.Encoded>) =>
    writeCiReports(
      shard === undefined ? result : { ...result, shard },
      options,
      root,
      (text) => jsonl ? Console.error(text) : printer.line(text)
    )

  // only a shard is left with no files, which is not a failure, so a CI
  // matrix with more shards than files passes
  if (jobs.length === 0 && options.shard !== undefined) {
    const line = `shard ${options.shard.index}/${options.shard.count} has no files`
    yield* jsonl ? Console.error(line) : Effect.andThen(printer.line(line), printer.close)
    const ended: TestReport.Run<TestAnnotation.Encoded> = { ...TestReport.empty, status: "ended", shard }
    yield* writeReport(ended)
    yield* writeCi(ended)
    return ended
  }

  if (!jsonl) {
    yield* printer.line(
      `${TestReporter.header(root, jobs.length, { style: printer.style, shard: options.shard })}\n`
    )
  }

  const result = yield* Effect.gen(function*() {
    const redraw = printer.redraw
    if (redraw !== undefined) {
      // what is running goes when the run ends, however it ends
      yield* Effect.addFinalizer(() => printer.close)
      // and is drawn again as time passes, on the live clock
      yield* Effect.forkScoped(
        Effect.forever(Effect.andThen(Effect.sleep(80), redraw)).pipe(
          Effect.provideService(Clock.Clock, liveClock)
        )
      )
    }
    yield* Stream.runForEachArray(
      TestRunner.stream(jsonl ? yield* jsonlJobs(jobs) : jobs, {
        maxWorkers: options.maxWorkers ?? decoded.maxWorkers,
        bail: options.bail ?? decoded.bail,
        onOutput: output.write
      }),
      Effect.fnUntraced(function*(batch) {
        for (let i = 0; i < batch.length; i++) {
          const event = batch[i]
          if (onEvent === undefined && encodeEvent === undefined && report.tryPushPair(event, batch[i + 1])) {
            i++
            continue
          }
          report.push(event)
          if (onEvent !== undefined) yield* onEvent(event)
          if (event._tag === "FileEnded") yield* output.flush(event.job)
          if (encodeEvent !== undefined) {
            yield* Effect.flatMap(Effect.orDie(encodeEvent(event)), (json) => Console.log(JSON.stringify(json)))
            continue
          }
          if (event._tag === "FileEnded") {
            const file = report.current.files[event.job]
            const kept = output.take(event.job, file?.status === "failed")
            if (file !== undefined) {
              const line = TestReporter.file(file, { style: printer.style, expand })
              yield* printer.line(kept === undefined ? line : `${line}\n${kept}`)
            }
          }
        }
      })
    )
    yield* output.flush()
    return report.snapshot()
  }).pipe(
    Effect.scoped,
    Effect.onInterrupt(() =>
      Effect.suspend(() => {
        const stopped = TestReport.stop(report.snapshot(), liveClock.currentTimeMillisUnsafe())
        return Effect.andThen(
          Effect.andThen(
            output.flush(),
            Effect.suspend(() =>
              jsonl ? Effect.void : printEnd(printer, stopped, root, true, [], output.takeAll(), options)
            )
          ),
          Effect.andThen(Effect.ignore(writeReport(stopped)), Effect.ignore(writeCi(stopped)))
        )
      })
    )
  )
  // File filters keep siblings together, but replay can select one module
  // and custom paths can alias unrelated files. Avoid rediscovering projects
  // for a warning when the plan alone cannot prove coverage.
  const projects = request.projects
  const partialProjects = projects !== undefined && decoded.projects.some((p) => !projects.includes(p.name))
  const incomplete = decoded.projects.some((p) => {
    const setting = p.snapshots ?? decoded.snapshots
    if (setting === false) return false
    if (p.discover && (partialProjects || options.rerun || target)) return true
    return typeof setting === "object" && setting.path !== undefined &&
      !!(partialProjects || options.rerun || target || request.file !== undefined || request.paths)
  })
  const warnings = jsonl || incomplete
    ? []
    : yield* obsoleteWarnings(decoded, result, root, allJobs)
  const counts = jsonl ? undefined : yield* printEnd(printer, result, root, false, warnings, [], options)
  yield* writeReport(result)
  const partial = shard !== undefined && shard.count > 1
  const outcome = counts !== undefined && result.status === "ended"
    ? outcomeFromCounts(counts, partial)
    : TestReport.outcome(result, partial)
  if (target !== undefined) {
    const issue = replayIssue(result, target)
    if (issue !== undefined) return yield* new UsageError({ message: `check replay failed: ${issue}` })
  }
  if (outcome._tag === "NoSelection") return yield* new UsageError({ message: "no test was selected" })
  yield* writeCi(result)
  if (options.saveRegressions && result.status === "ended") {
    const groups = new Map<string, Array<TestRegression.Case>>()
    // A digest groups matching errors for display. Each failing test still
    // owns its own regression, even when the reduced examples are identical.
    for (const failed of TestReport.summarize(result).failures) {
      if (failed._tag !== "Test") continue
      const failure = TestReport.failureDigest(failed, { maxLogs: 0, maxFrames: 0 })
      const { check, replay } = failure.error
      const { project, file, id } = failure
      if (!project || !id || !check || !replay) continue
      const item = yield* TestRegression.fromToken(
        project,
        CheckReplay.encode({
          version: 1,
          project,
          file,
          id,
          check,
          recipe: replay
        })
      ).pipe(Effect.mapError(usage("cannot promote regression")))
      const items = groups.get(project) ?? []
      items.push(item)
      groups.set(project, items)
    }
    for (const [project, items] of groups) {
      const store = decoded.projects.find((p) => p.name === project)!.regressions!
      const saved = yield* TestRegression.save({ root, project, ...store }, items).pipe(
        Effect.mapError(usage("cannot save regressions"))
      )
      yield* Console.error(`${project} now has ${saved.length} saved regression case(s)`)
    }
  }
  if (outcome._tag === "Failed") return yield* new TestsFailedError({ failed: outcome.failed })
  return shard === undefined ? result : { ...result, shard }
})

// -----------------------------------------------------------------------------
// The command
// -----------------------------------------------------------------------------

// The run a file written with `--report` holds
const readRun = Effect.fnUntraced(function*(file: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const resolved = path.resolve(file)
  const text = yield* Effect.mapError(fs.readFileString(resolved), usage(`could not read ${resolved}`))
  return yield* Effect.mapError(codecs().decode(text), usage(`${resolved} does not hold a run`))
})

// `--shard 2/4`
const readShard = (text: string): Effect.Effect<TestRunner.Shard, UsageError> => {
  const match = /^(\d+)\/(\d+)$/.exec(text.trim())
  const invalid = new UsageError({
    message: `--shard takes <index>/<count>, such as 2/4, with 1 <= index <= count, not "${text}"`
  })
  return match === null
    ? Effect.fail(invalid)
    : Effect.mapError(decodeShard({ index: Number(match[1]), count: Number(match[2]) }), () => invalid)
}

interface MergeOptions {
  readonly root: string
  readonly report: string | undefined
  readonly junit: string | undefined
  readonly github: boolean
}

// What a merged run ends with: what `run` prints when a run ends, and the
// files it is written to, as JSON and for CI servers
const mergeOutputs = Effect.fnUntraced(function*(
  merged: TestReport.Run<TestAnnotation.Encoded>,
  options: MergeOptions
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const capabilities = yield* TerminalCapabilities.TerminalCapabilities
  const printer: Printer = {
    ...printerPlain,
    style: capabilities.canColor ? TestReporter.ansi : TestReporter.plain
  }
  yield* printEnd(printer, merged, path.resolve(options.root), false, [], [])
  if (options.report !== undefined) {
    const file = path.resolve(options.report)
    const json = yield* Effect.orDie(codecs().encode(merged))
    yield* Effect.mapError(fs.writeFileString(file, JSON.stringify(json)), usage(`could not write ${file}`))
  }
  yield* writeCiReports(merged, options, path.resolve(options.root), printer.line)
})

// `test merge <run.json>...`: the runs the files hold, merged
/** @internal */
export const mergeFiles = Effect.fnUntraced(function*(
  files: ReadonlyArray<string>,
  options: MergeOptions
) {
  const runs = yield* Effect.forEach(files, readRun)
  // TestReport.merge deliberately overlays repeated files. A CI matrix must
  // be disjoint and complete before writing any report or workflow command.
  const matrix = runs[0]?.shard
  const indices = new Set<number>()
  const sources: Array<NonNullable<TestReport.Run["sources"]>[number]> = []
  const owners = new Map<string, number>()
  const combined: Array<TestReport.File<TestAnnotation.Encoded>> = []
  const modules = new Set<string>()
  for (const [index, run] of runs.entries()) {
    if (run.status !== "ended" || run.files.some((file) => file.status === "running" || file.status === "queued")) {
      return yield* new UsageError({ message: `cannot merge unfinished report ${files[index]}` })
    }
    const shard = run.shard
    // Only a shard can rely on a sibling to supply the selected tests.
    if (shard === undefined && TestReport.outcome(run)._tag === "NoSelection") {
      return yield* new UsageError({ message: `no test was selected in ${files[index]}` })
    }
    if (matrix?.count !== shard?.count || matrix?.selection !== shard?.selection) {
      return yield* new UsageError({ message: "reports belong to different shard selections" })
    }
    if (shard !== undefined) {
      if (shard.index > shard.count || indices.has(shard.index)) {
        return yield* new UsageError({ message: `duplicate or invalid shard ${shard.index}/${shard.count}` })
      }
      indices.add(shard.index)
    }
    const offset = combined.length
    for (const file of run.files) {
      const source = JSON.stringify([file.project, file.file ?? null, file.file === undefined ? file.id : null])
      const moduleKey = JSON.stringify([file.project, file.id])
      const owner = owners.get(source)
      if ((owner !== undefined && owner !== index) || modules.has(moduleKey)) {
        return yield* new UsageError({ message: "cannot merge duplicate project files" })
      }
      owners.set(source, index)
      modules.add(moduleKey)
      combined.push({ ...file, job: combined.length })
    }
    if (run.sources === undefined) {
      sources.push({
        jobs: run.files.map((_, job) => job + offset),
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        shard: run.shard,
        ...(run.annotations === undefined ? {} : { annotations: run.annotations })
      })
    } else {
      const positions = run.sources.flatMap((source) => source.jobs)
      if (
        positions.length !== run.files.length || new Set(positions).size !== positions.length ||
        positions.some((job) => job < 0 || job >= run.files.length)
      ) {
        return yield* new UsageError({ message: "invalid source jobs in merged report" })
      }
      for (const source of run.sources) {
        sources.push({ ...source, jobs: source.jobs.map((job) => job + offset) })
      }
    }
  }
  if (matrix !== undefined && indices.size !== matrix.count) {
    return yield* new UsageError({ message: `missing shards: received ${indices.size} of ${matrix.count}` })
  }
  // Reuse the run-level timing and status rules without overlaying siblings.
  const merged = { ...TestReport.merge(runs.map((run) => ({ ...run, files: [] }))), files: combined, sources }
  const outcome = TestReport.outcome(merged, false)
  if (outcome._tag === "NoSelection") return yield* new UsageError({ message: "no test was selected" })
  yield* mergeOutputs(merged, options)
  if (outcome._tag === "Failed") return yield* new TestsFailedError({ failed: outcome.failed })
  return merged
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
export const options = Effect.fnUntraced(function*(
  input: Command.Command.Config.Infer<typeof flags>,
  config: { readonly root: string }
): Effect.fn.Return<Options, UsageError, FileSystem.FileSystem | Path.Path> {
  let replay = Option.getOrUndefined(input.replay)
  if (Option.isSome(input.replayFile)) {
    if (replay !== undefined) return yield* new UsageError({ message: "choose --replay or --replay-file" })
    const file = input.replayFile.value
    const fs = yield* FileSystem.FileSystem
    const limit = CheckReplay.maxLength + 2
    const content = yield* fs.stream(file, { bytesToRead: limit + 1 }).pipe(
      Stream.decodeText(),
      Stream.mkString,
      Effect.mapError(usage(`could not read ${file}`))
    )
    if (content.length > limit) return yield* new UsageError({ message: "replay file too large" })
    replay = content.trim()
  }
  if (replay !== undefined && (Option.isSome(input.rerun) || Option.isSome(input.shard))) {
    return yield* new UsageError({ message: "check replay cannot be combined with --rerun or --shard" })
  }
  const rerun = Option.isSome(input.rerun) ? yield* readRun(input.rerun.value) : undefined
  const shard = Option.isSome(input.shard) ? yield* readShard(input.shard.value) : undefined
  return {
    root: config.root,
    file: Option.getOrUndefined(input.file),
    paths: input.paths,
    projects: input.projects,
    name: Option.getOrUndefined(input.name),
    tags: input.tags,
    excludeTags: input.excludeTags,
    ids: input.ids,
    seed: Option.getOrUndefined(input.seed),
    bail: Option.getOrUndefined(input.bail),
    maxWorkers: Option.getOrUndefined(input.maxWorkers),
    updateSnapshots: Option.getOrUndefined(input.updateSnapshots),
    format: Option.getOrUndefined(input.format),
    tree: input.tree,
    output: Option.getOrUndefined(input.output),
    report: Option.getOrUndefined(input.report),
    rerun,
    replay,
    saveRegressions: input.saveRegressions,
    shard,
    junit: Option.getOrUndefined(input.junit),
    github: input.github
  }
})
