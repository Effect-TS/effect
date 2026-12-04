import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { assert } from "@effect/vitest"
import { Cause, Effect, Layer } from "effect"
import { Test, TestAnnotation, TestConfig, TestLoader, TestRunner, TestServices } from "effect/testing"
import { fileURLToPath } from "node:url"

const fixtures = fileURLToPath(new URL("./fixtures/testing", import.meta.url))
const fixture = (name: string) => `${fixtures}/${name}.ts`
const job = (name: string, isolate = true): TestRunner.Job => ({ id: fixture(name), isolate })

const kinds = [["threads", NodeTestRunner.layerThreads], ["processes", NodeTestRunner.layerProcesses]] as const

// Workers spawn and talk to their host in real time, so each test runs live
const live = <L extends Layer.Layer<any, any, never>>(layer: L) => Layer.mergeAll(TestServices.live, layer)

export default Test.root({ label: "NodeTestRunner", timeout: "30 seconds" })(function*() {
  for (const [kind, workers] of kinds) {
    yield* Test.test({ label: `runs files on ${kind}, and a file whose worker exits fails`, layer: live(workers) })(
      function*() {
        const summary = yield* TestRunner.run([job("math"), job("crash")], { maxWorkers: 2 })
        assert.strictEqual(summary.passed, 2)
        assert.strictEqual(summary.failed, 2)
        // files run at once, so their failures come in either order
        const division = summary.failures.find((failure) => failure._tag === "Test")!
        assert.strictEqual(division.file.id, fixture("math"))
        assert.strictEqual(division._tag === "Test" && division.test.id, "1")
        const crash = summary.failures.find((failure) => failure._tag === "File")!
        assert.strictEqual(crash.file.id, fixture("crash"))
        // what the worker wrote is not written out, but tells why it failed
        const rendered = Cause.pretty(crash.file.failure!)
        assert.include(rendered, "The worker wrote to stderr, last:\ngoing down")
        assert.include(rendered, "The worker wrote to stdout, last:\nabout to exit")
      }
    )
  }

  for (const [kind, workers] of kinds) {
    yield* Test.test({
      label: `${kind} evaluate code their loader answers, asking the host for what it imports`,
      layer: live(workers)
    })(function*() {
      const testing = fileURLToPath(new URL("../../../effect/src/testing/index.ts", import.meta.url))
      const asked: Array<string> = []
      const modules: Record<string, TestLoader.Answer> = {
        "/virtual/math.test.ts": TestLoader.Code.make({
          url: "/virtual/math.test.ts",
          code: [
            `const math = await __vite_ssr_import__("./math.ts")`,
            `const { Test } = await __vite_ssr_import__("effect/testing")`,
            `const __vite_ssr_export_default__ = Test.root(function*() {`,
            `  yield* Test.test("adds")(function*() {`,
            `    if (math.add(1, 2) !== 3) throw new Error("1 + 2 is not 3")`,
            `  })`,
            `})`,
            `__vite_ssr_exportName__("default", () => __vite_ssr_export_default__)`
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
      const summary = yield* TestRunner.run([{ id: "/virtual/math.test.ts", loader }])
      assert.deepStrictEqual(summary, { passed: 1, failed: 0, ignored: 0, skipped: 0, excluded: 0, failures: [] })
      assert.deepStrictEqual(asked, [
        "/virtual/math.test.ts",
        "./math.ts from /virtual/math.test.ts",
        "effect/testing from /virtual/math.test.ts"
      ])
    })
  }

  yield* Test.test({
    label: "annotations recorded on a worker are read on the host",
    layer: live(NodeTestRunner.layerThreads)
  })(
    function*() {
      const seen: Array<ReadonlyArray<string>> = []
      yield* TestRunner.run([job("math")], {
        onEvent: (event) =>
          event._tag === "FileEvent" && event.event._tag === "TestStarted" && event.event.id === "0/1"
            ? Effect.map(
              Effect.orDie(TestAnnotation.decode(event.event.annotations, TestAnnotation.tagged, event.codecFor)),
              (tags) => {
                seen.push(tags)
              }
            )
            : Effect.void
      })
      assert.deepStrictEqual(seen, [["unit"]])
    }
  )

  yield* Test.test({
    label: "an isolated file runs on a worker of its own; others share workers",
    layer: live(NodeTestRunner.layerThreads)
  })(function*() {
    const files = (isolate: boolean) => [job("global-a", isolate), job("global-b", isolate)]
    const isolated = yield* TestRunner.run(files(true), { maxWorkers: 1 })
    assert.strictEqual(isolated.passed, 2)
    const shared = yield* TestRunner.run(files(false), { maxWorkers: 1 })
    assert.strictEqual(shared.passed, 1)
    assert.strictEqual(shared.failed, 1)
  })

  yield* Test.test({
    label: "runs the projects of a configuration, discovered on disk",
    layer: live(Layer.mergeAll(NodeTestRunner.layerThreads, NodeServices.layer))
  })(function*() {
    const config = yield* TestConfig.decode({
      projects: [
        { name: "math", files: "math.ts", workers: NodeTestRunner.layerProcesses },
        { name: "globals", files: "global-*.ts" }
      ],
      maxWorkers: 2
    })
    const started: Array<string> = []
    const jobs = yield* TestConfig.jobs(config, { root: fixtures })
    const summary = yield* TestRunner.run(jobs, {
      maxWorkers: config.maxWorkers,
      onEvent: (event) =>
        Effect.sync(() => {
          if (event._tag === "FileStarted") started.push(`${event.project} ${event.id.slice(fixtures.length + 1)}`)
        })
    })
    assert.sameMembers(started, ["math math.ts", "globals global-a.ts", "globals global-b.ts"])
    assert.strictEqual(summary.passed, 4)
    assert.strictEqual(summary.failed, 1)
  })
})
