/**
 * Exports Effect log entries over OTLP/HTTP.
 *
 * The logger turns Effect log entries into OTLP log records and sends them to a
 * logs endpoint, such as an OpenTelemetry Collector or vendor OTLP endpoint. It
 * includes log levels, messages, annotations, causes, fiber ids, optional log
 * spans, and current trace/span ids when they are present.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Arr from "../Array.ts"
import * as Cause from "../Cause.ts"
import { Clock } from "../Clock.ts"
import * as Config from "../Config.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import type * as Headers from "../http/Headers.ts"
import type * as HttpClient from "../http/HttpClient.ts"
import { filterDisablePropagation } from "../internal/effect.ts"
import * as Layer from "../Layer.ts"
import * as Logger from "../Logger.ts"
import type * as LogLevel from "../LogLevel.ts"
import * as Option from "../Option.ts"
import { CurrentLogAnnotations, CurrentLogSpans } from "../References.ts"
import type * as Scope from "../Scope.ts"
import type { Concurrency } from "../Types.ts"
import * as Version from "../Version.ts"
import * as OtlpEnv from "./internal/otlpEnv.ts"
import * as Exporter from "./OtlpExporter.ts"
import type { AnyValue, Fixed64, KeyValue, Resource } from "./OtlpResource.ts"
import * as OtlpResource from "./OtlpResource.ts"
import { OtlpSerialization } from "./OtlpSerialization.ts"

/**
 * Creates an Effect `Logger` that converts each log entry into an
 * {@link ILogRecord} and passes it to `onRecord`.
 *
 * **When to use**
 *
 * Use when you want OTLP log records in memory without the HTTP batch
 * exporter, such as in tests or custom transports.
 *
 * The optional clock controls only the observed timestamp and defaults to
 * the live clock. The log entry supplies the event timestamp.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.2
 */
export const makeLogger = (options: {
  readonly onRecord: (record: ILogRecord) => void
  readonly clock?: Clock | undefined
  readonly excludeLogSpans?: boolean | undefined
}): Logger.Logger<unknown, void> => {
  const opts = {
    excludeLogSpans: options.excludeLogSpans ?? false,
    clock: options.clock ?? Clock.defaultValue()
  }
  return Logger.make((logOptions) => {
    options.onRecord(makeLogRecord(logOptions, opts))
  })
}

/**
 * Creates an Effect `Logger` that exports log records through OTLP.
 *
 * **Details**
 *
 * The logger serializes records with the configured resource, sends them
 * through the OTLP exporter, and requires `Scope` so pending records can be
 * flushed on shutdown.
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const make: (
  options: {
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
    readonly maxBatchSize?: number | undefined
    /** Maximum pending queued log records (does not include in-flight batches). */
    readonly maxQueueSize?: number | undefined
    /** Maximum concurrent export requests, or `"unbounded"`. Defaults to `4`. */
    readonly concurrency?: Concurrency | undefined
    readonly onDrop?: ((count: number) => void) | undefined
    readonly shutdownTimeout?: Duration.Input | undefined
    readonly excludeLogSpans?: boolean | undefined
  }
) => Effect.Effect<
  Logger.Logger<unknown, void>,
  never,
  Exporter.Flusher | OtlpSerialization | HttpClient.HttpClient | Scope.Scope
> = Effect.fnUntraced(function*(options) {
  const serialization = yield* OtlpSerialization
  const otelResource = yield* OtlpResource.fromConfig(options.resource)
  const scope: IInstrumentationScope = {
    name: "effect",
    version: Version.getCurrentVersion()
  }

  const exporter = yield* Exporter.make({
    label: "OtlpLogger",
    url: options.url,
    headers: options.headers,
    compression: options.compression,
    maxBatchSize: options.maxBatchSize ?? 1000,
    maxQueueSize: options.maxQueueSize,
    concurrency: options.concurrency,
    onDrop: options.onDrop,
    exportInterval: options.exportInterval ?? Duration.seconds(1),
    body: (data) => [
      serialization.logs({
        resourceLogs: [{
          resource: otelResource,
          scopeLogs: [{
            scope,
            logRecords: data
          }]
        }]
      }),
      Effect.void
    ],
    shutdownTimeout: options.shutdownTimeout ?? Duration.seconds(3)
  })

  return makeLogger({
    onRecord: (record) => exporter.push(record),
    clock: yield* Clock,
    excludeLogSpans: options.excludeLogSpans
  })
})

/**
 * Layer that installs the OTLP logger created by `make`.
 *
 * **Details**
 *
 * By default the OTLP logger is merged with any existing loggers.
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
  readonly maxBatchSize?: number | undefined
  /** Maximum pending queued log records (does not include in-flight batches). */
  readonly maxQueueSize?: number | undefined
  /** Maximum concurrent export requests, or `"unbounded"`. Defaults to `4`. */
  readonly concurrency?: Concurrency | undefined
  readonly onDrop?: ((count: number) => void) | undefined
  readonly shutdownTimeout?: Duration.Input | undefined
  readonly excludeLogSpans?: boolean | undefined
  readonly mergeWithExisting?: boolean | undefined
}): Layer.Layer<Exporter.Flusher, never, HttpClient.HttpClient | OtlpSerialization> =>
  Logger.layer([make(options)], {
    mergeWithExisting: options.mergeWithExisting ?? true
  }).pipe(Layer.provideMerge(Exporter.layerFlusher))

/**
 * Creates an OTLP logs layer from OpenTelemetry configuration.
 *
 * **Details**
 *
 * Logs are exported only when an endpoint is set, through
 * `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` or `OTEL_EXPORTER_OTLP_ENDPOINT`, and
 * `OTEL_LOGS_EXPORTER` includes `otlp`. Unlike the OpenTelemetry SDK
 * specification, `OTEL_LOGS_EXPORTER` has no default, so leaving it unset
 * disables logs.
 *
 * Compression accepts "gzip" or "none".
 * `OTEL_EXPORTER_OTLP_LOGS_COMPRESSION` takes precedence over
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
  /** Maximum concurrent export requests, or `"unbounded"`. Defaults to `4`. */
  readonly concurrency?: Concurrency | undefined
  readonly onDrop?: ((count: number) => void) | undefined
  readonly excludeLogSpans?: boolean | undefined
  readonly mergeWithExisting?: boolean | undefined
}): Layer.Layer<Exporter.Flusher, never, HttpClient.HttpClient | OtlpSerialization> =>
  Effect.gen(function*() {
    const { disabled, endpoint, exporters } = yield* Config.all({
      disabled: Config.Boolean("OTEL_SDK_DISABLED").pipe(Config.withDefault(false)),
      endpoint: OtlpEnv.endpoint("LOGS"),
      exporters: OtlpEnv.exporters("LOGS")
    })

    if (disabled || !endpoint || !exporters.includes("otlp")) {
      return Exporter.layerFlusher
    }

    const {
      baseCompression,
      compression,
      baseTimeout,
      logsTimeout,
      exportTimeout,
      scheduleDelay,
      maxBatchSize,
      maxQueueSize
    } = yield* Config.all({
      baseCompression: Config.option(Config.Literals(["gzip", "none"], "OTEL_EXPORTER_OTLP_COMPRESSION")),
      compression: Config.option(Config.Literals(["gzip", "none"], "OTEL_EXPORTER_OTLP_LOGS_COMPRESSION")),
      baseTimeout: Config.option(Config.Int("OTEL_EXPORTER_OTLP_TIMEOUT")),
      logsTimeout: Config.option(Config.Int("OTEL_EXPORTER_OTLP_LOGS_TIMEOUT")),
      exportTimeout: Config.option(Config.Int("OTEL_BLRP_EXPORT_TIMEOUT")),
      scheduleDelay: Config.option(Config.Int("OTEL_BLRP_SCHEDULE_DELAY")),
      maxBatchSize: Config.option(Config.Int("OTEL_BLRP_MAX_EXPORT_BATCH_SIZE")),
      maxQueueSize: Config.option(Config.Int("OTEL_BLRP_MAX_QUEUE_SIZE"))
    })

    const shutdownTimeout = Option.firstSomeOf([logsTimeout, baseTimeout, exportTimeout]).pipe(
      Option.map((_) => Duration.millis(_))
    )
    const exportInterval = Option.map(scheduleDelay, (_) => Duration.millis(_))

    return layer({
      url: endpoint.toString(),
      resource: options?.resource,
      headers: options?.headers ?? (yield* OtlpEnv.headers("LOGS")),
      compression: Option.getOrElse(Option.firstSomeOf([compression, baseCompression]), () => "none" as const),
      exportInterval: Option.getOrUndefined(exportInterval),
      maxBatchSize: Option.getOrUndefined(maxBatchSize),
      maxQueueSize: Option.getOrUndefined(maxQueueSize),
      concurrency: options?.concurrency,
      onDrop: options?.onDrop,
      shutdownTimeout: Option.getOrUndefined(shutdownTimeout),
      excludeLogSpans: options?.excludeLogSpans,
      mergeWithExisting: options?.mergeWithExisting
    })
  }).pipe(Effect.orDie, Layer.unwrap)

/**
 * OTLP logs payload serialized by `OtlpLogger`.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface LogsData {
  resourceLogs: ReadonlyArray<IResourceLogs>
}

// internal

const nanosPerMilli = BigInt(1_000_000)

const makeLogRecord = (options: Logger.Options<unknown>, opts: {
  readonly excludeLogSpans: boolean
  readonly clock: Clock
}): ILogRecord => {
  const observedTime = opts.clock.currentTimeNanosUnsafe().toString()
  const eventMillis = options.date.getTime()
  const eventTime = (BigInt(eventMillis) * nanosPerMilli).toString()

  const attributes: Record<string, unknown> = { ...options.fiber.getRef(CurrentLogAnnotations) }
  attributes["effect.fiberId"] = options.fiber.id
  if (!opts.excludeLogSpans) {
    // Outermost spans win duplicate labels.
    for (const [label, startTime] of options.fiber.getRef(CurrentLogSpans)) {
      attributes[`effect.log_span.${label}`] = eventMillis - startTime
    }
  }
  const errors = Cause.prettyErrors(options.cause, { includeCauseInStack: true })
  if (errors.length > 0) {
    attributes["exception.type"] = errors[0].name
    attributes["exception.message"] = errors[0].message
    attributes["exception.stacktrace"] = errors.map((error) => error.stack).join("\n")
  }

  const message = Arr.ensure(options.message)

  const logRecord: ILogRecord = {
    severityNumber: logLevelToSeverityNumber(options.logLevel),
    severityText: options.logLevel,
    timeUnixNano: eventTime,
    observedTimeUnixNano: observedTime,
    attributes: OtlpResource.entriesToAttributes(Object.entries(attributes)),
    body: OtlpResource.unknownToAttributeValue(message.length === 1 ? message[0] : message),
    droppedAttributesCount: 0
  }

  const span = filterDisablePropagation(options.fiber.cache.span)
  if (Option.isSome(span)) {
    logRecord.traceId = span.value.traceId.padStart(32, "0")
    logRecord.spanId = span.value.spanId
  }

  return logRecord
}

/**
 * OTLP instrumentation scope metadata for exported logs.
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
 * Group of OTLP scope logs associated with a single resource.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IResourceLogs {
  /** ResourceLogs resource */
  resource?: Resource
  /** ResourceLogs scopeLogs */
  scopeLogs: Array<IScopeLogs>
  /** ResourceLogs schemaUrl */
  schemaUrl?: string
}

/**
 * Group of OTLP log records emitted by a single instrumentation scope.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface IScopeLogs {
  /** IScopeLogs scope */
  scope?: IInstrumentationScope
  /** IScopeLogs logRecords */
  logRecords?: Array<ILogRecord>
  /** IScopeLogs schemaUrl */
  schemaUrl?: string | null
}

/**
 * Single OTLP log record produced by `OtlpLogger`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface ILogRecord {
  /** LogRecord timeUnixNano */
  timeUnixNano: Fixed64
  /** LogRecord observedTimeUnixNano */
  observedTimeUnixNano: Fixed64
  /** LogRecord severityNumber */
  severityNumber?: ESeverityNumber
  /** LogRecord severityText */
  severityText?: string
  /** LogRecord body */
  body?: AnyValue
  /** LogRecord attributes */
  attributes: Array<KeyValue>
  /** LogRecord droppedAttributesCount */
  droppedAttributesCount: number
  /** LogRecord flags */
  flags?: number
  /** LogRecord traceId */
  traceId?: string | Uint8Array
  /** LogRecord spanId */
  spanId?: string | Uint8Array
}

const logLevelToSeverityNumber = (logLevel: LogLevel.LogLevel): ESeverityNumber => {
  switch (logLevel) {
    case "Trace":
      return ESeverityNumber.SEVERITY_NUMBER_TRACE
    case "Debug":
      return ESeverityNumber.SEVERITY_NUMBER_DEBUG
    case "Info":
      return ESeverityNumber.SEVERITY_NUMBER_INFO
    case "Warn":
      return ESeverityNumber.SEVERITY_NUMBER_WARN
    case "Error":
      return ESeverityNumber.SEVERITY_NUMBER_ERROR
    case "Fatal":
      return ESeverityNumber.SEVERITY_NUMBER_FATAL
    default:
      return ESeverityNumber.SEVERITY_NUMBER_UNSPECIFIED
  }
}

/**
 * Numerical value of the severity, normalized to values described in the OTLP
 * Log Data Model.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export const ESeverityNumber = {
  /** Unspecified. Do NOT use as default */
  SEVERITY_NUMBER_UNSPECIFIED: 0,
  SEVERITY_NUMBER_TRACE: 1,
  SEVERITY_NUMBER_TRACE2: 2,
  SEVERITY_NUMBER_TRACE3: 3,
  SEVERITY_NUMBER_TRACE4: 4,
  SEVERITY_NUMBER_DEBUG: 5,
  SEVERITY_NUMBER_DEBUG2: 6,
  SEVERITY_NUMBER_DEBUG3: 7,
  SEVERITY_NUMBER_DEBUG4: 8,
  SEVERITY_NUMBER_INFO: 9,
  SEVERITY_NUMBER_INFO2: 10,
  SEVERITY_NUMBER_INFO3: 11,
  SEVERITY_NUMBER_INFO4: 12,
  SEVERITY_NUMBER_WARN: 13,
  SEVERITY_NUMBER_WARN2: 14,
  SEVERITY_NUMBER_WARN3: 15,
  SEVERITY_NUMBER_WARN4: 16,
  SEVERITY_NUMBER_ERROR: 17,
  SEVERITY_NUMBER_ERROR2: 18,
  SEVERITY_NUMBER_ERROR3: 19,
  SEVERITY_NUMBER_ERROR4: 20,
  SEVERITY_NUMBER_FATAL: 21,
  SEVERITY_NUMBER_FATAL2: 22,
  SEVERITY_NUMBER_FATAL3: 23,
  SEVERITY_NUMBER_FATAL4: 24
} as const

/**
 * Union of OTLP severity numbers.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export type ESeverityNumber = typeof ESeverityNumber[keyof typeof ESeverityNumber]
