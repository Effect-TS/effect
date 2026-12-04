import { TestViteLoader } from "@effect/test"
import { assert } from "@effect/vitest"

import { Test, TestRpc, TestRunner, TestServices } from "effect/testing"
import { fileURLToPath } from "node:url"

const viteRoot = fileURLToPath(new URL("../fixtures/vite", import.meta.url))
const greetingSpec = `${viteRoot}/greeting.spec.ts`

export default Test.root({ label: "TestViteLoader", timeout: "30 seconds", layer: TestServices.live })(function*() {
  yield* Test.suite("loading through Vite")(function*() {
    yield* Test.test({
      label: "loads test files with Vite's plugins and transforms",
      layer: TestRpc.layerWorkersInProcess
    })(function*() {
      const loader = TestViteLoader.layer({ root: viteRoot })
      const summary = yield* TestRunner.run([{ id: greetingSpec, loader }])
      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.failed, 0)
    })

    yield* Test.test({
      label: "without TestViteLoader the same file does not load",
      layer: TestRpc.layerWorkersInProcess
    })(function*() {
      const summary = yield* TestRunner.run([{ id: greetingSpec }])
      assert.strictEqual(summary.passed, 0)
      assert.strictEqual(summary.failed, 1)
      assert.strictEqual(summary.failures[0]._tag, "File")
      assert.strictEqual(summary.failures[0].file.id, greetingSpec)
    })
  })
})
