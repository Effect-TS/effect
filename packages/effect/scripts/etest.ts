// Runs the `*.etest.ts` files of the repository with `effect/testing` itself:
//
//   node packages/effect/scripts/etest.ts [path fragments…]   (pnpm test-etest)
//
// Arguments keep the files whose path contains one of them. The exit code is 1
// when a test, suite or file failed, or when a canary below does not hold.
//
// The run tests the runner, so what decides that it passed must not depend on
// the runner being right. The files are found by a plain glob, and the canaries
// are checked by plain code: each file started and ended, no selected test was
// left unrun, and a fixture with a failing test fails.
//
// The files run on workers in this process (`TestRpc.layerWorkersInProcess`).
import { Cause, Effect } from "effect"
import { TestFailure, TestRpc, TestRunner, type TestState } from "effect/testing"
import { globSync } from "node:fs"
import { fileURLToPath } from "node:url"

// Stack traces of the modules the workers evaluate point into their sources,
// through the source maps their loader inlines
process.setSourceMapsEnabled(true)

const root = fileURLToPath(new URL("../../..", import.meta.url))
const fragments = process.argv.slice(2)
const isKept = (file: string) => fragments.length === 0 || fragments.some((fragment) => file.includes(fragment))

const files = globSync("packages/**/test/**/*.etest.ts", {
  cwd: root,
  exclude: (file) => file.includes("node_modules")
})
  .map((file) => `${root}${file}`)
  .filter(isKept)
  .sort()

// A fixture with one passing and one failing test
const canary: TestRunner.Job = { id: `${root}packages/effect/test/testing/fixtures/math-specs.ts` }

const formatFailure = (failure: TestFailure.TestFailure, indent = ""): string => {
  const lines: Array<string> = []
  const msg = TestFailure.message(failure)
  const header = failure._tag === "UnexpectedError" && failure.name !== undefined
    ? msg.length > 0 ? `${failure.name}: ${msg}` : failure.name
    : msg
  lines.push(`${indent}${header}`)
  if ("location" in failure && failure.location !== undefined) {
    lines.push(`${indent}  at ${failure.location.file}:${failure.location.line}:${failure.location.column}`)
  }
  if (failure._tag === "AssertionFailed") {
    if (failure.expected !== undefined) lines.push(`${indent}  expected: ${failure.expected.text}`)
    if (failure.actual !== undefined) lines.push(`${indent}  actual:   ${failure.actual.text}`)
  }
  if ("stack" in failure && failure.stack !== undefined) {
    lines.push(...failure.stack.split("\n").map((line) => `${indent}  ${line}`))
  }
  if (failure._tag === "PropertyFailed" && failure.result._tag === "Falsified" && failure.result.cause !== undefined) {
    lines.push(`${indent}  cause:`)
    lines.push(formatCause(failure.result.cause, `${indent}    `))
  } else if ("cause" in failure && failure.cause !== undefined) {
    lines.push(`${indent}  cause:`)
    lines.push(formatFailure(failure.cause, `${indent}    `))
  }
  return lines.join("\n")
}

const formatCause = (cause: Cause.Cause<TestFailure.TestFailure>, indent = ""): string => {
  const items = TestFailure.failures(cause)
  if (items.length === 0) return Cause.pretty(cause)
  return items.map((item) => formatFailure(item, indent)).join("\n")
}

const describeFailure = (failure: TestState.Failure): string => {
  const file = failure.file.file ?? failure.file.id
  switch (failure._tag) {
    case "Test":
      return `✗ ${file} › ${failure.test.labels.join(" › ")}\n${
        failure.test.result?._tag === "Failed" ? formatCause(failure.test.result.cause) : ""
      }`
    case "Suite":
      return `✗ ${file} › ${failure.suite.labels.join(" › ")}\n${formatCause(failure.suite.failure!)}`
    case "File":
      return `✗ ${file}\n${formatCause(failure.file.failure!)}`
  }
}

const program = Effect.gen(function*() {
  const problems: Array<string> = []

  const canarySummary = yield* TestRunner.run([canary])
  if (canarySummary.passed !== 1 || canarySummary.failed !== 1) {
    problems.push(`the canary should have 1 passed and 1 failed test, but has ${JSON.stringify(canarySummary)}`)
  }

  const started = new Set<string>()
  const ended = new Set<string>()
  const summary = yield* TestRunner.run(files.map((id) => ({ id, project: "effect", timeout: "1 minute" })), {
    onEvent: (event) =>
      Effect.sync(() => {
        if (event._tag === "FileStarted") started.add(event.id)
        if (event._tag === "FileEnded") ended.add(event.id)
      })
  })
  for (const id of files) {
    if (!started.has(id) || !ended.has(id)) problems.push(`${id} did not start and end`)
  }
  if (summary.skipped > 0) problems.push(`${summary.skipped} selected tests did not run`)
  if (files.length > 0 && summary.passed === 0) problems.push("no test passed")

  for (const failure of summary.failures) console.log(describeFailure(failure))
  for (const problem of problems) console.log(`✗ canary: ${problem}`)
  console.log(
    `\n${files.length} files: ${summary.passed} passed, ${summary.failed} failed, ${summary.ignored} ignored, ` +
      `${summary.excluded} excluded`
  )
  return summary.failed === 0 && problems.length === 0
})

const passed = await Effect.runPromise(program.pipe(Effect.provide(TestRpc.layerWorkersInProcess)))
process.exitCode = passed ? 0 : 1
