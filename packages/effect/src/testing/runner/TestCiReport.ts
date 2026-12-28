/**
 * Writes a finished run (`TestReport.Run`) in the formats CI servers read:
 * pure functions from a run to text. Nothing here detects a CI server, reads
 * the environment or writes a file: the caller says what it wants and puts
 * the text where it belongs.
 *
 * **Details**
 *
 * - {@link junit} is a JUnit XML document, which GitLab, Jenkins, Azure
 *   Pipelines, CircleCI and Buildkite read.
 * - {@link githubAnnotations} is the workflow commands that make GitHub
 *   Actions annotate each failure on its line, to print to stdout or stderr.
 * - {@link githubSummary} is Markdown for the file `GITHUB_STEP_SUMMARY`
 *   names. GitHub reads no result file of its own, so these two are the way
 *   a run shows there.
 *
 * Property and model checks use a compact diagnostic. Other failures use
 * plain `TestReporter.failure` details. Both include rerun arguments.
 *
 * **Example** (A failed test in each format)
 *
 * ```ts import.meta.vitest
 * import { Cause } from "effect"
 * import type { TestAnnotation } from "effect/testing"
 * import { TestCiReport, type TestReport } from "effect/testing/runner"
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
 *     root: {
 *       _tag: "Test",
 *       id: "4f1c3b2a9d8e7f60",
 *       labels: ["adds"],
 *       settings: {},
 *       status: "failed",
 *       result: { _tag: "Failed", cause: Cause.fail("2 + 2 is not 5") },
 *       annotations: {},
 *       attempts: [],
 *       location: { file: "test/math.test.ts", line: 3, column: 9 }
 *     }
 *   }]
 * }
 *
 * TestCiReport.junit(run).includes(`<failure message="Error: 2 + 2 is not 5" type="Error">`) // => true
 *
 * const annotation = TestCiReport.githubAnnotations(run, { directory: "packages/math" })
 * annotation.split("::")[1] // => "error file=packages/math/test/math.test.ts,line=3,col=9,title=test/math.test.ts > adds"
 *
 * TestCiReport.githubSummary(run).split("\n")[0] // => "## ❌ Tests failed"
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Effect from "../../Effect.ts"
import * as Xml from "../../encoding/Xml.ts"
import * as CommandLine from "../../process/CommandLine.ts"
import * as Result from "../../Result.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Stream from "../../Stream.ts"
import * as CheckDiagnostic from "../internal/checkDiagnostic.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import type * as TestFailure from "../TestFailure.ts"
import * as TestReport from "./TestReport.ts"
import * as TestReporter from "./TestReporter.ts"

/**
 * Options of the functions here.
 *
 * **Details**
 *
 * - `codecFor`: the codec of the run, the one its annotations were
 *   serialized with (`TestRunner.RunOptions`), the JSON one by default.
 * - `root`: the absolute path of the root of the configuration. The frames
 *   of a stack in a file beneath it are named relative to it, as the files
 *   of the run are.
 * - `directory`: where the root of the configuration is, relative to the
 *   checkout of the repository, such as `"packages/effect"`; empty or
 *   absent when it is the checkout itself. GitHub places an annotation by a
 *   path relative to the checkout, so {@link githubAnnotations} and
 *   {@link githubSummary} put it before each path; {@link junit} ignores it.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Options {
  readonly codecFor?: RpcSerialization.CodecFor | undefined
  readonly root?: string | undefined
  readonly directory?: string | undefined
}

// -----------------------------------------------------------------------------
// Failures as text
// -----------------------------------------------------------------------------

// oxlint-disable-next-line no-control-regex
const ansiEscape = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

// What XML 1.0 does not allow (`Char`), lone surrogates included
// oxlint-disable-next-line no-control-regex
const notXmlChar = /[^\t\n\r\x20-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu

const withoutAnsi = (text: string): string => text.replace(ansiEscape, "")

// Text as XML 1.0 can hold it: without ANSI escapes, and without the
// characters it does not allow
const xmlText = (text: string): string => withoutAnsi(text).replace(notXmlChar, "")

const fileOf = (file: TestReport.File<unknown>): string => file.file ?? file.id

const firstLine = (text: string): string => text.split("\n")[0]

const errorText = (error: TestReport.ErrorSummary): string =>
  error.message.length === 0 ? error.name : `${error.name}: ${error.message}`

// What a failure is: its digest, where it points, and its text, without the
// FAIL line, with the arguments that run it again
interface Rendered {
  readonly digest: TestReport.FailureDigest
  readonly at: TestFailure.Location | undefined
  readonly title: string
  readonly text: string
}

const render = (
  failure: TestReport.Failure<TestAnnotation.Encoded>,
  options: Options | undefined
): Rendered => {
  const digest = TestReport.failureDigest(failure, { codecFor: options?.codecFor, root: options?.root })
  const names = [...(digest.file.length === 0 ? [] : [digest.file]), ...(digest.labels ?? [])]
  const lines = digest.error.diagnostic === undefined
    ? [TestReporter.failure(digest, { header: false })]
    : [CheckDiagnostic.summary(digest.error.diagnostic)]
  const args = TestReporter.rerunArguments(digest)
  if (args.length > 0) lines.push(`   rerun: ${Result.getOrElse(CommandLine.join(args), () => args.join(" "))}`)
  const kind = digest.kind === "test" ? "" : ` (${digest.kind})`
  return {
    digest,
    at: TestReporter.location(digest),
    title: withoutAnsi(`${names.join(" > ")}${kind}`),
    text: withoutAnsi(lines.join("\n"))
  }
}

// A failed earlier attempt of a flaky test, as the failure of the test
const attemptFailure = (
  file: TestReport.File<TestAnnotation.Encoded>,
  test: TestReport.Test<TestAnnotation.Encoded>,
  attempt: TestReport.Test<TestAnnotation.Encoded>["attempts"][number]
): TestReport.Failure<TestAnnotation.Encoded> => ({
  _tag: "Test",
  file,
  test: { ...test, status: "failed", result: attempt.result, annotations: attempt.annotations, attempts: [] }
})

const failedAttempts = (test: TestReport.Test<TestAnnotation.Encoded>) =>
  test.attempts.filter((attempt) => attempt.result._tag === "Failed")

const flakyNote = (test: TestReport.Test<unknown>): string => {
  const failed = test.attempts.filter((attempt) => attempt.result._tag === "Failed").length
  return `passed on attempt ${test.attempts.length + 1}, after ${failed} failed attempt${failed === 1 ? "" : "s"}`
}

// -----------------------------------------------------------------------------
// JUnit
// -----------------------------------------------------------------------------

const seconds = (millis: number | undefined): string =>
  millis === undefined ? "0" : (Math.max(0, millis) / 1000).toFixed(3)

const between = (node: { readonly startedAt?: number | undefined; readonly endedAt?: number | undefined }) =>
  node.startedAt === undefined || node.endedAt === undefined ? undefined : node.endedAt - node.startedAt

// `2026-12-07T10:15:30`, in UTC, as the JUnit schemas write a timestamp
const timestamp = (millis: number | undefined): Record<string, string> =>
  millis === undefined ? {} : { timestamp: new Date(millis).toISOString().slice(0, 19) }

const element = (
  name: string,
  attributes: Readonly<Record<string, string>>,
  children: ReadonlyArray<Xml.Element | string> = []
): Xml.Element => ({ name, attributes, children })

// An element whose children are elements, each on a line of its own,
// indented beneath it
const indented = (node: Xml.Element, depth = 0): Xml.Element => {
  if (node.children.length === 0 || node.children.some((child) => typeof child === "string")) return node
  const inner = `\n${"  ".repeat(depth + 1)}`
  return {
    ...node,
    children: [
      ...node.children.flatMap((child) => [inner, indented(child as Xml.Element, depth + 1)]),
      `\n${"  ".repeat(depth)}`
    ]
  }
}

// `<failure>`, `<error>` or `<flakyFailure>` of a failure
const failureElement = (name: string, rendered: Rendered): Xml.Element => {
  const attributes = {
    message: xmlText(firstLine(errorText(rendered.digest.error))),
    type: xmlText(rendered.digest.error.name)
  }
  const text = xmlText(rendered.text)
  // Surefire's rerun elements hold the text in a `stackTrace` of their own
  return name === "flakyFailure"
    ? element(name, attributes, [element("stackTrace", {}, [text])])
    : element(name, attributes, [text])
}

interface Counts {
  tests: number
  failures: number
  errors: number
  skipped: number
}

const suiteOf = (file: TestReport.File<TestAnnotation.Encoded>, options: Options | undefined) => {
  const name = xmlText(fileOf(file))
  const counts: Counts = { tests: 0, failures: 0, errors: 0, skipped: 0 }
  const cases: Array<Xml.Element> = []
  const testCase = (
    caseName: string,
    millis: number | undefined,
    location: TestFailure.Location | undefined,
    children: ReadonlyArray<Xml.Element>
  ) => {
    counts.tests++
    // the line is only known in this file: a test declared in another one
    // has no line here
    const line = location !== undefined && location.file === fileOf(file) ? { line: String(location.line) } : {}
    cases.push(element(
      "testcase",
      { name: xmlText(caseName), classname: name, time: seconds(millis), file: name, ...line },
      children
    ))
  }
  const errorCase = (failure: TestReport.Failure<TestAnnotation.Encoded>, caseName: string) => {
    counts.errors++
    const rendered = render(failure, options)
    testCase(caseName, failure._tag === "Suite" ? between(failure.suite) : undefined, undefined, [
      failureElement("error", rendered)
    ])
  }
  const visit = (node: TestReport.Node<TestAnnotation.Encoded>): void => {
    switch (node._tag) {
      case "Dynamic":
        return
      case "Suite": {
        for (const child of node.children) visit(child)
        // a suite that failed as a whole, such as its setup, is a case of its own
        if (node.status === "failed") {
          errorCase(
            { _tag: "Suite", file, suite: node },
            node.labels.length === 0 ? fileOf(file) : node.labels.join(" > ")
          )
        }
        return
      }
      case "Test": {
        const caseName = node.labels.join(" > ")
        const millis = between(node)
        switch (node.status) {
          case "excluded":
            return
          case "passed":
            return testCase(
              caseName,
              millis,
              node.location,
              failedAttempts(node).map((attempt) =>
                failureElement("flakyFailure", render(attemptFailure(file, node, attempt), options))
              )
            )
          case "failed":
            counts.failures++
            return testCase(caseName, millis, node.location, [
              failureElement("failure", render({ _tag: "Test", file, test: node }, options))
            ])
          case "ignored":
            counts.skipped++
            return testCase(caseName, millis, node.location, [element("skipped", {})])
          default:
            counts.skipped++
            return testCase(caseName, millis, node.location, [element("skipped", { message: "did not run" })])
        }
      }
    }
  }
  if (file.root !== undefined) visit(file.root)
  // a file that could not run to its end, such as one that did not load
  if (file.failure !== undefined) errorCase({ _tag: "File", file }, fileOf(file))
  const suite = element("testsuite", {
    name,
    tests: String(counts.tests),
    failures: String(counts.failures),
    errors: String(counts.errors),
    skipped: String(counts.skipped),
    time: seconds(between(file)),
    ...timestamp(file.startedAt)
  }, cases)
  return { suite, counts }
}

const encodeXml = (root: Xml.Element): string =>
  Effect.runSync(
    Stream.fromIterable<Xml.Event>([
      { _tag: "Declaration", version: "1.0", encoding: "UTF-8" },
      { _tag: "Text", text: "\n" },
      ...Xml.toEvents(root),
      { _tag: "Text", text: "\n" }
    ]).pipe(Stream.pipeThroughChannel(Xml.encodeString()), Stream.mkString)
  )

/**
 * Renders a run as a JUnit XML document in the dialect GitLab, Jenkins, Azure
 * Pipelines, CircleCI and Buildkite read.
 *
 * **Details**
 *
 * - Each file is a `<testsuite>`, named by its path, with its counts
 *   (`tests`, `failures`, `errors`, `skipped`), its `time` in seconds and
 *   the `timestamp` it started, in UTC. `<testsuites>` holds them, with the
 *   counts of the run.
 * - Each test the run selected is a `<testcase>`: its labels joined with
 *   ` > ` are its `name`, the path of its file its `classname` and `file`,
 *   with its `time` and the `line` it is declared on, when known. A test the
 *   selection excluded is left out.
 * - A failed test has a `<failure>`, whose `message` is the first line of
 *   its error, `type` the name of its error, and a compact check diagnostic or
 *   plain failure details followed by rerun arguments. An ignored test, and one that did not
 *   run, such as after a bail, has `<skipped/>`.
 * - A failure that is not a test's is a `<testcase>` of its own with an
 *   `<error>`: a suite that failed as a whole, such as its setup, named by
 *   its labels, and a file that could not run to its end, such as one that
 *   did not load, whose worker crashed or that timed out, named by its path.
 * - A flaky test passed: it has no `<failure>`, and each of its failed
 *   attempts is a `<flakyFailure>`, as Maven Surefire writes it, which
 *   Jenkins reads and other readers skip.
 * - ANSI escapes and the characters XML 1.0 does not allow are removed from
 *   every text.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const junit = (run: TestReport.Run<TestAnnotation.Encoded>, options?: Options): string => {
  const total: Counts = { tests: 0, failures: 0, errors: 0, skipped: 0 }
  const suites = run.files.map((file) => {
    const { counts, suite } = suiteOf(file, options)
    total.tests += counts.tests
    total.failures += counts.failures
    total.errors += counts.errors
    total.skipped += counts.skipped
    return suite
  })
  return encodeXml(indented(element("testsuites", {
    tests: String(total.tests),
    failures: String(total.failures),
    errors: String(total.errors),
    skipped: String(total.skipped),
    time: seconds(between(run)),
    ...timestamp(run.startedAt)
  }, suites)))
}

// -----------------------------------------------------------------------------
// GitHub Actions
// -----------------------------------------------------------------------------

// The data of a workflow command, as `@actions/core` escapes it
const commandData = (text: string): string =>
  withoutAnsi(text).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")

// The value of a property of a workflow command
const commandProperty = (text: string): string => commandData(text).replaceAll(":", "%3A").replaceAll(",", "%2C")

// A path of the run as GitHub names it, relative to the checkout; undefined
// for a path outside the root of the configuration
const repositoryPath = (file: string, options: Options | undefined): string | undefined => {
  const directory = options?.directory ?? ""
  for (const path of [file, directory]) {
    if (/^(?:[\\/]|[a-z]:)/i.test(path) || path.includes("://") || path.split(/[\\/]/).includes("..")) return undefined
  }
  if (file.length === 0) return undefined
  const prefix = directory.replace(/[\\/]+$/, "")
  return (prefix.length === 0 || prefix === "." ? file : `${prefix}/${file}`).replaceAll("\\", "/")
}

const command = (
  name: "error" | "warning",
  properties: ReadonlyArray<readonly [string, string | number | undefined]>,
  message: string
): string => {
  const props = properties
    .filter((entry): entry is readonly [string, string | number] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${commandProperty(String(value))}`)
    .join(",")
  return `::${name}${props.length === 0 ? "" : ` ${props}`}::${commandData(message)}`
}

const placed = (at: TestFailure.Location | undefined, options: Options | undefined) => {
  const file = at === undefined ? undefined : repositoryPath(at.file, options)
  return file === undefined || at === undefined
    ? []
    : [["file", file], ["line", at.line], ["col", at.column]] as const
}

// The flaky tests of a run, with their files
const flakyTests = (run: TestReport.Run<TestAnnotation.Encoded>) =>
  run.files.flatMap((file) => TestReport.tests(file).filter(TestReport.isFlaky).map((test) => ({ file, test })))

/**
 * Returns GitHub Actions annotation commands, one per
 * line: an `::error` for each failure, and a `::warning` for each flaky
 * test, to print to stdout or stderr.
 *
 * **Details**
 *
 * - A failure is the final attempt of a failed test, a suite that failed as
 *   a whole, or a file that could not run to its end. Its `file`, `line` and
 *   `col` are where it points (`TestReporter.location`), its `title` what
 *   failed, and its message a compact check diagnostic or plain failure
 *   details followed by rerun arguments.
 * - A flaky test is placed on its declaration, with the attempt it passed on.
 * - A path is the one of the run with `directory` before it, so it is
 *   relative to the checkout of the repository. A failure that points
 *   outside the root of the configuration is not placed on a file.
 * - Data and properties are escaped as GitHub reads them back, and ANSI
 *   escapes removed.
 * - GitHub shows at most 10 errors and 10 warnings of a step, and drops the
 *   others. {@link githubSummary} includes failures up to its byte limit.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const githubAnnotations = (run: TestReport.Run<TestAnnotation.Encoded>, options?: Options): string => {
  const lines = TestReport.summarize(run).failures.map((failure) => {
    const rendered = render(failure, options)
    return command("error", [...placed(rendered.at, options), ["title", rendered.title]], rendered.text)
  })
  for (const { file, test } of flakyTests(run)) {
    const at = test.location !== undefined && test.location.file === fileOf(file) ? test.location : undefined
    lines.push(
      command(
        "warning",
        [...placed(at, options), ["title", `flaky: ${[fileOf(file), ...test.labels].join(" > ")}`]],
        flakyNote(test)
      )
    )
  }
  return lines.join("\n")
}

const textEncoder = new TextEncoder()

const bytes = (text: string): number => textEncoder.encode(text).length

const fenceFor = (text: string, minimum: number): string => {
  let longest = minimum - 1
  let run = 0
  for (const char of text) {
    run = char === "`" ? run + 1 : 0
    if (run > longest) longest = run
  }
  return "`".repeat(longest + 1)
}

const inlineCode = (text: string): string => {
  const fence = fenceFor(text, 1)
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : ""
  return `${fence}${pad}${text}${pad}${fence}`
}

const codeBlock = (text: string): string => {
  const fence = fenceFor(text, 3)
  return `${fence}\n${text}\n${fence}`
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`

/**
 * Renders a GitHub Actions step summary for `GITHUB_STEP_SUMMARY` with the
 * run outcome, counts, failure details and flaky tests.
 *
 * **Details**
 *
 * - Paths are those of {@link githubAnnotations}, relative to the checkout
 *   of the repository.
 * - GitHub takes at most 1 MiB of summary from a step. The text stays within
 *   `maxBytes` of UTF-8, 1 MiB by default. Failure details take priority over
 *   flaky tests. A note counts omitted entries when space permits. A limit
 *   too small for the outcome alone produces an empty string.
 *
 * @stability unstable
 * @category rendering
 * @since 4.3.0
 */
export const githubSummary = (
  run: TestReport.Run<TestAnnotation.Encoded>,
  options?: Options & { readonly maxBytes?: number | undefined }
): string => {
  const maxBytes = Math.min(options?.maxBytes ?? Infinity, 1024 * 1024)
  const outcome = TestReport.outcome(run)._tag
  const heading = {
    Passed: "✅ Tests passed",
    Failed: "❌ Tests failed",
    Incomplete: run.status === "stopped" ? "⚠️ Tests interrupted" : "⚠️ Tests incomplete",
    NoSelection: "⚠️ No tests selected",
    EmptyShard: "Empty shard"
  }[outcome]
  const title = `## ${heading}\n`
  let remaining = maxBytes - bytes(title)
  if (!(remaining >= 0)) return ""

  const summary = TestReport.summarize(run)
  const blocks = [title]
  const table = [
    "",
    "| Files | Passed | Failed | Flaky | Ignored | Skipped |",
    "| ---: | ---: | ---: | ---: | ---: | ---: |",
    `| ${run.files.length} | ${summary.passed} | ${summary.failed} | ${summary.flaky} | ${summary.ignored} | ${summary.skipped} |`,
    ""
  ].join("\n")
  if (bytes(table) > remaining) return title
  blocks.push(table)
  remaining -= bytes(table)

  // Reserve the omission notice before accepting each complete entry.
  const note = (failures: number, flaky: number) => {
    const omitted: Array<string> = []
    if (failures > 0) omitted.push(plural(failures, "failure"))
    if (flaky > 0) omitted.push(plural(flaky, "flaky test"))
    return omitted.length === 0 ? "" : `\n_Omitted ${omitted.join(" and ")} to fit the summary._\n`
  }
  let failures = summary.failed
  let flaky = summary.flaky
  const add = (text: string, left: number, retries: number) => {
    const size = bytes(text)
    if (size + bytes(note(left, retries)) > remaining) return false
    blocks.push(text)
    remaining -= size
    failures = left
    flaky = retries
    return true
  }
  for (const failure of summary.failures) {
    const rendered = render(failure, options)
    const at = rendered.at
    const where = at === undefined
      ? ""
      : ` at ${inlineCode(`${repositoryPath(at.file, options) ?? at.file}:${at.line}`)}`
    const header = failures === summary.failed ? `\n### Failures (${failures})\n` : ""
    const block = `${header}\n#### ${inlineCode(rendered.title)}${where}\n\n${codeBlock(rendered.text)}\n`
    if (!add(block, failures - 1, flaky)) break
  }
  if (flaky > 0) {
    for (const { file, test } of flakyTests(run)) {
      const path = repositoryPath(fileOf(file), options) ?? fileOf(file)
      const header = flaky === summary.flaky ? `\n### Flaky tests (${flaky})\n\n` : ""
      const name = inlineCode(withoutAnsi(test.labels.join(" > ")))
      if (!add(`${header}- ${inlineCode(path)} ${name}: ${flakyNote(test)}\n`, failures, flaky - 1)) break
    }
  }
  const tail = note(failures, flaky)
  if (bytes(tail) <= remaining) blocks.push(tail)
  return blocks.join("")
}
