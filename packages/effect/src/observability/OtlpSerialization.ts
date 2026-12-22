/**
 * Serializes OTLP payloads into HTTP request bodies.
 *
 * Signal exporters build trace, metric, and log data structures in memory. This
 * module provides the service that turns those structures into JSON or protobuf
 * HTTP bodies before they are posted to an OTLP collector.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Context from "../Context.ts"
import * as Base64 from "../encoding/Base64.ts"
import * as HttpBody from "../http/HttpBody.ts"
import * as Layer from "../Layer.ts"
import * as otlpProtobuf from "./internal/otlpProtobuf.ts"
import type { LogsData } from "./OtlpLogger.ts"
import type { MetricsData } from "./OtlpMetrics.ts"
import type { TraceData } from "./OtlpTracer.ts"

/**
 * Service for serializing OTLP traces, metrics, and logs into HTTP request
 * bodies.
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export class OtlpSerialization extends Context.Service<OtlpSerialization, {
  readonly traces: (data: TraceData) => HttpBody.HttpBody
  readonly metrics: (data: MetricsData) => HttpBody.HttpBody
  readonly logs: (data: LogsData) => HttpBody.HttpBody
  /**
   * Decodes a collector's response to an export of any signal.
   *
   * **Details**
   *
   * `rejected` is the number of spans, data points, or log records the
   * collector rejected. It is `0` with an empty `message` when the collector
   * accepted everything. Exporters log a warning for any other result, and
   * ignore a body for which this function throws. Without this function,
   * partial successes are not reported.
   */
  readonly partialSuccess?:
    | ((body: Uint8Array) => { readonly rejected: number; readonly message: string })
    | undefined
}>()("effect/observability/OtlpSerialization") {}

// OTLP/JSON writes non-finite numbers as strings and bytes as base64.
// The holder is read because Buffer#toJSON runs before the replacer.
function jsonReplacer(this: Record<string, unknown>, key: string, value: unknown) {
  if (typeof value === "number" && !Number.isFinite(value)) return String(value)
  if (key === "bytesValue" && this[key] instanceof Uint8Array) return Base64.encode(this[key])
  return value
}

const jsonBody = (data: unknown): HttpBody.HttpBody => {
  const json = JSON.stringify(data)
  return HttpBody.text(
    json.includes("null") || json.includes("\"bytesValue\":") ? JSON.stringify(data, jsonReplacer) : json,
    "application/json"
  )
}

/**
 * Provides `OtlpSerialization` using OTLP/HTTP JSON bodies.
 *
 * **Details**
 *
 * `NaN`, `Infinity` and `-Infinity` are written as the strings OTLP/JSON
 * expects, not as `null`. `bytesValue` data is written as a base64 string.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerJson = Layer.succeed(OtlpSerialization, {
  traces: (spans) => jsonBody(spans),
  metrics: (metrics) => jsonBody(metrics),
  logs: (logs) => jsonBody(logs),
  partialSuccess: (body) => {
    const ack = JSON.parse(new TextDecoder().decode(body)).partialSuccess
    // OTLP/JSON writes int64 as a string, but numbers are accepted too.
    const rejected = ack?.rejectedSpans ?? ack?.rejectedDataPoints ?? ack?.rejectedLogRecords
    return {
      rejected: typeof rejected === "string" || typeof rejected === "number" ? Number(rejected) || 0 : 0,
      message: typeof ack?.errorMessage === "string" ? ack.errorMessage : ""
    }
  }
})

/**
 * Provides `OtlpSerialization` using protobuf-encoded OTLP bodies with the
 * `application/x-protobuf` content type.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerProtobuf = Layer.succeed(OtlpSerialization, {
  traces: (spans) =>
    HttpBody.uint8Array(
      otlpProtobuf.encodeTracesData(spans as any),
      "application/x-protobuf"
    ),
  metrics: (metrics) =>
    HttpBody.uint8Array(
      otlpProtobuf.encodeMetricsData(metrics as any),
      "application/x-protobuf"
    ),
  logs: (logs) =>
    HttpBody.uint8Array(
      otlpProtobuf.encodeLogsData(logs as any),
      "application/x-protobuf"
    ),
  partialSuccess: otlpProtobuf.decodePartialSuccess
})
