import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Layer, PathFilter } from "effect"
import { TestConfig, TestRunner, type TestState } from "effect/testing"
import { fileURLToPath } from "node:url"

// The root of the repository
const root = fileURLToPath(new URL("../../../..", import.meta.url))

// The `*.etest.ts` files of the repository, which test `effect/testing` with
// itself, and which vitest does not collect
const config = TestConfig.make({
  projects: [{
    name: "effect",
    files: PathFilter.restrict("packages/*/test/**/*.etest.ts", TestConfig.ignored),
    timeout: "1 minute"
  }]
})

const describeFailure = (failure: TestState.Failure): string => {
  const file = failure.file.file ?? failure.file.id
  switch (failure._tag) {
    case "Test":
      return `${file} › ${failure.test.labels.join(" › ")}\n${
        failure.test.result?._tag === "Failed" ? Cause.pretty(failure.test.result.cause) : ""
      }`
    case "Suite":
      return `${file} › ${failure.suite.labels.join(" › ")}\n${Cause.pretty(failure.suite.failure!)}`
    case "File":
      return `${file}\n${Cause.pretty(failure.file.failure!)}`
  }
}

describe("effect/testing", () => {
  it.live("runs its *.etest.ts files with itself, on worker threads", () =>
    Effect.gen(function*() {
      const jobs = yield* TestConfig.jobs(yield* TestConfig.decode(config), { root })
      const summary = yield* TestRunner.run(jobs)
      assert.isAbove(summary.passed, 0)
      assert.strictEqual(summary.failed, 0, summary.failures.map(describeFailure).join("\n\n"))
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeTestRunner.layerThreads))), { timeout: 120_000 })
})
