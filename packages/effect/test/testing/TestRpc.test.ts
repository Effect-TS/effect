import { assert, describe, it } from "@effect/vitest"
import { Cause, Context, Effect, Layer, Stream } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse, HttpEffect } from "effect/http"
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc"
import { Test, TestAnnotation, TestExecutor, TestRpc, TestRunner } from "effect/testing"
import { fileURLToPath } from "node:url"

const boom = new Error("boom")

const files: Record<string, { readonly [name: string]: Test.Spec<never> }> = {
  "math.ts": {
    addition: Test.suite("addition", [Test.test("adds", () => {}), Test.test("fails", Effect.fail(boom))]),
    unit: Test.test("tagged", () => {}).pipe(Test.tag("unit"))
  }
}

const LoaderTest = Layer.succeed(
  TestRpc.Loader,
  TestRpc.Loader.of({
    load: (file) =>
      Object.hasOwn(files, file)
        ? Effect.succeed(files[file])
        : Effect.fail(new TestRpc.LoadError({ file, cause: new Error("no such file") }))
  })
)

const describeEvent = (event: TestExecutor.Event) =>
  event._tag === "TestEnded" ? `${event._tag} ${event.id} ${event.result._tag}` : `${event._tag} ${event.id}`

// A client that talks to a worker (TestRpc.layerServer) over HTTP, served
// in memory, with the given serialization on the wire
const wireClient = Effect.fnUntraced(function*(serialization: Layer.Layer<RpcSerialization.RpcSerialization>) {
  const { httpEffect, protocol } = yield* Effect.provide(RpcServer.makeProtocolWithHttpEffect(), serialization)
  yield* Layer.build(
    TestRpc.layerServer.pipe(
      Layer.provide(Layer.succeed(RpcServer.Protocol, protocol)),
      Layer.provide(LoaderTest)
    )
  )
  const handler = HttpEffect.toWebHandler(httpEffect)
  const httpClient = HttpClient.make((request) =>
    Effect.gen(function*() {
      const webRequest = yield* Effect.orDie(HttpClientRequest.toWeb(request))
      const response = yield* Effect.promise(() => handler(webRequest))
      return HttpClientResponse.fromWeb(request, response)
    })
  )
  return yield* TestRpc.makeClient.pipe(
    Effect.provide(
      RpcClient.layerProtocolHttp({ url: "http://worker/rpc" }).pipe(
        Layer.provide(serialization),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, httpClient))
      )
    )
  )
})

describe("TestRpc", () => {
  describe("in the same process", () => {
    const client = Effect.map(
      Layer.build(TestRpc.layerClientInProcess.pipe(Layer.provide(LoaderTest))),
      Context.get(TestRpc.Client)
    )

    it.effect("List lists the tests of a file", () =>
      Effect.gen(function*() {
        const nodes = yield* (yield* client).List({ file: "math.ts" })
        assert.deepStrictEqual(nodes.map((node) => `${node._tag} ${node.id}`), [
          "Suite ",
          "Suite addition",
          "Test addition/0",
          "Test addition/1",
          "Test unit"
        ])
      }))

    it.effect("Run streams the events of a file, honouring the run options", () =>
      Effect.gen(function*() {
        const events = yield* Stream.runCollect(
          (yield* client).Run({ file: "math.ts", options: { select: { ids: ["addition"] } } })
        )
        assert.deepStrictEqual(events.map(describeEvent), [
          "SuiteStarted ",
          "SuiteStarted addition",
          "TestStarted addition/0",
          "TestEnded addition/0 Succeeded",
          "TestStarted addition/1",
          "TestEnded addition/1 Failed",
          "SuiteEnded addition",
          "SuiteEnded "
        ])
      }))

    it.effect("tests run without the stack frames of the RPC handler that runs them", () =>
      Effect.gen(function*() {
        const exit = yield* Stream.runCollect((yield* client).Run({ file: "math.ts" })).pipe(
          Effect.map((events) =>
            events.flatMap((event) =>
              event._tag === "TestEnded" && event.result._tag === "Failed" ? [event.result.cause] : []
            )
          )
        )
        assert.strictEqual(exit.length, 1)
        for (const reason of exit[0].reasons) {
          assert.isUndefined(Context.getOrUndefined(Cause.reasonAnnotations(reason), Cause.StackTrace))
        }
      }))

    it.effect("a file the loader can't read fails with a LoadError", () =>
      Effect.gen(function*() {
        const error = yield* Effect.flip((yield* client).List({ file: "missing.ts" }))
        assert.instanceOf(error, TestRpc.LoadError)
        assert.strictEqual(error.file, "missing.ts")
      }))
  })

  describe("over the wire", () => {
    it.effect("Run streams events that decode into the same results", () =>
      Effect.gen(function*() {
        const client = yield* wireClient(RpcSerialization.layerJson)
        const events = yield* Stream.runCollect(client.Run({ file: "math.ts" }))
        const summary = events.reduce(TestExecutor.summarize, TestExecutor.emptySummary)
        assert.strictEqual(summary.passed, 2)
        assert.strictEqual(summary.failed, 1)
        const failure = (summary.failures[0] as TestExecutor.TestEnded).result as Test.Failure
        assert.include(Cause.pretty(failure.cause), "boom")
        const unit = events.find((event) =>
          event._tag === "TestStarted" && event.id === "unit"
        ) as TestExecutor.TestStarted
        assert.deepStrictEqual(TestAnnotation.get(unit.annotations, TestAnnotation.tagged), ["unit"])
      }))

    it.effect("annotations are serialized with the codec of the transport, and read with it on the host", () =>
      Effect.gen(function*() {
        for (const serialization of [RpcSerialization.layerJson, RpcSerialization.layerSchemaBinary()]) {
          const client = yield* wireClient(serialization)
          const events = yield* Stream.runCollect(client.Run({ file: "math.ts" }))
          const started = events.find((event) =>
            event._tag === "TestStarted" && event.id === "unit"
          ) as TestExecutor.TestStarted
          assert.deepStrictEqual(TestAnnotation.get(started.annotations, TestAnnotation.tagged), ["unit"])
          const failed = events.find((event) => event._tag === "TestEnded" && event.result._tag === "Failed")
          assert.strictEqual(
            TestAnnotation.get((failed as TestExecutor.TestEnded).result.annotations, TestAnnotation.retried),
            0
          )
        }
      }))

    it.effect("TestRunner runs files on a worker, with annotations read on the host", () =>
      Effect.gen(function*() {
        for (const serialization of [RpcSerialization.layerJson, RpcSerialization.layerSchemaBinary()]) {
          const client = yield* wireClient(serialization)
          const worker: TestRunner.WorkerSpec = { kind: "thread", isolate: false }
          const summary = yield* TestRunner.run([{ file: "math.ts", worker }, { file: "missing.ts", worker }], {
            maxWorkers: 1
          }).pipe(
            Effect.provideService(
              TestRunner.Workers,
              TestRunner.Workers.of({ capacity: 1, spawn: () => Effect.succeed(client) })
            )
          )
          assert.strictEqual(summary.passed, 2)
          assert.strictEqual(summary.failed, 2)
          const [failedTest, failedFile] = summary.failures as [TestRunner.FileEvent, TestRunner.FileFailed]
          assert.strictEqual(failedTest.file, "math.ts")
          assert.strictEqual(
            TestAnnotation.get((failedTest.event as TestExecutor.TestEnded).result.annotations, TestAnnotation.retried),
            0
          )
          assert.strictEqual(failedFile.file, "missing.ts")
        }
      }))

    it.effect("a LoadError reaches the host", () =>
      Effect.gen(function*() {
        const client = yield* wireClient(RpcSerialization.layerJson)
        const error = yield* Effect.flip(Stream.runCollect(client.Run({ file: "missing.ts" })))
        assert.instanceOf(error, TestRpc.LoadError)
        assert.include(String(error.cause), "no such file")
      }))
  })

  describe("layerImport", () => {
    it.effect("imports a file and keeps every spec it exports", () =>
      Effect.gen(function*() {
        const loader = yield* TestRpc.Loader
        const file = fileURLToPath(new URL("./fixtures/math-specs.ts", import.meta.url))
        const specs = yield* loader.load(file)
        assert.deepStrictEqual(Object.keys(specs), ["addition", "division"])
        const summary = yield* TestExecutor.run(specs)
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
      }).pipe(Effect.provide(TestRpc.layerImport)))

    it.effect("fails with a LoadError when the import fails", () =>
      Effect.gen(function*() {
        const loader = yield* TestRpc.Loader
        const error = yield* Effect.flip(loader.load("./does-not-exist.ts"))
        assert.strictEqual(error.file, "./does-not-exist.ts")
      }).pipe(Effect.provide(TestRpc.layerImport)))
  })
})
