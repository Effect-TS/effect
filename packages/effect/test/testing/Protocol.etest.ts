import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer, Option, Queue, Schema, Stream } from "effect"
import { RpcClient, type RpcMessage, RpcSerialization, RpcServer } from "effect/rpc"
import { Assert, Test, TestAnnotation, TestProperty, TestSearch, TestServices } from "effect/testing"
import * as WorkerEvents from "effect/testing/internal/workerEvents"
import {
  type TestEvent,
  TestExecutor,
  TestLoader,
  TestReport,
  TestRpc,
  TestRunner,
  TestTelemetry
} from "effect/testing/runner"
import { Worker, WorkerError, WorkerRunner } from "effect/workers"
import annotatedRoot, { queries } from "./fixtures/protocol/annotated-specs.ts"
import { observedSettings } from "./fixtures/protocol/settings-specs.ts"
import { failureOf } from "./support.ts"

const mathSpecsUrl = new URL("./fixtures/math-specs.ts", import.meta.url).href
const annotatedSpecsUrl = new URL("./fixtures/protocol/annotated-specs.ts", import.meta.url).href
const settingsSpecsUrl = new URL("./fixtures/protocol/settings-specs.ts", import.meta.url).href
const locatedSpecsUrl = new URL("./fixtures/locations/specs.ts", import.meta.url).href
const spanSpecsUrl = new URL("./fixtures/protocol/span-specs.ts", import.meta.url).href
const notRootUrl = new URL("./fixtures/loaders/not-root.ts", import.meta.url).href
const fiberLeakSpecsUrl = new URL("./fixtures/protocol/fiber-leak-specs.ts", import.meta.url).href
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
 * A worker platform in memory: each worker is `TestRpc.layerWorker` over
 * structured-cloned queues, so `WorkerRpcs.Run` goes through the real
 * bidirectional worker channel. `spawned` holds the id of each worker
 * spawned, and `live` how many of them run now.
 */
const makeInMemoryPlatform = () => {
  const stats = { spawned: [] as Array<number>, live: 0, maxLive: 0 }
  const layer = Layer.effect(
    Worker.WorkerPlatform,
    Effect.gen(function*() {
      const scope = yield* Effect.scope
      const spawn = Effect.fnUntraced(function*(id: number) {
        stats.spawned.push(id)
        stats.live++
        stats.maxLive = Math.max(stats.maxLive, stats.live)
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

        const worker = yield* Effect.scoped(
          Layer.build(TestRpc.layerWorker.pipe(Layer.provide(runnerPlatform))).pipe(
            Effect.andThen(Effect.never)
          )
        ).pipe(Effect.forkIn(scope))

        return {
          send: (message: unknown) => Effect.asVoid(Queue.offer(hostToWorker, structuredClone(message))),
          run: <A, E, R>(handler: (message: any) => Effect.Effect<A, E, R>) =>
            Effect.forever(
              Effect.flatMap(Queue.take(workerToHost), (message) => Effect.asVoid(handler(message)))
            ).pipe(
              // the host stopped running the worker: it is gone
              Effect.ensuring(Effect.andThen(
                Effect.sync(() => {
                  stats.live--
                }),
                Fiber.interrupt(worker)
              ))
            )
        }
      })
      return Worker.WorkerPlatform.of({ spawn })
    })
  ).pipe(Layer.provideMerge(Worker.layerSpawner(() => undefined)))
  return { layer, stats } as const
}

/**
 * Connects `TestRpc.layerClientWorker` to `TestRpc.layerWorker` in memory.
 */
const makeInMemoryWorkerClientLayer = (
  loader: TestLoader.Loader["Service"]
): Layer.Layer<TestRpc.Client> =>
  TestRpc.layerClientWorker(loader).pipe(
    Layer.provide(makeInMemoryPlatform().layer),
    Layer.orDie
  )

export default Test.root("Protocol")(function*() {
  yield* Test.test("only adjacent plain passes in the same response use the compact wire format")(function*() {
    const start: TestEvent.TestStarted<TestAnnotation.Encoded> = {
      _tag: "TestStarted",
      id: "one",
      labels: ["suite", "case"],
      timestamp: 6,
      annotations: {}
    }
    const end: TestEvent.TestEnded<TestAnnotation.Encoded> = {
      ...start,
      _tag: "TestEnded",
      result: { _tag: "Succeeded" },
      timestamp: 5,
      duration: Duration.nanos(1234n),
      attempts: []
    }
    const annotation = { trace: "keep" }
    const retry = { result: end.result, duration: end.duration, annotations: annotation }
    const unchanged = [
      end,
      start,
      { ...end, id: "two" },
      start,
      { ...end, labels: ["different"] },
      start,
      { ...end, result: { _tag: "Ignored" } },
      start,
      { ...end, attempts: [retry] },
      { ...start, annotations: annotation },
      end,
      start,
      { ...end, annotations: annotation },
      start
    ] as const
    Assert.strictEquals(WorkerEvents.pack(unchanged), unchanged)
    Assert.equals(WorkerEvents.pack([start]), [start])
    Assert.equals(WorkerEvents.pack([end]), [end])
    const events = [end, start, end, ...unchanged, start, end] as const
    const packed = WorkerEvents.pack(events)
    Assert.strictEquals(packed.length, events.length - 2)
    Assert.hasTag(packed[1], "Passed")
    const codec = Schema.toCodecJson(Schema.NonEmptyArray(WorkerEvents.Event))
    const wire = yield* Schema.encodeEffect(codec)(packed)
    const decoded = yield* Schema.decodeUnknownEffect(codec)(structuredClone(wire))
    Assert.equals(WorkerEvents.unpack(decoded), events)
    if (!Array.isArray(wire)) throw new Error("Expected a batch")
    for (const bad of [{ id: 42 }, { started: "6" }, { duration: null }, { labels: [false] }]) {
      const exit = Schema.decodeUnknownExit(codec)([{ ...wire[1], ...bad }])
      Assert.hasTag(exit, "Failure")
    }
  })

  yield* Test.test("worker discovery preserves schema validation, nested locations and independent copies")(
    function*() {
      const standard = Schema.toCodecJson(WorkerEvents.Standard)
      const channel = Schema.toCodecJson(WorkerEvents.Event)
      const location = { file: "test.ts", line: 1, column: 2 }
      const test = {
        _tag: "Test",
        id: "test",
        labels: ["suite", "test"],
        selected: false,
        annotations: {},
        settings: {},
        location
      } as const
      const suite = { _tag: "Suite", id: "suite", labels: ["suite"], selected: true, children: [test] } as const
      const event = {
        _tag: "Discovered",
        timestamp: 10,
        root: { ...suite, id: "root", labels: [], children: [suite] }
      } as const
      const wire = yield* Schema.encodeEffect(standard)(event)
      Assert.equals(yield* Schema.encodeEffect(channel)(event), wire)
      const decoded = yield* Schema.decodeUnknownEffect(channel)(event)
      Assert.equals(decoded, yield* Schema.decodeUnknownEffect(standard)(event))
      Assert.hasTag(decoded, "Discovered")
      Assert.hasTag(decoded.root, "Suite")
      const nested = decoded.root.children[0]
      Assert.hasTag(nested, "Suite")
      const leaf = nested.children[0]
      Assert.hasTag(leaf, "Test")
      Assert.strictEquals(leaf.labels === test.labels, false)
      Assert.strictEquals(leaf.location === location, false)
      Assert.strictEquals(leaf.settings === test.settings, false)
      Assert.strictEquals(leaf.annotations === test.annotations, false)

      for (
        const change of [
          { id: 5 },
          { selected: 1 },
          { labels: new Array(2) },
          { annotations: [] },
          { settings: { retries: "one" } },
          { location: { ...location, line: null } },
          { _tag: "Unknown" },
          { extra: "discard" },
          { annotations: { tag: ["fast"] } },
          { settings: { retries: 2 } },
          { _tag: "Dynamic" },
          { location: undefined }
        ]
      ) {
        const input = { ...event, root: { ...suite, children: [test, { ...test, ...change }] } }
        for (const onExcessProperty of ["ignore", "error"] as const) {
          const expected = Schema.decodeUnknownExit(standard, { onExcessProperty })(input)
          const actual = Schema.decodeUnknownExit(channel, { onExcessProperty })(input)
          if (Exit.isFailure(expected)) {
            Assert.hasTag(actual, "Failure")
            Assert.strictEquals(String(actual.cause), String(expected.cause))
          } else {
            Assert.hasTag(actual, "Success")
            Assert.equals(actual.value, expected.value)
            Assert.equals(
              yield* Schema.encodeEffect(channel)(actual.value),
              yield* Schema.encodeEffect(standard)(expected.value)
            )
          }
        }
      }
    }
  )

  yield* Test.test("the worker fast path agrees with the event schema in both directions")(function*() {
    const reference = Schema.toCodecJson(Schema.NonEmptyArray(WorkerEvents.Standard))
    const channel = Schema.toCodecJson(Schema.NonEmptyArray(WorkerEvents.Event))
    const pass = {
      _tag: "Passed",
      id: "id",
      labels: ["suite", "case"],
      started: 5,
      ended: 4,
      duration: Duration.nanos(9007199254740993n)
    } as const
    const start = { _tag: "TestStarted", id: pass.id, labels: pass.labels, annotations: {}, timestamp: 5 } as const
    const end = { ...start, _tag: "TestEnded", attempts: [], result: { _tag: "Succeeded" }, timestamp: 4 } as const
    for (
      const duration of [
        pass.duration,
        Duration.zero,
        Duration.millis(-1),
        Duration.infinity,
        Duration.negativeInfinity
      ]
    ) {
      const events = [
        { ...end, duration },
        { ...pass, duration },
        { ...pass, started: Infinity, ended: -Infinity },
        { ...end, duration, timestamp: -Infinity },
        { ...start, timestamp: NaN },
        start
      ] as const
      const wire = yield* Schema.encodeEffect(reference)(events)
      Assert.equals(yield* Schema.encodeEffect(channel)(events), wire)
      const decoded = yield* Schema.decodeUnknownEffect(channel)(wire)
      Assert.equals(decoded, yield* Schema.decodeUnknownEffect(reference)(wire))
    }
    const duration = { _tag: "Nanos", value: "123" }
    const wire = { ...pass, duration }
    const ended = { ...end, duration }
    for (const event of [wire, start, ended, { ...ended, result: { ...end.result, extra: true } }]) {
      const extra = [{ ...event, extra: true }]
      Assert.equals(
        yield* Schema.decodeUnknownEffect(channel)(extra),
        yield* Schema.decodeUnknownEffect(reference)(extra)
      )
      Assert.hasTag(Schema.decodeUnknownExit(channel, { onExcessProperty: "error" })(extra), "Failure")
    }
    for (
      const invalid of [
        { ...wire, _tag: "Other" },
        { ...wire, ended: null },
        { ...wire, labels: new Array(1) },
        { ...wire, labels: ["one", 2] },
        { ...wire, duration: { _tag: "Nanos", value: "abc" } },
        { ...wire, duration: { _tag: "Millis", value: 1.5 } },
        { ...start, timestamp: "5" },
        { ...start, annotations: [] },
        { ...ended, annotations: null },
        { ...ended, attempts: { length: 0 } },
        { ...ended, attempts: [null] },
        { ...ended, result: { _tag: "Other" } },
        { ...ended, duration: null }
      ]
    ) {
      const input = [ended, wire, start, invalid]
      const expected = Schema.decodeUnknownExit(reference)(input)
      const actual = Schema.decodeUnknownExit(channel)(input)
      Assert.hasTag(expected, "Failure")
      Assert.hasTag(actual, "Failure")
      Assert.strictEquals(String(actual.cause), String(expected.cause))
    }
  })

  yield* Test.suite({ label: "Run over RPC", layer: makeSerializedClientLayer(RpcSerialization.layerNdjson) })(
    function*() {
      yield* Test.test("Run streams the events of a file, honouring the run options")(function*() {
        const client = yield* TestRpc.Client
        const events = yield* Stream.runCollect(
          client.Run({
            module: TestLoader.Native.make({ url: mathSpecsUrl }),
            options: { select: { name: "adds" } }
          })
        )

        Assert.hasTag(events[0], "Discovered")
        const ended = events.filter((event) => event._tag === "TestEnded")
        Assert.equals(
          ended.map((event) => [event.labels.join(" › "), event.result._tag]),
          [["addition › adds", "Succeeded"]]
        )
      })

      yield* Test.test("streamed events decode into the same results as an in-process run")(function*() {
        const client = yield* TestRpc.Client
        const inProcess = yield* Test.run(annotatedRoot)
        const remote = yield* Stream.runCollect(
          client.Run({ module: TestLoader.Native.make({ url: annotatedSpecsUrl }) })
        )

        Assert.equals(
          remote.map((event) => event._tag === "Discovered" ? "Discovered" : `${event._tag} ${event.id}`),
          inProcess.events.map((event) => event._tag === "Discovered" ? "Discovered" : `${event._tag} ${event.id}`)
        )

        const results = <A>(events: ReadonlyArray<TestEvent.Event<A>>) =>
          events.flatMap((event) => event._tag === "TestEnded" ? [`${event.id} ${event.result._tag}`] : [])
        Assert.equals(results(remote), results(inProcess.events))

        const remoteFailed = remote.find((event) => event._tag === "TestEnded" && event.result._tag === "Failed")
        Assert.hasTag(remoteFailed, "TestEnded")
        Assert.hasTag(remoteFailed.result, "Failed")
        Assert.includes(Cause.pretty(remoteFailed.result.cause), "worker boom")
      })

      yield* Test.test("the settings of a run reach the tests on the worker")(function*() {
        const client = yield* TestRpc.Client
        const events = yield* Stream.runCollect(
          client.Run({
            module: TestLoader.Native.make({ url: settingsSpecsUrl }),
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
        Assert.hasTag(ended, "TestEnded")

        Assert.hasTag(ended.result, "Succeeded")
        // the repeats before the last
        Assert.strictEquals(ended.attempts.length, 2)
        Assert.equals(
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
            Stream.runCollect(client.Run({ module: TestLoader.Native.make({ url }) }))
          )
          Assert.instanceOf(error, TestLoader.LoadError)
          Assert.strictEquals(error.specifier, url)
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
        label: `concurrent counterexamples cross the ${name} worker channel`,
        layer: makeSerializedClientLayer(serializationLayer)
      })(function*() {
        const client = yield* TestRpc.Client
        const url = new URL("./fixtures/protocol/concurrent-specs.ts", import.meta.url).href
        const events = yield* Stream.runCollect(client.Run({ module: TestLoader.Native.make({ url }) }))
        const ended = events.find((event) => event._tag === "TestEnded")
        Assert.hasTag(ended, "TestEnded")
        const error = Cause.squash(failureOf(ended.result).cause)
        Assert.instanceOf(error, TestProperty.CheckError)
        Assert.hasTag(error.result, "Falsified")
        const report = Assert.present(error.diagnostic?.concurrent)
        Assert.strictEquals(report.history.length, 2)
        Assert.equals(report.schedule, { version: 1, steps: [[3, 0], [2, 1]] })
        Assert.equals(JSON.parse(Assert.present(error.result.replay)).schedule, report.schedule)
        Assert.includes(error.message, "NonLinearizable")
      })

      yield* Test.test({
        label: `saved examples cross the ${name} worker channel`,
        layer: makeSerializedClientLayer(serializationLayer)
      })(function*() {
        const client = yield* TestRpc.Client
        const file = "./fixtures/protocol/regression-specs.ts"
        const events = yield* Stream.runCollect(client.Run({
          module: TestLoader.Native.make({ url: new URL(file, import.meta.url).href }),
          options: {
            regressions: [{
              _tag: "Example",
              file: "regression-specs.ts",
              id: TestExecutor.idOf(["law"]),
              kind: "property",
              example: [11]
            }]
          }
        }))
        const discovered = events.find((event) => event._tag === "Discovered")
        Assert.strictEquals(discovered?.regressions, true)
        const results = events.filter((event) => event._tag === "TestEnded")
        const ended = results.find((event) => event.id === TestExecutor.idOf(["law"]))
        const guided = Assert.present(results.find((event) => event.id === TestExecutor.idOf(["guided"])))
        const summary = yield* TestAnnotation.decode(guided.annotations, TestSearch.summary, client.codecFor)
        Assert.strictEquals(summary.strategy, "choices")
        Assert.strictEquals(summary.features, 1)
        Assert.strictEquals(summary.runs, 4)
        const error = Cause.squash(failureOf(ended?.result).cause)
        Assert.instanceOf(error, TestProperty.CheckError)
        Assert.hasTag(error.result, "RegressionFailed")
        Assert.equals(error.result.input, [11])
      })

      yield* Test.test({
        label: `annotations are serialized and read with the ${name} transport codec`,
        layer: makeSerializedClientLayer(serializationLayer)
      })(function*() {
        const client = yield* TestRpc.Client
        const events = yield* Stream.runCollect(
          client.Run({
            module: TestLoader.Native.make({ url: annotatedSpecsUrl }),
            options: { settings: { telemetry: "always" } }
          })
        )

        const testEnded = events.find((event) =>
          event._tag === "TestEnded" && event.labels[1] === "records annotations"
        )
        const suiteEnded = events.find((event) => event._tag === "SuiteEnded" && event.labels.length === 1)
        Assert.hasTag(testEnded, "TestEnded")
        Assert.hasTag(suiteEnded, "SuiteEnded")

        const rawQueries = testEnded.annotations[queries.id]
        Assert.strictEquals(rawQueries instanceof Uint8Array, isBinary)

        Assert.equals(
          yield* TestAnnotation.decode(testEnded.annotations, TestAnnotation.tagged, client.codecFor),
          ["rpc", "unit"]
        )
        Assert.equals(
          TestTelemetry.queryLogs(yield* TestTelemetry.of(testEnded, client.codecFor)).rows.map((row) => [
            row.severity,
            row.text
          ]),
          [["Info", "worker log line"]]
        )
        Assert.defined(yield* TestAnnotation.decode(testEnded.annotations, TestAnnotation.seed, client.codecFor))
        Assert.equals(
          yield* TestAnnotation.decode(testEnded.annotations, queries, client.codecFor),
          { count: 3, label: "writes" }
        )
        Assert.equals(
          TestTelemetry.queryLogs(yield* TestTelemetry.of(suiteEnded, client.codecFor)).rows.map((row) => [
            row.severity,
            row.text
          ]),
          [["Info", "suite setup log"]]
        )

        const retried = events.find((event) => event._tag === "TestEnded" && event.labels[1] === "passes on its retry")
        Assert.hasTag(retried, "TestEnded")
        Assert.hasTag(retried.result, "Succeeded")
        Assert.strictEquals(retried.attempts.length, 1)
        const attempt = retried.attempts[0]
        Assert.includes(Cause.pretty(failureOf(attempt.result).cause), "first attempt boom")
        Assert.strictEquals(attempt.annotations[TestTelemetry.logs.id] instanceof Uint8Array, isBinary)
        Assert.equals(
          TestTelemetry.queryLogs(yield* TestTelemetry.of(attempt, client.codecFor)).rows.map((row) => [
            row.severity,
            row.text
          ]),
          [["Info", "first attempt log"]]
        )
      })
    }
  })

  yield* Test.test({
    label: "a worker streams a burst in order, exposes a blocked start and accepts another run after cancellation",
    layer: makeInMemoryWorkerClientLayer(TestLoader.native)
  })(function*() {
    const client = yield* TestRpc.Client
    const url = new URL("./fixtures/protocol/burst-specs.ts", import.meta.url).href
    const events = yield* client.Run({
      module: TestLoader.Native.make({ url }),
      options: { settings: { timeout: Duration.minutes(1) } }
    }).pipe(
      Stream.takeUntil((event) => event._tag === "TestStarted" && event.labels[0] === "blocked"),
      Stream.runCollect
    )
    const tests = events.filter((event) => event._tag === "TestStarted" || event._tag === "TestEnded")
    Assert.strictEquals(tests.length, 601)
    for (let i = 0; i < 300; i++) {
      const start = tests[i * 2]
      const end = tests[i * 2 + 1]
      Assert.hasTag(start, "TestStarted")
      Assert.strictEquals(start.labels[0], String(i))
      Assert.hasTag(end, "TestEnded")
      Assert.strictEquals(end.id, start.id)
      Assert.hasTag(end.result, "Succeeded")
    }
    Assert.hasTag(tests[600], "TestStarted")
    Assert.strictEquals(tests[600].labels[0], "blocked")

    const next = yield* Stream.runCollect(client.Run({ module: TestLoader.Native.make({ url: mathSpecsUrl }) }))
    Assert.equals(next.filter((event) => event._tag === "TestEnded").map((event) => event.result._tag), [
      "Succeeded",
      "Failed"
    ])
  })

  yield* Test.test({
    label: "a worker fails to load a Fetch module, as workers cannot evaluate fetched modules yet",
    layer: makeInMemoryWorkerClientLayer(TestLoader.native)
  })(function*() {
    const client = yield* TestRpc.Client
    const error = yield* Effect.flip(
      Stream.runCollect(client.Run({ module: TestLoader.Fetch.make({ url: "virtual:fetched", code: "" }) }))
    )
    Assert.instanceOf(error, TestLoader.LoadError)
    Assert.strictEquals(error.specifier, "virtual:fetched")
  })

  yield* Test.suite({ label: "workers in this process", layer: TestRpc.layerWorkersInProcess() })(function*() {
    const asked: Array<string> = []
    const loader = Layer.succeed(TestLoader.Loader, {
      load: (specifier) =>
        Effect.sync(() => {
          asked.push(specifier)
          return TestLoader.Native.make({ url: mathSpecsUrl })
        })
    })

    yield* Test.test("they get each file as its loader answers")(function*() {
      const summary = TestReport.summarize(yield* TestRunner.run([{ id: "math", loader }]))
      Assert.equals([summary.passed, summary.failed], [1, 1])
      Assert.equals(asked, ["math"])
    })

    yield* Test.test("their tests run under their own body span, not under a span of the protocol")(function*() {
      const summary = TestReport.summarize(yield* TestRunner.run([{ id: spanSpecsUrl }]))
      Assert.equals([summary.passed, summary.failed], [1, 0])
    })

    yield* Test.test("a file they cannot load fails, and the others run")(function*() {
      const summary = TestReport.summarize(yield* TestRunner.run([{ id: mathSpecsUrl }, { id: missingUrl }]))
      Assert.strictEquals(summary.passed, 1)
      Assert.equals(summary.failures.map((failure) => [failure._tag, failure.file?.id]), [
        ["Test", mathSpecsUrl],
        ["File", missingUrl]
      ])
    })

    yield* Test.test(
      "a finished run encodes to JSON and decodes to an equal run, whose annotations and locations read the same"
    )(function*() {
      // the codec of the run: the JSON one, as no other is named
      const codecFor = RpcSerialization.json.codecFor
      const run = yield* TestRunner.run([
        {
          id: annotatedSpecsUrl,
          file: "fixtures/protocol/annotated-specs.ts",
          project: "unit",
          run: { settings: { telemetry: "always" } }
        },
        { id: missingUrl },
        { id: locatedSpecsUrl, file: "fixtures/locations/specs.ts" }
      ])

      const codec = codecFor(TestReport.Run)
      const text = JSON.stringify(yield* Schema.encodeEffect(codec)(run))
      const decoded = yield* Schema.decodeUnknownEffect(codec)(JSON.parse(text))

      // the same run again: errors decode to new instances, so the runs compare by what they encode to
      Assert.equals(yield* Schema.encodeEffect(codec)(decoded), JSON.parse(text))
      Assert.equals(decoded.files.map((file) => [file.file, file.project, file.status]), [
        ["fixtures/protocol/annotated-specs.ts", "unit", "failed"],
        [undefined, undefined, "failed"],
        ["fixtures/locations/specs.ts", undefined, "passed"]
      ])
      const located = TestReport.tests(decoded.files[2])
      Assert.greaterThan(located.length, 0)
      Assert.equals(
        located.map((test) => test.location?.file),
        located.map(() => "fixtures/locations/specs.ts")
      )
      const stored = Assert.present(TestReport.test(decoded.files[0], ["annotated", "records annotations"]))
      Assert.equals(yield* TestAnnotation.decode(stored.annotations, queries, codecFor), {
        count: 3,
        label: "writes"
      })
      Assert.equals(
        TestTelemetry.queryLogs(yield* TestTelemetry.of(stored, codecFor)).rows.map((row) => [row.severity, row.text]),
        [["Info", "worker log line"]]
      )
      Assert.equals(
        TestTelemetry.queryLogs(
          yield* TestTelemetry.of(Assert.present(TestReport.suite(decoded.files[0], ["annotated"])), codecFor)
        ).rows.map((row) => [row.severity, row.text]),
        [["Info", "suite setup log"]]
      )
      // the attempts before the deciding one, with what they recorded
      const flaky = Assert.present(TestReport.test(decoded.files[0], ["annotated", "passes on its retry"]))
      Assert.isTrue(TestReport.isFlaky(flaky))
      Assert.equals(
        TestTelemetry.queryLogs(yield* TestTelemetry.of(flaky.attempts[0], codecFor)).rows.map((row) => [
          row.severity,
          row.text
        ]),
        [["Info", "first attempt log"]]
      )
      Assert.strictEquals(TestReport.summarize(decoded).flaky, 1)
    })
  })

  yield* Test.test("workers of a platform run each isolated file on a worker of its own, at most capacity at once")(
    function*() {
      const platform = makeInMemoryPlatform()
      const run = yield* TestRunner.run([{ id: mathSpecsUrl }, { id: mathSpecsUrl }, { id: mathSpecsUrl }]).pipe(
        Effect.provide(TestRpc.layerWorkers({ capacity: 2 })),
        Effect.provide(platform.layer)
      )
      const summary = TestReport.summarize(run)
      Assert.equals([summary.passed, summary.failed], [3, 3])
      Assert.equals(platform.stats.spawned, [0, 1, 2])
      Assert.strictEquals(platform.stats.maxLive, 2)
      Assert.strictEquals(platform.stats.live, 0)
    }
  )

  // The per-request watchdogs must not overlap process-wide leak sampling.
  yield* Test.test({
    label: "malformed platform and RPC frames fail the request without escaping the listener",
    sequential: true
  })(function*() {
    for (
      const frame of [null, [0, 1], [2, null], [1, null], [1, { _tag: "Unknown" }], [1, { _tag: "Chunk", values: [] }]]
    ) {
      let respond: () => void
      const platform = Worker.makePlatform<undefined>()({
        setup: () => Effect.succeed({ postMessage: () => respond() }),
        listen: ({ emit }) =>
          Effect.sync(() => {
            respond = () => emit(frame)
            emit([0])
          })
      })
      const run = yield* TestRunner.run([{ id: "bad", timeout: 1000 }]).pipe(
        Effect.provide(TestRpc.layerWorkers()),
        Effect.provideService(Worker.WorkerPlatform, platform),
        Effect.provide(Worker.layerSpawner(() => undefined))
      )
      Assert.includes(Cause.pretty(Assert.present(run.files[0].failure)), "WorkerReceiveError: Invalid")
    }
  })

  yield* Test.test({
    label: "a request to a worker that is gone fails at once",
    layer: TestServices.live
  })(function*() {
    // a platform whose worker dies as soon as it is spawned, before it is ready
    const platform = Layer.succeed(Worker.WorkerPlatform)(
      Worker.makePlatform<undefined>()({
        setup: () => Effect.succeed({ postMessage: () => {} }),
        listen: ({ deferred }) =>
          Deferred.fail(
            deferred,
            new WorkerError.WorkerError({ reason: new WorkerError.WorkerReceiveError({ message: "gone" }) })
          )
      })
    )
    const exit = yield* Effect.gen(function*() {
      const client = yield* TestRpc.Client
      // the worker is gone by now, and nothing was waiting for it
      yield* Effect.sleep("50 millis")
      return yield* Stream.runDrain(client.Run({ module: TestLoader.Native.make({ url: mathSpecsUrl }) })).pipe(
        Effect.timeout("2 seconds"),
        Effect.exit
      )
    }).pipe(
      Effect.provide(
        TestRpc.layerClientWorker(TestLoader.native).pipe(
          Layer.provide(Layer.merge(platform, Worker.layerSpawner(() => undefined)))
        )
      )
    )
    // the worker's own error, not the timeout
    Assert.strictEquals(Exit.isFailure(exit) && Cause.pretty(exit.cause).includes("WorkerReceiveError: gone"), true)
  })

  yield* Test.suite("what a file leaves open")(function*() {
    // the platform has a port open before the file, and two timers more after it
    const activeResources = () => {
      let calls = 0
      return {
        current: Effect.sync(() => calls++ === 0 ? ["MessagePort"] : ["Timeout", "MessagePort", "Timeout"])
      }
    }
    const rootOf = (run: TestReport.Run<TestAnnotation.Encoded>) => {
      const root = run.files[0].root
      Assert.hasTag(root, "Suite")
      return root
    }

    yield* Test.test("is recorded on the root suite, and only warns")(function*() {
      const run = yield* TestRunner.run([{ id: mathSpecsUrl }]).pipe(
        Effect.provide(TestRpc.layerWorkersInProcess()),
        Effect.provideService(TestRpc.ActiveResources, activeResources())
      )
      const root = rootOf(run)
      Assert.equals(yield* TestAnnotation.decode(root.annotations, TestAnnotation.leaks, Schema.toCodecJson), {
        resources: ["Timeout", "Timeout"],
        fibers: []
      })
      Assert.strictEquals(
        TestAnnotation.leaks.render!({ resources: ["Timeout", "Timeout"], fibers: [] }),
        "left open: 2 × Timeout"
      )
      Assert.strictEquals(root.failure, undefined)
    })

    yield* Test.test("fails the root suite with a LeakError when the run asks")(function*() {
      const run = yield* TestRunner.run([{ id: mathSpecsUrl, run: { failOnLeaks: true } }]).pipe(
        Effect.provide(TestRpc.layerWorkersInProcess()),
        Effect.provideService(TestRpc.ActiveResources, activeResources())
      )
      const failure = rootOf(run).failure
      Assert.strictEquals(failure !== undefined && Cause.pretty(failure).includes("LeakError"), true)
      Assert.strictEquals(
        failure !== undefined && Cause.pretty(failure).includes("left open when its file ended: 2 × Timeout"),
        true
      )
    })

    yield* Test.test("holds the fibers the specs started that are still alive, on any worker")(function*() {
      const run = yield* TestRunner.run([{ id: fiberLeakSpecsUrl }]).pipe(
        Effect.provide(TestRpc.layerWorkersInProcess())
      )
      const root = rootOf(run)
      const leaks = yield* TestAnnotation.decode(root.annotations, TestAnnotation.leaks, Schema.toCodecJson)
      // the fiber forked with forkChild ended with its test
      Assert.equals(leaks.fibers.map(({ blockedOn, name, state }) => ({ name, state, blockedOn })), [
        { name: "poll", state: "Blocked", blockedOn: "Effect.never" }
      ])
      Assert.equals(leaks.resources, [])
      Assert.strictEquals(
        TestAnnotation.leaks.render!(leaks),
        `left open: fiber #${leaks.fibers[0].id} poll (waits on Effect.never)`
      )
      Assert.strictEquals(root.failure, undefined)
    })

    yield* Test.test("holds no fibers when the run opts out of tracking them")(function*() {
      const run = yield* TestRunner.run([{ id: fiberLeakSpecsUrl, run: { trackFibers: false, failOnLeaks: true } }])
        .pipe(Effect.provide(TestRpc.layerWorkersInProcess()))
      const root = rootOf(run)
      Assert.strictEquals(Object.hasOwn(root.annotations, TestAnnotation.leaks.id), false)
      Assert.strictEquals(root.failure, undefined)
    })

    yield* Test.test("is nothing for a file that leaves nothing")(function*() {
      const run = yield* TestRunner.run([{ id: mathSpecsUrl, run: { failOnLeaks: true } }]).pipe(
        Effect.provide(TestRpc.layerWorkersInProcess())
      )
      const root = rootOf(run)
      Assert.strictEquals(Object.hasOwn(root.annotations, TestAnnotation.leaks.id), false)
      Assert.strictEquals(root.failure, undefined)
    })
  })

  yield* Test.test("workers in this process start at most their capacity of files at once")(function*() {
    const started: Array<number> = []
    let running = 0
    yield* TestRunner.run([{ id: mathSpecsUrl }, { id: mathSpecsUrl }, { id: mathSpecsUrl }], {
      onEvent: (event) =>
        Effect.sync(() => {
          if (event._tag === "FileStarted") started.push(++running)
          if (event._tag === "FileEnded") running--
        })
    }).pipe(Effect.provide(TestRpc.layerWorkersInProcess({ capacity: 1 })))
    Assert.equals(started, [1, 1, 1])
  })
})
