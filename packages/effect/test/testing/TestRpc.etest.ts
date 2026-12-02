import { assert } from "@effect/vitest"

import { Cause, Duration, Effect, Layer, Stream } from "effect"

import { HttpClient, HttpClientRequest, HttpClientResponse, HttpEffect } from "effect/http"

import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc"

import {
  Test,
  TestAnnotation,
  type TestEvent,
  TestExecutor,
  TestLoader,
  type TestResult,
  TestRpc,
  TestRunner,
  TestSettings,
  type TestState
} from "effect/testing"

const boom = new Error("boom")

// ids: "0" addition > "0/0" adds, "0/1" fails; "1" tagged
const files: Record<string, Test.Registered> = {
  "math.ts": Test.register(function*() {
    yield* Test.suite("addition")(function*() {
      yield* Test.test("adds")(Effect.void)

      yield* Test.test({ label: "fails", retries: 1 })(Effect.andThen(Effect.log("before failing"), Effect.fail(boom)))
    })

    yield* Test.test({ label: "tagged", tags: ["unit"] })(Effect.void)
  }),
  "settings.ts": Test.register(function*() {
    // the settings of its run, as they crossed to the worker
    yield* Test.test("reads its settings")(function*() {
      assert.deepStrictEqual(yield* Effect.service(TestSettings.CurrentSettings), {
        ...TestSettings.defaults,
        timeout: Duration.seconds(5),
        runs: 200
      })
    })
  })
}

const LoaderTest = Layer.succeed(
  TestLoader.Importer,
  TestLoader.Importer.of({
    import: ({ url: file }) =>
      Object.hasOwn(files, file)
        ? Effect.succeed(files[file])
        : Effect.fail(new TestLoader.LoadError({ specifier: file, cause: new Error("no such file") }))
  })
)

// A tree of suites and tests, as `{suite children…}`, with what is not selected in parentheses
const renderNode = (node: TestEvent.Node<unknown>): string => {
  const text = node._tag === "Test" ? node.id : `{${[node.id, ...node.children.map(renderNode)].join(" ")}}`
  return node.selected ? text : `(${text})`
}
const describeEvent = (event: TestEvent.PartialEvent) =>
  event._tag === "Discovered"
    ? `Discovered ${renderNode(event.root)}`
    : event._tag === "TestEnded"
    ? `${event._tag} ${event.id} ${event.result._tag}`
    : `${event._tag} ${event.id}`

// A client that talks to a worker (TestRpc.layerServer) over HTTP, served
// in memory, with the given serialization on the wire
const wireClient = Effect.fnUntraced(function*(serialization: Layer.Layer<RpcSerialization.RpcSerialization>) {
  const { httpEffect, protocol } = yield* Effect.provide(RpcServer.makeProtocolWithHttpEffect(), serialization)
  yield* Layer.build(
    TestRpc.layerServer.pipe(Layer.provide(Layer.succeed(RpcServer.Protocol, protocol)), Layer.provide(LoaderTest))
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

export default Test.register(function*() {
  yield* Test.suite("TestRpc")(function*() {
    yield* Test.suite("over the wire")(function*() {
      yield* Test.test("Run streams the events of a file, honouring the run options")(function*() {
        const client = yield* wireClient(RpcSerialization.layerJson)
        const events = yield* Stream.runCollect(client.Run({
          module: TestLoader.External.make({ url: "math.ts" }),
          options: { select: { ids: ["0"] } }
        }))
        assert.deepStrictEqual(events.map(describeEvent), [
          "Discovered { {0 0/0 0/1} (1)}",
          "SuiteStarted ",
          "SuiteStarted 0",
          "TestStarted 0/0",
          "TestEnded 0/0 Succeeded",
          "TestStarted 0/1",
          "TestEnded 0/1 Failed",
          "SuiteEnded 0",
          "SuiteEnded "
        ])
      })

      yield* Test.test("Run streams events that decode into the same results")(function*() {
        const client = yield* wireClient(RpcSerialization.layerJson)
        const events = yield* Stream.runCollect(client.Run({ module: TestLoader.External.make({ url: "math.ts" }) }))
        const summary = events.reduce<TestExecutor.Summary<TestAnnotation.Encoded>>(
          TestExecutor.summarize,
          TestExecutor.emptySummary
        )
        assert.strictEqual(summary.passed, 2)
        assert.strictEqual(summary.failed, 1)
        const failure = (summary.failures[0] as TestEvent.TestEnded<TestAnnotation.Encoded>)
          .result as TestResult.Failure
        assert.include(Cause.pretty(failure.cause), "boom")
      })

      yield* Test.test("annotations are serialized with the codec of the transport, and read with it on the host")(
        function*() {
          for (const serialization of [RpcSerialization.layerJson, RpcSerialization.layerSchemaBinary()]) {
            const client = yield* wireClient(serialization)
            const events = yield* Stream.runCollect(
              client.Run({ module: TestLoader.External.make({ url: "math.ts" }) })
            )
            const read = <V>(annotations: TestAnnotation.Encoded, annotation: TestAnnotation.TestAnnotation<V>) =>
              TestAnnotation.decode(annotations, annotation, client.codecFor)
            const started = events.find((event) =>
              event._tag === "TestStarted" && event.id === "1"
            ) as TestEvent.TestStarted<TestAnnotation.Encoded>
            assert.deepStrictEqual(yield* read(started.annotations, TestAnnotation.tagged), ["unit"])
            // and on the tree it is discovered in, before it starts
            const root = (events[0] as TestEvent.Discovered<TestAnnotation.Encoded>).root as TestEvent.SuiteNode<
              TestAnnotation.Encoded
            >
            const node = root.children.find((child) => child.id === "1") as TestEvent.TestNode<TestAnnotation.Encoded>
            assert.deepStrictEqual(yield* read(node.annotations, TestAnnotation.tagged), ["unit"])
            const failed = events.find((event) => event._tag === "TestEnded" && event.result._tag === "Failed")
            const annotations = (failed as TestEvent.TestEnded<TestAnnotation.Encoded>).annotations
            assert.strictEqual(yield* read(annotations, TestAnnotation.retried), 1)
            // the output of the run that decided the result
            assert.deepStrictEqual(
              (yield* read(annotations, TestAnnotation.output)).map((entry) => entry.message),
              ["before failing"]
            )
          }
        }
      )

      yield* Test.test("TestRunner runs files on a worker, with annotations read on the host")(function*() {
        for (const serialization of [RpcSerialization.layerJson, RpcSerialization.layerSchemaBinary()]) {
          const client = yield* wireClient(serialization)
          const summary = yield* TestRunner.run([{ id: "math.ts", isolate: false }, {
            id: "missing.ts",
            isolate: false
          }], {
            maxWorkers: 1
          }).pipe(Effect.provideService(
            TestRunner.Workers,
            TestRunner.Workers.of({ capacity: 1, spawn: () => Effect.succeed(client) })
          ))
          assert.strictEqual(summary.passed, 2)
          assert.strictEqual(summary.failed, 2)
          const [failedTest, failedFile] = summary.failures
          assert.strictEqual(failedTest._tag === "Test" && failedTest.file.id, "math.ts")
          const { test } = failedTest as Extract<TestState.Failure, { readonly _tag: "Test" }>
          assert.strictEqual(yield* TestAnnotation.decode(test.annotations, TestAnnotation.retried, test.codecFor), 1)
          assert.strictEqual(failedFile._tag === "File" && failedFile.file.id, "missing.ts")
        }
      })

      yield* Test.test("the settings of a run reach the tests on the worker")(function*() {
        const client = yield* wireClient(RpcSerialization.layerJson)
        const events = yield* Stream.runCollect(client.Run({
          module: TestLoader.External.make({ url: "settings.ts" }),
          options: { settings: { timeout: Duration.seconds(5), runs: 200 } }
        }))
        assert.deepStrictEqual(events.map(describeEvent).filter((event) => event.startsWith("TestEnded")), [
          "TestEnded 0 Succeeded"
        ])
      })

      yield* Test.test("a LoadError reaches the host")(function*() {
        const client = yield* wireClient(RpcSerialization.layerJson)
        const error = yield* Effect.flip(
          Stream.runCollect(client.Run({ module: TestLoader.External.make({ url: "missing.ts" }) }))
        )
        assert.instanceOf(error, TestLoader.LoadError)
        assert.strictEqual(error.message, "could not load missing.ts")
        assert.include(String(error.cause), "no such file")
      })
    })
  })
})
