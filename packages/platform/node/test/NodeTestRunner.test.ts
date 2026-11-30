import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { TestAnnotation, type TestExecutor, TestRunner } from "effect/testing"
import { fileURLToPath } from "node:url"

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/testing/${name}.ts`, import.meta.url))

describe("NodeTestRunner", () => {
  for (const workers of ["threads", "processes"] as const) {
    it.live(`runs test files on worker ${workers}, and a file whose worker exits fails`, () =>
      Effect.gen(function*() {
        const summary = yield* TestRunner.run([fixture("math"), fixture("crash")])
        assert.strictEqual(summary.passed, 2)
        assert.strictEqual(summary.failed, 2)
        // files run at once, so their failures come in either order
        const division = summary.failures.find((failure) => failure._tag === "FileEvent") as TestRunner.FileEvent
        assert.strictEqual(division.file, fixture("math"))
        assert.strictEqual((division.event as TestExecutor.TestEnded).id, "division")
        const crash = summary.failures.find((failure) => failure._tag === "FileFailed") as TestRunner.FileFailed
        assert.strictEqual(crash.file, fixture("crash"))
      }).pipe(Effect.provide(NodeTestRunner.layer({ workers, size: 2 }))), { timeout: 30_000 })
  }

  it.live("annotations recorded on a worker are read on the host", () =>
    Effect.gen(function*() {
      const seen: Array<ReadonlyArray<string>> = []
      yield* TestRunner.run([fixture("math")], {
        onEvent: (event) =>
          Effect.sync(() => {
            if (event._tag === "FileEvent" && event.event._tag === "TestStarted" && event.event.id === "addition/1") {
              seen.push(TestAnnotation.get(event.event.annotations, TestAnnotation.tagged))
            }
          })
      })
      assert.deepStrictEqual(seen, [["unit"]])
    }).pipe(Effect.provide(NodeTestRunner.layer({ size: 1 }))), { timeout: 30_000 })

  it.live("each file runs on a worker of its own by default", () =>
    Effect.gen(function*() {
      const files = [fixture("global-a"), fixture("global-b")]
      const isolated = yield* TestRunner.run(files).pipe(Effect.provide(NodeTestRunner.layer({ size: 1 })))
      assert.strictEqual(isolated.passed, 2)
      const shared = yield* TestRunner.run(files).pipe(
        Effect.provide(NodeTestRunner.layer({ size: 1, isolate: false }))
      )
      assert.strictEqual(shared.passed, 1)
      assert.strictEqual(shared.failed, 1)
    }), { timeout: 30_000 })
})
