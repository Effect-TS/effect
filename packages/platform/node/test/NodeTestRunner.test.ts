import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestAnnotation, TestConfig, type TestExecutor, TestRunner } from "effect/testing"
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
          { name: "math", include: ["math.ts"], worker: { kind: "process" } },
          { name: "globals", include: ["global-*.ts"] }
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
