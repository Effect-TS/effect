import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { assert } from "@effect/vitest"
import { Cause, Effect, Layer } from "effect"
import {
  Test,
  TestAnnotation,
  TestConfig,
  type TestEvent,
  TestLoader,
  TestRunner,
  TestServices,
  TestState
} from "effect/testing"
import { fileURLToPath } from "node:url"
import { queries } from "./fixtures/testing/annotated.ts"

const fixturesDir = fileURLToPath(new URL("./fixtures/testing", import.meta.url))
const fixture = (name: string) => `${fixturesDir}/${name}`

const workerKinds = [
  ["threads", NodeTestRunner.layerThreads],
  ["processes", NodeTestRunner.layerProcesses]
] as const

export default Test.root({ label: "NodeTestRunner", timeout: "30 seconds" })(function*() {
  yield* Test.suite("running files on workers")(function*() {
    for (const [kind, workers] of workerKinds) {
      yield* Test.test({
        label: `runs files on ${kind}`,
        layer: Layer.mergeAll(TestServices.live, workers)
      })(function*() {
        const summary = yield* TestRunner.run([{ id: fixture("math.ts") }])
        assert.strictEqual(summary.passed, 2)
        assert.strictEqual(summary.failed, 1)
        assert.strictEqual(summary.failures[0]._tag, "Test")
        if (summary.failures[0]._tag === "Test") {
          assert.deepStrictEqual(summary.failures[0].test.labels, ["divides by zero"])
        }
      })
    }
  })

  yield* Test.suite("worker exit and output")(function*() {
    for (const [kind, workers] of workerKinds) {
      yield* Test.test({
        label: `a file whose worker exits on ${kind} fails with the last of stdout and stderr`,
        layer: Layer.mergeAll(TestServices.live, workers)
      })(function*() {
        const summary = yield* TestRunner.run([{ id: fixture("crash.ts") }])
        const fileFailure = summary.failures.find((failure) => failure._tag === "File")
        assert.isDefined(fileFailure)
        if (fileFailure?._tag === "File") {
          const rendered = Cause.pretty(fileFailure.file.failure!)
          assert.include(rendered, "about to exit")
          assert.include(rendered, "going down")
        }
      })
    }
  })

  yield* Test.suite("evaluated code and host module fetches")(function*() {
    for (const [kind, workers] of workerKinds) {
      yield* Test.test({
        label: `${kind} evaluate code their loader answers and ask the host for imports`,
        layer: Layer.mergeAll(TestServices.live, workers)
      })(function*() {
        const fetched: Array<{ readonly specifier: string; readonly importer: string | undefined }> = []
        const loader = Layer.succeed(
          TestLoader.Loader,
          TestLoader.Loader.of({
            load: (specifier, importer) =>
              Effect.sync(() => {
                fetched.push({ specifier, importer })
                if (specifier === "virtual:spec.ts") {
                  return TestLoader.Code.make({
                    url: specifier,
                    code: [
                      `const { Effect } = await __vite_ssr_import__("effect")`,
                      `const { Test } = await __vite_ssr_import__("effect/testing")`,
                      `const { value } = await __vite_ssr_import__("virtual:dep.ts")`,
                      `const root = Test.root("virtual")([`,
                      `  Test.test("reads host module")(Effect.sync(() => {`,
                      `    if (value !== 42) throw new Error("unexpected value: " + value)`,
                      `  }))`,
                      `])`,
                      `__vite_ssr_exportName__("default", () => root)`
                    ].join("\n")
                  })
                }
                if (specifier === "virtual:dep.ts") {
                  return TestLoader.Code.make({
                    url: specifier,
                    code: `__vite_ssr_exportName__("value", () => 42)`
                  })
                }
                return TestLoader.External.make({ url: specifier })
              })
          })
        )

        const summary = yield* TestRunner.run([{ id: "virtual:spec.ts", loader }])
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 0)
        assert.isTrue(
          fetched.some((entry) => entry.specifier === "virtual:dep.ts" && entry.importer === "virtual:spec.ts")
        )
      })
    }
  })

  yield* Test.suite("annotations across workers")(function*() {
    yield* Test.test({
      label: "annotations recorded on a worker are read and rendered on the host",
      layer: Layer.mergeAll(TestServices.live, NodeTestRunner.layerThreads)
    })(function*() {
      let state = TestState.empty
      const summary = yield* TestRunner.run([{ id: fixture("annotated.ts") }], {
        onEvent: (event) =>
          Effect.sync(() => {
            state = TestState.update(state, event)
          })
      })

      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.failed, 0)
      const test = state.files.get(0)?.tests.get("0")
      assert.isDefined(test)
      assert.strictEqual(yield* TestAnnotation.decode(test!.annotations, queries, test!.codecFor), 5)
      assert.deepStrictEqual(
        yield* TestAnnotation.decode(test!.annotations, TestAnnotation.tagged, test!.codecFor),
        ["worker"]
      )
      const output = yield* TestAnnotation.decode(test!.annotations, TestAnnotation.output, test!.codecFor)
      assert.deepStrictEqual(output.map((entry) => entry.message), ["logged on worker"])
      const rendered = yield* TestAnnotation.render(
        test!.annotations,
        [TestAnnotation.tagged, queries],
        test!.codecFor
      )
      assert.deepStrictEqual(rendered, ["#worker", "5 queries"])
    })
  })

  yield* Test.suite("worker isolation")(function*() {
    yield* Test.test({
      label: "isolated files run on workers of their own while non-isolated files share a worker",
      layer: Layer.mergeAll(TestServices.live, NodeTestRunner.layerThreads)
    })(function*() {
      const isolated = yield* TestRunner.run(
        [{ id: fixture("global-a.ts") }, { id: fixture("global-b.ts") }],
        { maxWorkers: 1 }
      )
      assert.strictEqual(isolated.passed, 2)
      assert.strictEqual(isolated.failed, 0)

      const shared = yield* TestRunner.run(
        [
          { id: fixture("global-a.ts"), isolate: false },
          { id: fixture("global-b.ts"), isolate: false }
        ],
        { maxWorkers: 1 }
      )
      assert.strictEqual(shared.passed, 1)
      assert.strictEqual(shared.failed, 1)
    })
  })

  yield* Test.suite("configuration discovered on disk")(function*() {
    yield* Test.test({
      label: "runs the projects of a configuration discovered on disk",
      layer: Layer.mergeAll(TestServices.live, NodeServices.layer, NodeTestRunner.layerThreads)
    })(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          projects: [
            {
              name: "math",
              files: "math.ts",
              run: { select: { tags: ["unit"] } }
            },
            {
              name: "isolated",
              files: ["global-a.ts", "global-b.ts"],
              workers: NodeTestRunner.layerProcesses
            }
          ]
        })
      )

      const jobs = yield* TestConfig.jobs(config, { root: fixturesDir })
      assert.strictEqual(jobs.length, 3)

      const projects: Array<string | undefined> = []
      const summary = yield* TestRunner.run(jobs, {
        onEvent: (event: TestEvent.RunEvent) =>
          Effect.sync(() => {
            if (event._tag === "FileStarted") projects.push(event.project)
          })
      })

      assert.strictEqual(summary.passed, 3)
      assert.strictEqual(summary.failed, 0)
      assert.deepStrictEqual(projects.sort(), ["isolated", "isolated", "math"])
    })
  })
})
