// Runs the `*.etest.ts` files of the repository with `effect/testing` itself:
//
//   node packages/test/scripts/etest.ts [path fragments…]   (pnpm test-etest)
//
// Arguments keep the files whose path contains one of them. The exit code is 1
// when a test, suite or file failed, or when a canary below does not hold.
//
// The run tests the runner, so what decides that it passed must not depend on
// the runner being right. The canaries are checked by plain code: the files run
// are those a plain glob finds, each of them started and ended, no selected test
// was left unrun, and a fixture with a failing test fails.
//
// The files run on workers in this process (`TestRpc.layerWorkersInProcess`).
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Cause, Effect, Layer, PathFilter } from "effect"
import { TestConfig, TestRpc, TestRunner, type TestState } from "effect/testing"
import { globSync } from "node:fs"
import { fileURLToPath } from "node:url"

// Stack traces of the modules the workers evaluate point into their sources,
// through the source maps their loader inlines, such as Vite's
process.setSourceMapsEnabled(true)

const root = fileURLToPath(new URL("../../..", import.meta.url))
const pattern = "packages/**/test/**/*.etest.ts"
const fragments = process.argv.slice(2)
const isKept = (file: string) => fragments.length === 0 || fragments.some((fragment) => file.includes(fragment))

const config = TestConfig.make({
  projects: [{ name: "effect", files: PathFilter.restrict(pattern, TestConfig.ignored), timeout: "1 minute" }]
})

// A fixture with one passing and one failing test
const canary: TestRunner.Job = { id: `${root}packages/effect/test/testing/fixtures/math-specs.ts` }

const describeFailure = (failure: TestState.Failure): string => {
  const file = failure.file.file ?? failure.file.id
  switch (failure._tag) {
    case "Test":
      return `✗ ${file} › ${failure.test.labels.join(" › ")}\n${
        failure.test.result?._tag === "Failed" ? Cause.pretty(failure.test.result.cause) : ""
      }`
    case "Suite":
      return `✗ ${file} › ${failure.suite.labels.join(" › ")}\n${Cause.pretty(failure.suite.failure!)}`
    case "File":
      return `✗ ${file}\n${Cause.pretty(failure.file.failure!)}`
  }
}

const program = Effect.gen(function*() {
  const problems: Array<string> = []

  const canarySummary = yield* TestRunner.run([canary])
  if (canarySummary.passed !== 1 || canarySummary.failed !== 1) {
    problems.push(`the canary should have 1 passed and 1 failed test, but has ${JSON.stringify(canarySummary)}`)
  }

  const jobs = (yield* TestConfig.jobs(yield* TestConfig.decode(config), { root })).filter((job) => isKept(job.id))
  const globbed = globSync(pattern, { cwd: root, exclude: (file) => file.includes("node_modules") })
    .map((file) => `${root}${file}`)
    .filter(isKept)
  const ids = jobs.map((job) => job.id).sort()
  if (JSON.stringify(ids) !== JSON.stringify([...globbed].sort())) {
    problems.push(
      `the files discovered differ from those globbed:\n  ${ids.join("\n  ")}\nvs\n  ${globbed.join("\n  ")}`
    )
  }

  const started = new Set<string>()
  const ended = new Set<string>()
  const summary = yield* TestRunner.run(jobs, {
    onEvent: (event) =>
      Effect.sync(() => {
        if (event._tag === "FileStarted") started.add(event.id)
        if (event._tag === "FileEnded") ended.add(event.id)
      })
  })
  for (const id of ids) {
    if (!started.has(id) || !ended.has(id)) problems.push(`${id} did not start and end`)
  }
  if (summary.skipped > 0) problems.push(`${summary.skipped} selected tests did not run`)
  if (jobs.length > 0 && summary.passed === 0) problems.push("no test passed")

  for (const failure of summary.failures) console.log(describeFailure(failure))
  for (const problem of problems) console.log(`✗ canary: ${problem}`)
  console.log(
    `\n${jobs.length} files: ${summary.passed} passed, ${summary.failed} failed, ${summary.ignored} ignored, ` +
      `${summary.excluded} excluded`
  )
  return summary.failed === 0 && problems.length === 0
})

const passed = await Effect.runPromise(
  program.pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, TestRpc.layerWorkersInProcess)))
)
process.exitCode = passed ? 0 : 1
