import { assert, it } from "@effect/vitest"
import { Cause, Context, Duration, Effect, Exit, Option, Schema } from "effect"
import * as Rpc from "effect/rpc/RpcSerialization"
import { TestAnnotation, TestClock } from "effect/testing"
import * as Capture from "effect/testing/internal/telemetry"
import { TestReport, TestResult, TestTelemetry } from "effect/testing/runner"

it("folds a discovered test through completion without copying environment overrides", () => {
  const node = { id: "id", labels: ["test"], annotations: TestAnnotation.empty }
  const settings = { retries: 1, env: { TOKEN: "private" } }
  const report = TestReport.fromEvents([
    { _tag: "Discovered", timestamp: 1, root: { _tag: "Test", ...node, selected: true, settings } },
    { _tag: "TestStarted", ...node, timestamp: 2 },
    {
      _tag: "TestEnded",
      ...node,
      timestamp: 3,
      result: TestResult.succeeded,
      duration: Duration.millis(1),
      attempts: []
    }
  ])
  assert.strictEqual(TestReport.summarize(report).passed, 1)
  assert.deepStrictEqual(TestReport.tests(report)[0].settings, { retries: 1 })
})

it("summarizes foreign assertions without invoking getters or exposing hidden diffs", () => {
  for (const key of ["name", "message", "stack", "cause", "actual", "expected", "operator"]) {
    const error = Object.assign(new Error("original"), {
      name: "AssertionError",
      code: "ERR_ASSERTION",
      actual: 1,
      expected: 2,
      operator: "equal"
    })
    let reads = 0
    Object.defineProperty(error, key, {
      get() {
        reads++
        throw new Error("getter")
      }
    })
    const file = { _tag: "File", job: 0, status: "failed", id: "f", failure: Cause.die(error) } as const
    const digest = () => TestReport.digest({ ...TestReport.empty, files: [file] }).failures[0].error
    assert.strictEqual(digest().name, "AssertionError")
    Object.assign(error, { showDiff: false })
    assert.isUndefined(digest().expected)
    assert.isUndefined(digest().actual)
    assert.isUndefined(digest().operator)
    assert.strictEqual(reads, 0)
  }
})

it.effect("queries sparse legacy traces and rejects malformed spans in both codecs", () =>
  Effect.gen(function*() {
    const binary = yield* Effect.provide(Rpc.RpcSerialization, Rpc.layerSchemaBinary())
    for (const transport of [Rpc.json, binary]) {
      const codec = transport.codecFor(TestTelemetry.traces.schema)
      const wire = (extra: Schema.Json) =>
        Schema.encodeEffect(transport.codecFor(Schema.Json))({
          resourceSpans: [{ scopeSpans: [{ spans: [{ spanId: "root" }, extra] }] }]
        })
      const traces = yield* Schema.decodeUnknownEffect(codec)(yield* wire({ spanId: "child", parentSpanId: "root" }))
      assert.strictEqual(TestTelemetry.summary({ traces }).spans, 2)
      assert.strictEqual(TestTelemetry.span({ traces }, 1)?.parent, 0)
      assert.isDefined(TestTelemetry.topology({ traces }))
      for (const bad of [{ links: [null] }, { startTimeUnixNano: "today" }, { events: 1 }]) {
        const input = yield* wire({ spanId: "bad", ...bad })
        assert.isTrue(Exit.isFailure(yield* Effect.exit(Schema.decodeUnknownEffect(codec)(input))))
      }
    }
  }))

const span = (capture: Capture.SpanCapture, name: string) =>
  capture.tracer.span({
    name,
    parent: Option.none(),
    annotations: Context.empty(),
    links: [],
    startTime: 0n,
    kind: "internal",
    root: true,
    sampled: true
  })

it("bounds pending spans, transfers drops once and clears discarded batches", () => {
  const capture = Capture.makeLazySpanCapture()
  const oldest = span(capture, "0")
  oldest.end(0n, Exit.void)
  Object.defineProperty(oldest, "spanId", {
    get() {
      throw new Error("converted an evicted span")
    }
  })
  for (let n = 1; n < Capture.MAX_SPANS + 3; n++) span(capture, String(n)).end(0n, Exit.void)
  capture.closeOpen(1n, false)
  capture.materialize()
  capture.materialize()
  assert.strictEqual(capture.buffer.dropped, 3)
  assert.strictEqual(capture.buffer.size, Capture.MAX_SPANS)
  assert.strictEqual(capture.buffer.toArray()[0].name, "3")
  const discarded = Capture.makeLazySpanCapture()
  const body = span(discarded, "body")
  discarded.closeOpen(1n, false)
  discarded.discard()
  discarded.materialize()
  assert.strictEqual(discarded.buffer.size, 0)
  assert.strictEqual(body.status._tag, "Ended")
})

it.effect("keeps each end time, including forced closure, apart from the live timestamps", () =>
  Effect.gen(function*() {
    const capture = Capture.makeLazySpanCapture()
    span(capture, "first").end(7_000_000n, Exit.void)
    span(capture, "last")
    yield* TestClock.adjust(20)
    capture.closeOpen(99n, true)
    yield* TestClock.adjust(10)
    capture.materialize()
    const spans = capture.buffer.toArray()
    assert.deepStrictEqual(
      spans.map((item) => item.attributes.find((a) => a.key === Capture.ATTR_TEST_CLOCK_END)?.value.intValue),
      ["7000000", "20000000"]
    )
    assert.strictEqual(spans[1].endTimeUnixNano, "99")
  }))
