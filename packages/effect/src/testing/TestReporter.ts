/**
 * Reports a run of test files as it happens, from the events of `TestRunner`.
 *
 * **Details**
 *
 * A {@link Reporter} sees every `TestRunner.Event` ({@link Reporter.onEvent})
 * and the `TestRunner.Summary` at the end ({@link Reporter.onEnd}).
 * {@link run} runs jobs with reporters. {@link console} writes plain text to
 * the `Console`.
 *
 * **Example** (Reporting a run to the console)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { TestReporter, type TestRunner } from "effect/testing"
 *
 * declare const jobs: ReadonlyArray<TestRunner.Job>
 *
 * const program = Effect.gen(function*() {
 *   const reporter = yield* TestReporter.console({ root: "/repo" })
 *   return yield* TestReporter.run(jobs, [reporter])
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import type * as Cause from "../Cause.ts"
import * as Console from "../Console.ts"
import * as Effect from "../Effect.ts"
import * as Formatter from "../Formatter.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import type * as TestExecutor from "./TestExecutor.ts"
import * as TestRunner from "./TestRunner.ts"

/**
 * Sees a run as it happens.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Reporter {
  readonly onEvent: (event: TestRunner.Event) => Effect.Effect<void>
  readonly onEnd: (summary: TestRunner.Summary) => Effect.Effect<void>
}

/**
 * Runs jobs with `TestRunner.run`, showing every event and the summary to each
 * reporter, in order.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const run = (
  jobs: Iterable<TestRunner.Job>,
  reporters: ReadonlyArray<Reporter>,
  options?: TestRunner.RunOptions
): Effect.Effect<TestRunner.Summary, never, TestRunner.Workers> =>
  TestRunner.run(jobs, {
    ...options,
    onEvent: (event) => Effect.forEach(reporters, (reporter) => reporter.onEvent(event), { discard: true })
  }).pipe(
    Effect.tap((summary) => Effect.forEach(reporters, (reporter) => reporter.onEnd(summary), { discard: true }))
  )

interface FileReport {
  readonly project: string | undefined
  passed: number
  failed: number
  ignored: number
  readonly lines: Array<string>
}

// Stack frames of the runtime and of Effect itself
const internalFrame = /\bnode:[a-z]|\/effect\/(src|dist)\/|\/node_modules\/effect\//

const renderValue = (value: unknown, depth: number): Array<string> => {
  if (!(value instanceof Error)) {
    return [typeof value === "string" ? value : Formatter.format(value, { space: 2 })]
  }
  const lines = [value.message === "" ? value.name : `${value.name}: ${value.message}`]
  for (const line of (value.stack ?? "").split("\n")) {
    const frame = line.trim()
    if (frame.startsWith("at ") && !internalFrame.test(frame)) lines.push(`  ${frame}`)
  }
  if (value.cause !== undefined && depth < 10) {
    const [first, ...rest] = renderValue(value.cause, depth + 1)
    lines.push(`Caused by: ${first}`, ...rest)
  }
  return lines
}

/**
 * Renders the cause of a failure as text, best-effort, whatever the test
 * threw or failed with.
 *
 * **Details**
 *
 * An `Error` renders as its name and message, the stack frames outside the
 * runtime and Effect, and its `cause`. Any other value renders formatted.
 *
 * @stability unstable
 * @category rendering
 * @since 4.1.8
 */
export const renderCause = (cause: Cause.Cause<unknown>): string =>
  cause.reasons.map((reason) =>
    (reason._tag === "Fail"
      ? renderValue(reason.error, 0)
      : reason._tag === "Die"
      ? renderValue(reason.defect, 0)
      : ["interrupted"]).join("\n")
  ).join("\n")

const indent = (text: string, by: string) =>
  text.split("\n").map((line) => line.length === 0 ? line : by + line).join("\n")

const nameOf = (event: { readonly id: string; readonly labels: ReadonlyArray<string> }) =>
  event.labels.length > 0 ? event.labels.join(" › ") : event.id

const plural = (count: number, word: string) => `${count} ${word}`

/**
 * Renders the output a test captured (`TestAnnotation.output`) as text: one
 * line per log, labelled with its level.
 *
 * @stability unstable
 * @category rendering
 * @since 4.1.8
 */
export const renderOutput = (output: ReadonlyArray<TestAnnotation.OutputEntry>): string =>
  output.map((entry) => {
    const label = entry.level.toUpperCase()
    const annotations = entry.annotations === undefined
      ? ""
      : ` (${Object.entries(entry.annotations).map(([key, value]) => `${key}: ${value}`).join(", ")})`
    return `${label}: ${indent(entry.message, "  ").trimStart()}${annotations}`
  }).join("\n")

/**
 * A {@link Reporter} that writes plain text to the `Console`: each file's
 * results when the file ends, with the cause of each failure, and the counts
 * of the run at the end.
 *
 * **Details**
 *
 * Files run at once, so a file is written as a whole when it ends rather
 * than as its events come. Files are written relative to `root` when they
 * are below it. `output` says whose captured output (`TestAnnotation.output`)
 * is written: of failed tests (the default), of all tests, or of none.
 *
 * @stability unstable
 * @category reporters
 * @since 4.1.8
 */
export const console = (options?: {
  readonly root?: string | undefined
  readonly output?: "failed" | "all" | "none" | undefined
}): Effect.Effect<Reporter> =>
  Effect.sync(() => {
    const files = new Map<string, FileReport>()
    const root = options?.root === undefined
      ? undefined
      : options.root.endsWith("/")
      ? options.root
      : `${options.root}/`
    const pathOf = (file: string) => root !== undefined && file.startsWith(root) ? file.slice(root.length) : file

    const outputPolicy = options?.output ?? "failed"
    // The output of a test, read with the codec it crossed with
    const outputOf = (
      event: TestRunner.FileEvent & { readonly event: TestExecutor.TestEnded<TestAnnotation.Encoded> }
    ) =>
      TestAnnotation.decode(event.event.result.annotations, TestAnnotation.output, event.codecFor).pipe(
        Effect.map((output) => output.length === 0 ? [] : ["      Output:", indent(renderOutput(output), "        ")]),
        Effect.catch((error) => Effect.succeed(["      Output could not be read:", indent(error.message, "        ")]))
      )

    const onTestEnded = (
      report: FileReport,
      fileEvent: TestRunner.FileEvent & { readonly event: TestExecutor.TestEnded<TestAnnotation.Encoded> }
    ): Effect.Effect<void> => {
      const event = fileEvent.event
      const result = event.result
      switch (result._tag) {
        case "Succeeded":
        case "Ignored": {
          if (result._tag === "Succeeded") report.passed++
          else report.ignored++
          if (outputPolicy !== "all") return Effect.void
          return Effect.map(outputOf(fileEvent), (output) => {
            if (output.length > 0) report.lines.push(`  ✓ ${nameOf(event)}`, ...output)
          })
        }
        case "Failed":
          report.failed++
          report.lines.push(`  ✗ ${nameOf(event)}`, indent(renderCause(result.cause), "      "))
          if (outputPolicy === "none") return Effect.void
          return Effect.map(outputOf(fileEvent), (output) => {
            report.lines.push(...output)
          })
      }
    }

    const onEvent = (event: TestRunner.Event): Effect.Effect<void> => {
      switch (event._tag) {
        case "FileStarted":
          files.set(event.file, { project: event.project, passed: 0, failed: 0, ignored: 0, lines: [] })
          return Effect.void
        case "FileEvent": {
          const report = files.get(event.file)
          if (report === undefined) return Effect.void
          const fileEvent = event.event
          if (fileEvent._tag === "TestEnded") return onTestEnded(report, { ...event, event: fileEvent })
          if (fileEvent._tag === "SuiteFailed") {
            report.failed++
            report.lines.push(`  ✗ ${nameOf(fileEvent)}`, indent(renderCause(fileEvent.cause), "      "))
          }
          return Effect.void
        }
        case "FileFailed": {
          const report = files.get(event.file)
          if (report === undefined) return Effect.void
          report.failed++
          report.lines.push("  ✗ the file failed to run", indent(renderCause(event.cause), "      "))
          return Effect.void
        }
        case "FileEnded": {
          const report = files.get(event.file)
          if (report === undefined) return Effect.void
          files.delete(event.file)
          const counts = [
            report.passed > 0 ? plural(report.passed, "passed") : undefined,
            report.failed > 0 ? plural(report.failed, "failed") : undefined,
            report.ignored > 0 ? plural(report.ignored, "ignored") : undefined
          ].filter((count) => count !== undefined)
          const project = report.project === undefined ? "" : `[${report.project}] `
          const heading = `${report.failed > 0 ? "✗" : "✓"} ${project}${pathOf(event.file)} (${
            counts.length > 0 ? counts.join(", ") : "no tests"
          })`
          return Console.log([heading, ...report.lines].join("\n"))
        }
      }
    }

    const onEnd = (summary: TestRunner.Summary): Effect.Effect<void> =>
      Console.log(
        `\nTests: ${summary.passed} passed, ${summary.failed} failed${
          summary.ignored > 0 ? `, ${summary.ignored} ignored` : ""
        }`
      )

    return { onEvent, onEnd }
  })
