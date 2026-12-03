import { assert } from "@effect/vitest"

import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { TestViteLoader } from "@effect/test"
import { Layer } from "effect"
import { Test, TestRunner, TestServices } from "effect/testing"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../fixtures/vite", import.meta.url))

export default Test.register(function*() {
  yield* Test.suite("TestViteLoader")(function*() {
    yield* Test.test({
      label: "loads test files with Vite's plugins and transforms, on threads and processes",
      local: Layer.mergeAll(NodeTestRunner.layerThreads, TestServices.live)
    })(function*() {
      const loader = TestViteLoader.layer({ root })
      const summary = yield* TestRunner.run([
        { id: `${root}/greeting.spec.ts`, loader },
        { id: `${root}/greeting.spec.ts`, loader, workers: NodeTestRunner.layerProcesses }
      ])
      assert.deepStrictEqual(summary, { passed: 2, failed: 0, ignored: 0, skipped: 0, excluded: 0, failures: [] })
    })

    yield* Test.test({
      label: "without it, the same file does not load",
      local: Layer.mergeAll(NodeTestRunner.layerThreads, TestServices.live)
    })(
      function*() {
        const summary = yield* TestRunner.run([{ id: `${root}/greeting.spec.ts` }])
        assert.strictEqual(summary.failed, 1)
        assert.strictEqual(summary.failures[0]._tag, "File")
      }
    )
  })
})
