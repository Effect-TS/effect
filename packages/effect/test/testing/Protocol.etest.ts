import { assert } from "@effect/vitest"
import { Cause, Duration, Effect, Layer, Option, Queue, Stream } from "effect"
import { RpcClient, type RpcMessage, RpcSerialization, RpcServer } from "effect/rpc"
import { Test, TestAnnotation, TestExecutor, TestLoader, TestRpc, TestRunner } from "effect/testing"
import { Worker, WorkerRunner } from "effect/workers"
import annotatedRoot, { queries } from "./fixtures/protocol/annotated-specs.ts"
import { observedSettings } from "./fixtures/protocol/settings-specs.ts"
import { runSpec } from "./support.ts"

const mathSpecsUrl = new URL("./fixtures/math-specs.ts", import.meta.url).href
const annotatedSpecsUrl = new URL("./fixtures/protocol/annotated-specs.ts", import.meta.url).href
const settingsSpecsUrl = new URL("./fixtures/protocol/settings-specs.ts", import.meta.url).href
const notRootUrl = new URL("./fixtures/loaders/not-root.ts", import.meta.url).href
const missingUrl = new URL("./fixtures/protocol/does-not-exist.ts", import.meta.url).href

/**
 * Connects `TestRpc.layerServer` and `TestRpc.layerClient` in memory through a
 * real `RpcSerialization` parser pair so every request and streamed event is
 * encoded and decoded across a wire boundary.
 */
const makeSerializedClientLayer = (
  serializationLayer: Layer.Layer<RpcSerialization.RpcSerialization>,
  loaderLayer: Layer.Layer<TestLoader.Loader> = TestLoader.layerNative
): Layer.Layer<TestRpc.Client> => {
  const protocols = Layer.effectContext(
    Effect.gen(function*() {
      const serialization = yield* RpcSerialization.RpcSerialization
      const clientParser = serialization.makeUnsafe()
      const serverParser = serialization.makeUnsafe()
      const toServer = yield* Queue.unbounded<Uint8Array | string>()
      const toClient = yield* Queue.unbounded<Uint8Array | string>()
      const disconnects = yield* Queue.make<number>()

      const server = yield* RpcServer.Protocol.make((writeRequest) =>
        Effect.gen(function*() {
          yield* Effect.forever(
            Effect.flatMap(Queue.take(toServer), (frame) =>
              Effect.forEach(
                serverParser.decode(frame) as ReadonlyArray<RpcMessage.FromClientEncoded>,
                (message) => writeRequest(0, message),
                { discard: true }
              ))
          ).pipe(Effect.forkScoped)
          return {
            disconnects,
            send: (_clientId, response) => {
              const frame = serverParser.encode(response)
              return frame === undefined ? Effect.void : Effect.asVoid(Queue.offer(toClient, frame))
            },
            end: () => Effect.void,
            clientIds: Effect.succeed(new Set([0])),
            initialMessage: Effect.succeed(Option.none()),
            supportsAck: true,
            supportsTransferables: false,
            supportsSpanPropagation: false,
            supportsNotifications: true,
            codecFor: serialization.codecFor
          }
        })
      )

      const client = yield* RpcClient.Protocol.make((writeResponse) =>
        Effect.gen(function*() {
          let activeClientId = 0
          yield* Effect.forever(
            Effect.flatMap(Queue.take(toClient), (frame) =>
              Effect.forEach(
                clientParser.decode(frame) as ReadonlyArray<RpcMessage.FromServerEncoded>,
                (message) => writeResponse(activeClientId, message),
                { discard: true }
              ))
          ).pipe(Effect.forkScoped)
          return {
            send: (clientId, request) => {
              activeClientId = clientId
              const frame = clientParser.encode(request)
              return frame === undefined ? Effect.void : Effect.asVoid(Queue.offer(toServer, frame))
            },
            supportsAck: true,
            supportsTransferables: false,
            codecFor: serialization.codecFor
          }
        })
      )

      return yield* Layer.build(
        Layer.mergeAll(
          Layer.succeed(RpcServer.Protocol, server),
          Layer.succeed(RpcClient.Protocol, client)
        )
      )
    })
  ).pipe(Layer.provide(serializationLayer))

  const importer = TestLoader.layerImport.pipe(Layer.provide(loaderLayer))
  const server = TestRpc.layerServer.pipe(Layer.provide(importer))
  return TestRpc.layerClient.pipe(
    Layer.provideMerge(server),
    Layer.provide(protocols)
  )
}

/**
 * Connects `TestRpc.layerClientWorker` to `TestRpc.layerWorker` in memory over
 * structured-cloned queues so `HostRpcs.FetchModule` and `WorkerRpcs.Run`
 * exercise the real bidirectional worker channel.
 */
const makeInMemoryWorkerClientLayer = (
  loader: TestLoader.Loader["Service"]
): Layer.Layer<TestRpc.Client> => {
  const platform = Layer.effect(
    Worker.WorkerPlatform,
    Effect.gen(function*() {
      const scope = yield* Effect.scope
      const spawn = Effect.fnUntraced(function*(_id: number) {
        const hostToWorker = yield* Queue.unbounded<unknown>()
        const workerToHost = yield* Queue.unbounded<unknown>()

        const runnerPlatform = Layer.succeed(
          WorkerRunner.WorkerRunnerPlatform,
          WorkerRunner.WorkerRunnerPlatform.of({
            start: () =>
              Effect.succeed({
                send: (_portId, message) => Effect.asVoid(Queue.offer(workerToHost, structuredClone(message))),
                sendUnsafe: (_portId, message) => {
                  Queue.offerUnsafe(workerToHost, structuredClone(message))
                },
                run: (handler) =>
                  Effect.forever(
                    Effect.flatMap(Queue.take(hostToWorker), (message) => {
                      const result = handler(0, message as never)
                      return result === undefined ? Effect.void : Effect.asVoid(Effect.orDie(result))
                    })
                  )
              })
          })
        )

        yield* Effect.scoped(
          Layer.build(TestRpc.layerWorker.pipe(Layer.provide(runnerPlatform))).pipe(
            Effect.andThen(Effect.never)
          )
        ).pipe(Effect.forkIn(scope))

        return {
          send: (message: unknown) => Effect.asVoid(Queue.offer(hostToWorker, structuredClone(message))),
          run: <A, E, R>(handler: (message: any) => Effect.Effect<A, E, R>) =>
            Effect.forever(
              Effect.flatMap(Queue.take(workerToHost), (message) => Effect.asVoid(handler(message)))
            )
        }
      })
      return Worker.WorkerPlatform.of({ spawn })
    })
  )

  return TestRpc.layerClientWorker(loader).pipe(
    Layer.provide(platform),
    Layer.provide(Worker.layerSpawner(() => undefined)),
    Layer.orDie
  )
}

export default Test.root("Protocol")(function*() {
  yield* Test.suite({ label: "Run over RPC", layer: makeSerializedClientLayer(RpcSerialization.layerNdjson) })(
    function*() {
      yield* Test.test("Run streams the events of a file, honouring the run options")(function*() {
        const client = yield* TestRpc.Client
        const events = yield* Stream.runCollect(
          client.Run({
            module: TestLoader.External.make({ url: mathSpecsUrl }),
            options: { select: { name: "adds" } }
          })
        )

        assert.strictEqual(events[0]?._tag, "Discovered")
        const ended = events.filter((event) => event._tag === "TestEnded")
        assert.deepStrictEqual(
          ended.map((event) => [event.id, event.labels.join(" › "), event.result._tag]),
          [["0/0", "addition › adds", "Succeeded"]]
        )
      })

      yield* Test.test("streamed events decode into the same results as an in-process run")(function*() {
        const client = yield* TestRpc.Client
        const inProcess = yield* runSpec(annotatedRoot)
        const remote = yield* Stream.runCollect(
          client.Run({ module: TestLoader.External.make({ url: annotatedSpecsUrl }) })
        )

        assert.deepStrictEqual(
          remote.map((event) => event._tag === "Discovered" ? "Discovered" : `${event._tag} ${event.id}`),
          inProcess.events.map((event) => event._tag === "Discovered" ? "Discovered" : `${event._tag} ${event.id}`)
        )

        const remoteSummary = TestExecutor.summarizeAll(remote)
        assert.strictEqual(remoteSummary.passed, inProcess.summary.passed)
        assert.strictEqual(remoteSummary.failed, inProcess.summary.failed)
        assert.strictEqual(remoteSummary.ignored, inProcess.summary.ignored)

        const remoteFailed = remote.find((event) => event._tag === "TestEnded" && event.result._tag === "Failed")
        assert.isDefined(remoteFailed)
        if (remoteFailed?._tag === "TestEnded" && remoteFailed.result._tag === "Failed") {
          assert.include(Cause.pretty(remoteFailed.result.cause), "worker boom")
        }
      })

      yield* Test.test("the settings of a run reach the tests on the worker")(function*() {
        const client = yield* TestRpc.Client
        const events = yield* Stream.runCollect(
          client.Run({
            module: TestLoader.External.make({ url: settingsSpecsUrl }),
            options: {
              settings: {
                timeout: Duration.seconds(7),
                retries: 2,
                repeats: 3,
                runs: 25,
                shrinks: 12,
                size: 5,
                seed: 4242,
                env: { PROTOCOL_ENV: "from-host" }
              }
            }
          })
        )

        const ended = events.find((event) => event._tag === "TestEnded")
        assert.isDefined(ended)
        if (ended?._tag !== "TestEnded") return

        assert.strictEqual(ended.result._tag, "Succeeded")
        assert.strictEqual(
          yield* TestAnnotation.decode(ended.annotations, TestAnnotation.repeated, client.codecFor),
          2
        )
        assert.deepStrictEqual(
          yield* TestAnnotation.decode(ended.annotations, observedSettings, client.codecFor),
          {
            timeoutMillis: 7000,
            retries: 2,
            repeats: 3,
            runs: 25,
            shrinks: 12,
            size: 5,
            seed: 4242,
            envValue: "from-host"
          }
        )
      })

      const loadErrorCases = [
        ["missing file", missingUrl],
        ["file without a root suite", notRootUrl]
      ] as const

      for (const [name, url] of loadErrorCases) {
        yield* Test.test(`a LoadError for a ${name} reaches the host`)(function*() {
          const client = yield* TestRpc.Client
          const error = yield* Effect.flip(
            Stream.runCollect(client.Run({ module: TestLoader.External.make({ url }) }))
          )
          assert.instanceOf(error, TestLoader.LoadError)
          assert.strictEqual(error.specifier, url)
        })
      }
    }
  )

  yield* Test.suite("annotation serialization by transport")(function*() {
    const transports = [
      ["JSON", RpcSerialization.layerNdjson, false],
      ["SchemaBinary", RpcSerialization.layerSchemaBinary(), true]
    ] as const

    for (const [name, serializationLayer, isBinary] of transports) {
      yield* Test.test({
        label: `annotations are serialized and read with the ${name} transport codec`,
        layer: makeSerializedClientLayer(serializationLayer)
      })(function*() {
        const client = yield* TestRpc.Client
        const events = yield* Stream.runCollect(
          client.Run({ module: TestLoader.External.make({ url: annotatedSpecsUrl }) })
        )

        const testEnded = events.find((event) => event._tag === "TestEnded" && event.id === "0")
        const suiteEnded = events.find((event) => event._tag === "SuiteEnded" && event.id === "")
        assert.isDefined(testEnded)
        assert.isDefined(suiteEnded)
        if (testEnded?._tag !== "TestEnded" || suiteEnded?._tag !== "SuiteEnded") return

        const rawQueries = testEnded.annotations[queries.id]
        assert.strictEqual(rawQueries instanceof Uint8Array, isBinary)

        assert.deepStrictEqual(
          yield* TestAnnotation.decode(testEnded.annotations, TestAnnotation.tagged, client.codecFor),
          ["rpc", "unit"]
        )
        assert.deepStrictEqual(
          yield* TestAnnotation.decode(testEnded.annotations, TestAnnotation.output, client.codecFor),
          [{ level: "Info", message: "worker log line" }]
        )
        assert.isNumber(yield* TestAnnotation.decode(testEnded.annotations, TestAnnotation.seed, client.codecFor))
        assert.deepStrictEqual(
          yield* TestAnnotation.decode(testEnded.annotations, queries, client.codecFor),
          { count: 3, label: "writes" }
        )
        assert.deepStrictEqual(
          yield* TestAnnotation.decode(suiteEnded.annotations, TestAnnotation.output, client.codecFor),
          [{ level: "Info", message: "suite setup log" }]
        )
      })
    }
  })

  yield* Test.suite("FetchModule")(function*() {
    const requested: Array<{ readonly specifier: string; readonly importer: string | undefined }> = []
    const fetchLoader = TestLoader.Loader.of({
      load: (specifier, importer) => {
        requested.push({ specifier, importer })
        if (specifier === "virtual:dep") {
          return Effect.succeed(
            TestLoader.Code.make({
              url: "virtual:dep",
              code: `__vite_ssr_exportName__("answer", () => 41)`
            })
          )
        }
        return Effect.succeed(TestLoader.External.make({ url: specifier }))
      }
    })

    yield* Test.test({
      label: "a worker asks its host for modules evaluated code imports through FetchModule",
      layer: makeInMemoryWorkerClientLayer(fetchLoader)
    })(function*() {
      requested.length = 0
      const client = yield* TestRpc.Client
      const entry = TestLoader.Code.make({
        url: "virtual:entry",
        code: `
          const { Effect } = await __vite_ssr_import__("effect")
          const { Test } = await __vite_ssr_import__("effect/testing")
          const dep = await __vite_ssr_import__("virtual:dep")
          const root = Test.root("virtual")([
            Test.test("uses fetched dep")(Effect.sync(() => {
              if (dep.answer + 1 !== 42) throw new Error("unexpected answer")
            }))
          ])
          __vite_ssr_exportName__("default", () => root)
        `
      })

      const events = yield* Stream.runCollect(client.Run({ module: entry }))

      assert.deepStrictEqual(
        requested,
        [
          { specifier: "effect", importer: "virtual:entry" },
          { specifier: "effect/testing", importer: "virtual:entry" },
          { specifier: "virtual:dep", importer: "virtual:entry" }
        ]
      )
      const ended = events.filter((event) => event._tag === "TestEnded")
      assert.deepStrictEqual(
        ended.map((event) => [event.labels.join(" › "), event.result._tag]),
        [["virtual › uses fetched dep", "Succeeded"]]
      )
    })

    const failingFetchLoader = TestLoader.Loader.of({
      load: (specifier) =>
        specifier === "virtual:missing"
          ? Effect.fail(new TestLoader.LoadError({ specifier, cause: new Error("missing dep") }))
          : Effect.succeed(TestLoader.External.make({ url: specifier }))
    })

    yield* Test.test({
      label: "a FetchModule LoadError from the host loader propagates back to the host",
      layer: makeInMemoryWorkerClientLayer(failingFetchLoader)
    })(function*() {
      const client = yield* TestRpc.Client
      const entry = TestLoader.Code.make({
        url: "virtual:entry-missing",
        code: `await __vite_ssr_import__("virtual:missing")`
      })

      const error = yield* Effect.flip(Stream.runCollect(client.Run({ module: entry })))

      assert.instanceOf(error, TestLoader.LoadError)
      assert.strictEqual(error.specifier, "virtual:missing")
    })
  })

  yield* Test.suite({ label: "workers in this process", layer: TestRpc.layerWorkersInProcess })(function*() {
    const testing = new URL("../../src/testing/index.ts", import.meta.url).href
    const asked: Array<string> = []
    const modules: Record<string, TestLoader.Answer> = {
      "/virtual/math.test.ts": TestLoader.Code.make({
        url: "/virtual/math.test.ts",
        code: [
          `const math = await __vite_ssr_import__("./math.ts")`,
          `const { Test } = await __vite_ssr_import__("effect/testing")`,
          `const __vite_ssr_export_default__ = Test.root("virtual")([`,
          `  Test.test("adds")(function*() {`,
          `    if (math.add(1, 2) !== 3) throw new Error("1 + 2 is not 3")`,
          `  })`,
          `])`,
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

    yield* Test.test("they evaluate the code their loader answers, asking the host for what it imports")(function*() {
      const summary = yield* TestRunner.run([{ id: "/virtual/math.test.ts", loader }])
      assert.deepStrictEqual(summary, { passed: 1, failed: 0, ignored: 0, skipped: 0, excluded: 0, failures: [] })
      assert.deepStrictEqual(asked, [
        "/virtual/math.test.ts",
        "./math.ts from /virtual/math.test.ts",
        "effect/testing from /virtual/math.test.ts"
      ])
    })

    yield* Test.test("a file they cannot load fails, and the others run")(function*() {
      const summary = yield* TestRunner.run([{ id: mathSpecsUrl }, { id: missingUrl }])
      assert.strictEqual(summary.passed, 1)
      assert.deepStrictEqual(summary.failures.map((failure) => [failure._tag, failure.file.id]), [
        ["Test", mathSpecsUrl],
        ["File", missingUrl]
      ])
    })
  })
})
