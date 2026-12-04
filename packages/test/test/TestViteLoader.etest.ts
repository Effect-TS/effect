import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { TestViteLoader } from "@effect/test"
import { assert } from "@effect/vitest"
import { Layer } from "effect"
import { Test, TestRunner, TestServices } from "effect/testing"
import { fileURLToPath } from "node:url"

const viteRoot = fileURLToPath(new URL("../fixtures/vite", import.meta.url))
const greetingSpec = `${viteRoot}/greeting.spec.ts`

const workerKinds = [
  ["threads", NodeTestRunner.layerThreads],
  ["processes", NodeTestRunner.layerProcesses]
] as const

export default Test.root({ label: "TestViteLoader", timeout: "30 seconds" })(function*() {
  yield* Test.suite("loading through Vite")(function*() {
    for (const [kind, workers] of workerKinds) {
      yield* Test.test({
        label: `loads test files with Vite's plugins and transforms on ${kind}`,
        layer: Layer.mergeAll(TestServices.live, workers)
      })(function*() {
        const loader = TestViteLoader.layer({ root: viteRoot })
        const summary = yield* TestRunner.run([{ id: greetingSpec, loader }])
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 0)
      })
    }

    yield* Test.test({
      label: "without TestViteLoader the same file does not load",
      layer: Layer.mergeAll(TestServices.live, NodeTestRunner.layerThreads)
    })(function*() {
      const summary = yield* TestRunner.run([{ id: greetingSpec }])
      assert.strictEqual(summary.passed, 0)
      assert.strictEqual(summary.failed, 1)
      assert.strictEqual(summary.failures[0]._tag, "File")
      assert.strictEqual(summary.failures[0].file.id, greetingSpec)
    })
  })
})
