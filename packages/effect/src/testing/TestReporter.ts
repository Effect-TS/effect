/**
 * Reports a run of test files as it happens, from the events of `TestRunner`.
 *
 * **Details**
 *
 * A {@link Reporter} sees every `TestEvent.RunEvent` ({@link Reporter.onEvent})
 * and the `TestState.Summary` at the end ({@link Reporter.onEnd}).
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
import type * as TestEvent from "./TestEvent.ts"
import * as TestRunner from "./TestRunner.ts"
import * as TestState from "./TestState.ts"

/**
 * Sees a run as it happens.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Reporter {
  readonly onEvent: (event: TestEvent.RunEvent) => Effect.Effect<void>
  readonly onEnd: (summary: TestState.Summary) => Effect.Effect<void>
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
): Effect.Effect<TestState.Summary, never, TestRunner.Workers> =>
  TestRunner.run(jobs, {
    ...options,
    onEvent: (event) => Effect.forEach(reporters, (reporter) => reporter.onEvent(event), { discard: true })
  }).pipe(
    Effect.tap((summary) => Effect.forEach(reporters, (reporter) => reporter.onEnd(summary), { discard: true }))
  )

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
 * A test is written with what its annotations render
 * (`TestAnnotation.render`), after its name: those of `annotations`, and the
 * built-in `TestAnnotation.retried`, `repeated`, `tagged` and `seed`, as in
 * `✗ payments › refunds  (retried 2×, seed 1234)`. Its annotations are read
 * on this side by the annotations given, so a reporter shows only those it
 * has: give it the annotations of the tests it reports (`TestConfig`'s
 * `annotations`).
 *
 * @stability unstable
 * @category reporters
 * @since 4.1.8
 */
export const console = (options?: {
  readonly root?: string | undefined
  readonly annotations?: ReadonlyArray<TestAnnotation.TestAnnotation<any>> | undefined
  readonly output?: "failed" | "all" | "none" | undefined
}): Effect.Effect<Reporter> =>
  Effect.sync(() => {
    let state = TestState.empty
    const root = options?.root === undefined
      ? undefined
      : options.root.endsWith("/")
      ? options.root
      : `${options.root}/`
    const pathOf = (file: string) => root !== undefined && file.startsWith(root) ? file.slice(root.length) : file

    const outputPolicy = options?.output ?? "failed"
    // The output of a test, read with the codec it crossed with
    const outputOf = (test: TestState.Test) =>
      TestAnnotation.decode(test.annotations, TestAnnotation.output, test.codecFor).pipe(
        Effect.map((output) => output.length === 0 ? [] : ["      Output:", indent(renderOutput(output), "        ")]),
        Effect.catch((error) => Effect.succeed(["      Output could not be read:", indent(error.message, "        ")]))
      )

    // The annotations a test is written with, the built-in ones first, each once
    const annotations = new Map<string, TestAnnotation.TestAnnotation<any>>()
    for (
      const annotation of [
        TestAnnotation.retried,
        TestAnnotation.repeated,
        TestAnnotation.tagged,
        TestAnnotation.seed,
        ...(options?.annotations ?? [])
      ]
    ) {
      if (!annotations.has(annotation.id)) annotations.set(annotation.id, annotation)
    }
    // The line of a test: its mark, its name, and what its annotations render
    const lineOf = (mark: string, test: TestState.Test) =>
      Effect.map(
        TestAnnotation.render(test.annotations, annotations.values(), test.codecFor),
        (rendered) => `  ${mark} ${nameOf(test)}${rendered.length === 0 ? "" : `  (${rendered.join(", ")})`}`
      )

    // A file as a whole, from its state when it ended
    const report = Effect.fnUntraced(function*(file: TestState.File) {
      const lines: Array<string> = []
      let passed = 0
      let failed = 0
      let ignored = 0
      let skipped = 0
      for (const test of file.tests.values()) {
        if (test.status === "skipped") skipped++
        switch (test.result?._tag) {
          case "Succeeded":
          case "Ignored": {
            if (test.result._tag === "Succeeded") passed++
            else ignored++
            const output = outputPolicy === "all" ? yield* outputOf(test) : []
            if (output.length > 0) lines.push(yield* lineOf("✓", test), ...output)
            break
          }
          case "Failed":
            failed++
            lines.push(yield* lineOf("✗", test), indent(renderCause(test.result.cause), "      "))
            if (outputPolicy !== "none") lines.push(...yield* outputOf(test))
            break
        }
      }
      for (const suite of file.suites.values()) {
        if (suite.failure === undefined) continue
        failed++
        lines.push(`  ✗ ${nameOf(suite)}`, indent(renderCause(suite.failure), "      "))
      }
      if (file.failure !== undefined) {
        failed++
        lines.push("  ✗ the file failed to run", indent(renderCause(file.failure), "      "))
      }
      const counts = [
        passed > 0 ? plural(passed, "passed") : undefined,
        failed > 0 ? plural(failed, "failed") : undefined,
        ignored > 0 ? plural(ignored, "ignored") : undefined,
        skipped > 0 ? plural(skipped, "skipped") : undefined
      ].filter((count) => count !== undefined)
      const project = file.project === undefined ? "" : `[${file.project}] `
      const heading = `${failed > 0 ? "✗" : "✓"} ${project}${pathOf(file.file ?? file.id)} (${
        counts.length > 0 ? counts.join(", ") : "no tests"
      })`
      yield* Console.log([heading, ...lines].join("\n"))
    })

    const onEvent = (event: TestEvent.RunEvent): Effect.Effect<void> =>
      Effect.suspend(() => {
        state = TestState.update(state, event)
        if (event._tag !== "FileEnded") return Effect.void
        const file = state.files.get(event.job)!
        // a file is written once, when it ends
        const files = new Map(state.files)
        files.delete(event.job)
        state = { ...state, files }
        return report(file)
      })

    const onEnd = (summary: TestState.Summary): Effect.Effect<void> =>
      Console.log(
        `\nTests: ${summary.passed} passed, ${summary.failed} failed${
          summary.ignored > 0 ? `, ${summary.ignored} ignored` : ""
        }${summary.skipped > 0 ? `, ${summary.skipped} skipped` : ""}`
      )

    return { onEvent, onEnd }
  })
