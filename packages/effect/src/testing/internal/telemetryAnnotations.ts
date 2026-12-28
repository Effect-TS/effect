import type * as OtlpLogger from "../../observability/OtlpLogger.ts"
import type * as OtlpMetrics from "../../observability/OtlpMetrics.ts"
import type * as OtlpTracer from "../../observability/OtlpTracer.ts"
import * as Option from "../../Option.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaTransformation from "../../SchemaTransformation.ts"
import * as TestAnnotation from "../TestAnnotation.ts"

const emptyTraces: OtlpTracer.TraceData = { resourceSpans: [] }
const emptyLogs: OtlpLogger.LogsData = { resourceLogs: [] }
const emptyMetrics: OtlpMetrics.MetricsData = { resourceMetrics: [] }

// The OTLP record has a required parentSpanId, even for roots. Omit its
// undefined value on the wire and restore it when reading an older report.
const otherFields = [Schema.Record(Schema.String, Schema.Unknown)] as const
// Older captures omit empty resource, status and collection fields. Keep
// their wire shape, but reject malformed data before it reaches the queries.
const attrs = Schema.optionalKey(Schema.Array(Schema.StructWithRest(
  Schema.Struct({
    key: Schema.String,
    value: Schema.Record(Schema.String, Schema.Unknown)
  }),
  otherFields
)))
const nanos = Schema.optionalKey(Schema.String.check(Schema.isPattern(/^-?[0-9]{1,20}$/)))
const Span = Schema.StructWithRest(
  Schema.Struct({
    spanId: Schema.String,
    traceId: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    kind: Schema.optionalKey(Schema.Number),
    startTimeUnixNano: nanos,
    endTimeUnixNano: nanos,
    attributes: attrs,
    status: Schema.optionalKey(Schema.StructWithRest(
      Schema.Struct({
        code: Schema.optionalKey(Schema.Number),
        message: Schema.optionalKey(Schema.String)
      }),
      otherFields
    )),
    links: Schema.optionalKey(Schema.Array(Schema.StructWithRest(
      Schema.Struct({
        traceId: Schema.String,
        spanId: Schema.String,
        attributes: attrs
      }),
      otherFields
    ))),
    events: Schema.optionalKey(Schema.Array(Schema.StructWithRest(
      Schema.Struct({
        name: Schema.String,
        timeUnixNano: nanos,
        attributes: attrs
      }),
      otherFields
    ))),
    parentSpanId: Schema.optionalKey(Schema.String).pipe(Schema.decodeTo(
      Schema.UndefinedOr(Schema.String),
      SchemaTransformation.transformOptional({
        decode: (id) => Option.some(Option.getOrUndefined(id)),
        encode: (id) => Option.fromUndefinedOr(Option.getOrUndefined(id))
      })
    ))
  }),
  otherFields
)
const ScopeSpans = Schema.StructWithRest(Schema.Struct({ spans: Schema.Array(Span) }), otherFields)
const ResourceSpans = Schema.StructWithRest(
  Schema.Struct({
    resource: Schema.optionalKey(Schema.StructWithRest(Schema.Struct({ attributes: attrs }), otherFields)),
    scopeSpans: Schema.Array(ScopeSpans)
  }),
  otherFields
)
const TraceData = Schema.Json.pipe(Schema.decodeTo(Schema.Struct({ resourceSpans: Schema.Array(ResourceSpans) })))

export const traces: TestAnnotation.TestAnnotation<OtlpTracer.TraceData> = TestAnnotation.make(
  "effect/testing/Traces",
  {
    schema: TraceData as unknown as Schema.Codec<OtlpTracer.TraceData, unknown>,
    initial: emptyTraces,
    combine: (a, b) =>
      b.resourceSpans.length === 0
        ? a
        : a.resourceSpans.length === 0
        ? b
        : { resourceSpans: [...a.resourceSpans, ...b.resourceSpans] }
  }
)

export const logs: TestAnnotation.TestAnnotation<OtlpLogger.LogsData> = TestAnnotation.make(
  "effect/testing/Logs",
  {
    schema: Schema.Json as unknown as Schema.Codec<OtlpLogger.LogsData, unknown>,
    initial: emptyLogs,
    combine: (a, b) =>
      b.resourceLogs.length === 0
        ? a
        : a.resourceLogs.length === 0
        ? b
        : { resourceLogs: [...a.resourceLogs, ...b.resourceLogs] }
  }
)

export const metrics: TestAnnotation.TestAnnotation<OtlpMetrics.MetricsData> = TestAnnotation.make(
  "effect/testing/Metrics",
  {
    schema: Schema.Json as unknown as Schema.Codec<OtlpMetrics.MetricsData, unknown>,
    initial: emptyMetrics,
    combine: (a, b) =>
      b.resourceMetrics.length === 0
        ? a
        : a.resourceMetrics.length === 0
        ? b
        : { resourceMetrics: [...a.resourceMetrics, ...b.resourceMetrics] }
  }
)

export const FiberEntry = Schema.Struct({
  ...TestAnnotation.LeakedFiber.fields,
  parent: Schema.optionalKey(Schema.Number),
  span: Schema.optionalKey(Schema.String)
})

export interface FiberEntry extends Schema.Schema.Type<typeof FiberEntry> {}

export const FiberSnapshot = Schema.Struct({
  fibers: Schema.Array(FiberEntry),
  dropped: Schema.Number
})

export interface FiberSnapshot extends Schema.Schema.Type<typeof FiberSnapshot> {}

const emptyFibers: FiberSnapshot = { fibers: [], dropped: 0 }

export const fibers: TestAnnotation.TestAnnotation<FiberSnapshot> = TestAnnotation.make(
  "effect/testing/Fibers",
  {
    schema: FiberSnapshot,
    initial: emptyFibers,
    combine: (a, b) =>
      b.fibers.length === 0 && b.dropped === 0
        ? a
        : a.fibers.length === 0 && a.dropped === 0
        ? b
        : { fibers: [...a.fibers, ...b.fibers], dropped: a.dropped + b.dropped }
  }
)
