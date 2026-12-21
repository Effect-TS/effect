import { assert, describe, it } from "@effect/vitest"
import { Cause, ConfigProvider, Context, Effect, Exit, Layer, Option, Tracer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import type { HttpClientError } from "effect/http"
import { OtlpExporter, OtlpSerialization, OtlpTracer } from "effect/observability"
import * as Version from "effect/Version"

const url = "http://localhost:4318/v1/traces"

const tracerLayer = (sampler?: Parameters<typeof OtlpTracer.layer>[0]["sampler"]) =>
  OtlpTracer.layer({
    url,
    resource: { serviceName: "test", serviceVersion: "service-version" },
    exportInterval: "1 hour",
    sampler
  })

const capture = (tracer = tracerLayer()) => {
  const exports: Array<{
    scope: { name: string; version: string }
    spans: Array<{
      name: string
      traceId: string
      links: Array<{ traceId: string }>
      status: { code: number }
      events: Array<{ name: string }>
    }>
  }> = []
  const httpClient = HttpClient.makeWith(
    Effect.fnUntraced(function*(requestEffect) {
      const request = yield* requestEffect
      assert(request.body._tag === "Uint8Array")
      const body = JSON.parse(new TextDecoder().decode(request.body.body))
      exports.push(body.resourceSpans[0].scopeSpans[0])
      return HttpClientResponse.fromWeb(request, new Response())
    }),
    Effect.succeed as HttpClient.HttpClient.Preprocess<HttpClientError.HttpClientError, never>
  )
  const layer = tracer.pipe(
    Layer.provide(OtlpSerialization.layerJson),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, httpClient))
  )
  const exportedNames = (): ReadonlyArray<string> => exports.flatMap((_) => _.spans.map((span) => span.name))
  return { exports, exportedNames, layer }
}

const layerFromEnv = (env: Record<string, string>) =>
  OtlpTracer.layerFromConfig().pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({
      env: {
        OTEL_SERVICE_NAME: "test",
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: url,
        OTEL_TRACES_EXPORTER: "otlp",
        OTEL_BSP_SCHEDULE_DELAY: "3600000",
        ...env
      }
    })))
  )

// Ends a root span with a local child, a span continued from a sampled remote
// parent, and a span forced to be sampled under an unsampled remote parent.
const emitSpans = Effect.gen(function*() {
  const parent = Tracer.externalSpan({ traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331" })
  const unsampled = Tracer.externalSpan({ ...parent, sampled: false })
  yield* Effect.void.pipe(Effect.withSpan("local"), Effect.withSpan("root"))
  yield* Effect.void.pipe(Effect.withSpan("remote", { parent }))
  yield* Effect.void.pipe(Effect.withSpan("forced", { parent: unsampled, sampled: true }))
  yield* (yield* OtlpExporter.Flusher).flush
})

describe("OtlpTracer", () => {
  it.effect("uses effect as the instrumentation scope, not the service name", () => {
    const { exports, layer } = capture()
    return Effect.gen(function*() {
      yield* Effect.void.pipe(Effect.withSpan("test"))
      yield* (yield* OtlpExporter.Flusher).flush
      assert.deepStrictEqual(exports[0].scope, { name: "effect", version: Version.getCurrentVersion() })
    }).pipe(Effect.provide(layer))
  })

  it.effect.each([
    { name: "success", effect: Effect.void },
    { name: "failure without errors", effect: Effect.failCause(Cause.empty) }
  ])("leaves $name status Unset", ({ effect }) => {
    const { exports, layer } = capture()
    return Effect.gen(function*() {
      yield* Effect.exit(effect.pipe(Effect.withSpan("test")))
      yield* (yield* OtlpExporter.Flusher).flush
      assert.deepStrictEqual(exports[0].spans[0].status, { code: 0 })
    }).pipe(Effect.provide(layer))
  })

  it.effect("Tracer.ignoreError leaves the span Unset while propagating the failure", () => {
    const { exports, layer } = capture()
    const ignored = { _tag: "Ignored", [Tracer.ignoreError]: true } as const
    const operation = Effect.fn("operation")(function*() {
      return yield* Effect.fail(ignored)
    })
    return Effect.gen(function*() {
      const result = yield* operation().pipe(Effect.catchTag("Ignored", Effect.succeed))
      assert.strictEqual(result, ignored)
      yield* (yield* OtlpExporter.Flusher).flush
      const span = exports[0].spans[0]
      assert.deepStrictEqual(span.status, { code: 0 })
      assert.deepStrictEqual(span.events, [])
    }).pipe(Effect.provide(layer))
  })

  it.effect("pads 64-bit trace ids in spans and links", () => {
    const { exports, layer } = capture()
    const parent = Tracer.externalSpan({ traceId: "463ac35c9f6413ad", spanId: "0020000000000001" })
    return Effect.gen(function*() {
      yield* Effect.void.pipe(Effect.withSpan("test", { parent, links: [{ span: parent, attributes: {} }] }))
      yield* (yield* OtlpExporter.Flusher).flush
      assert.strictEqual(exports[0].spans[0].traceId, "0000000000000000463ac35c9f6413ad")
      assert.strictEqual(exports[0].spans[0].links[0].traceId, "0000000000000000463ac35c9f6413ad")
    }).pipe(Effect.provide(layer))
  })

  describe("sampler", () => {
    it.effect("samples by the last 56 bits of the trace ID", () => {
      const { exportedNames, layer } = capture(tracerLayer({ ratio: 0.5, parentBased: false }))
      return Effect.gen(function*() {
        for (
          const [name, traceId] of [
            ["below", "ffffffffffffffffff7fffffffffffff"],
            ["at", "00000000000000000080000000000000"]
          ]
        ) {
          const parent = Tracer.externalSpan({ traceId, spanId: "0000000000000001" })
          yield* Effect.void.pipe(Effect.withSpan(name, { parent }))
        }
        yield* (yield* OtlpExporter.Flusher).flush
        assert.deepStrictEqual(exportedNames(), ["at"])
      }).pipe(Effect.provide(layer))
    })

    it.effect("keeps trace IDs that are not hex unless the ratio is 0", () =>
      Effect.gen(function*() {
        const parent = Tracer.externalSpan({ traceId: "trace-456", spanId: "0000000000000001" })
        for (const [ratio, expected] of [[0.5, ["span"]], [0, []]] as const) {
          const { exportedNames, layer } = capture(tracerLayer({ ratio, parentBased: false }))
          yield* Effect.gen(function*() {
            yield* Effect.void.pipe(Effect.withSpan("span", { parent }))
            yield* (yield* OtlpExporter.Flusher).flush
          }).pipe(Effect.provide(layer))
          assert.deepStrictEqual(exportedNames(), expected, `ratio ${ratio}`)
        }
      }))

    it.effect("keeps the parent's decision by default", () => {
      const { exportedNames, layer } = capture(tracerLayer({ ratio: 0 }))
      return Effect.gen(function*() {
        yield* emitSpans
        assert.deepStrictEqual(exportedNames(), ["remote"])
      }).pipe(Effect.provide(layer))
    })

    it.effect("follows OTEL_TRACES_SAMPLER and OTEL_TRACES_SAMPLER_ARG", () =>
      Effect.gen(function*() {
        for (
          const [env, expected] of [
            [{}, ["local", "root", "remote", "forced"]],
            [{ OTEL_TRACES_SAMPLER: "parentbased_always_on" }, ["local", "root", "remote"]],
            [{ OTEL_TRACES_SAMPLER: "always_off" }, []],
            [{ OTEL_TRACES_SAMPLER: "traceidratio", OTEL_TRACES_SAMPLER_ARG: "0" }, []],
            [{ OTEL_TRACES_SAMPLER: "parentbased_always_off" }, ["remote"]],
            [{ OTEL_TRACES_SAMPLER: "parentbased_traceidratio", OTEL_TRACES_SAMPLER_ARG: "0" }, ["remote"]]
          ] as const
        ) {
          const { exportedNames, layer } = capture(layerFromEnv(env))
          yield* Effect.provide(emitSpans, layer)
          assert.deepStrictEqual(exportedNames(), expected, JSON.stringify(env))
        }
      }))

    it.effect("fails on an unsupported OTEL_TRACES_SAMPLER or OTEL_TRACES_SAMPLER_ARG", () =>
      Effect.gen(function*() {
        for (
          const [variable, env] of [
            ["OTEL_TRACES_SAMPLER", { OTEL_TRACES_SAMPLER: "jaeger_remote" }],
            ["OTEL_TRACES_SAMPLER_ARG", { OTEL_TRACES_SAMPLER: "traceidratio", OTEL_TRACES_SAMPLER_ARG: "1.5" }]
          ] as const
        ) {
          const exit = yield* Effect.exit(Layer.build(capture(layerFromEnv(env)).layer))
          assert(Exit.isFailure(exit))
          assert.include(Cause.pretty(exit.cause), `at ["${variable}"]`)
        }
      }))
  })

  describe("makeTracer", () => {
    it.effect("captures ended spans in memory without an HTTP exporter", () => {
      const spans: Array<OtlpTracer.OtlpSpan> = []
      const tracer = OtlpTracer.makeTracer({
        onSpan: (span) => {
          spans.push(span)
        }
      })
      return Effect.gen(function*() {
        yield* Effect.void.pipe(
          Effect.withSpan("child", { attributes: { count: 2 } }),
          Effect.withSpan("root")
        )
        assert.lengthOf(spans, 2)
        const [child, root] = spans
        assert.strictEqual(child.name, "child")
        assert.strictEqual(child.parentSpanId, root.spanId)
        assert.strictEqual(child.traceId, root.traceId)
        assert.strictEqual(root.name, "root")
        assert.isUndefined(root.parentSpanId)
        assert.isTrue(child.attributes.some((kv) => kv.key === "count" && kv.value.intValue === 2))
      }).pipe(Effect.provideService(Tracer.Tracer, tracer))
    })

    it("preserves caller-supplied span and event timestamps", () => {
      const spans: Array<OtlpTracer.OtlpSpan> = []
      const tracer = OtlpTracer.makeTracer({
        onSpan: (span) => {
          spans.push(span)
        }
      })
      const span = tracer.span({
        name: "timed",
        parent: Option.none(),
        annotations: Context.empty(),
        links: [],
        startTime: 1000n,
        kind: "internal",
        root: true,
        sampled: true
      })
      span.event("tick", 1500n)
      span.end(2500n, Exit.void)
      assert.lengthOf(spans, 1)
      assert.strictEqual(spans[0].startTimeUnixNano, "1000")
      assert.strictEqual(spans[0].events[0].timeUnixNano, "1500")
      assert.strictEqual(spans[0].endTimeUnixNano, "2500")
    })

    it.effect("drops unsampled spans when configured with sampler", () => {
      const spans: Array<OtlpTracer.OtlpSpan> = []
      const tracer = OtlpTracer.makeTracer({
        onSpan: (span) => {
          spans.push(span)
        },
        sampler: { ratio: 0, parentBased: false }
      })
      return Effect.gen(function*() {
        yield* Effect.void.pipe(Effect.withSpan("dropped"))
        assert.lengthOf(spans, 0)
      }).pipe(Effect.provideService(Tracer.Tracer, tracer))
    })
  })
})
