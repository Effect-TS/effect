import { Effect, Layer, Schema, Stream } from "effect"
import type { OtlpResource, OtlpTracer } from "effect/observability"
import { RpcClientError } from "effect/rpc/RpcClientError"
import type * as RpcSerialization from "effect/rpc/RpcSerialization"
import { Assert, Test } from "effect/testing"
import { TestEvent, TestExecutor, TestReport, TestRpc, TestRunner, TestTelemetry } from "effect/testing/runner"
import { WorkerReceiveError } from "effect/workers/WorkerError"
import { assertFields, withMicrotaskScheduler } from "./support.ts"

const codecFor = Schema.toCodecJson as RpcSerialization.CodecFor

const mathSpecs = new URL("./fixtures/math-specs.ts", import.meta.url).pathname

const attrMap = (attributes: ReadonlyArray<OtlpResource.KeyValue> | undefined): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const kv of attributes ?? []) {
    out[kv.key] = kv.value.stringValue ?? kv.value.boolValue ?? kv.value.intValue ?? kv.value.doubleValue
  }
  return out
}

const spansOf = (traces: OtlpTracer.TraceData): Array<OtlpTracer.OtlpSpan> =>
  traces.resourceSpans.flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans))

const childrenOf = (spans: ReadonlyArray<OtlpTracer.OtlpSpan>, parent: OtlpTracer.OtlpSpan) =>
  spans.filter((span) => span.parentSpanId === parent.spanId)

// Workers that run specs in this process, without `TestRpc`'s worker side,
// recording the span each file's worker was given to link to
const makeSpecWorkers = (
  specs: Record<string, Test.Root>,
  options?: {
    readonly capacity?: number | undefined
    readonly run?: ((module: string) => Stream.Stream<TestEvent.PartialEvent, RpcClientError> | undefined) | undefined
  }
) => {
  const links: Array<TestRpc.SpanContext | undefined> = []
  const layer = Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: options?.capacity ?? 4,
      spawn: () =>
        Effect.succeed(TestRpc.Client.of({
          codecFor,
          Run: ({ link, module, options: runOptions }) => {
            links.push(link)
            return options?.run?.(module.url) ??
              Stream.mapEffect(
                TestExecutor.stream(specs[module.url]!, runOptions),
                (event) => Effect.orDie(TestEvent.serializeEvent(event, codecFor))
              )
          }
        }))
    })
  )
  return { layer, links } as const
}

const passing = (label: string): Test.Root => Test.root(label)([Test.test("passes")(Effect.void)])

// A file whose worker dies once its test started
const crashing: Stream.Stream<TestEvent.PartialEvent, RpcClientError> = Stream.fromIterable<TestEvent.PartialEvent>([
  {
    _tag: "Discovered",
    root: {
      _tag: "Suite",
      id: "",
      labels: ["root"],
      selected: true,
      children: [{ _tag: "Test", id: "0", labels: ["root", "hangs"], selected: true, annotations: {}, settings: {} }]
    },
    timestamp: 1
  },
  { _tag: "SuiteStarted", id: "", labels: ["root"], timestamp: 2 },
  { _tag: "TestStarted", id: "0", labels: ["root", "hangs"], annotations: {}, timestamp: 3 }
]).pipe(
  Stream.concat(Stream.fail(new RpcClientError({ reason: new WorkerReceiveError({ message: "worker crashed" }) })))
)

// -----------------------------------------------------------------------------
// A hand-made trace of a run: files A and B on worker 0, C on worker 1
// -----------------------------------------------------------------------------

const ms = (value: number) => String(BigInt(value) * 1_000_000n)

const span = (
  name: string,
  id: string,
  startMs: number,
  endMs: number,
  options?: {
    readonly parent?: string | undefined
    readonly attributes?: Record<string, string | number | boolean> | undefined
    readonly links?: ReadonlyArray<string> | undefined
    readonly traceId?: string | undefined
  }
): OtlpTracer.OtlpSpan => ({
  traceId: options?.traceId ?? "t",
  spanId: id,
  parentSpanId: options?.parent,
  name,
  kind: 1,
  startTimeUnixNano: ms(startMs),
  endTimeUnixNano: ms(endMs),
  attributes: Object.entries(options?.attributes ?? {}).map(([key, value]) => ({
    key,
    value: typeof value === "string"
      ? { stringValue: value }
      : typeof value === "boolean"
      ? { boolValue: value }
      : Number.isInteger(value)
      ? { intValue: value }
      : { doubleValue: value }
  })),
  droppedAttributesCount: 0,
  events: [],
  droppedEventsCount: 0,
  status: { code: 0 },
  links: (options?.links ?? []).map((spanId) => ({
    traceId: "t",
    spanId,
    attributes: [],
    droppedAttributesCount: 0
  })),
  droppedLinksCount: 0
})

const traceData = (
  spans: ReadonlyArray<OtlpTracer.OtlpSpan>,
  resource: Record<string, string> = {}
): OtlpTracer.TraceData => ({
  resourceSpans: [{
    resource: {
      attributes: Object.entries(resource).map(([key, value]) => ({ key, value: { stringValue: value } })),
      droppedAttributesCount: 0
    },
    scopeSpans: [{ scope: { name: "effect" }, spans: spans.slice() }]
  }]
})

const handMade: TestTelemetry.Telemetry = {
  traces: traceData([
    span("run", "run", 0, 100, { attributes: { "effect.test.max_workers": 2, "effect.test.jobs": 3 } }),
    span("file", "a", 0, 60, {
      parent: "run",
      attributes: {
        "effect.test.job": 0,
        "effect.test.file": "a.ts",
        "effect.test.worker": 0,
        "effect.test.worker.files_before": 0,
        "effect.test.cpu_ms": 30,
        "effect.test.worker.cpu_before_ms": 200
      }
    }),
    span("load", "a-load", 0, 10, { parent: "a" }),
    span("acquire", "a-acquire", 10, 40, { parent: "a" }),
    span("spawn", "a-spawn", 12, 38, {
      parent: "a-acquire",
      attributes: { "effect.test.spawn.reason": "no idle worker" }
    }),
    span("tests", "a-tests", 40, 60, { parent: "a" }),
    span("file", "b", 60, 100, {
      parent: "run",
      attributes: {
        "effect.test.job": 1,
        "effect.test.file": "b.ts",
        "effect.test.worker": 0,
        "effect.test.worker.files_before": 1,
        "effect.test.cpu_ms": 40,
        "effect.test.worker.cpu_before_ms": 230
      }
    }),
    span("acquire", "b-acquire", 60, 61, { parent: "b" }),
    span("tests", "b-tests", 61, 100, { parent: "b" }),
    span("file", "c", 0, 50, {
      parent: "run",
      attributes: { "effect.test.job": 2, "effect.test.file": "c.ts", "effect.test.worker": 1 }
    }),
    span("tests", "c-tests", 0, 50, { parent: "c" })
  ])
}

export default Test.root("The telemetry of a run")(function*() {
  yield* Test.suite("the trace of a run")(function*() {
    const reused = makeSpecWorkers({ "a.ts": passing("a"), "b.ts": passing("b"), "c.ts": passing("c") })

    yield* Test.test({
      label: "each file has a span beneath the run's root span, with its phases and its worker",
      layer: reused.layer
    })(function*() {
      const run = yield* TestRunner.run(
        ["a.ts", "b.ts", "c.ts"].map((id) => ({ id, file: `test/${id}`, isolate: false })),
        { maxWorkers: 1 }
      )
      Assert.defined(run.annotations)
      for (const file of run.files) Assert.defined(file.annotations)

      const traces = yield* TestTelemetry.runTrace(run, codecFor)
      const spans = spansOf(traces)
      // one trace
      Assert.strictEquals(new Set(spans.map((span) => span.traceId)).size, 1)
      const root = spans.find((span) => span.name === "run")
      Assert.defined(root)
      assertFields(attrMap(root.attributes), { "effect.test.jobs": 3, "effect.test.max_workers": 1 })
      const files = childrenOf(spans, root)
      Assert.equals(files.map((file) => file.name), ["file", "file", "file"])
      Assert.equals(files.map((file) => attrMap(file.attributes)["effect.test.file"]).sort(), [
        "test/a.ts",
        "test/b.ts",
        "test/c.ts"
      ])

      // the first file spawned the worker the others reused
      const rows = TestTelemetry.runFiles({ traces }, { order: "start" }).rows
      Assert.equals(rows.map((row) => [row.job, row.worker, row.filesBefore]), [[0, 0, 0], [1, 0, 1], [2, 0, 2]])
      Assert.isTrue(["load", "acquire", "spawn", "start", "tests", "release"].every((phase) => phase in rows[0].phases))
      Assert.notHasProperty(rows[1].phases, "spawn")
      const [worker] = TestTelemetry.runWorkers({ traces }).rows
      assertFields(worker, { worker: 0, files: 3, spawnReason: "no idle worker" })

      // a worker is told the span of its file
      const fileSpan = files.find((file) => attrMap(file.attributes)["effect.test.job"] === 0)!
      Assert.equals(reused.links[0], { traceId: fileSpan.traceId, spanId: fileSpan.spanId })
    })

    const other = makeSpecWorkers({ "b.ts": passing("b") })
    const evicting = makeSpecWorkers({ "a.ts": passing("a") })

    yield* Test.test({
      label: "a worker spawned for a file says why, and which idle worker it replaced",
      layer: evicting.layer
    })(function*() {
      const run = yield* TestRunner.run(
        [
          { id: "a.ts", isolate: false },
          { id: "b.ts", isolate: false, workers: other.layer },
          { id: "a.ts" }
        ],
        { maxWorkers: 1 }
      )
      const traces = yield* TestTelemetry.runTrace(run, codecFor)
      const workers = TestTelemetry.runWorkers({ traces }).rows
      Assert.equals(
        workers.map((row) => [row.worker, row.spawnReason, row.evicted]),
        [[0, "no idle worker", undefined], [1, "no idle worker", 0], [2, "isolate", 1]]
      )
    })

    yield* Test.test(
      "a worker's own phases reach the host on the root suite's end, which the run does not keep"
    )(function*() {
      let cpu = 100
      const usage = Layer.succeed(TestRpc.ResourceUsage, {
        current: Effect.sync(() => ({ cpuMs: (cpu += 25), rss: 1000, maxRss: 2000 }))
      })
      const run = yield* TestRunner.run([{
        id: mathSpecs,
        file: "math-specs.ts",
        run: { settings: { telemetry: "always" } }
      }])
        .pipe(Effect.provide(TestRpc.layerWorkersInProcess()), Effect.provide(usage))
      const traces = yield* TestTelemetry.runTrace(run, codecFor)
      const [row] = TestTelemetry.runFiles({ traces }).rows
      Assert.isTrue(["import", "plan", "tests", "send", "settle"].every((phase) => phase in row.phases))
      Assert.notHasProperty(row.phases, "start")
      assertFields(row, { fetches: 0, fetchBytes: 0, cpuMs: 25, rss: 1000, maxRss: 2000 })
      assertFields(TestTelemetry.runWorkers({ traces }).rows[0], { cpuMs: 150, maxRss: 2000 })

      const root = run.files[0].root
      Assert.hasTag(root, "Suite")
      Assert.notHasProperty(root.annotations, "effect/testing/WorkerPhases")

      // the trace of the file's top suite links to the file's span
      const fileSpan = spansOf(traces).find((span) => span.name === "file")!
      const collected = yield* TestTelemetry.collect(run, codecFor)
      const linking = spansOf(collected.traces).filter((span) =>
        span.links.some((link) => link.spanId === fileSpan.spanId && link.traceId === fileSpan.traceId)
      )
      Assert.strictEquals(linking.length, 1)
      Assert.isUndefined(linking[0].parentSpanId)
    })

    // a worker whose test faked its clock: its times are from 1970
    const fakedClock = makeSpecWorkers({}, {
      run: () =>
        Stream.fromIterable<TestEvent.PartialEvent>([
          {
            _tag: "Discovered",
            root: { _tag: "Suite", id: "", labels: ["root"], selected: true, children: [] },
            timestamp: 10
          },
          { _tag: "SuiteStarted", id: "", labels: ["root"], timestamp: 11 },
          {
            _tag: "SuiteEnded",
            id: "",
            labels: ["root"],
            annotations: {
              "effect/testing/WorkerPhases": {
                importStart: 1,
                importEnd: 2,
                discovered: 10,
                rootEnded: 12,
                settled: 13,
                fetches: 0,
                fetchTime: 0,
                fetchBytes: 0,
                fetchModules: 0
              }
            },
            timestamp: 12
          }
        ])
    })

    yield* Test.test({
      label: "a worker's times that do not fit what the host saw give way to what the host saw",
      layer: fakedClock.layer
    })(function*() {
      const run = yield* TestRunner.run([{ id: "faked.ts", run: { failOnNoTests: false } }])
      const root = run.files[0].root
      Assert.hasTag(root, "Suite")
      Assert.notHasProperty(root.annotations, "effect/testing/WorkerPhases")
      const traces = yield* TestTelemetry.runTrace(run, codecFor)
      const [row] = TestTelemetry.runFiles({ traces }).rows
      Assert.isTrue("start" in row.phases && "tests" in row.phases)
      Assert.notHasProperty(row.phases, "import")
      Assert.lessThan(row.phases.tests, 60_000)
    })

    const crashWorkers = makeSpecWorkers({}, { run: () => crashing })

    yield* Test.test({
      label: "when a worker dies, the file's spans end then, failed, with what the host saw",
      layer: crashWorkers.layer
    })(function*() {
      const run = yield* TestRunner.run([{ id: "crash.ts" }])
      const traces = yield* TestTelemetry.runTrace(run, codecFor)
      const [row] = TestTelemetry.runFiles({ traces }).rows
      Assert.strictEquals(row.status, "failed")
      Assert.isTrue("start" in row.phases && "tests" in row.phases)
      Assert.equals(
        TestTelemetry.path({ traces }, "failed").map((step) => step.name),
        ["run", "file", "tests"]
      )
    })

    const slowWorkers = makeSpecWorkers({ "slow.ts": Test.root("slow")([Test.test("never ends")(Effect.never)]) })

    yield* Test.test({
      label: "a file that times out has its span and the phase it hung in marked timed out",
      layer: slowWorkers.layer
    })(function*() {
      const run = yield* TestRunner.run([{ id: "slow.ts", timeout: "30 millis" }]).pipe(withMicrotaskScheduler)
      const traces = yield* TestTelemetry.runTrace(run, codecFor)
      Assert.strictEquals(TestTelemetry.runFiles({ traces }).rows[0].status, "timedOut")
      Assert.equals(
        TestTelemetry.summary({ traces }).timedOutPath.map((step) => step.name),
        ["run", "file", "tests"]
      )
    })

    const offWorkers = makeSpecWorkers({ "a.ts": passing("a") })

    yield* Test.test({
      label: "the trace is kept whatever the telemetry setting, \"off\" included, and is stored with the run",
      layer: offWorkers.layer
    })(function*() {
      const run = yield* TestRunner.run([{ id: "a.ts", run: { settings: { telemetry: "off" } } }])
      const root = run.files[0].root
      Assert.hasTag(root, "Suite")
      Assert.notHasProperty(root.annotations, TestTelemetry.traces.id)

      const codec = Schema.toCodecJson(TestReport.Run)
      const stored = yield* Schema.decodeUnknownEffect(codec)(
        JSON.parse(JSON.stringify(yield* Schema.encodeEffect(codec)(run)))
      )
      const traces = yield* TestTelemetry.runTrace(stored, codecFor)
      Assert.equals(spansOf(traces).map((span) => span.name).sort(), [
        "acquire",
        "file",
        "load",
        "release",
        "run",
        "spawn",
        "start",
        "tests"
      ])
    })
  })

  yield* Test.suite("queries over the trace of a run")(function*() {
    yield* Test.test("timeline: wall time, busy and idle slots, phases, and the files in each phase over time")(
      function*() {
        const timeline = TestTelemetry.timeline(handMade, { buckets: 2 })
        assertFields(timeline, {
          wallMs: 100,
          maxWorkers: 2,
          files: 3,
          workers: 2,
          spawned: 1,
          busyMs: 150,
          idleMs: 50,
          cpuMs: 270
        })
        Assert.equals(timeline.phases.map((phase) => [phase.name, phase.ms, phase.files]), [
          ["tests", 109, 3],
          ["spawn", 26, 1],
          ["load", 10, 1],
          ["acquire", 5, 2]
        ])
        Assert.equals(timeline.buckets, [
          {
            startMs: 0,
            endMs: 50,
            files: 2,
            phases: { load: 0.2, acquire: 0.08, spawn: 0.52, tests: 1.2 }
          },
          { startMs: 50, endMs: 100, files: 1, phases: { tests: 0.98, acquire: 0.02 } }
        ])
      }
    )

    yield* Test.test("runFiles: files in the order asked for, by worker, within a limit")(function*() {
      const jobs = (options: Parameters<typeof TestTelemetry.runFiles>[1]) =>
        TestTelemetry.runFiles(handMade, options).rows.map((row) => row.job)
      Assert.equals(jobs({}), [0, 2, 1])
      Assert.equals(jobs({ order: "start" }), [0, 2, 1])
      Assert.equals(jobs({ order: "end" }), [1, 0, 2])
      Assert.equals(jobs({ order: "spawn" }), [0, 1, 2])
      Assert.equals(jobs({ worker: 0, order: "start" }), [0, 1])
      assertFields(TestTelemetry.runFiles(handMade, { limit: 1 }), { total: 3, omitted: 2 })
      assertFields(TestTelemetry.runFiles(handMade, { limit: 1 }).rows[0], {
        file: "a.ts",
        worker: 0,
        filesBefore: 0,
        startMs: 0,
        endMs: 60,
        durationMs: 60,
        status: "ok",
        cpuMs: 30,
        phases: { load: 10, acquire: 4, spawn: 26, tests: 20 }
      })
    })

    yield* Test.test("runWorkers: each worker's files, spawn, busy and idle time, and CPU")(function*() {
      Assert.equals(TestTelemetry.runWorkers(handMade).rows, [
        {
          worker: 0,
          files: 2,
          spawnMs: 26,
          spawnReason: "no idle worker",
          busyMs: 100,
          startMs: 0,
          endMs: 100,
          idleMs: 0,
          cpuMs: 270
        },
        { worker: 1, files: 1, busyMs: 50, startMs: 0, endMs: 50, idleMs: 0 }
      ])
    })
  })

  yield* Test.suite("spans grouped")(function*() {
    yield* Test.test("byPath and byName add up count, time, self time and the longest span")(function*() {
      const byPath = TestTelemetry.byPath(handMade, { limit: 2 })
      Assert.equals(byPath.rows, [
        { name: "run › file › tests", count: 3, durationMs: 109, selfMs: 109, maxMs: 50 },
        { name: "run › file › acquire › spawn", count: 1, durationMs: 26, selfMs: 26, maxMs: 26 }
      ])
      assertFields(byPath, { spans: 11, total: 6, omitted: 4 })
      Assert.equals(TestTelemetry.byName(handMade, { limit: 1 }).rows, [
        { name: "tests", count: 3, durationMs: 109, selfMs: 109, maxMs: 50 }
      ])
    })

    yield* Test.test("the time of a trace that links to a span is not that span's own")(function*() {
      const telemetry: TestTelemetry.Telemetry = {
        traces: {
          resourceSpans: [
            ...traceData([span("orders", "suite", 0, 100)], { "test.suite.name": "orders" }).resourceSpans,
            ...traceData(
              [
                span("adds", "attempt", 10, 90, { links: ["suite"] }),
                span("body", "body", 20, 80, { parent: "attempt" })
              ],
              { "test.case.name": "orders › adds", "effect.test.file": "orders.ts" }
            ).resourceSpans
          ]
        }
      }
      Assert.equals(TestTelemetry.byName(telemetry).rows.map((row) => [row.name, row.selfMs]), [
        ["body", 60],
        ["orders", 20],
        ["adds", 20]
      ])
      assertFields(TestTelemetry.slowest(telemetry, { limit: 1 }).rows[0], {
        name: "body",
        owner: "orders.ts › orders › adds"
      })
    })
  })

  yield* Test.suite("TestReport.telemetry")(function*() {
    yield* Test.test("reads a test, an attempt, a suite or a file of a run, or nothing")(function*() {
      const run = yield* TestRunner.run([{
        id: mathSpecs,
        file: "math-specs.ts",
        run: { settings: { telemetry: "always" } }
      }])
        .pipe(Effect.provide(TestRpc.layerWorkersInProcess()))
      const rootName = (telemetry: TestTelemetry.Telemetry | undefined) => {
        Assert.defined(telemetry)
        return TestTelemetry.topology(telemetry, { depth: 0 }).rows.map((row) => row.name)
      }
      Assert.equals(
        rootName(yield* TestReport.telemetry(run, { file: "math-specs.ts", labels: ["addition", "adds"] })),
        [
          "adds"
        ]
      )
      Assert.equals(rootName(yield* TestReport.telemetry(run, { job: 0, labels: ["addition"] })), ["addition"])
      Assert.equals(rootName(yield* TestReport.telemetry(run, { job: 0 })), ["file"])
      Assert.isUndefined(yield* TestReport.telemetry(run, { job: 0, labels: ["addition", "adds"] }, { attempt: 0 }))
      Assert.isUndefined(yield* TestReport.telemetry(run, { job: 0, labels: ["nothing"] }))
    })
  })
})
