/**
 * Exports Effect metrics over OTLP/HTTP.
 *
 * This module periodically snapshots metrics from the current Effect context,
 * serializes them as OTLP resource metrics, and posts them to a metrics
 * endpoint such as an OpenTelemetry Collector or vendor intake. It is meant for
 * long-running services that already update `Metric` counters, gauges,
 * histograms, frequencies, or summaries. The exporter supports cumulative
 * reporting from a fixed start time and delta reporting from the previous
 * export.
 *
 * @stability unstable
 * @since 4.0.0
 */
import { Clock } from "../Clock.ts"
import * as Config from "../Config.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import type * as Headers from "../http/Headers.ts"
import type { HttpBody } from "../http/HttpBody.ts"
import type * as HttpClient from "../http/HttpClient.ts"
import * as Layer from "../Layer.ts"
import * as Metric from "../Metric.ts"
import * as Option from "../Option.ts"
import type * as Scope from "../Scope.ts"
import * as OtlpEnv from "./internal/otlpEnv.ts"
import * as Exporter from "./OtlpExporter.ts"
import type { Fixed64, KeyValue } from "./OtlpResource.ts"
import * as OtlpResource from "./OtlpResource.ts"
import { OtlpSerialization } from "./OtlpSerialization.ts"

/**
 * Determines how metric values relate to the time interval over which they are aggregated.
 *
 * **Details**
 *
 * `"cumulative"` reports total since a fixed start time. Each data point depends on all previous measurements. This is the default behavior.
 *
 * `"delta"` reports changes since the last export. Each interval is independent with no dependency on previous measurements.
 *
 * Summaries are always cumulative, regardless of this setting.
 *
 * **Example** (Configuring aggregation temporality)
 *
 * ```ts import.meta.vitest
 * import { Layer } from "effect"
 * import { OtlpMetrics } from "effect/observability"
 *
 * // Use delta temporality for backends that prefer it (e.g., Datadog, Dynatrace)
 * const metricsLayer = OtlpMetrics.layer({
 *   url: "http://localhost:4318/v1/metrics",
 *   temporality: "delta"
 * })
 *
 * // Use cumulative temporality for backends like Prometheus
 * const cumulativeLayer = OtlpMetrics.layer({
 *   url: "http://localhost:4318/v1/metrics",
 *   temporality: "cumulative" // This is the default
 * })
 *
 * const result = [Layer.isLayer(metricsLayer), Layer.isLayer(cumulativeLayer)] // => [true, true]
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type AggregationTemporality = "cumulative" | "delta"

/**
 * Converts a metric snapshot into OTLP `IMetric` records using cumulative
 * aggregation temporality.
 *
 * **When to use**
 *
 * Use when capturing or inspecting metrics in memory without starting the
 * periodic HTTP exporter in {@link make}.
 *
 * @stability unstable
 * @category conversions
 * @since 4.2.2
 */
export const fromSnapshot = (
  snapshot: ReadonlyArray<Metric.Metric.Snapshot>,
  options: {
    readonly startTimeUnixNano: bigint | string
    readonly timeUnixNano: bigint | string
  }
): Array<IMetric> => {
  return convertSnapshot(snapshot, String(options.startTimeUnixNano), String(options.timeUnixNano))
}

const makeDeltaState = (time: string) => ({
  time,
  counters: new Map<string, number | bigint>(),
  histograms: new Map<string, PreviousHistogramState>(),
  frequencies: new Map<string, Map<string, number>>()
})

type DeltaState = ReturnType<typeof makeDeltaState>

const convertSnapshot = (
  snapshot: ReadonlyArray<Metric.Metric.Snapshot>,
  startTime: string,
  nowTime: string,
  delta?: { readonly previous: DeltaState; readonly next: DeltaState }
): Array<IMetric> => {
  const metricData: Array<IMetric> = []
  const metricDataByName = new Map<string, IMetric>()
  const addMetricData = (data: IMetric) => {
    metricData.push(data)
    metricDataByName.set(data.name, data)
  }

  const isDelta = delta !== undefined
  const aggregationTemporalityEnum = isDelta
    ? EAggregationTemporality.AGGREGATION_TEMPORALITY_DELTA
    : EAggregationTemporality.AGGREGATION_TEMPORALITY_CUMULATIVE
  const intervalStartTime = isDelta
    ? delta.previous.time
    : startTime

  for (let i = 0, len = snapshot.length; i < len; i++) {
    const state = snapshot[i]
    const unit = toUcumUnit(state.attributes?.unit ?? state.attributes?.time_unit)
    const attributes = state.attributes ? OtlpResource.entriesToAttributes(Object.entries(state.attributes)) : []
    const description = state.description === undefined ? undefined : { description: state.description }
    const metricKey = isDelta ? makeMetricKey(state.id, state.attributes) : ""

    switch (state.type) {
      case "Counter": {
        const currentCount = state.state.count
        let reportValue: number | bigint = currentCount

        if (isDelta) {
          const previousCount = delta.previous.counters.get(metricKey)
          if (previousCount !== undefined) {
            if (typeof currentCount === "bigint" && typeof previousCount === "bigint") {
              reportValue = currentCount - previousCount
              // Handle reset: if current < previous, report current value
              if (state.state.incremental && reportValue < BigInt(0)) {
                reportValue = currentCount
              }
            } else {
              const curr = Number(currentCount)
              const prev = Number(previousCount)
              reportValue = curr - prev
              // Handle reset
              if (state.state.incremental && reportValue < 0) {
                reportValue = curr
              }
            }
          }
          delta.next.counters.set(metricKey, currentCount)
        }

        const dataPoint: INumberDataPoint = {
          attributes,
          startTimeUnixNano: intervalStartTime,
          timeUnixNano: nowTime
        }
        if (typeof reportValue === "bigint") {
          dataPoint.asInt = bigintToInt64(reportValue)
        } else {
          dataPoint.asDouble = reportValue
        }
        if (metricDataByName.has(state.id)) {
          metricDataByName.get(state.id)!.sum!.dataPoints.push(dataPoint)
        } else {
          addMetricData({
            name: state.id,
            ...description,
            unit,
            sum: {
              aggregationTemporality: aggregationTemporalityEnum,
              isMonotonic: state.state.incremental,
              dataPoints: [dataPoint]
            }
          })
        }
        break
      }
      case "Gauge": {
        // Gauges don't have temporality - they always report current value
        const dataPoint: INumberDataPoint = {
          attributes,
          startTimeUnixNano: startTime,
          timeUnixNano: nowTime
        }
        if (typeof state.state.value === "bigint") {
          dataPoint.asInt = bigintToInt64(state.state.value)
        } else {
          dataPoint.asDouble = state.state.value
        }
        if (metricDataByName.has(state.id)) {
          metricDataByName.get(state.id)!.gauge!.dataPoints.push(dataPoint)
        } else {
          addMetricData({
            name: state.id,
            ...description,
            unit,
            gauge: {
              dataPoints: [dataPoint]
            }
          })
        }
        break
      }
      case "Histogram": {
        const currentBuckets = {
          boundaries: [] as Array<number>,
          counts: [] as Array<number>
        }
        let prev = 0
        for (const [boundary, value] of state.state.buckets) {
          if (boundary === Number.POSITIVE_INFINITY) break
          currentBuckets.boundaries.push(boundary)
          currentBuckets.counts.push(value - prev)
          prev = value
        }
        // Derive overflow from the total count, whether or not boundaries include Infinity.
        currentBuckets.counts.push(state.state.count - prev)

        let reportCount = state.state.count
        let reportSum = state.state.sum
        let reportBucketCounts = currentBuckets.counts
        let reportExtrema = true

        if (isDelta) {
          const previousState = delta.previous.histograms.get(metricKey)
          if (previousState !== undefined) {
            reportCount = state.state.count - previousState.count
            reportSum = state.state.sum - previousState.sum
            reportBucketCounts = currentBuckets.counts.map((c, i) =>
              Math.max(0, c - (previousState.bucketCounts[i] ?? 0))
            )
            // Cumulative extrema cannot describe a later delta interval.
            reportExtrema = false
          }
          delta.next.histograms.set(metricKey, {
            count: state.state.count,
            sum: state.state.sum,
            bucketCounts: currentBuckets.counts.slice()
          })
        }

        const dataPoint: IHistogramDataPoint = {
          attributes,
          startTimeUnixNano: intervalStartTime,
          timeUnixNano: nowTime,
          count: reportCount,
          ...(reportExtrema ? { min: state.state.min, max: state.state.max } : undefined),
          sum: reportSum,
          bucketCounts: reportBucketCounts,
          explicitBounds: currentBuckets.boundaries
        }

        if (metricDataByName.has(state.id)) {
          metricDataByName.get(state.id)!.histogram!.dataPoints.push(dataPoint)
        } else {
          addMetricData({
            name: state.id,
            ...description,
            unit,
            histogram: {
              aggregationTemporality: aggregationTemporalityEnum,
              dataPoints: [dataPoint]
            }
          })
        }
        break
      }
      case "Frequency": {
        const dataPoints: Array<INumberDataPoint> = []
        const currentOccurrences = isDelta ? new Map<string, number>() : undefined

        for (const [freqKey, value] of state.state.occurrences) {
          currentOccurrences?.set(freqKey, value)
          let reportValue = value

          if (isDelta) {
            const previousOccurrences = delta.previous.frequencies.get(metricKey)
            if (previousOccurrences !== undefined) {
              const previousValue = previousOccurrences.get(freqKey) ?? 0
              reportValue = Math.max(0, value - previousValue)
            }
          }

          dataPoints.push({
            attributes: [...attributes, { key: "key", value: { stringValue: freqKey } }],
            startTimeUnixNano: intervalStartTime,
            timeUnixNano: nowTime,
            asInt: reportValue
          })
        }

        if (delta && currentOccurrences) {
          delta.next.frequencies.set(metricKey, currentOccurrences)
        }

        if (metricDataByName.has(state.id)) {
          metricDataByName.get(state.id)!.sum!.dataPoints.push(...dataPoints)
        } else {
          addMetricData({
            name: state.id,
            ...description,
            unit,
            sum: {
              aggregationTemporality: aggregationTemporalityEnum,
              isMonotonic: true,
              dataPoints
            }
          })
        }
        break
      }
      case "Summary": {
        // Count and sum are lifetime totals, so summaries are always cumulative
        const dataPoint: ISummaryDataPoint = {
          attributes,
          startTimeUnixNano: startTime,
          timeUnixNano: nowTime,
          count: state.state.count,
          sum: state.state.sum,
          quantileValues: state.state.quantiles.flatMap(([quantile, value]) =>
            value === undefined ? [] : [{ quantile, value }]
          )
        }
        if (metricDataByName.has(state.id)) {
          metricDataByName.get(state.id)!.summary!.dataPoints.push(dataPoint)
        } else {
          addMetricData({
            name: state.id,
            ...description,
            unit,
            summary: { dataPoints: [dataPoint] }
          })
        }
        break
      }
    }
  }

  return metricData
}

/**
 * Starts a scoped OTLP metrics exporter.
 *
 * **Details**
 *
 * The exporter snapshots registered Effect metrics on the configured interval, serializes them with the selected aggregation temporality, and flushes during scope finalization up to `shutdownTimeout`.
 * Manual flushing also triggers a snapshot. With delta temporality, each
 * successful export advances the previous-export state, so frequent successful
 * flushes narrow the delta aggregation windows.
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const make: (options: {
  readonly url: string
  readonly resource?: {
    readonly serviceName?: string | undefined
    readonly serviceVersion?: string | undefined
    readonly attributes?: Record<string, unknown>
  } | undefined
  readonly headers?: Headers.Input | undefined
  /**
   * Request compression. Defaults to "none". Gzip uses
   * HttpClientRequest's default minimum body size of 1KB.
   */
  readonly compression?: "gzip" | "none" | undefined
  readonly exportInterval?: Duration.Input | undefined
  readonly shutdownTimeout?: Duration.Input | undefined
  readonly temporality?: AggregationTemporality | undefined
}) => Effect.Effect<
  void,
  never,
  Exporter.Flusher | HttpClient.HttpClient | OtlpSerialization | Scope.Scope
> = Effect.fnUntraced(function*(options) {
  const clock = yield* Clock
  const serialization = yield* OtlpSerialization
  const startTimeNanos = yield* clock.currentTimeNanos
  const startTime = String(startTimeNanos)
  const temporality = options.temporality ?? "cumulative"

  const resource = yield* OtlpResource.fromConfig(options.resource)
  const metricsScope: IInstrumentationScope = {
    name: OtlpResource.serviceNameUnsafe(resource)
  }

  const services = yield* Effect.context<never>()

  // State for delta temporality tracking
  let previous = temporality === "delta" ? makeDeltaState(startTime) : undefined
  let snapshotSequence = 0
  let committedSnapshotSequence = -1

  const snapshot = (): readonly [body: HttpBody, onSuccess: Effect.Effect<void>] => {
    const snapshot = Metric.snapshotUnsafe(services)
    const currentSnapshotSequence = snapshotSequence++
    const nowTime = String(clock.currentTimeNanosUnsafe())
    // Carry only the series present in this snapshot into the next interval.
    const delta = previous ? { previous, next: makeDeltaState(nowTime) } : undefined
    const metricData = convertSnapshot(snapshot, startTime, nowTime, delta)
    const body = serialization.metrics({
      resourceMetrics: [{
        resource,
        scopeMetrics: [{
          scope: metricsScope,
          metrics: metricData
        }]
      }]
    })
    const onSuccess = delta
      ? Effect.sync(() => {
        if (currentSnapshotSequence < committedSnapshotSequence) return
        previous = delta.next
        committedSnapshotSequence = currentSnapshotSequence
      })
      : Effect.void
    return [body, onSuccess]
  }

  yield* Exporter.make({
    label: "OtlpMetrics",
    url: options.url,
    headers: options.headers,
    compression: options.compression,
    maxBatchSize: "disabled",
    // Each snapshot builds on the last one committed, so they go out one at a time.
    concurrency: 1,
    exportEmpty: true,
    exportInterval: options.exportInterval ?? Duration.seconds(10),
    body: snapshot,
    shutdownTimeout: options.shutdownTimeout ?? Duration.seconds(3)
  })
})

/**
 * Layer that starts the OTLP metrics exporter created by `make`.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layer = (options: {
  readonly url: string
  readonly resource?: {
    readonly serviceName?: string | undefined
    readonly serviceVersion?: string | undefined
    readonly attributes?: Record<string, unknown>
  } | undefined
  readonly headers?: Headers.Input | undefined
  /**
   * Request compression. Defaults to "none". Gzip uses
   * HttpClientRequest's default minimum body size of 1KB.
   */
  readonly compression?: "gzip" | "none" | undefined
  readonly exportInterval?: Duration.Input | undefined
  readonly shutdownTimeout?: Duration.Input | undefined
  readonly temporality?: AggregationTemporality | undefined
}): Layer.Layer<Exporter.Flusher, never, HttpClient.HttpClient | OtlpSerialization> =>
  Layer.effectDiscard(make(options)).pipe(Layer.provideMerge(Exporter.layerFlusher))

/**
 * Creates an OTLP metrics layer from OpenTelemetry configuration.
 *
 * **Details**
 *
 * Metrics are exported only when an endpoint is set, through
 * `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` or `OTEL_EXPORTER_OTLP_ENDPOINT`, and
 * `OTEL_METRICS_EXPORTER` includes `otlp`. Unlike the OpenTelemetry SDK
 * specification, `OTEL_METRICS_EXPORTER` has no default, so leaving it unset
 * disables metrics.
 *
 * Compression accepts "gzip" or "none".
 * `OTEL_EXPORTER_OTLP_METRICS_COMPRESSION` takes precedence over
 * `OTEL_EXPORTER_OTLP_COMPRESSION`, defaulting to "none". Gzip uses
 * HttpClientRequest's default minimum body size of 1KB.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerFromConfig = (options?: {
  readonly resource?: {
    readonly serviceName?: string | undefined
    readonly serviceVersion?: string | undefined
    readonly attributes?: Record<string, unknown>
  } | undefined
  readonly headers?: Headers.Input | undefined
}): Layer.Layer<Exporter.Flusher, never, HttpClient.HttpClient | OtlpSerialization> =>
  Effect.gen(function*() {
    const { disabled, endpoint, exporters } = yield* Config.all({
      disabled: Config.Boolean("OTEL_SDK_DISABLED").pipe(Config.withDefault(false)),
      endpoint: OtlpEnv.endpoint("METRICS"),
      exporters: OtlpEnv.exporters("METRICS")
    })
    if (disabled || !endpoint || !exporters.includes("otlp")) {
      return Exporter.layerFlusher
    }

    const {
      baseCompression,
      compression,
      baseTimeout,
      metricsTimeout,
      exportTimeout,
      exportInterval,
      temporalityPreference
    } = yield* Config.all({
      baseCompression: Config.option(Config.Literals(["gzip", "none"], "OTEL_EXPORTER_OTLP_COMPRESSION")),
      compression: Config.option(Config.Literals(["gzip", "none"], "OTEL_EXPORTER_OTLP_METRICS_COMPRESSION")),
      baseTimeout: Config.option(Config.Int("OTEL_EXPORTER_OTLP_TIMEOUT")),
      metricsTimeout: Config.option(Config.Int("OTEL_EXPORTER_OTLP_METRICS_TIMEOUT")),
      exportTimeout: Config.option(Config.Int("OTEL_METRIC_EXPORT_TIMEOUT")),
      exportInterval: Config.option(
        Config.Int("OTEL_METRIC_EXPORT_INTERVAL").pipe(
          Config.map(Duration.millis)
        )
      ),
      temporalityPreference: Config.option(
        Config.Literals(["delta", "cumulative"], "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE")
      )
    })

    const shutdownTimeout = Option.firstSomeOf([metricsTimeout, baseTimeout, exportTimeout]).pipe(
      Option.map((_) => Duration.millis(_))
    )

    return layer({
      url: endpoint.toString(),
      resource: options?.resource,
      headers: options?.headers ?? (yield* OtlpEnv.headers("METRICS")),
      compression: Option.getOrElse(Option.firstSomeOf([compression, baseCompression]), () => "none" as const),
      exportInterval: Option.getOrUndefined(exportInterval),
      shutdownTimeout: Option.getOrUndefined(shutdownTimeout),
      temporality: Option.getOrUndefined(temporalityPreference)
    })
  }).pipe(Effect.orDie, Layer.unwrap)

/**
 * OTLP metrics payload serialized by `OtlpMetrics`.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface MetricsData {
  readonly resourceMetrics: ReadonlyArray<IResourceMetrics>
}

// internal

/** Creates a unique key for a metric including its attributes */
const makeMetricKey = (id: string, attributes: Metric.Metric.AttributeSet | undefined): string => {
  if (attributes === undefined || Object.keys(attributes).length === 0) {
    return id
  }
  const sortedEntries = Object.entries(attributes).sort((a, b) => a[0].localeCompare(b[0]))
  return `${id}:${JSON.stringify(sortedEntries)}`
}

const ucumUnits = new Map([
  ["nanoseconds", "ns"],
  ["microseconds", "us"],
  ["milliseconds", "ms"],
  ["seconds", "s"],
  ["bytes", "By"]
])

const toUcumUnit = (unit = ""): string => ucumUnits.get(unit) ?? unit

/** OTLP/JSON accepts int64 as a decimal string, which keeps values beyond 2^53 exact */
const bigintToInt64 = (value: bigint): number | string =>
  Number.isSafeInteger(Number(value)) ? Number(value) : value.toString()

/** Previous state for histogram delta computation */
interface PreviousHistogramState {
  readonly count: number
  readonly sum: number
  readonly bucketCounts: Array<number>
}

/**
 * OTLP instrumentation scope metadata for exported metrics.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IInstrumentationScope {
  /** InstrumentationScope name */
  name: string
  /** InstrumentationScope version */
  version?: string
  /** InstrumentationScope attributes */
  attributes?: Array<KeyValue>
  /** InstrumentationScope droppedAttributesCount */
  droppedAttributesCount?: number
}

/**
 * Group of OTLP scope metrics associated with a single resource.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IResourceMetrics {
  /** ResourceMetrics resource */
  resource: OtlpResource.Resource
  /** ResourceMetrics scopeMetrics */
  scopeMetrics: Array<IScopeMetrics>
  /** ResourceMetrics schemaUrl */
  schemaUrl?: string | undefined
}

/**
 * Group of OTLP metrics emitted by a single instrumentation scope.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IScopeMetrics {
  /** ScopeMetrics scope */
  scope: IInstrumentationScope
  /** ScopeMetrics metrics */
  metrics: Array<IMetric>
  /** ScopeMetrics schemaUrl */
  schemaUrl?: string | undefined
}

/**
 * Single OTLP metric record produced by `OtlpMetrics`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IMetric {
  /** Metric name */
  name: string
  /** Metric description */
  description?: string
  /** Metric unit */
  unit?: string
  /** Metric gauge */
  gauge?: IGauge
  /** Metric sum */
  sum?: ISum
  /** Metric histogram */
  histogram?: IHistogram
  /** Metric exponentialHistogram */
  exponentialHistogram?: IExponentialHistogram
  /** Metric summary */
  summary?: ISummary
}

/**
 * OTLP gauge metric data.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IGauge {
  /** Gauge dataPoints */
  dataPoints: Array<INumberDataPoint>
}

/**
 * OTLP sum metric data.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface ISum {
  /** Sum dataPoints */
  dataPoints: Array<INumberDataPoint>
  /** Sum aggregationTemporality */
  aggregationTemporality: EAggregationTemporality
  /** Sum isMonotonic */
  isMonotonic: boolean
}

/**
 * OTLP histogram metric data.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IHistogram {
  /** Histogram dataPoints */
  dataPoints: Array<IHistogramDataPoint>
  /** Histogram aggregationTemporality */
  aggregationTemporality?: EAggregationTemporality
}

/**
 * OTLP exponential histogram metric data.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IExponentialHistogram {
  /** ExponentialHistogram dataPoints */
  dataPoints: Array<IExponentialHistogramDataPoint>
  /** ExponentialHistogram aggregationTemporality */
  aggregationTemporality?: EAggregationTemporality
}

/**
 * OTLP summary metric data.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface ISummary {
  /** Summary dataPoints */
  dataPoints: Array<ISummaryDataPoint>
}

/**
 * OTLP numeric data point for sums and gauges.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface INumberDataPoint {
  /** NumberDataPoint attributes */
  attributes: Array<KeyValue>
  /** NumberDataPoint startTimeUnixNano */
  startTimeUnixNano?: Fixed64
  /** NumberDataPoint timeUnixNano */
  timeUnixNano?: Fixed64
  /** NumberDataPoint asDouble */
  asDouble?: number | null
  /** NumberDataPoint asInt */
  asInt?: number | string
  /** NumberDataPoint exemplars */
  exemplars?: Array<IExemplar>
  /** NumberDataPoint flags */
  flags?: number
}

/**
 * OTLP histogram data point.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IHistogramDataPoint {
  /** HistogramDataPoint attributes */
  attributes?: Array<KeyValue>
  /** HistogramDataPoint startTimeUnixNano */
  startTimeUnixNano?: Fixed64
  /** HistogramDataPoint timeUnixNano */
  timeUnixNano?: Fixed64
  /** HistogramDataPoint count */
  count?: number
  /** HistogramDataPoint sum */
  sum?: number
  /** HistogramDataPoint bucketCounts */
  bucketCounts?: Array<number>
  /** HistogramDataPoint explicitBounds */
  explicitBounds?: Array<number>
  /** HistogramDataPoint exemplars */
  exemplars?: Array<IExemplar>
  /** HistogramDataPoint flags */
  flags?: number
  /** HistogramDataPoint min */
  min?: number
  /** HistogramDataPoint max */
  max?: number
}

/**
 * OTLP exponential histogram data point.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IExponentialHistogramDataPoint {
  /** ExponentialHistogramDataPoint attributes */
  attributes?: Array<KeyValue>
  /** ExponentialHistogramDataPoint startTimeUnixNano */
  startTimeUnixNano?: Fixed64
  /** ExponentialHistogramDataPoint timeUnixNano */
  timeUnixNano?: Fixed64
  /** ExponentialHistogramDataPoint count */
  count?: number
  /** ExponentialHistogramDataPoint sum */
  sum?: number
  /** ExponentialHistogramDataPoint scale */
  scale?: number
  /** ExponentialHistogramDataPoint zeroCount */
  zeroCount?: number
  /** ExponentialHistogramDataPoint positive */
  positive?: IBuckets
  /** ExponentialHistogramDataPoint negative */
  negative?: IBuckets
  /** ExponentialHistogramDataPoint flags */
  flags?: number
  /** ExponentialHistogramDataPoint exemplars */
  exemplars?: Array<IExemplar>
  /** ExponentialHistogramDataPoint min */
  min?: number
  /** ExponentialHistogramDataPoint max */
  max?: number
}

/**
 * OTLP summary data point.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface ISummaryDataPoint {
  /** SummaryDataPoint attributes */
  attributes?: Array<KeyValue>
  /** SummaryDataPoint startTimeUnixNano */
  startTimeUnixNano?: Fixed64
  /** SummaryDataPoint timeUnixNano */
  timeUnixNano?: Fixed64
  /** SummaryDataPoint count */
  count?: number
  /** SummaryDataPoint sum */
  sum?: number
  /** SummaryDataPoint quantileValues */
  quantileValues?: Array<IValueAtQuantile>
  /** SummaryDataPoint flags */
  flags?: number
}

/**
 * Quantile value pair inside an {@link ISummaryDataPoint}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IValueAtQuantile {
  /** ValueAtQuantile quantile */
  quantile?: number
  /** ValueAtQuantile value */
  value?: number
}

/**
 * Bucket counts inside an {@link IExponentialHistogramDataPoint}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IBuckets {
  /** Buckets offset */
  offset?: number
  /** Buckets bucketCounts */
  bucketCounts?: Array<number>
}

/**
 * Exemplar attached to a metric data point.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IExemplar {
  /** Exemplar filteredAttributes */
  filteredAttributes?: Array<KeyValue>
  /** Exemplar timeUnixNano */
  timeUnixNano?: string
  /** Exemplar asDouble */
  asDouble?: number
  /** Exemplar asInt */
  asInt?: number
  /** Exemplar spanId */
  spanId?: string | Uint8Array
  /** Exemplar traceId */
  traceId?: string | Uint8Array
}

/**
 * OTLP aggregation temporality enum values.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export const EAggregationTemporality = {
  AGGREGATION_TEMPORALITY_UNSPECIFIED: 0,
  AGGREGATION_TEMPORALITY_DELTA: 1,
  AGGREGATION_TEMPORALITY_CUMULATIVE: 2
} as const

/**
 * Union of OTLP aggregation temporality enum values.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export type EAggregationTemporality = typeof EAggregationTemporality[keyof typeof EAggregationTemporality]
