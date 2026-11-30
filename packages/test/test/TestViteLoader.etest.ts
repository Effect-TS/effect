import { assert } from "@effect/vitest"

import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { TestViteLoader } from "@effect/test"
import { Test, TestRunner } from "effect/testing"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../fixtures/vite", import.meta.url))

export const testViteLoader = Test.suite("TestViteLoader", [
  Test.test("loads test files with Vite's plugins and transforms, on workers of every kind", function*() {
    const loader = TestViteLoader.layer({ root })
    const summary = yield* TestRunner.run(
      (["thread", "process", "inProcess"] as const).map((kind): TestRunner.Job => ({
        file: `${root}/greeting.spec.ts`,
        worker: { kind, isolate: true },
        loader
      }))
    )
    assert.deepStrictEqual(summary, { passed: 3, failed: 0, ignored: 0, failures: [] })
  }).pipe(Test.provide(NodeTestRunner.layerWorkers), Test.live),
  Test.test("without it, the same file does not load", function*() {
    const summary = yield* TestRunner.run([{
      file: `${root}/greeting.spec.ts`,
      worker: { kind: "thread", isolate: true }
    }])
    assert.strictEqual(summary.failed, 1)
    assert.strictEqual(summary.failures[0]._tag, "FileFailed")
  }).pipe(Test.provide(NodeTestRunner.layerWorkers), Test.live)
])
