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
import * as Cause from "../Cause.ts"
import * as Console from "../Console.ts"
import * as Effect from "../Effect.ts"
import type * as Test from "./Test.ts"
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

const indent = (text: string, by: string) =>
  text.split("\n").map((line) => line.length === 0 ? line : by + line).join("\n")

const nameOf = (event: { readonly id: string; readonly labels: ReadonlyArray<string> }) =>
  event.labels.length > 0 ? event.labels.join(" › ") : event.id

const plural = (count: number, word: string) => `${count} ${word}`

/**
 * A {@link Reporter} that writes plain text to the `Console`: each file's
 * results when the file ends, with the cause of each failure, and the counts
 * of the run at the end.
 *
 * **Details**
 *
 * Files run at once, so a file is written as a whole when it ends rather
 * than as its events come. Files are written relative to `root` when they
 * are below it.
 *
 * @stability unstable
 * @category reporters
 * @since 4.1.8
 */
export const console = (options?: { readonly root?: string | undefined }): Effect.Effect<Reporter> =>
  Effect.sync(() => {
    const files = new Map<string, FileReport>()
    const root = options?.root === undefined
      ? undefined
      : options.root.endsWith("/")
      ? options.root
      : `${options.root}/`
    const pathOf = (file: string) => root !== undefined && file.startsWith(root) ? file.slice(root.length) : file

    const onTestEnded = (report: FileReport, event: TestExecutor.TestEnded) => {
      const result: Test.Success | Test.Failure = event.result
      switch (result._tag) {
        case "Succeeded":
          report.passed++
          break
        case "Ignored":
          report.ignored++
          break
        case "Failed":
          report.failed++
          report.lines.push(`  ✗ ${nameOf(event)}`, indent(Cause.pretty(result.cause), "      "))
          break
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
          if (event.event._tag === "TestEnded") onTestEnded(report, event.event)
          else if (event.event._tag === "SuiteFailed") {
            report.failed++
            report.lines.push(`  ✗ ${nameOf(event.event)}`, indent(Cause.pretty(event.event.cause), "      "))
          }
          return Effect.void
        }
        case "FileFailed": {
          const report = files.get(event.file)
          if (report === undefined) return Effect.void
          report.failed++
          report.lines.push("  ✗ the file failed to run", indent(Cause.pretty(event.cause), "      "))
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
