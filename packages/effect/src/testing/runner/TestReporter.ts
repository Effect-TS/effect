/**
 * Renders a run of test files as text: pure functions from a
 * `TestReport.Run`, one of its files or one of its failures to strings.
 * Nothing here writes or reads the terminal or a file: the caller prints the
 * text where it wants, says how it is styled ({@link Style}) and how wide it
 * may be, and hands over the source text a code frame shows.
 *
 * **Details**
 *
 * - {@link header} is the line a run starts with.
 * - {@link file} is a file that ended: one line when all of it passed, and
 *   its tree otherwise, each suite without a failure on one line.
 * - {@link progress} is a run that is going: the files running, with the
 *   suites and tests running in them when asked, and the counts so far,
 *   bounded to a terminal.
 * - {@link failure} is one failure in full, with a code frame
 *   ({@link codeFrame}) of where it happened, {@link rule} the lines around
 *   the failures, and {@link summary} the counts of a run, as a block.
 *
 * **Example** (The text of a run)
 *
 * ```ts import.meta.vitest
 * import { Cause } from "effect"
 * import type { TestAnnotation } from "effect/testing"
 * import { TestReport, TestReporter } from "effect/testing/runner"
 *
 * const adds: TestReport.Test<TestAnnotation.Encoded> = {
 *   _tag: "Test",
 *   id: "4f1c3b2a9d8e7f60",
 *   labels: ["math", "adds"],
 *   settings: {},
 *   status: "failed",
 *   result: { _tag: "Failed", cause: Cause.fail("2 + 2 is not 5") },
 *   annotations: {},
 *   attempts: []
 * }
 *
 * const run: TestReport.Run<TestAnnotation.Encoded> = {
 *   _tag: "Run",
 *   version: 1,
 *   status: "ended",
 *   files: [{
 *     _tag: "File",
 *     job: 0,
 *     id: "/repo/test/math.test.ts",
 *     file: "test/math.test.ts",
 *     status: "failed",
 *     root: adds,
 *     startedAt: 0,
 *     endedAt: 12
 *   }]
 * }
 *
 * TestReporter.file(run.files[0]) // => " ✗ test/math.test.ts (1 test | 1 failed) 12ms\n   ✗ math > adds"
 *
 * TestReporter.summary(run) // => " Test Files  1 failed (1)\n      Tests  1 failed | 0 passed (1)"
 *
 * const [failure] = TestReport.summarize(run).failures
 * TestReporter.failure(failure) // => " FAIL  test/math.test.ts > math > adds\nError: 2 + 2 is not 5"
 * TestReporter.rerunArguments(failure) // => ["--file", "test/math.test.ts", "--id", "4f1c3b2a9d8e7f60"]
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import { graphemeWidth, segments, width } from "../../internal/terminalWidth.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as TextDiff from "../../TextDiff.ts"
import * as CheckDiagnostic from "../internal/checkDiagnostic.ts"
import { forEachTest } from "../internal/reportFold.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import type * as TestFailure from "../TestFailure.ts"
import * as TestSearch from "../TestSearch.ts"
import * as TestReport from "./TestReport.ts"

// -----------------------------------------------------------------------------
// Styles
// -----------------------------------------------------------------------------

/**
 * How text is styled, by what it says: each function returns its text as it
 * is shown. {@link plain} leaves every text as it is, and {@link ansi}
 * colours it with ANSI escape codes.
 *
 * **Details**
 *
 * - `passed`, `failed` and `flaky`: what passed, what failed, and what is
 *   flaky or running.
 * - `dim` and `bold`: what is said aside, and what stands out.
 * - `location`: a place in source, such as a frame of a stack.
 * - `badge`: a word on a background of its own, the `"run"` of the
 *   {@link header} or the `"fail"` of a {@link failure}.
 *
 * @stability unstable
 * @category styles
 * @since 4.3.0
 */
export interface Style {
  readonly passed: (text: string) => string
  readonly failed: (text: string) => string
  readonly flaky: (text: string) => string
  readonly dim: (text: string) => string
  readonly bold: (text: string) => string
  readonly location: (text: string) => string
  readonly badge: (text: string, kind: "run" | "fail") => string
}

const identity = (text: string): string => text

/**
 * The style that leaves every text as it is, for a file or a pipe. The
 * default of every function here.
 *
 * @stability unstable
 * @category styles
 * @since 4.3.0
 */
export const plain: Style = {
  passed: identity,
  failed: identity,
  flaky: identity,
  dim: identity,
  bold: identity,
  location: identity,
  badge: identity
}

/**
 * The style of a terminal, as ANSI escape codes: green for what passed, red
 * for what failed, yellow for what is flaky or running, cyan for places in
 * source, and badges in black on cyan or red.
 *
 * @stability unstable
 * @category styles
 * @since 4.3.0
 */
export const ansi: Style = {
  passed: (text) => `\x1b[32m${text}\x1b[39m`,
  failed: (text) => `\x1b[31m${text}\x1b[39m`,
  flaky: (text) => `\x1b[33m${text}\x1b[39m`,
  dim: (text) => `\x1b[2m${text}\x1b[22m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
  location: (text) => `\x1b[36m${text}\x1b[39m`,
  badge: (text, kind) => `\x1b[${kind === "run" ? 46 : 41}m\x1b[30m${text}\x1b[39m\x1b[49m`
}

/**
 * Options of the functions here.
 *
 * **Details**
 *
 * - `codecFor`: the codec of the run, the one its annotations were
 *   serialized with (`TestRunner.RunOptions`), the JSON one by default. It
 *   reads annotations such as the seed of a test.
 * - `style`: how the text is styled, {@link plain} by default.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Options {
  readonly codecFor?: RpcSerialization.CodecFor | undefined
  readonly style?: Style | undefined
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

const fileOf = (file: TestReport.File<unknown>): string => file.file ?? file.id

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`

// How long something took: "41ms", "1.50s", "2m 5s"
const took = (millis: number): string => {
  const ms = Math.max(0, Math.round(millis))
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`
}

// How long something has been going: "0.4s", "12.1s", "2m 5s"
const going = (millis: number): string => {
  const ms = Math.max(0, millis)
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`
}

const tookBetween = (node: { readonly startedAt?: number | undefined; readonly endedAt?: number | undefined }) =>
  node.startedAt === undefined || node.endedAt === undefined ? undefined : node.endedAt - node.startedAt

const marks = { passed: "✓", failed: "✗", flaky: "~", none: "↓", running: "❯" }

// `text` in at most `columns` cells, so a terminal does not wrap it
const fit = (text: string, columns: number): string =>
  text.length <= columns ? text : columns <= 0 ? "" : `${text.slice(0, columns - 1)}…`

// Live output must occupy one physical row per line, including user labels.
const singleLine = (text: string): string =>
  text.replace(/[\p{Control}\p{Line_Separator}\p{Paragraph_Separator}]/gu, " ")

const clip = (text: string, columns: number, fromStart = false): string => {
  if (columns <= 0) return ""
  if (width(text) <= columns) return text
  let remaining = columns - 1
  const parts = segments(text)
  if (fromStart) {
    let start = text.length
    while (start > 0) {
      const { index, segment } = parts.containing(start - 1)!
      remaining -= graphemeWidth(segment)
      if (remaining < 0) break
      start = index
    }
    return `…${text.slice(start)}`
  }
  for (const { index, segment } of parts) {
    remaining -= graphemeWidth(segment)
    if (remaining < 0) return `${text.slice(0, index)}…`
  }
  return text
}

type Part = readonly [text: string, style?: (text: string) => string]
const line = (parts: ReadonlyArray<Part>, columns = Infinity): string => {
  let out = ""
  let left = columns
  for (const [text, style = identity] of parts) {
    if (text.length === 0) continue
    if (columns !== Infinity) {
      const size = width(text)
      if (size > left) {
        if (left > 0) out += style(clip(text, left))
        break
      }
      left -= size
    }
    out += style(text)
  }
  return out
}

// Parts joined with a dim ` | `
const joined = (parts: ReadonlyArray<Part>, style: Style): Array<Part> =>
  parts.flatMap((part, index) => index === 0 ? [part] : [[" | ", style.dim] as const, part])

// -----------------------------------------------------------------------------
// Reruns
// -----------------------------------------------------------------------------

const isFailureDigest = (
  value: TestReport.FailureDigest | TestReport.Failure<TestAnnotation.Encoded>
): value is TestReport.FailureDigest => "kind" in value

/**
 * Returns the arguments that rerun a failure with `TestCommand`. They
 * select its exact file with `--file` (or its module ID for a virtual entry), its
 * project, and, for a test or a suite, its id, with the seed of a test when
 * it recorded one (`TestReport.seedOf`). A file that failed runs again whole.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const rerunArguments = (
  failure: TestReport.FailureDigest | TestReport.Failure<TestAnnotation.Encoded>,
  options?: Options
): ReadonlyArray<string> => {
  const args: Array<string> = []
  if (isFailureDigest(failure)) {
    if (failure.file.length > 0) args.push("--file", failure.file)
    if (failure.project !== undefined) args.push("--project", failure.project)
    if (failure.id !== undefined) args.push("--id", failure.id)
    if (failure.seed !== undefined) args.push("--seed", String(failure.seed))
    return args
  }
  if (failure.file !== undefined) {
    args.push("--file", fileOf(failure.file))
    if (failure.file.project !== undefined) args.push("--project", failure.file.project)
  }
  switch (failure._tag) {
    case "Test": {
      args.push("--id", failure.test.id)
      const seed = TestReport.seedOf(failure.test, options)
      if (seed !== undefined) args.push("--seed", String(seed))
      break
    }
    case "Suite":
      args.push("--id", failure.suite.id)
      break
  }
  return args
}

// -----------------------------------------------------------------------------
// The start of a run
// -----------------------------------------------------------------------------

/**
 * Renders the opening line of a run with a `RUN` badge, the root of its configuration
 * and how many files it runs, followed by the shard it is, such as
 * `shard 2/4`, when `shard` is given (`TestRunner.shard`).
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const header = (
  root: string,
  files: number,
  options?: Options & { readonly shard?: { readonly index: number; readonly count: number } | undefined }
): string => {
  const style = options?.style ?? plain
  const shard = options?.shard === undefined ? "" : ` · shard ${options.shard.index}/${options.shard.count}`
  return `${style.badge(" RUN ", "run")} ${style.dim(`${root} · ${plural(files, "file")}${shard}`)}`
}

// -----------------------------------------------------------------------------
// Files
// -----------------------------------------------------------------------------

// The tests of a tree that were selected
const selected = <A>(node: TestReport.Node<A> | undefined): ReadonlyArray<TestReport.Test<A>> =>
  node === undefined ? [] : TestReport.tests(node).filter((test) => test.status !== "excluded")

// Whether a test or a suite failed in a tree
const hasFailure = (node: TestReport.Node<unknown>): boolean => {
  for (const each of TestReport.walk(node)) {
    if ((each._tag === "Test" || each._tag === "Suite") && each.status === "failed") return true
  }
  return false
}

const nameOf = (labels: ReadonlyArray<string>, above: number): string => labels.slice(above).join(" > ")

// How many tests a group has, and how many of them failed, were ignored or
// did not run: `(310 tests | 2 ignored)`
const counts = (tests: ReadonlyArray<TestReport.Test<unknown>>, style: Style): string => {
  let failed = 0
  let ignored = 0
  let skipped = 0
  for (const test of tests) {
    switch (test.status) {
      case "failed":
        failed++
        break
      case "ignored":
        ignored++
        break
      case "skipped":
        skipped++
        break
    }
  }
  const parts: Array<Part> = [[plural(tests.length, "test"), style.dim]]
  if (failed > 0) parts.push([`${failed} failed`, style.failed])
  if (ignored > 0) parts.push([`${ignored} ignored`, style.dim])
  if (skipped > 0) parts.push([`${skipped} skipped`, style.dim])
  return line([["(", style.dim], ...joined(parts, style), [")", style.dim]])
}

// A suite or a file on one line: how it ended, its name, its counts and how
// long it took
const groupLine = (
  mark: string,
  name: string,
  tests: ReadonlyArray<TestReport.Test<unknown>>,
  millis: number | undefined,
  style: Style
): string => `${mark} ${name} ${counts(tests, style)}${millis === undefined ? "" : style.dim(` ${took(millis)}`)}`

const groupMark = (tests: ReadonlyArray<TestReport.Test<unknown>>, failed: boolean, style: Style): string =>
  failed
    ? style.failed(marks.failed)
    : tests.some((test) => test.status === "passed")
    ? style.passed(marks.passed)
    : style.dim(marks.none)

// A test that ended, on one line
const testLine = (test: TestReport.Test<unknown>, name: string, style: Style): string => {
  const millis = tookBetween(test)
  const time = millis === undefined ? "" : ` ${took(millis)}`
  switch (test.status) {
    case "passed":
      return TestReport.isFlaky(test)
        ? `${style.flaky(`${marks.flaky} ${name}`)}${
          style.dim(`${time} · passed on attempt ${test.attempts.length + 1}`)
        }`
        : `${style.passed(marks.passed)} ${name}${style.dim(time)}`
    case "failed":
      return `${style.failed(`${marks.failed} ${name}`)}${style.dim(time)}`
    case "skipped":
      return style.dim(`${marks.none} ${name} · did not run`)
    default:
      return style.dim(`${marks.none} ${name}`)
  }
}

const pad = (depth: number): string => ` ${"  ".repeat(depth)}`

// The flaky tests of a tree that is on one line, beneath it
const flakyLines = (
  tests: ReadonlyArray<TestReport.Test<unknown>>,
  above: number,
  depth: number,
  style: Style,
  lines: Array<string>
): void => {
  for (const test of tests) {
    if (TestReport.isFlaky(test)) lines.push(`${pad(depth)}${testLine(test, nameOf(test.labels, above), style)}`)
  }
}

// The children of a tree, each on a line, beneath the suites above it. With
// `expand`, every suite shows its children; otherwise only a suite with a
// failure beneath it does, and the others are one line each.
const treeLines = (
  node: TestReport.Node<unknown>,
  above: number,
  depth: number,
  expand: boolean,
  style: Style,
  lines: Array<string>
): void => {
  switch (node._tag) {
    case "Dynamic":
      return
    case "Test": {
      if (node.status === "excluded") return
      lines.push(`${pad(depth)}${testLine(node, nameOf(node.labels, above), style)}`)
      return
    }
    case "Suite": {
      if (node.status === "excluded") return
      // a suite without a label adds no line, and its specs stay where they are
      if (node.labels.length <= above) {
        for (const child of node.children) treeLines(child, above, depth, expand, style, lines)
        return
      }
      const tests = selected(node)
      const failed = hasFailure(node)
      lines.push(
        `${pad(depth)}${
          groupLine(groupMark(tests, failed, style), nameOf(node.labels, above), tests, tookBetween(node), style)
        }`
      )
      if (expand || failed) {
        for (const child of node.children) treeLines(child, node.labels.length, depth + 1, expand, style, lines)
      } else {
        flakyLines(tests, node.labels.length, depth + 1, style, lines)
      }
    }
  }
}

const errorText = (error: TestReport.ErrorSummary): string =>
  error.message.length === 0 ? error.name : `${error.name}: ${error.message}`

/**
 * Renders the result of a completed file.
 *
 * **Details**
 *
 * Its first line is how it ended, its path, how many of its tests were
 * selected (and how many failed, were ignored or did not run), and how long
 * it took. A file where everything passed is that line, with its flaky tests
 * beneath it. A file with a failure keeps its tree beneath it: a suite with
 * a failure beneath it shows each of its tests and suites, and a suite
 * without one is one line, with its flaky tests beneath it. Labels are
 * joined with ` > `. Why the file could not run to its end is its last line.
 *
 * With `expand`, every selected suite and test is beneath it, as a tree,
 * each with how long it took.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const file = (
  value: TestReport.File<TestAnnotation.Encoded>,
  options?: Options & { readonly expand?: boolean | undefined }
): string => {
  const style = options?.style ?? plain
  const tests = selected(value.root)
  const mark = value.status === "failed"
    ? style.failed(marks.failed)
    : value.status === "skipped" || value.status === "queued"
    ? style.dim(marks.none)
    : style.passed(marks.passed)
  const lines = [`${pad(0)}${groupLine(mark, fileOf(value), tests, tookBetween(value), style)}`]
  if (value.root !== undefined) {
    if (options?.expand === true || value.status === "failed") {
      treeLines(value.root, 0, 1, options?.expand === true, style, lines)
    } else {
      flakyLines(tests, 0, 1, style, lines)
    }
  }
  for (const test of tests) {
    const search = TestReport.searchOf(test, options)
    if (search) lines.push(pad(1) + nameOf(test.labels, 0) + " " + TestSearch.summary.render!(search))
  }
  if (value.failure !== undefined) {
    const { error } = TestReport.failureDigest({ _tag: "File", file: value }, options)
    lines.push(
      `${pad(1)}${style.failed(`${marks.failed} ${errorText({ ...error, message: error.message.split("\n")[0] })}`)}`
    )
  }
  return lines.join("\n")
}

// -----------------------------------------------------------------------------
// Counts
// -----------------------------------------------------------------------------

const label = (name: string, style: Style): Part => [name.padStart(11), style.dim]

// ` Test Files  1 failed | 646 passed (647)`
const filesLine = (run: TestReport.Run<unknown>, style: Style): ReadonlyArray<Part> => {
  const count = (status: TestReport.File["status"]) => run.files.filter((file) => file.status === status).length
  const failed = count("failed")
  const passed = count("passed")
  const skipped = count("skipped")
  const parts: Array<Part> = []
  if (failed > 0) parts.push([`${failed} failed`, style.failed])
  if (passed > 0 || failed + skipped === 0) parts.push([`${passed} passed`, style.passed])
  if (skipped > 0) parts.push([`${skipped} skipped`, style.flaky])
  return [label("Test Files", style), ["  "], ...joined(parts, style), [` (${run.files.length})`, style.dim]]
}

// `      Tests  1 failed | 19278 passed | 379 ignored | 1 flaky (19659)`
const testsLine = (run: TestReport.Run<unknown>, style: Style): ReadonlyArray<Part> => {
  const counts = { passed: 0, failed: 0, ignored: 0, skipped: 0, running: 0, pending: 0 }
  let total = 0
  let flaky = 0
  forEachTest(run, (test) => {
    if (test.status === "excluded") return
    counts[test.status]++
    total++
    if (TestReport.isFlaky(test)) flaky++
  })
  const parts: Array<Part> = []
  if (counts.failed > 0) parts.push([`${counts.failed} failed`, style.failed])
  parts.push([`${counts.passed} passed`, style.passed])
  if (counts.ignored > 0) parts.push([`${counts.ignored} ignored`])
  if (counts.skipped > 0) parts.push([`${counts.skipped} skipped`, style.flaky])
  if (flaky > 0) parts.push([`${flaky} flaky`, style.flaky])
  return [label("Tests", style), ["  "], ...joined(parts, style), [` (${total})`, style.dim]]
}

const timeOfDay = (millis: number): string => {
  const date = new Date(millis)
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":")
}

/**
 * Summarizes a run in a block of lines showing its files (failed, passed and
 * not run), its tests (failed, passed, ignored, not run and flaky), the
 * local time it started and how long it took. Counts of zero are left out,
 * except the tests that passed; the time lines are there once the run
 * started, until `now` while it has not ended.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const summary = (
  run: TestReport.Run<unknown>,
  options?: Options & { readonly now?: number | undefined }
): string => {
  const style = options?.style ?? plain
  const lines = [line(filesLine(run, style)), line(testsLine(run, style))]
  if (run.startedAt !== undefined) {
    const end = run.endedAt ?? options?.now
    lines.push(line([label("Start at", style), [`  ${timeOfDay(run.startedAt)}`]]))
    if (end !== undefined) lines.push(line([label("Duration", style), [`  ${took(end - run.startedAt)}`]]))
  }
  return lines.join("\n")
}

// -----------------------------------------------------------------------------
// Progress
// -----------------------------------------------------------------------------

const spinner = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

const doneOf = (tests: ReadonlyArray<TestReport.Test<unknown>>): string =>
  `${tests.filter((test) => test.status !== "pending" && test.status !== "running").length}/${tests.length}`

/**
 * Renders live progress for terminal redraws, showing each file that is
 * running, with how many of its tests ended, then the counts so far and how
 * long the run has taken.
 *
 * **Details**
 *
 * - `now`: the time the text is for, in milliseconds, as the timestamps of
 *   the run's events are.
 * - `tree`: beneath each file, the suites running in it, with how many of
 *   their tests ended, and the tests running in it, with how long they have
 *   run. Off by default: the text then has one line for each file running,
 *   so it keeps its height while the tests of the files come and go.
 * - `columns` and `rows`: the size of the terminal, 80 by 24 by default.
 *   Every line is shorter than `columns`, so the terminal does not wrap it,
 *   paths cut at their start and other text at its end. There are fewer
 *   lines than `rows`: with `tree`, when the trees of the files do not fit,
 *   each file shows the tests running in it, by their labels, then only its
 *   own line; when the lines of the files do not fit, the files that do not
 *   fit are counted on a line of their own; on the smallest terminals only
 *   the counts are left, the tests' first.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const progress = (
  run: TestReport.Run<TestAnnotation.Encoded>,
  options: Options & {
    readonly now: number
    readonly tree?: boolean | undefined
    readonly columns?: number | undefined
    readonly rows?: number | undefined
  }
): string => {
  const style = options.style ?? plain
  // the last column stays empty: a line that fills it wraps on some terminals
  const columns = Math.max(1, (options.columns ?? 80) - 1)
  // the line the cursor rests on after the text is a row too
  const lines = Math.max(1, Math.max(2, options.rows ?? 24) - 1)
  const now = options.now
  const spin = spinner[Math.floor(now / 80) % spinner.length]
  const running = run.files.filter((file) => file.startedAt !== undefined && file.endedAt === undefined)

  const footer: Array<ReadonlyArray<Part>> = [
    filesLine(run, style),
    testsLine(run, style),
    [label("Duration", style), [`  ${going(run.startedAt === undefined ? 0 : now - run.startedAt)}`]]
  ]

  const fileLine = (file: TestReport.File<unknown>): ReadonlyArray<Part> => {
    const count = ` ${doneOf(selected(file.root))}`
    return [[" "], [marks.running, style.flaky], [" "], [
      clip(singleLine(fileOf(file)), columns - 3 - count.length, true)
    ], [
      count,
      style.dim
    ]]
  }
  const testLine = (test: TestReport.Test<unknown>, name: string, depth: number): ReadonlyArray<Part> => [
    [pad(depth)],
    [spin, style.flaky],
    [` ${singleLine(name)}`],
    [test.startedAt === undefined ? "" : ` ${going(now - test.startedAt)}`, style.dim]
  ]
  // what runs in a tree: the suites that started, and the tests running
  const runningLines = (
    node: TestReport.Node<unknown>,
    above: number,
    depth: number,
    out: Array<ReadonlyArray<Part>>
  ): void => {
    if (node._tag === "Test") {
      if (node.status === "running") out.push(testLine(node, nameOf(node.labels, above), depth))
    } else if (node._tag === "Suite" && node.status === "running") {
      if (node.labels.length <= above) {
        for (const child of node.children) runningLines(child, above, depth, out)
        return
      }
      out.push([[pad(depth)], [marks.running, style.flaky], [` ${singleLine(nameOf(node.labels, above))}`], [
        ` ${doneOf(selected(node))}`,
        style.dim
      ]])
      for (const child of node.children) runningLines(child, node.labels.length, depth + 1, out)
    }
  }

  // the files running, as trees or as their running tests with `tree`, or
  // as their lines
  const budget = lines - footer.length - 1
  let body: Array<ReadonlyArray<Part>> = []
  if (running.length > 0 && budget >= 1) {
    body = running.map(fileLine)
    if (options.tree === true) {
      const trees = running.flatMap((file) => {
        const out = [fileLine(file)]
        if (file.root !== undefined) runningLines(file.root, 0, 1, out)
        return out
      })
      const tests = trees.length <= budget ? trees : running.flatMap((file) => [
        fileLine(file),
        ...TestReport.tests(file).filter((test) => test.status === "running").map((test) =>
          testLine(test, nameOf(test.labels, 0), 1)
        )
      ])
      if (tests.length <= budget) body = tests
    }
    if (body.length > budget) {
      const shown = running.slice(0, budget - 1)
      body = [
        ...shown.map(fileLine),
        [[` … and ${plural(running.length - shown.length, shown.length === 0 ? "file" : "more file")}`, style.dim]]
      ]
    }
  }
  if (body.length > 0) return [...body, [], ...footer].map((parts) => line(parts, columns)).join("\n")
  // the counts alone, as many as fit, the tests first
  const kept = [1, 0, 2].slice(0, Math.min(footer.length, lines)).sort()
  return kept.map((index) => line(footer[index], columns)).join("\n")
}

// -----------------------------------------------------------------------------
// Failures
// -----------------------------------------------------------------------------

/**
 * Draws a titled line across `columns` cells. `align: "centre"` puts it in
 * the middle, between spaces, as the line above the failures of a run
 * (`─── Failed Tests 2 ───`), and `align: "end"` at the end, as the line
 * beneath each failure (`────[1/2]─`). It is as wide as `columns`, 80 by
 * default, and unstyled.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const rule = (
  title: string,
  options: { readonly align: "centre" | "end"; readonly columns?: number | undefined }
): string => {
  const columns = options.columns ?? 80
  if (options.align === "end") return `${"─".repeat(Math.max(0, columns - title.length - 1))}${title}─`
  const fill = Math.max(0, columns - title.length - 2)
  const left = Math.floor(fill / 2)
  return `${"─".repeat(left)} ${title} ${"─".repeat(fill - left)}`
}

const parseLocation = (text: string): TestFailure.Location | undefined => {
  const match = /^(.*):(\d+):(\d+)$/.exec(text)
  return match === null ? undefined : { file: match[1], line: Number(match[2]), column: Number(match[3]) }
}

/**
 * Returns the location for a failure’s {@link codeFrame}, using its first
 * frame in user code, or where it is declared when it has none. Its `file`
 * is as the failure names it, relative to the root of the configuration
 * when it is in it.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const location = (
  value: TestReport.FailureDigest | TestReport.Failure<TestAnnotation.Encoded>,
  options?: Options
): TestFailure.Location | undefined => {
  const entry = isFailureDigest(value) ? value : TestReport.failureDigest(value, options)
  const first = entry.frames?.[0] ?? entry.declared
  return first === undefined ? undefined : parseLocation(first)
}

/**
 * Renders the source line at a location with one line of context on each
 * side, line numbers and a caret under the column. The frame scrolls
 * horizontally to keep the caret visible within `columns` (80 by default).
 * Returns `undefined` when the source has no such line.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const codeFrame = (
  at: TestFailure.Location,
  source: string,
  options?: Options & { readonly columns?: number | undefined }
): string | undefined => {
  const style = options?.style ?? plain
  const lines = source.split(/\r\n|\n|\r/)
  if (at.line < 1 || at.line > lines.length) return undefined
  const first = Math.max(1, at.line - 1)
  const last = Math.min(lines.length, at.line + 1)
  const digits = Math.max(3, String(last).length)
  // what is left of a line after its gutter, `  > 123| `, and the last column
  const room = Math.max(2, (options?.columns ?? 80) - 1 - (digits + 6))
  // a column too far right for the room moves every line left, by the same
  // count, so the caret stays beneath it; what is cut off at the start is `…`
  const column = Math.max(1, at.column)
  const offset = column < room ? 0 : column - Math.floor(room / 2)
  const out: Array<string> = []
  for (let number = first; number <= last; number++) {
    const marked = number === at.line
    const whole = lines[number - 1].replaceAll("\t", " ").trimEnd()
    const shifted = offset === 0 || whole.length <= offset ? (offset === 0 ? whole : "") : `…${whole.slice(offset + 1)}`
    const text = fit(shifted, room)
    const gutter = `  ${marked ? style.failed(">") : " "} ${
      marked ? String(number).padStart(digits) : style.dim(String(number).padStart(digits))
    }${style.dim("|")}`
    out.push(text.length === 0 ? gutter : `${gutter} ${text}`)
    if (marked) {
      out.push(`${" ".repeat(digits + 4)}${style.dim("|")} ${" ".repeat(column - 1 - offset)}${style.failed("^")}`)
    }
  }
  return out.join("\n")
}

// A compared value as text: a string with line breaks as it is, anything else as JSON
const valueText = (value: unknown, pretty: boolean): string =>
  typeof value === "string" && pretty && value.includes("\n")
    ? value
    : JSON.stringify(value, null, pretty ? 2 : undefined) ?? String(value)

const maxDiffLines = 60

// The expected and the actual value of a failure: on a line each when they
// are short, and as a line diff of the two otherwise
const compared = (expected: unknown, actual: unknown, style: Style): ReadonlyArray<string> => {
  const one = [valueText(expected, false), valueText(actual, false)]
  if (one.every((text) => text.length <= 60 && !text.includes("\n"))) {
    return [`expected: ${style.passed(one[0])}`, `actual:   ${style.failed(one[1])}`]
  }
  const lines: Array<string> = [`${style.passed("- expected")}  ${style.failed("+ actual")}`]
  const edits = TextDiff.lines(`${valueText(expected, true)}\n`, `${valueText(actual, true)}\n`, { maxEdits: 500 })
  for (const edit of edits) {
    for (const item of edit.items) {
      const line = item.endsWith("\n") ? item.slice(0, -1) : item
      lines.push(
        edit._tag === "Equal"
          ? `  ${line}`
          : edit._tag === "Delete"
          ? style.passed(`- ${line}`)
          : style.failed(`+ ${line}`)
      )
    }
  }
  if (lines.length <= maxDiffLines + 1) return lines
  return [...lines.slice(0, maxDiffLines + 1), style.dim(`… ${plural(lines.length - maxDiffLines - 1, "more line")}`)]
}

// ` FAIL  file > suite > test`: the separators dim, the last name bold
const failHead = (entry: TestReport.FailureDigest, style: Style): string => {
  const names = [...(entry.file.length === 0 ? [] : [entry.file]), ...(entry.labels ?? [])]
  const last = names.pop() ?? ""
  const path = names.map((name) => `${name}${style.dim(" >")} `).join("")
  const kind = entry.kind === "test" ? "" : style.dim(` (${entry.kind})`)
  return `${style.badge(" FAIL ", "fail")} ${path}${style.bold(last)}${kind}`
}

/**
 * Renders a failure with a `FAIL` badge with what failed (the file, and the
 * labels of a test or a suite, joined with ` > `), its error, the values it
 * compared (on a line each, or as a line diff when they are long), the
 * input of a property, the frames of its stack in user code, where it is
 * declared when known, its trailing logs, the tests that failed with the
 * same cause, and its earlier attempts.
 *
 * **Details**
 *
 * Beneath the frame it points at ({@link location}), the first frame or
 * where it is declared, is a code frame of that place ({@link codeFrame}),
 * when `source` gives the text of its file: `source` reads a file as the
 * failure names it, relative to the root of the configuration, and returns
 * `undefined` when it cannot. `columns` is how wide the code frame may be,
 * 80 by default. Set `header` to false for just the details. The caller adds a rerun hint
 * ({@link rerunArguments}).
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const failure = (
  value: TestReport.FailureDigest | TestReport.Failure<TestAnnotation.Encoded>,
  options?: Options & {
    readonly columns?: number | undefined
    readonly header?: boolean | undefined
    readonly source?: ((file: string) => string | undefined) | undefined
  }
): string => {
  const style = options?.style ?? plain
  const entry = isFailureDigest(value) ? value : TestReport.failureDigest(value, options)
  const lines: Array<string> = options?.header === false ? [] : [failHead(entry, style)]
  for (const text of errorText(entry.error).split("\n")) {
    lines.push(text.length === 0 ? "" : style.bold(style.failed(text)))
  }
  if (entry.error.expected !== undefined && entry.error.actual !== undefined) {
    lines.push(...compared(entry.error.expected, entry.error.actual, style))
  } else if (entry.error.expected !== undefined) {
    lines.push(`expected: ${style.passed(valueText(entry.error.expected, false))}`)
  } else if (entry.error.actual !== undefined) {
    lines.push(`actual:   ${style.failed(valueText(entry.error.actual, false))}`)
  }
  if (entry.error.diagnostic?.trace !== undefined) {
    lines.push(...CheckDiagnostic.traceLines(entry.error.diagnostic))
  } else if (entry.error.input !== undefined && entry.error.diagnostic === undefined) {
    lines.push(`input: ${JSON.stringify(entry.error.input)}`)
  }
  // the code frame of where it points, beneath the line that names it
  const frame = (): ReadonlyArray<string> => {
    const at = location(entry)
    const source = at === undefined ? undefined : options?.source?.(at.file)
    const text = at === undefined || source === undefined ? undefined : codeFrame(at, source, options)
    return text === undefined ? [] : [text]
  }
  const frames = entry.frames ?? []
  frames.forEach((each, index) => {
    lines.push(` ${style.location(marks.running)} ${style.location(each)}`)
    if (index === 0) lines.push(...frame())
  })
  if (entry.declared !== undefined) {
    lines.push(`   ${style.dim("declared at")} ${style.location(entry.declared)}`)
    if (frames.length === 0) lines.push(...frame())
  }
  if (entry.logs !== undefined && entry.logs.last.length > 0) {
    lines.push(
      `   ${
        style.dim(
          entry.logs.total > entry.logs.last.length
            ? `logs (last ${entry.logs.last.length} of ${entry.logs.total}):`
            : `logs (${entry.logs.total}):`
        )
      }`
    )
    for (const log of entry.logs.last) lines.push(`     ${log}`)
  }
  if (entry.sameCause !== undefined) {
    const names = entry.sameCause.first.map((labels) => labels.join(" > ")).join(", ")
    const more = entry.sameCause.total - entry.sameCause.first.length
    lines.push(
      `   same cause across ${plural(entry.sameCause.total, "test")}: ${names}${more > 0 ? `, … (+${more} more)` : ""}`
    )
  }
  if (entry.earlierAttempts !== undefined) {
    lines.push(
      `   after ${plural(entry.earlierAttempts.total, "earlier attempt")} ` +
        `(${entry.earlierAttempts.failed} failed, ${entry.earlierAttempts.passed} passed)`
    )
  }
  return lines.join("\n")
}
