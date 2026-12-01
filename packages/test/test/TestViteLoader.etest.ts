import { assert } from "@effect/vitest"

import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { TestViteLoader } from "@effect/test"
import { Test, TestRunner } from "effect/testing"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../fixtures/vite", import.meta.url))

export const testViteLoader = Test.suite("TestViteLoader", [
  Test.test("loads test files with Vite's plugins and transforms, on threads and processes", function*() {
    const loader = TestViteLoader.layer({ root })
    const summary = yield* TestRunner.run([
      { file: `${root}/greeting.spec.ts`, loader },
      { file: `${root}/greeting.spec.ts`, loader, workers: NodeTestRunner.layerProcesses }
    ])
    assert.deepStrictEqual(summary, { passed: 2, failed: 0, ignored: 0, skipped: 0, excluded: 0, failures: [] })
  }).pipe(Test.provide(NodeTestRunner.layerThreads), Test.live),
  Test.test("without it, the same file does not load", function*() {
    const summary = yield* TestRunner.run([{ file: `${root}/greeting.spec.ts` }])
    assert.strictEqual(summary.failed, 1)
    assert.strictEqual(summary.failures[0]._tag, "File")
  }).pipe(Test.provide(NodeTestRunner.layerThreads), Test.live)
]) satisfies Test.Spec<never>
