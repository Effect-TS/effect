import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestAnnotation, TestConfig, type TestExecutor, TestLoader, TestRunner } from "effect/testing"
import { fileURLToPath } from "node:url"

const fixtures = fileURLToPath(new URL("./fixtures/testing", import.meta.url))
const fixture = (name: string) => `${fixtures}/${name}.ts`
const job = (name: string, worker: TestRunner.WorkerSpec): TestRunner.Job => ({ file: fixture(name), worker })

describe("NodeTestRunner", () => {
  for (const kind of ["thread", "process"] as const) {
    it.live(`runs files on ${kind} workers, and a file whose worker exits fails`, () =>
      Effect.gen(function*() {
        const worker: TestRunner.WorkerSpec = { kind, isolate: true }
        const summary = yield* TestRunner.run([job("math", worker), job("crash", worker)], { maxWorkers: 2 })
        assert.strictEqual(summary.passed, 2)
        assert.strictEqual(summary.failed, 2)
        // files run at once, so their failures come in either order
        const division = summary.failures.find((failure) => failure._tag === "FileEvent") as TestRunner.FileEvent
        assert.strictEqual(division.file, fixture("math"))
        assert.strictEqual((division.event as TestExecutor.TestEnded).id, "division")
        const crash = summary.failures.find((failure) => failure._tag === "FileFailed") as TestRunner.FileFailed
        assert.strictEqual(crash.file, fixture("crash"))
      }).pipe(Effect.provide(NodeTestRunner.layerWorkers)), { timeout: 30_000 })
  }

  for (const kind of ["thread", "process", "inProcess"] as const) {
    it.live(
      `a ${kind} worker evaluates code its loader answers, asking the host for what it imports`,
      () =>
        Effect.gen(function*() {
          const testing = fileURLToPath(new URL("../../../effect/src/testing/index.ts", import.meta.url))
          const asked: Array<string> = []
          const modules: Record<string, TestLoader.Answer> = {
            "/virtual/math.test.ts": TestLoader.Code.make({
              url: "/virtual/math.test.ts",
              code: [
                `const math = await __vite_ssr_import__("./math.ts")`,
                `const { Test } = await __vite_ssr_import__("effect/testing")`,
                `__vite_ssr_exportName__("adds", () => Test.test("adds", () => {`,
                `  if (math.add(1, 2) !== 3) throw new Error("1 + 2 is not 3")`,
                `}))`
              ].join("\n")
            }),
            "./math.ts": TestLoader.Code.make({
              url: "/virtual/math.ts",
              code: `__vite_ssr_exportName__("add", () => (a, b) => a + b)`
            }),
            "effect/testing": TestLoader.External.make({ url: testing })
          }
          const loader = Layer.succeed(TestLoader.Loader, {
            load: (specifier, importer) =>
              Effect.sync(() => {
                asked.push(importer === undefined ? specifier : `${specifier} from ${importer}`)
                return modules[specifier]
              })
          })
          const summary = yield* TestRunner.run([
            { file: "/virtual/math.test.ts", worker: { kind, isolate: true }, loader }
          ])
          assert.deepStrictEqual(summary, { passed: 1, failed: 0, ignored: 0, failures: [] })
          assert.deepStrictEqual(asked, [
            "/virtual/math.test.ts",
            "./math.ts from /virtual/math.test.ts",
            "effect/testing from /virtual/math.test.ts"
          ])
        }).pipe(Effect.provide(NodeTestRunner.layerWorkers)),
      { timeout: 30_000 }
    )
  }

  it.live("runs files in the same process", () =>
    Effect.gen(function*() {
      const summary = yield* TestRunner.run([job("math", { kind: "inProcess", isolate: false })])
      assert.strictEqual(summary.passed, 2)
      assert.strictEqual(summary.failed, 1)
    }).pipe(Effect.provide(NodeTestRunner.layerWorkers)), { timeout: 30_000 })

  it.live("annotations recorded on a worker are read on the host", () =>
    Effect.gen(function*() {
      const seen: Array<ReadonlyArray<string>> = []
      yield* TestRunner.run([job("math", { kind: "thread", isolate: true })], {
        onEvent: (event) =>
          Effect.sync(() => {
            if (event._tag === "FileEvent" && event.event._tag === "TestStarted" && event.event.id === "addition/1") {
              seen.push(TestAnnotation.get(event.event.annotations, TestAnnotation.tagged))
            }
          })
      })
      assert.deepStrictEqual(seen, [["unit"]])
    }).pipe(Effect.provide(NodeTestRunner.layerWorkers)), { timeout: 30_000 })

  it.live("an isolated file runs on a worker of its own; others share workers", () =>
    Effect.gen(function*() {
      const files = (worker: TestRunner.WorkerSpec) => [job("global-a", worker), job("global-b", worker)]
      const isolated = yield* TestRunner.run(files({ kind: "thread", isolate: true }), { maxWorkers: 1 })
      assert.strictEqual(isolated.passed, 2)
      const shared = yield* TestRunner.run(files({ kind: "thread", isolate: false }), { maxWorkers: 1 })
      assert.strictEqual(shared.passed, 1)
      assert.strictEqual(shared.failed, 1)
    }).pipe(Effect.provide(NodeTestRunner.layerWorkers)), { timeout: 30_000 })

  it.live("runs the projects of a configuration, discovered on disk", () =>
    Effect.gen(function*() {
      const config = yield* TestConfig.decode({
        projects: [
          { name: "math", files: "math.ts", worker: { kind: "process" } },
          { name: "globals", files: "global-*.ts" }
        ],
        maxWorkers: 2
      })
      const started: Array<string> = []
      const summary = yield* TestConfig.run(config, {
        root: fixtures,
        onEvent: (event) =>
          Effect.sync(() => {
            if (event._tag === "FileStarted") started.push(`${event.project} ${event.file.slice(fixtures.length + 1)}`)
          })
      })
      assert.sameMembers(started, ["math math.ts", "globals global-a.ts", "globals global-b.ts"])
      assert.strictEqual(summary.passed, 4)
      assert.strictEqual(summary.failed, 1)
    }).pipe(Effect.provide(Layer.mergeAll(NodeTestRunner.layerWorkers, NodeServices.layer))), { timeout: 30_000 })
})
