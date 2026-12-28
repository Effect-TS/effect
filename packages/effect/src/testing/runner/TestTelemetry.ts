/**
 * Telemetry annotations and bounded queries over OTLP trace, log, and metric
 * payloads captured by the test runner.
 *
 * Each attempt and each suite records its telemetry as core OTLP payloads
 * ({@link traces}, {@link logs}, {@link metrics}) under `Schema.Json`, and on
 * a timeout the fibers that were alive ({@link fibers}). The query functions
 * ({@link summary}, {@link topology}, {@link path}, {@link slowest},
 * {@link span}, {@link queryLogs}, {@link queryFibers}, {@link byName},
 * {@link byPath}) operate on plain data with no test-specific types in their
 * signatures and return small, bounded rows with Schemas of their own.
 *
 * Every run also keeps a trace of the runner's own work ({@link runTrace}):
 * {@link timeline}, {@link runFiles} and {@link runWorkers} read it.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import type * as OtlpLogger from "../../observability/OtlpLogger.ts"
import type * as OtlpMetrics from "../../observability/OtlpMetrics.ts"
import * as OtlpResource from "../../observability/OtlpResource.ts"
import type * as OtlpTracer from "../../observability/OtlpTracer.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import * as Internal from "../internal/telemetry.ts"
import * as Annotations from "../internal/telemetryAnnotations.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import type * as TestReport from "./TestReport.ts"

// -----------------------------------------------------------------------------
// Annotations
// -----------------------------------------------------------------------------

/**
 * The OTLP trace payload captured for an attempt or a suite.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const traces = Annotations.traces

/**
 * The OTLP logs payload captured for an attempt or a suite.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const logs = Annotations.logs

/**
 * The OTLP metrics payload captured for an attempt or a suite.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const metrics = Annotations.metrics

/**
 * One live fiber in a {@link FiberSnapshot}: a fiber as
 * `TestAnnotation.LeakedFiber` describes it, with what only a snapshot taken
 * on a timeout knows.
 *
 * **Details**
 *
 * - `id`, `state`, `name` and `blockedOn`: as `TestAnnotation.LeakedFiber`
 *   has them. `state` is `Running`, `Blocked` on something the program
 *   completes, or `Pending` on something outside it (I/O, a live timer, a
 *   promise); `name` is its innermost `Effect.fn` frame; `blockedOn` is what
 *   a `Blocked` fiber waits on, as text such as `fiber #12`,
 *   `fibers #12, #13`, `a Deferred` or `Effect.never`, when it is one of the
 *   waits the `Supervisor` module lists.
 * - `parent`: the id of the fiber that forked it, when that fiber was
 *   tracked too.
 * - `span`: the OTLP span id of the span the fiber is in, when that span is
 *   in the {@link traces} recorded beside it.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const FiberEntry = Annotations.FiberEntry

/**
 * One live fiber in a {@link FiberSnapshot}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface FiberEntry extends Annotations.FiberEntry {}

/**
 * The fibers of an attempt or a suite that were alive when a timeout fired,
 * recorded as {@link fibers}.
 *
 * **Details**
 *
 * At most 2,000 fibers are kept, the first ones in start order; `dropped`
 * counts the others.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const FiberSnapshot = Annotations.FiberSnapshot

/**
 * The fibers of an attempt or a suite that were alive when a timeout fired.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface FiberSnapshot extends Annotations.FiberSnapshot {}

/**
 * The fibers that were alive when an attempt or a suite timed out, and what
 * each waited on.
 *
 * **Details**
 *
 * Recorded when the timeout fires, before the runner interrupts anything, by
 * a fiber tracker (`FiberDiagnostics`) that sees what the attempt runs (its
 * hooks, layers and body, and what they fork) or what the suite runs itself
 * (its setup, cleanup and dynamic makers), hooks with a timeout of their own
 * included. Nothing is recorded without a timeout, nor under the `telemetry`
 * setting `"off"`, nor when the run opts out of tracking fibers
 * (`TestExecutor.RunOptions`, `trackFibers: false`): no tracker is made then. It is the one telemetry
 * record with no OTLP form, so {@link collect} leaves it out. Read it with
 * {@link queryFibers}.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const fibers = Annotations.fibers

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * Plain telemetry payloads read by the query functions: OTLP traces, logs
 * and metrics, and the fibers recorded on a timeout.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Telemetry {
  readonly traces?: OtlpTracer.TraceData | undefined
  readonly logs?: OtlpLogger.LogsData | undefined
  readonly metrics?: OtlpMetrics.MetricsData | undefined
  readonly fibers?: FiberSnapshot | undefined
}

/**
 * Outcome status of an indexed span.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const SpanStatus = Schema.Literals(["ok", "failed", "timedOut", "interrupted"])

/**
 * Outcome status of an indexed span.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type SpanStatus = typeof SpanStatus.Type

/**
 * One row of a span tree returned by {@link topology} or {@link path}.
 *
 * **Details**
 *
 * When consecutive siblings with the same `name` and `status` are collapsed,
 * `count` is greater than `1`, `duration` is their combined duration, and
 * `minDuration` and `maxDuration` hold the shortest and longest individual
 * durations.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const TopologyRow = Schema.Struct({
  position: Schema.Number,
  depth: Schema.Number,
  name: Schema.String,
  duration: Schema.Duration,
  status: SpanStatus,
  count: Schema.Number,
  minDuration: Schema.optional(Schema.Duration),
  maxDuration: Schema.optional(Schema.Duration)
})

/**
 * One row of a span tree returned by {@link topology} or {@link path}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface TopologyRow extends Schema.Schema.Type<typeof TopologyRow> {}

/**
 * Bounded span tree returned by {@link topology}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const TopologyResult = Schema.Struct({
  rows: Schema.Array(TopologyRow),
  total: Schema.Number,
  omitted: Schema.Number
})

/**
 * Bounded span tree returned by {@link topology}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface TopologyResult extends Schema.Schema.Type<typeof TopologyResult> {}

/**
 * One span ranked by self time, returned by {@link slowest}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const SlowestRow = Schema.Struct({
  position: Schema.Number,
  name: Schema.String,
  selfDuration: Schema.Duration,
  duration: Schema.Duration,
  status: SpanStatus,
  owner: Schema.optionalKey(Schema.String)
})

/**
 * One span ranked by self time, returned by {@link slowest}.
 *
 * **Details**
 *
 * `owner` says what recorded the span, from the resource of its payload: the
 * file (when {@link collect} or the runner put it there) and the test or the
 * suite, joined by `›`. It is there when the payload says, which matters when
 * the payloads of many tests are read together.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SlowestRow extends Schema.Schema.Type<typeof SlowestRow> {}

/**
 * Bounded list of spans ranked by self time, returned by {@link slowest}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const SlowestResult = Schema.Struct({
  rows: Schema.Array(SlowestRow),
  total: Schema.Number,
  omitted: Schema.Number
})

/**
 * Bounded list of spans ranked by self time, returned by {@link slowest}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SlowestResult extends Schema.Schema.Type<typeof SlowestResult> {}

/**
 * One log row returned by {@link queryLogs} or included in {@link SpanDetail}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const LogRow = Schema.Struct({
  time: Schema.Number,
  severity: Schema.String,
  text: Schema.String,
  span: Schema.optional(Schema.Number)
})

/**
 * One log row returned by {@link queryLogs} or included in {@link SpanDetail}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface LogRow extends Schema.Schema.Type<typeof LogRow> {}

/**
 * Bounded list of log rows returned by {@link queryLogs}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const LogsResult = Schema.Struct({
  rows: Schema.Array(LogRow),
  total: Schema.Number,
  omitted: Schema.Number
})

/**
 * Bounded list of log rows returned by {@link queryLogs}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface LogsResult extends Schema.Schema.Type<typeof LogsResult> {}

/**
 * One fiber returned by {@link queryFibers}: a {@link FiberEntry} joined with
 * the spans, so `span` is the position of the span it was in (as
 * {@link LogRow} has it) and `spanName` that span's name.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const FiberRow = Schema.Struct({
  ...TestAnnotation.LeakedFiber.fields,
  parent: Schema.optionalKey(Schema.Number),
  span: Schema.optionalKey(Schema.Number),
  spanName: Schema.optionalKey(Schema.String)
})

/**
 * One fiber returned by {@link queryFibers}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface FiberRow extends Schema.Schema.Type<typeof FiberRow> {}

/**
 * Bounded list of fiber rows returned by {@link queryFibers}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const FibersResult = Schema.Struct({
  rows: Schema.Array(FiberRow),
  total: Schema.Number,
  omitted: Schema.Number
})

/**
 * Bounded list of fiber rows returned by {@link queryFibers}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface FibersResult extends Schema.Schema.Type<typeof FibersResult> {}

/**
 * One span event decoded into plain values, included in {@link SpanDetail}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const SpanEventRow = Schema.Struct({
  name: Schema.String,
  time: Schema.Number,
  attributes: Schema.Record(Schema.String, Schema.Json)
})

/**
 * One span event decoded into plain values.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SpanEventRow extends Schema.Schema.Type<typeof SpanEventRow> {}

/**
 * One span link decoded into plain values, included in {@link SpanDetail}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const SpanLinkRow = Schema.Struct({
  traceId: Schema.String,
  spanId: Schema.String,
  attributes: Schema.Record(Schema.String, Schema.Json)
})

/**
 * One span link decoded into plain values.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SpanLinkRow extends Schema.Schema.Type<typeof SpanLinkRow> {}

/**
 * Full details of one span, with decoded attributes, events, links, and the
 * logs emitted while it was active, returned by {@link span}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const SpanDetail = Schema.Struct({
  position: Schema.Number,
  parent: Schema.optional(Schema.Number),
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.optional(Schema.String),
  name: Schema.String,
  kind: Schema.Number,
  startTime: Schema.Number,
  endTime: Schema.Number,
  duration: Schema.Duration,
  status: SpanStatus,
  statusMessage: Schema.optional(Schema.String),
  attributes: Schema.Record(Schema.String, Schema.Json),
  events: Schema.Array(SpanEventRow),
  links: Schema.Array(SpanLinkRow),
  logs: Schema.Array(LogRow)
})

/**
 * Full details of one span returned by {@link span}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SpanDetail extends Schema.Schema.Type<typeof SpanDetail> {}

/**
 * One non-zero metric included in {@link Summary}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const MetricSummaryRow = Schema.Struct({
  name: Schema.String,
  type: Schema.Literals(["sum", "gauge", "histogram", "summary"]),
  value: Schema.Number,
  unit: Schema.optional(Schema.String),
  attributes: Schema.optional(Schema.Record(Schema.String, Schema.Json))
})

/**
 * One non-zero metric included in {@link Summary}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface MetricSummaryRow extends Schema.Schema.Type<typeof MetricSummaryRow> {}

/**
 * Fixed-size overview of a {@link Telemetry} payload returned by
 * {@link summary}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Summary = Schema.Struct({
  spans: Schema.Number,
  failedSpans: Schema.Number,
  timedOutSpans: Schema.Number,
  droppedSpans: Schema.Number,
  logs: Schema.Number,
  droppedLogs: Schema.Number,
  logsBySeverity: Schema.Record(Schema.String, Schema.Number),
  timedOutPath: Schema.Array(TopologyRow),
  failedPath: Schema.Array(TopologyRow),
  metrics: Schema.Array(MetricSummaryRow),
  fibers: Schema.Number
})

/**
 * Fixed-size overview of a {@link Telemetry} payload.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Summary extends Schema.Schema.Type<typeof Summary> {}

/**
 * Per-path span count and total duration comparison returned by {@link compare}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const CompareRow = Schema.Struct({
  path: Schema.Array(Schema.String),
  beforeCount: Schema.Number,
  afterCount: Schema.Number,
  beforeDuration: Schema.Duration,
  afterDuration: Schema.Duration
})

/**
 * Per-path span count and total duration comparison returned by {@link compare}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface CompareRow extends Schema.Schema.Type<typeof CompareRow> {}

/**
 * Bounded span-level comparison between two {@link Telemetry} payloads
 * returned by {@link compare}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const CompareResult = Schema.Struct({
  rows: Schema.Array(CompareRow),
  onlyBefore: Schema.Array(Schema.Array(Schema.String)),
  onlyAfter: Schema.Array(Schema.Array(Schema.String)),
  total: Schema.Number,
  omitted: Schema.Number
})

/**
 * Bounded span-level comparison between two {@link Telemetry} payloads.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface CompareResult extends Schema.Schema.Type<typeof CompareResult> {}

/**
 * Spans grouped by their name, or by the path of names from their root,
 * returned by {@link byName} and {@link byPath}.
 *
 * **Details**
 *
 * - `name`: the name, or the names of the path joined by ` › `.
 * - `count`: how many spans have it.
 * - `durationMs`: their durations added up, children included, so nested
 *   spans of one name are counted in each.
 * - `selfMs`: the time when none of their children ran, added up: the time
 *   spent in themselves, which adds up to the time of the trees without
 *   counting anything twice.
 * - `maxMs`: the longest of them.
 *
 * Times are milliseconds, to two decimals.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const GroupRow = Schema.Struct({
  name: Schema.String,
  count: Schema.Number,
  durationMs: Schema.Number,
  selfMs: Schema.Number,
  maxMs: Schema.Number
})

/**
 * Spans grouped by their name or by their path.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface GroupRow extends Schema.Schema.Type<typeof GroupRow> {}

/**
 * Bounded groups of spans returned by {@link byName} and {@link byPath}:
 * `total` groups, of which `omitted` are left out, and `spans`, how many
 * spans were read.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const GroupResult = Schema.Struct({
  rows: Schema.Array(GroupRow),
  spans: Schema.Number,
  total: Schema.Number,
  omitted: Schema.Number
})

/**
 * Bounded groups of spans returned by {@link byName} and {@link byPath}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface GroupResult extends Schema.Schema.Type<typeof GroupResult> {}

/**
 * The time of a run's files spent in one phase, in {@link Timeline}: `ms`
 * added up over its files, how many `files` had it, and its `share` of the
 * time of every file (from 0 to 1).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const PhaseRow = Schema.Struct({
  name: Schema.String,
  ms: Schema.Number,
  files: Schema.Number,
  share: Schema.Number
})

/**
 * The time of a run's files spent in one phase.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface PhaseRow extends Schema.Schema.Type<typeof PhaseRow> {}

/**
 * A slice of the wall time of a run, in {@link Timeline}: from `startMs` to
 * `endMs` after the run started, how many files ran on average (`files`), and
 * how many were in each phase on average (`phases`).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const TimelineBucket = Schema.Struct({
  startMs: Schema.Number,
  endMs: Schema.Number,
  files: Schema.Number,
  phases: Schema.Record(Schema.String, Schema.Number)
})

/**
 * A slice of the wall time of a run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface TimelineBucket extends Schema.Schema.Type<typeof TimelineBucket> {}

/**
 * Where the wall time of a run went, from the trace of the run
 * ({@link timeline}).
 *
 * **Details**
 *
 * - `wallMs`: from the start of the run to its end.
 * - `maxWorkers`: how many files could run at once, when it was bounded.
 * - `files`: the files that started; `workers`: the workers they ran on;
 *   `spawned`: how many of those were started for them.
 * - `busyMs`: the time of every file added up; `idleMs`: the time a worker
 *   slot had no file (`maxWorkers` times `wallMs`, less `busyMs`), when
 *   `maxWorkers` is known.
 * - `cpuMs`: the CPU time of the workers' processes, start-up included, on
 *   platforms that measure it (`TestRpc.ResourceUsage`): the processes the
 *   runner spawned, not those the tests spawned.
 * - `phases`: the time of the files by phase, most first. A phase is the name
 *   of a span beneath a file: `layers` (the run builds the layers of the
 *   file's workers and loader, once, for the first file that needs them),
 *   `snapshots` (its snapshot store is built), `load` (the host loads the
 *   file), `acquire`
 *   (getting a worker), `spawn` (starting one), `import` and `plan` (the
 *   worker imports the file and plans its specs), `start` (both, when the
 *   worker could not say which: it died or the file timed out), `tests` (the
 *   specs run), `send` (the worker sends the events of the file still on
 *   their way to the host, once its specs ended), `settle` (the worker
 *   checks what they left), `release` (the
 *   worker is closed, or kept for the next file), and `other`
 *   (the file's own time between them, such as sending its events).
 * - `buckets`: the wall time cut into equal slices, in order.
 *
 * Times are milliseconds, to two decimals; averages have two decimals too.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Timeline = Schema.Struct({
  wallMs: Schema.Number,
  maxWorkers: Schema.optionalKey(Schema.Number),
  files: Schema.Number,
  workers: Schema.Number,
  spawned: Schema.Number,
  busyMs: Schema.Number,
  idleMs: Schema.optionalKey(Schema.Number),
  cpuMs: Schema.optionalKey(Schema.Number),
  phases: Schema.Array(PhaseRow),
  buckets: Schema.Array(TimelineBucket)
})

/**
 * Where the wall time of a run went.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Timeline extends Schema.Schema.Type<typeof Timeline> {}

/**
 * One file of a run, from the trace of the run ({@link runFiles}).
 *
 * **Details**
 *
 * - `position`: the position of its span, as {@link span} takes it.
 * - `job`, `file`, `project`: the job of the file (`TestEvent.FileStarted`).
 * - `worker`: the worker it ran on, by its number in the run, in the order
 *   workers were spawned; `filesBefore`: how many files that worker ran
 *   before it, so `0` is a worker spawned for it.
 * - `startMs`, `endMs`: when it started and ended, after the run started.
 * - `durationMs`, and `phases`: its time by phase, as {@link Timeline} names
 *   them, with what was not in any phase as `other`.
 * - `fetches`, `fetchMs`, `fetchBytes`, `fetchModules`: how many times its
 *   worker asked the host for a module (`TestLoader.Loader`), how long the
 *   answers took, added up, the characters of code they carried
 *   (`TestLoader.Fetch`), and how many distinct modules they were. A file
 *   loaded natively by its worker asks for none.
 * - `cpuMs`: the CPU time, user and system, its worker's process used while
 *   it ran; `rss` and `maxRss`: the memory that process held when it ended,
 *   and the most it had held, in bytes. Only on platforms that measure it
 *   (`TestRpc.ResourceUsage`). A worker thread shares its process, so its
 *   numbers include those of the other threads.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const RunFileRow = Schema.Struct({
  position: Schema.Number,
  job: Schema.Number,
  file: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  worker: Schema.optionalKey(Schema.Number),
  filesBefore: Schema.optionalKey(Schema.Number),
  startMs: Schema.Number,
  endMs: Schema.Number,
  durationMs: Schema.Number,
  status: SpanStatus,
  phases: Schema.Record(Schema.String, Schema.Number),
  fetches: Schema.optionalKey(Schema.Number),
  fetchMs: Schema.optionalKey(Schema.Number),
  fetchBytes: Schema.optionalKey(Schema.Number),
  fetchModules: Schema.optionalKey(Schema.Number),
  cpuMs: Schema.optionalKey(Schema.Number),
  rss: Schema.optionalKey(Schema.Number),
  maxRss: Schema.optionalKey(Schema.Number)
})

/**
 * One file of a run, from the trace of the run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface RunFileRow extends Schema.Schema.Type<typeof RunFileRow> {}

/**
 * Bounded files of a run returned by {@link runFiles}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const RunFilesResult = Schema.Struct({
  rows: Schema.Array(RunFileRow),
  total: Schema.Number,
  omitted: Schema.Number
})

/**
 * Bounded files of a run returned by {@link runFiles}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface RunFilesResult extends Schema.Schema.Type<typeof RunFilesResult> {}

/**
 * One worker of a run, from the trace of the run ({@link runWorkers}): how
 * many `files` it ran, how long it took to spawn (`spawnMs`), why it was
 * spawned (`spawnReason`: `"isolate"` when its file runs on a fresh worker,
 * `"no idle worker"` when no worker of its kind was free) and which idle
 * worker was closed to make room for it (`evicted`), how long its
 * files took (`busyMs`), when its first file started and its last ended
 * (`startMs`, `endMs`, after the run started), the time between them
 * without a file (`idleMs`), and, on platforms that measure it
 * (`TestRpc.ResourceUsage`), the CPU time its process used up to the end of
 * its last file, its start-up included (`cpuMs`), and the most memory it
 * held (`maxRss`, bytes).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const RunWorkerRow = Schema.Struct({
  worker: Schema.Number,
  files: Schema.Number,
  spawnMs: Schema.optionalKey(Schema.Number),
  spawnReason: Schema.optionalKey(Schema.String),
  evicted: Schema.optionalKey(Schema.Number),
  busyMs: Schema.Number,
  startMs: Schema.Number,
  endMs: Schema.Number,
  idleMs: Schema.Number,
  cpuMs: Schema.optionalKey(Schema.Number),
  maxRss: Schema.optionalKey(Schema.Number)
})

/**
 * One worker of a run, from the trace of the run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface RunWorkerRow extends Schema.Schema.Type<typeof RunWorkerRow> {}

/**
 * Bounded workers of a run returned by {@link runWorkers}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const RunWorkersResult = Schema.Struct({
  rows: Schema.Array(RunWorkerRow),
  total: Schema.Number,
  omitted: Schema.Number
})

/**
 * Bounded workers of a run returned by {@link runWorkers}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface RunWorkersResult extends Schema.Schema.Type<typeof RunWorkersResult> {}

// -----------------------------------------------------------------------------
// Reading telemetry from a test, attempt, or suite
// -----------------------------------------------------------------------------

/**
 * Reads the telemetry recorded on a test, attempt, or suite.
 *
 * **Details**
 *
 * When given an in-process node whose `annotations` is an
 * `TestAnnotation.AnnotationMap`, returns its {@link Telemetry} synchronously.
 * When given a serialized node with `codecFor`, decodes {@link traces},
 * {@link logs}, {@link metrics}, and {@link fibers} with `codecFor`.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const of: {
  (target: { readonly annotations: TestAnnotation.AnnotationMap }): {
    readonly traces: OtlpTracer.TraceData
    readonly logs: OtlpLogger.LogsData
    readonly metrics: OtlpMetrics.MetricsData
    readonly fibers: FiberSnapshot
  }
  (
    target: { readonly annotations: TestAnnotation.Encoded },
    codecFor: RpcSerialization.CodecFor
  ): Effect.Effect<
    {
      readonly traces: OtlpTracer.TraceData
      readonly logs: OtlpLogger.LogsData
      readonly metrics: OtlpMetrics.MetricsData
      readonly fibers: FiberSnapshot
    },
    Schema.SchemaError
  >
} = ((
  target: { readonly annotations: TestAnnotation.AnnotationMap | TestAnnotation.Encoded },
  codecFor?: RpcSerialization.CodecFor
) => {
  if (codecFor === undefined) {
    const map = target.annotations as TestAnnotation.AnnotationMap
    return {
      traces: TestAnnotation.get(map, traces),
      logs: TestAnnotation.get(map, logs),
      metrics: TestAnnotation.get(map, metrics),
      fibers: TestAnnotation.get(map, fibers)
    }
  }
  const encoded = target.annotations as TestAnnotation.Encoded
  return Effect.all({
    traces: TestAnnotation.decode(encoded, traces, codecFor),
    logs: TestAnnotation.decode(encoded, logs, codecFor),
    metrics: TestAnnotation.decode(encoded, metrics, codecFor),
    fibers: TestAnnotation.decode(encoded, fibers, codecFor)
  })
}) as any

// -----------------------------------------------------------------------------
// Internal OTLP decoding and indexing
// -----------------------------------------------------------------------------

const nanosPerMilli = BigInt(1_000_000)

const fixed64ToBigInt = (value: OtlpResource.Fixed64 | undefined): bigint => {
  if (value === undefined) return BigInt(0)
  if (typeof value === "string") return BigInt(value)
  if (typeof value === "number") return BigInt(Math.trunc(value))
  return (BigInt(value.high >>> 0) << BigInt(32)) | BigInt(value.low >>> 0)
}

const nanosToMillis = (nanos: bigint): number => Number(nanos / nanosPerMilli)

const anyValueToJson = (value: OtlpResource.AnyValue | undefined): Schema.Json => {
  if (value == null) return null
  if (value.stringValue !== undefined && value.stringValue !== null) return value.stringValue
  if (value.boolValue !== undefined && value.boolValue !== null) return value.boolValue
  if (value.intValue !== undefined && value.intValue !== null) return value.intValue
  if (value.doubleValue !== undefined && value.doubleValue !== null) return value.doubleValue
  if (Array.isArray(value.arrayValue?.values)) return value.arrayValue.values.map(anyValueToJson)
  if (Array.isArray(value.kvlistValue?.values)) {
    const out: Record<string, Schema.Json> = {}
    for (const kv of value.kvlistValue.values) {
      if (typeof kv?.key !== "string") continue
      out[kv.key] = anyValueToJson(kv.value)
    }
    return out
  }
  return null
}

const attributesToRecord = (
  attributes: ReadonlyArray<OtlpResource.KeyValue> | undefined
): Record<string, Schema.Json> => {
  const out: Record<string, Schema.Json> = {}
  if (attributes === undefined) return out
  for (const kv of attributes) {
    out[kv.key] = anyValueToJson(kv.value)
  }
  return out
}

const findAttribute = (
  attributes: ReadonlyArray<OtlpResource.KeyValue> | undefined,
  key: string
): OtlpResource.AnyValue | undefined => {
  if (attributes === undefined) return undefined
  for (const kv of attributes) {
    if (kv.key === key) return kv.value
  }
  return undefined
}

const intAttr = (attributes: ReadonlyArray<OtlpResource.KeyValue> | undefined, key: string): number => {
  const val = findAttribute(attributes, key)
  if (val === undefined) return 0
  if (typeof val.intValue === "number") return val.intValue
  if (typeof val.intValue === "string") return Number(val.intValue) || 0
  if (typeof val.doubleValue === "number") return val.doubleValue
  return 0
}

const boolAttr = (attributes: ReadonlyArray<OtlpResource.KeyValue> | undefined, key: string): boolean =>
  findAttribute(attributes, key)?.boolValue === true

const spanStatusOf = (otlp: OtlpTracer.OtlpSpan): SpanStatus => {
  if (boolAttr(otlp.attributes, Internal.ATTR_TIMED_OUT)) return "timedOut"
  if (otlp.status.code === 2) return "failed"
  if (boolAttr(otlp.attributes, "effect.fiber.interrupted")) return "interrupted"
  return "ok"
}

const renderAnyValueText = (value: OtlpResource.AnyValue | undefined): string => {
  if (value === undefined) return ""
  if (value.stringValue !== undefined && value.stringValue !== null) return value.stringValue
  if (value.intValue !== undefined && value.intValue !== null) return String(value.intValue)
  if (value.doubleValue !== undefined && value.doubleValue !== null) return String(value.doubleValue)
  if (value.boolValue !== undefined && value.boolValue !== null) return String(value.boolValue)
  if (value.arrayValue !== undefined) return value.arrayValue.values.map(renderAnyValueText).join(" ")
  if (Array.isArray(value.kvlistValue?.values)) {
    return JSON.stringify(attributesToRecord(value.kvlistValue.values))
  }
  return ""
}

const severityNumberToText = (num: number | undefined): string => {
  if (num === undefined || num <= 0) return "Unspecified"
  if (num <= 4) return "Trace"
  if (num <= 8) return "Debug"
  if (num <= 12) return "Info"
  if (num <= 16) return "Warn"
  if (num <= 20) return "Error"
  return "Fatal"
}

const severityTextToMinNumber = (text: string): number => {
  switch (text.toLowerCase()) {
    case "trace":
      return 1
    case "debug":
      return 5
    case "info":
      return 9
    case "warn":
    case "warning":
      return 13
    case "error":
      return 17
    case "fatal":
      return 21
    default:
      return 0
  }
}

interface IndexedSpan {
  readonly position: number
  // what recorded it, from the resource of its payload
  readonly owner: string | undefined
  readonly depth: number
  readonly parent: number | undefined
  readonly children: Array<number>
  // the roots of other traces that link to it, such as the attempts of a
  // suite's tests: their time is not its own either
  readonly linked: Array<number>
  readonly raw: OtlpTracer.OtlpSpan
  readonly startNanos: bigint
  readonly endNanos: bigint
  readonly durationNanos: bigint
  readonly duration: Duration.Duration
  readonly status: SpanStatus
}

interface TraceIndex {
  readonly spans: Array<IndexedSpan>
  readonly roots: Array<number>
  readonly byKey: Map<string, number>
  readonly bySpanId: Map<string, number>
  readonly droppedSpans: number
}

// What recorded the spans of a payload, by its resource: the file, and the
// test or the suite
const ownerOf = (resource: OtlpResource.Resource | undefined): string | undefined => {
  const parts: Array<string> = []
  const file = findAttribute(resource?.attributes, Internal.ATTR_TEST_FILE)?.stringValue
  if (typeof file === "string") parts.push(file)
  const name = findAttribute(resource?.attributes, "test.case.name")?.stringValue ??
    findAttribute(resource?.attributes, "test.suite.name")?.stringValue
  if (typeof name === "string") parts.push(name)
  return parts.length === 0 ? undefined : parts.join(" › ")
}

// Supply defaults for sparse legacy traces once before sorting or querying.
// Complete spans on the ordinary path can be indexed without copying them.
const completeSpan = (span: OtlpTracer.OtlpSpan): OtlpTracer.OtlpSpan =>
  span.startTimeUnixNano !== undefined && span.endTimeUnixNano !== undefined &&
    span.status !== undefined && span.links !== undefined && span.events !== undefined &&
    span.traceId !== undefined && span.kind !== undefined && span.name !== undefined ?
    span :
    {
      ...span,
      traceId: span.traceId ?? "",
      name: span.name ?? span.spanId,
      kind: span.kind ?? 0,
      startTimeUnixNano: span.startTimeUnixNano ?? "0",
      endTimeUnixNano: span.endTimeUnixNano ?? span.startTimeUnixNano ?? "0",
      status: span.status ?? { code: 0 },
      links: span.links ?? [],
      events: span.events ?? []
    }

const indexTrace = (traceData: OtlpTracer.TraceData | undefined): TraceIndex => {
  const flat: Array<OtlpTracer.OtlpSpan> = []
  const owners = new Map<OtlpTracer.OtlpSpan, string>()
  let droppedSpans = 0
  if (traceData !== undefined) {
    for (const rs of traceData.resourceSpans) {
      droppedSpans += intAttr(rs.resource?.attributes, Internal.ATTR_DROPPED_SPANS)
      const owner = ownerOf(rs.resource)
      for (const ss of rs.scopeSpans) {
        for (const span of ss.spans) {
          const s = completeSpan(span)
          flat.push(s)
          if (owner !== undefined) owners.set(s, owner)
        }
      }
    }
  }

  const ordered = Internal.orderSpansTree(flat)
  const spans: Array<IndexedSpan> = []
  const roots: Array<number> = []
  const byKey = new Map<string, number>()
  const bySpanId = new Map<string, number>()

  for (let i = 0; i < ordered.length; i++) {
    const raw = ordered[i]
    const key = `${raw.traceId}:${raw.spanId}`
    byKey.set(key, i)
    if (!bySpanId.has(raw.spanId)) bySpanId.set(raw.spanId, i)
  }

  // Compute depths and parent/child relationships in pre-order
  for (let i = 0; i < ordered.length; i++) {
    const raw = ordered[i]
    const parentPos = raw.parentSpanId !== undefined
      ? byKey.get(`${raw.traceId}:${raw.parentSpanId}`)
      : undefined
    const parent = parentPos !== undefined && parentPos !== i ? parentPos : undefined
    const depth = parent !== undefined && parent < spans.length ? spans[parent].depth + 1 : 0
    const startNanos = fixed64ToBigInt(raw.startTimeUnixNano)
    const endNanos = fixed64ToBigInt(raw.endTimeUnixNano)
    const durationNanos = endNanos >= startNanos ? endNanos - startNanos : BigInt(0)
    const node: IndexedSpan = {
      position: i,
      owner: owners.get(raw),
      depth,
      parent,
      children: [],
      linked: [],
      raw,
      startNanos,
      endNanos,
      durationNanos,
      duration: Duration.nanos(durationNanos),
      status: spanStatusOf(raw)
    }
    spans.push(node)
    if (parent === undefined) {
      roots.push(i)
    } else if (parent < spans.length) {
      spans[parent].children.push(i)
    }
  }

  for (const node of spans) {
    if (node.parent !== undefined) continue
    for (const link of node.raw.links) {
      const target = byKey.get(`${link.traceId}:${link.spanId}`)
      if (target !== undefined && target !== node.position) spans[target].linked.push(node.position)
    }
  }

  return { spans, roots, byKey, bySpanId, droppedSpans }
}

const spanPositionForLog = (index: TraceIndex, record: OtlpLogger.LogRecord): number | undefined => {
  const spanId = typeof record.spanId === "string" ? record.spanId : undefined
  if (spanId === undefined) return undefined
  const traceId = typeof record.traceId === "string" ? record.traceId : undefined
  if (traceId !== undefined) {
    const pos = index.byKey.get(`${traceId}:${spanId}`)
    if (pos !== undefined) return pos
  }
  return index.bySpanId.get(spanId)
}

interface IndexedLog {
  readonly row: LogRow
  readonly severityNumber: number
}

const indexLogs = (
  logsData: OtlpLogger.LogsData | undefined,
  traceIndex: TraceIndex
): { readonly entries: Array<IndexedLog>; readonly droppedLogs: number } => {
  const entries: Array<IndexedLog> = []
  let droppedLogs = 0
  if (logsData !== undefined) {
    for (const rl of logsData.resourceLogs) {
      droppedLogs += intAttr(rl.resource?.attributes, Internal.ATTR_DROPPED_LOGS)
      for (const sl of rl.scopeLogs) {
        if (sl.logRecords === undefined) continue
        for (const rec of sl.logRecords) {
          const timeNanos = fixed64ToBigInt(rec.timeUnixNano)
          const severity = rec.severityText ?? severityNumberToText(rec.severityNumber)
          const severityNumber = rec.severityNumber ?? severityTextToMinNumber(severity)
          const spanPos = spanPositionForLog(traceIndex, rec)
          const row: LogRow = spanPos === undefined
            ? {
              time: nanosToMillis(timeNanos),
              severity,
              text: renderAnyValueText(rec.body)
            }
            : {
              time: nanosToMillis(timeNanos),
              severity,
              text: renderAnyValueText(rec.body),
              span: spanPos
            }
          entries.push({ row, severityNumber })
        }
      }
    }
  }
  return { entries, droppedLogs }
}

const toSingleRow = (node: IndexedSpan): TopologyRow => ({
  position: node.position,
  depth: node.depth,
  name: node.raw.name,
  duration: node.duration,
  status: node.status,
  count: 1
})

const singleChainPath = (index: TraceIndex, kind: "timedOut" | "failed"): Array<TopologyRow> => {
  let target: IndexedSpan | undefined = undefined
  for (const node of index.spans) {
    if (node.status !== kind) continue
    if (target === undefined || node.depth > target.depth) {
      target = node
    }
  }
  if (target === undefined) return []
  const chain: Array<TopologyRow> = []
  let cur: IndexedSpan | undefined = target
  while (cur !== undefined) {
    chain.push(toSingleRow(cur))
    cur = cur.parent === undefined ? undefined : index.spans[cur.parent]
  }
  return chain.reverse()
}

type Segment = readonly [start: bigint, end: bigint]

// The time of a span when none of its children ran: its interval without the
// union of theirs, as segments in order
const selfSegments = (index: TraceIndex, node: IndexedSpan): Array<Segment> => {
  const intervals: Array<Segment> = []
  for (const childPos of node.linked.length === 0 ? node.children : [...node.children, ...node.linked]) {
    const child = index.spans[childPos]
    const start = child.startNanos > node.startNanos ? child.startNanos : node.startNanos
    const end = child.endNanos < node.endNanos ? child.endNanos : node.endNanos
    if (end > start) intervals.push([start, end])
  }
  intervals.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  const segments: Array<Segment> = []
  let cursor = node.startNanos
  for (const [start, end] of intervals) {
    if (start > cursor) segments.push([cursor, start])
    if (end > cursor) cursor = end
  }
  if (node.endNanos > cursor) segments.push([cursor, node.endNanos])
  return segments
}

const sumSegments = (segments: ReadonlyArray<Segment>): bigint => {
  let total = BigInt(0)
  for (const [start, end] of segments) total += end - start
  return total
}

const nanosToMs = (nanos: bigint): number => Math.round(Number(nanos) / 10_000) / 100

const numberFromDataPoint = (value: number | string | null | undefined): number => {
  if (typeof value === "number") return value
  if (typeof value === "string") return Number(value) || 0
  return 0
}

const summarizeMetrics = (metricsData: OtlpMetrics.MetricsData | undefined): Array<MetricSummaryRow> => {
  if (metricsData === undefined) return []
  const rows: Array<MetricSummaryRow> = []
  for (const rm of metricsData.resourceMetrics) {
    for (const sm of rm.scopeMetrics) {
      for (const m of sm.metrics) {
        const unit = m.unit !== undefined && m.unit !== "" ? m.unit : undefined
        const addRow = (
          type: MetricSummaryRow["type"],
          value: number,
          attrs: ReadonlyArray<OtlpResource.KeyValue> | undefined
        ) => {
          if (value === 0) return
          const record = attributesToRecord(attrs)
          rows.push({
            name: m.name,
            type,
            value,
            ...(unit !== undefined ? { unit } : undefined),
            ...(Object.keys(record).length > 0 ? { attributes: record } : undefined)
          })
        }
        if (m.sum !== undefined) {
          for (const dp of m.sum.dataPoints) {
            addRow("sum", numberFromDataPoint(dp.asDouble ?? dp.asInt), dp.attributes)
          }
        }
        if (m.gauge !== undefined) {
          for (const dp of m.gauge.dataPoints) {
            addRow("gauge", numberFromDataPoint(dp.asDouble ?? dp.asInt), dp.attributes)
          }
        }
        if (m.histogram !== undefined) {
          for (const dp of m.histogram.dataPoints) {
            addRow("histogram", dp.count ?? 0, dp.attributes)
          }
        }
        if (m.summary !== undefined) {
          for (const dp of m.summary.dataPoints) {
            addRow("summary", dp.count ?? 0, dp.attributes)
          }
        }
      }
    }
  }
  return rows
}

// -----------------------------------------------------------------------------
// Queries
// -----------------------------------------------------------------------------

/**
 * Returns a fixed-size summary of a {@link Telemetry} payload: span and log
 * counts, dropped counts, logs by severity, the deepest path to any hang or
 * failure, non-zero metrics, and how many fibers were alive when a timeout
 * fired (`0` when no {@link fibers} were recorded).
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const summary = (telemetry: Telemetry): Summary => {
  const traceIndex = indexTrace(telemetry.traces)
  const { droppedLogs, entries } = indexLogs(telemetry.logs, traceIndex)

  let failedSpans = 0
  let timedOutSpans = 0
  for (const node of traceIndex.spans) {
    if (node.status === "failed") failedSpans++
    else if (node.status === "timedOut") timedOutSpans++
  }

  const logsBySeverity: Record<string, number> = {}
  for (const entry of entries) {
    const sev = entry.row.severity
    logsBySeverity[sev] = (logsBySeverity[sev] ?? 0) + 1
  }

  return {
    spans: traceIndex.spans.length,
    failedSpans,
    timedOutSpans,
    droppedSpans: traceIndex.droppedSpans,
    logs: entries.length,
    droppedLogs,
    logsBySeverity,
    timedOutPath: singleChainPath(traceIndex, "timedOut"),
    failedPath: singleChainPath(traceIndex, "failed"),
    metrics: summarizeMetrics(telemetry.metrics),
    fibers: telemetry.fibers === undefined ? 0 : telemetry.fibers.fibers.length + telemetry.fibers.dropped
  }
}

/**
 * Returns the span tree in depth-first pre-order, bounded by `depth` and
 * `limit`, without attributes. Consecutive siblings with the same name and
 * status (and no expanded children) are collapsed into one row with their
 * count, total duration, and minimum and maximum durations.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const topology = (
  telemetry: Telemetry,
  options?: {
    readonly depth?: number | undefined
    readonly limit?: number | undefined
  }
): TopologyResult => {
  const maxDepth = options?.depth ?? 10
  const limit = options?.limit ?? 100
  const index = indexTrace(telemetry.traces)
  const rows: Array<TopologyRow> = []
  let represented = 0

  const visitSiblings = (positions: ReadonlyArray<number>) => {
    let i = 0
    while (i < positions.length && rows.length < limit) {
      const node = index.spans[positions[i]]
      if (node.depth > maxDepth) {
        i++
        continue
      }
      const hasVisibleChildren = node.depth < maxDepth && node.children.length > 0
      if (!hasVisibleChildren) {
        let j = i + 1
        let totalNanos = node.durationNanos
        let minNanos = node.durationNanos
        let maxNanos = node.durationNanos
        while (j < positions.length) {
          const next = index.spans[positions[j]]
          const nextHasVisibleChildren = next.depth < maxDepth && next.children.length > 0
          if (nextHasVisibleChildren || next.raw.name !== node.raw.name || next.status !== node.status) {
            break
          }
          totalNanos += next.durationNanos
          if (next.durationNanos < minNanos) minNanos = next.durationNanos
          if (next.durationNanos > maxNanos) maxNanos = next.durationNanos
          j++
        }
        const count = j - i
        if (count === 1) {
          rows.push(toSingleRow(node))
        } else {
          rows.push({
            position: node.position,
            depth: node.depth,
            name: node.raw.name,
            duration: Duration.nanos(totalNanos),
            status: node.status,
            count,
            minDuration: Duration.nanos(minNanos),
            maxDuration: Duration.nanos(maxNanos)
          })
        }
        represented += count
        i = j
      } else {
        rows.push(toSingleRow(node))
        represented += 1
        if (rows.length < limit) {
          visitSiblings(node.children)
        }
        i++
      }
    }
  }

  visitSiblings(index.roots)

  return {
    rows,
    total: index.spans.length,
    omitted: Math.max(0, index.spans.length - represented)
  }
}

/**
 * Returns every span matching `kind` (`"timedOut"` or `"failed"`) together
 * with all of its ancestors, in tree order as {@link TopologyRow}s.
 *
 * **Details**
 *
 * The rows are a tree, read by their `depth`: more than one branch when
 * several spans match, and more than one root when the traces hold more than
 * one tree, such as one under a span started with `root: true` or under an
 * external parent.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const path = (
  telemetry: Telemetry,
  kind: "timedOut" | "failed"
): ReadonlyArray<TopologyRow> => {
  const index = indexTrace(telemetry.traces)
  const included = new Set<number>()
  for (const node of index.spans) {
    if (node.status !== kind) continue
    let cur: IndexedSpan | undefined = node
    while (cur !== undefined && !included.has(cur.position)) {
      included.add(cur.position)
      cur = cur.parent === undefined ? undefined : index.spans[cur.parent]
    }
  }
  const rows: Array<TopologyRow> = []
  for (const node of index.spans) {
    if (included.has(node.position)) {
      rows.push(toSingleRow(node))
    }
  }
  return rows
}

/**
 * Returns spans ranked by the time spent in themselves (excluding time
 * covered by their direct children, accounting for overlapping concurrent
 * children), bounded by `limit`.
 *
 * **Details**
 *
 * The root spans of other traces that link to a span count as its children
 * here, when the payloads hold both: the attempts of a suite's tests are
 * traces of their own that link to the suite's root span, and their time is
 * not the suite's own.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const slowest = (
  telemetry: Telemetry,
  options?: {
    readonly limit?: number | undefined
  }
): SlowestResult => {
  const limit = options?.limit ?? 10
  const index = indexTrace(telemetry.traces)
  const scored: Array<{ readonly node: IndexedSpan; readonly selfNanos: bigint }> = []

  for (const node of index.spans) {
    scored.push({ node, selfNanos: sumSegments(selfSegments(index, node)) })
  }

  scored.sort((a, b) => {
    if (a.selfNanos !== b.selfNanos) return a.selfNanos > b.selfNanos ? -1 : 1
    if (a.node.durationNanos !== b.node.durationNanos) {
      return a.node.durationNanos > b.node.durationNanos ? -1 : 1
    }
    return a.node.position - b.node.position
  })

  const slice = limit <= 0 ? [] : scored.slice(0, limit)
  const rows: Array<SlowestRow> = slice.map(({ node, selfNanos }) => ({
    position: node.position,
    name: node.raw.name,
    selfDuration: Duration.nanos(selfNanos),
    duration: node.duration,
    status: node.status,
    ...(node.owner === undefined ? undefined : { owner: node.owner })
  }))

  return {
    rows,
    total: index.spans.length,
    omitted: Math.max(0, index.spans.length - rows.length)
  }
}

/**
 * Returns one span in full by its tree position, with decoded attributes,
 * events, links, and the logs emitted while it was active, or `undefined` if
 * `position` is out of range.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const span = (telemetry: Telemetry, position: number): SpanDetail | undefined => {
  const index = indexTrace(telemetry.traces)
  if (position < 0 || position >= index.spans.length) return undefined
  const node = index.spans[position]
  const { entries } = indexLogs(telemetry.logs, index)
  const spanLogs = entries.filter((entry) => entry.row.span === position).map((entry) => entry.row)

  return {
    position: node.position,
    ...(node.parent !== undefined ? { parent: node.parent } : undefined),
    traceId: node.raw.traceId,
    spanId: node.raw.spanId,
    ...(node.raw.parentSpanId !== undefined ? { parentSpanId: node.raw.parentSpanId } : undefined),
    name: node.raw.name,
    kind: node.raw.kind,
    startTime: nanosToMillis(node.startNanos),
    endTime: nanosToMillis(node.endNanos),
    duration: node.duration,
    status: node.status,
    ...(node.raw.status.message !== undefined ? { statusMessage: node.raw.status.message } : undefined),
    attributes: attributesToRecord(node.raw.attributes),
    events: node.raw.events.map((event) => ({
      name: event.name,
      time: nanosToMillis(fixed64ToBigInt(event.timeUnixNano)),
      attributes: attributesToRecord(event.attributes)
    })),
    links: node.raw.links.map((link) => ({
      traceId: link.traceId,
      spanId: link.spanId,
      attributes: attributesToRecord(link.attributes)
    })),
    logs: spanLogs
  }
}

/**
 * Returns log rows from a {@link Telemetry} payload, optionally filtered by
 * span position or minimum severity level, bounded to the last `last` matches.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const queryLogs = (
  telemetry: Telemetry,
  options?: {
    readonly span?: number | undefined
    readonly severity?: string | undefined
    readonly last?: number | undefined
  }
): LogsResult => {
  const last = options?.last ?? 50
  const minSeverity = options?.severity !== undefined ? severityTextToMinNumber(options.severity) : 0
  const traceIndex = indexTrace(telemetry.traces)
  const { entries } = indexLogs(telemetry.logs, traceIndex)

  const matched: Array<LogRow> = []
  for (const entry of entries) {
    if (options?.span !== undefined && entry.row.span !== options.span) continue
    if (minSeverity > 0 && entry.severityNumber < minSeverity) continue
    matched.push(entry.row)
  }

  const rows = last <= 0 ? [] : matched.length <= last ? matched : matched.slice(-last)
  return {
    rows,
    total: matched.length,
    omitted: Math.max(0, matched.length - rows.length)
  }
}

/**
 * Returns the fibers recorded when a timeout fired ({@link fibers}), in start
 * order, the first `limit` of them, each joined with the span it was in: its
 * position, as {@link span} takes it, and its name.
 *
 * **Details**
 *
 * `total` counts every fiber that was alive, those the record left out over
 * its limit included; `omitted` counts those not returned.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const queryFibers = (
  telemetry: Telemetry,
  options?: {
    readonly limit?: number | undefined
  }
): FibersResult => {
  const limit = options?.limit ?? 50
  const recorded = telemetry.fibers ?? fibers.initial
  const total = recorded.fibers.length + recorded.dropped
  const index = indexTrace(telemetry.traces)
  const rows: Array<FiberRow> = []
  for (const entry of limit <= 0 ? [] : recorded.fibers.slice(0, limit)) {
    const position = entry.span === undefined ? undefined : index.bySpanId.get(entry.span)
    rows.push({
      id: entry.id,
      state: entry.state,
      ...(entry.name !== undefined ? { name: entry.name } : undefined),
      ...(entry.blockedOn !== undefined ? { blockedOn: entry.blockedOn } : undefined),
      ...(entry.parent !== undefined ? { parent: entry.parent } : undefined),
      ...(position !== undefined ? { span: position, spanName: index.spans[position].raw.name } : undefined)
    })
  }
  return { rows, total, omitted: total - rows.length }
}

interface PathStats {
  readonly path: Array<string>
  count: number
  durationNanos: bigint
}

const aggregateByPath = (traceData: OtlpTracer.TraceData | undefined): Map<string, PathStats> => {
  const index = indexTrace(traceData)
  const paths: Array<Array<string>> = new Array(index.spans.length)
  const stats = new Map<string, PathStats>()

  for (let i = 0; i < index.spans.length; i++) {
    const node = index.spans[i]
    const spanPath = node.parent !== undefined && node.parent < i
      ? [...paths[node.parent], node.raw.name]
      : [node.raw.name]
    paths[i] = spanPath
    const key = JSON.stringify(spanPath)
    let entry = stats.get(key)
    if (entry === undefined) {
      entry = { path: spanPath, count: 0, durationNanos: BigInt(0) }
      stats.set(key, entry)
    }
    entry.count++
    entry.durationNanos += node.durationNanos
  }

  return stats
}

const comparePaths = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): number => {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return a.length - b.length
}

const absBigInt = (n: bigint): bigint => n < BigInt(0) ? -n : n

/**
 * Compares two {@link Telemetry} payloads by span name path: for each path,
 * reports how many spans ran and their combined duration in `before` and
 * `after`, plus the paths present in only one payload, ranked by largest
 * absolute duration change and bounded by `limit`.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const compare = (
  before: Telemetry,
  after: Telemetry,
  options?: {
    readonly limit?: number | undefined
  }
): CompareResult => {
  const limit = options?.limit ?? 50
  const beforeStats = aggregateByPath(before.traces)
  const afterStats = aggregateByPath(after.traces)

  const allKeys = new Set<string>([...beforeStats.keys(), ...afterStats.keys()])
  const entries: Array<{
    readonly key: string
    readonly path: Array<string>
    readonly beforeCount: number
    readonly afterCount: number
    readonly beforeNanos: bigint
    readonly afterNanos: bigint
  }> = []

  const onlyBeforeEntries: Array<{ readonly path: Array<string>; readonly nanos: bigint }> = []
  const onlyAfterEntries: Array<{ readonly path: Array<string>; readonly nanos: bigint }> = []

  for (const key of allKeys) {
    const b = beforeStats.get(key)
    const a = afterStats.get(key)
    const spanPath = (a ?? b)!.path
    const beforeCount = b?.count ?? 0
    const afterCount = a?.count ?? 0
    const beforeNanos = b?.durationNanos ?? BigInt(0)
    const afterNanos = a?.durationNanos ?? BigInt(0)
    entries.push({ key, path: spanPath, beforeCount, afterCount, beforeNanos, afterNanos })
    if (beforeCount > 0 && afterCount === 0) {
      onlyBeforeEntries.push({ path: spanPath, nanos: beforeNanos })
    } else if (afterCount > 0 && beforeCount === 0) {
      onlyAfterEntries.push({ path: spanPath, nanos: afterNanos })
    }
  }

  entries.sort((x, y) => {
    const dx = absBigInt(x.afterNanos - x.beforeNanos)
    const dy = absBigInt(y.afterNanos - y.beforeNanos)
    if (dx !== dy) return dx > dy ? -1 : 1
    const dcx = Math.abs(x.afterCount - x.beforeCount)
    const dcy = Math.abs(y.afterCount - y.beforeCount)
    if (dcx !== dcy) return dcx > dcy ? -1 : 1
    return comparePaths(x.path, y.path)
  })

  onlyBeforeEntries.sort((x, y) => x.nanos === y.nanos ? 0 : x.nanos > y.nanos ? -1 : 1)
  onlyAfterEntries.sort((x, y) => x.nanos === y.nanos ? 0 : x.nanos > y.nanos ? -1 : 1)

  const slice = limit <= 0 ? [] : entries.slice(0, limit)
  const rows: Array<CompareRow> = slice.map((entry) => ({
    path: entry.path,
    beforeCount: entry.beforeCount,
    afterCount: entry.afterCount,
    beforeDuration: Duration.nanos(entry.beforeNanos),
    afterDuration: Duration.nanos(entry.afterNanos)
  }))

  return {
    rows,
    onlyBefore: (limit <= 0 ? [] : onlyBeforeEntries.slice(0, limit)).map((e) => e.path),
    onlyAfter: (limit <= 0 ? [] : onlyAfterEntries.slice(0, limit)).map((e) => e.path),
    total: entries.length,
    omitted: Math.max(0, entries.length - rows.length)
  }
}

// -----------------------------------------------------------------------------
// Groups
// -----------------------------------------------------------------------------

interface GroupStats {
  readonly name: string
  count: number
  durationNanos: bigint
  selfNanos: bigint
  maxNanos: bigint
}

const groupBy = (
  telemetry: Telemetry,
  limit: number,
  keyOf: (index: TraceIndex, node: IndexedSpan, paths: Array<string>) => string
): GroupResult => {
  const index = indexTrace(telemetry.traces)
  const paths: Array<string> = new Array(index.spans.length)
  const groups = new Map<string, GroupStats>()
  for (const node of index.spans) {
    const key = keyOf(index, node, paths)
    let group = groups.get(key)
    if (group === undefined) {
      group = { name: key, count: 0, durationNanos: BigInt(0), selfNanos: BigInt(0), maxNanos: BigInt(0) }
      groups.set(key, group)
    }
    group.count++
    group.durationNanos += node.durationNanos
    group.selfNanos += sumSegments(selfSegments(index, node))
    if (node.durationNanos > group.maxNanos) group.maxNanos = node.durationNanos
  }
  const sorted = Array.from(groups.values()).sort((a, b) =>
    a.selfNanos !== b.selfNanos
      ? (a.selfNanos > b.selfNanos ? -1 : 1)
      : a.durationNanos !== b.durationNanos
      ? (a.durationNanos > b.durationNanos ? -1 : 1)
      : a.name < b.name
      ? -1
      : a.name > b.name
      ? 1
      : 0
  )
  const rows = (limit <= 0 ? [] : sorted.slice(0, limit)).map((group): GroupRow => ({
    name: group.name,
    count: group.count,
    durationMs: nanosToMs(group.durationNanos),
    selfMs: nanosToMs(group.selfNanos),
    maxMs: nanosToMs(group.maxNanos)
  }))
  return { rows, spans: index.spans.length, total: sorted.length, omitted: sorted.length - rows.length }
}

/**
 * Groups spans by their name, most time spent in themselves first, the
 * first `limit` groups (20 by default).
 *
 * **When to use**
 *
 * Use to see where the time of many attempts went whatever the test, reading
 * their payloads together, such as every test of a run ({@link collect}):
 * how much in `body`, in each layer, in `beforeEach` hooks, in a service's
 * spans.
 *
 * **Example** (Where the time of every test of a run went)
 *
 * ```ts
 * import { Effect, Schema } from "effect"
 * import type { RpcSerialization } from "effect/rpc"
 * import type { TestAnnotation } from "effect/testing"
 * import { type TestReport, TestTelemetry } from "effect/testing/runner"
 *
 * declare const run: TestReport.Run<TestAnnotation.Encoded>
 *
 * const program = Effect.gen(function*() {
 *   const collected = yield* TestTelemetry.collect(run, Schema.toCodecJson as RpcSerialization.CodecFor)
 *   const groups = TestTelemetry.byName(collected, { limit: 10 })
 * })
 * ```
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const byName = (
  telemetry: Telemetry,
  options?: {
    readonly limit?: number | undefined
  }
): GroupResult => groupBy(telemetry, options?.limit ?? 20, (_, node) => node.raw.name)

/**
 * Groups spans by the path of names from their root down, joined by ` › `,
 * most time spent in themselves first, the first `limit` groups (20 by
 * default).
 *
 * **When to use**
 *
 * Use with one tree, or trees of the same shape, such as the trace of a run
 * ({@link runTrace}), where `run › file › import` is the time every file
 * spent being imported. Trees whose roots have different names, such as the
 * attempts of different tests, have paths of their own: group those
 * {@link byName}.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const byPath = (
  telemetry: Telemetry,
  options?: {
    readonly limit?: number | undefined
  }
): GroupResult =>
  groupBy(telemetry, options?.limit ?? 20, (_, node, paths) => {
    const path = node.parent !== undefined && node.parent < node.position
      ? `${paths[node.parent]} › ${node.raw.name}`
      : node.raw.name
    paths[node.position] = path
    return path
  })

// -----------------------------------------------------------------------------
// The trace of a run
// -----------------------------------------------------------------------------

/**
 * Joins the trace of a run that the runner kept (`TestEvent.RunEnded`,
 * `TestEvent.FileEnded`) into one `TraceData`: the root span of the run and
 * the spans of each file beneath it, read with `codecFor`, the codec of the
 * run.
 *
 * **Details**
 *
 * The runner keeps it for every run, whatever the `telemetry` setting of its
 * tests. A file that did not end, as in a run that was stopped, has no
 * spans, and a run that did not end has no root span: its files' spans are
 * roots then. For a CLI merge, use `TestReport.sourceRuns` and query each
 * source separately. A merged report has no single worker pool or clock.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const runTrace = (
  run: TestReport.Run<TestAnnotation.Encoded>,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<OtlpTracer.TraceData, Schema.SchemaError> =>
  Effect.gen(function*() {
    const resourceSpans: Array<OtlpTracer.ResourceSpan> = []
    if (run.annotations !== undefined) {
      resourceSpans.push(...(yield* TestAnnotation.decode(run.annotations, traces, codecFor)).resourceSpans)
    }
    for (const file of run.files) {
      if (file.annotations === undefined) continue
      resourceSpans.push(...(yield* TestAnnotation.decode(file.annotations, traces, codecFor)).resourceSpans)
    }
    return { resourceSpans }
  })

interface RunIndex {
  readonly index: TraceIndex
  readonly root: IndexedSpan | undefined
  readonly startNanos: bigint
  readonly endNanos: bigint
  readonly files: ReadonlyArray<IndexedSpan>
}

const indexRun = (telemetry: Telemetry): RunIndex => {
  const index = indexTrace(telemetry.traces)
  let root: IndexedSpan | undefined
  const files: Array<IndexedSpan> = []
  for (const node of index.spans) {
    if (node.raw.name === Internal.SPAN_RUN && node.parent === undefined) root ??= node
    else if (node.raw.name === Internal.SPAN_FILE && findAttribute(node.raw.attributes, Internal.ATTR_JOB)) {
      files.push(node)
    }
  }
  let startNanos = root?.startNanos
  let endNanos = root?.endNanos
  for (const file of files) {
    if (startNanos === undefined || file.startNanos < startNanos) startNanos = file.startNanos
    if (endNanos === undefined || file.endNanos > endNanos) endNanos = file.endNanos
  }
  return { index, root, startNanos: startNanos ?? BigInt(0), endNanos: endNanos ?? BigInt(0), files }
}

// The phase every moment of a file was in: the self time of each span of its
// tree, under its name, and the file's own as `other`
const phaseSegments = (
  index: TraceIndex,
  file: IndexedSpan
): Array<{ readonly phase: string; readonly segments: ReadonlyArray<Segment> }> => {
  const out: Array<{ readonly phase: string; readonly segments: ReadonlyArray<Segment> }> = []
  const visit = (node: IndexedSpan) => {
    out.push({ phase: node === file ? "other" : node.raw.name, segments: selfSegments(index, node) })
    for (const child of node.children) visit(index.spans[child])
  }
  visit(file)
  return out
}

const workerOf = (file: IndexedSpan): number | undefined => {
  const value = findAttribute(file.raw.attributes, Internal.ATTR_WORKER)
  return value === undefined ? undefined : intAttr(file.raw.attributes, Internal.ATTR_WORKER)
}

const round2 = (value: number): number => Math.round(value * 100) / 100

/**
 * Where the wall time of a run went, from its trace ({@link runTrace}): how
 * long it took, how busy its workers were, the time of its files by phase,
 * and how many files were in each phase over time, in `buckets` equal slices
 * (20 by default, at most 200).
 *
 * **Details**
 *
 * A slice with fewer `files` than `maxWorkers` had idle workers; its
 * `phases` say what the busy ones were doing, such as waiting for a worker to
 * spawn (`spawn`) or for the host to load a file (`load`). The slices at the
 * end show the tail of the run. See {@link Timeline}.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const timeline = (
  telemetry: Telemetry,
  options?: {
    readonly buckets?: number | undefined
  }
): Timeline => {
  const { endNanos, files, index, root, startNanos } = indexRun(telemetry)
  const count = Math.max(1, Math.min(200, Math.trunc(options?.buckets ?? 20)))
  const wall = endNanos - startNanos
  const maxWorkers = root === undefined ? undefined : findAttribute(root.raw.attributes, Internal.ATTR_MAX_WORKERS)
    ? intAttr(root.raw.attributes, Internal.ATTR_MAX_WORKERS)
    : undefined
  const width = wall > BigInt(0) ? Number(wall) / count : 0
  const buckets = Array.from({ length: count }, () => ({ files: 0, phases: new Map<string, number>() }))
  const totals = new Map<string, { nanos: bigint; files: Set<number> }>()
  const workers = new Set<number>()
  let spawned = 0
  let busy = BigInt(0)

  const spread = (start: bigint, end: bigint, add: (bucket: typeof buckets[number], share: number) => void) => {
    if (width === 0 || end <= start) return
    const from = Number(start - startNanos)
    const to = Number(end - startNanos)
    const first = Math.max(0, Math.floor(from / width))
    const last = Math.min(count - 1, Math.floor(to / width))
    for (let i = first; i <= last; i++) {
      const overlap = Math.min(to, (i + 1) * width) - Math.max(from, i * width)
      if (overlap > 0) add(buckets[i], overlap / width)
    }
  }

  const cpuByWorker = new Map<number, number>()
  for (const file of files) {
    busy += file.durationNanos
    const worker = workerOf(file)
    if (worker !== undefined) workers.add(worker)
    if (worker !== undefined && findAttribute(file.raw.attributes, Internal.ATTR_CPU) !== undefined) {
      const total = intAttr(file.raw.attributes, Internal.ATTR_CPU_BEFORE) +
        intAttr(file.raw.attributes, Internal.ATTR_CPU)
      cpuByWorker.set(worker, Math.max(cpuByWorker.get(worker) ?? 0, total))
    }
    spread(file.startNanos, file.endNanos, (bucket, share) => {
      bucket.files += share
    })
    for (const { phase, segments } of phaseSegments(index, file)) {
      if (phase === Internal.PHASE_SPAWN) spawned++
      const nanos = sumSegments(segments)
      if (nanos === BigInt(0) && phase === "other") continue
      let total = totals.get(phase)
      if (total === undefined) {
        total = { nanos: BigInt(0), files: new Set() }
        totals.set(phase, total)
      }
      total.nanos += nanos
      total.files.add(file.position)
      for (const [start, end] of segments) {
        spread(start, end, (bucket, share) => {
          bucket.phases.set(phase, (bucket.phases.get(phase) ?? 0) + share)
        })
      }
    }
  }

  const phases = Array.from(totals, ([name, total]): PhaseRow => ({
    name,
    ms: nanosToMs(total.nanos),
    files: total.files.size,
    share: busy === BigInt(0) ? 0 : round2(Number(total.nanos) / Number(busy))
  })).sort((a, b) => b.ms - a.ms || (a.name < b.name ? -1 : 1))

  return {
    wallMs: nanosToMs(wall),
    ...(maxWorkers === undefined ? undefined : { maxWorkers }),
    files: files.length,
    workers: workers.size,
    spawned,
    busyMs: nanosToMs(busy),
    ...(maxWorkers === undefined ? undefined : {
      idleMs: Math.max(0, round2(nanosToMs(wall) * maxWorkers - nanosToMs(busy)))
    }),
    ...(cpuByWorker.size === 0 ? undefined : {
      cpuMs: round2(Array.from(cpuByWorker.values()).reduce((a, b) => a + b, 0))
    }),
    phases,
    buckets: width === 0 ? [] : buckets.map((bucket, i): TimelineBucket => ({
      startMs: round2(i * width / 1_000_000),
      endMs: round2((i + 1) * width / 1_000_000),
      files: round2(bucket.files),
      phases: Object.fromEntries(
        Array.from(bucket.phases).filter(([, value]) => round2(value) > 0).map((
          [name, value]
        ) => [name, round2(value)])
      )
    }))
  }
}

const fileRow = (run: RunIndex, file: IndexedSpan): RunFileRow => {
  const phases: Record<string, number> = {}
  for (const { phase, segments } of phaseSegments(run.index, file)) {
    const nanos = sumSegments(segments)
    if (nanos === BigInt(0) && phase === "other") continue
    phases[phase] = round2((phases[phase] ?? 0) + nanosToMs(nanos))
  }
  const attributes = file.raw.attributes
  const worker = workerOf(file)
  const text = (key: string) => {
    const value = findAttribute(attributes, key)?.stringValue
    return typeof value === "string" ? value : undefined
  }
  const filePath = text(Internal.ATTR_TEST_FILE)
  const project = text(Internal.ATTR_TEST_PROJECT)
  const fetches = findAttribute(attributes, Internal.ATTR_FETCHES)
  return {
    position: file.position,
    job: intAttr(attributes, Internal.ATTR_JOB),
    ...(filePath === undefined ? undefined : { file: filePath }),
    ...(project === undefined ? undefined : { project }),
    ...(worker === undefined ? undefined : {
      worker,
      filesBefore: intAttr(attributes, Internal.ATTR_WORKER_FILES_BEFORE)
    }),
    startMs: nanosToMs(file.startNanos - run.startNanos),
    endMs: nanosToMs(file.endNanos - run.startNanos),
    durationMs: nanosToMs(file.durationNanos),
    status: file.status,
    phases,
    ...(findAttribute(attributes, Internal.ATTR_CPU) === undefined ? undefined : {
      cpuMs: round2(intAttr(attributes, Internal.ATTR_CPU))
    }),
    ...(findAttribute(attributes, Internal.ATTR_RSS) === undefined ? undefined : {
      rss: intAttr(attributes, Internal.ATTR_RSS)
    }),
    ...(findAttribute(attributes, Internal.ATTR_MAX_RSS) === undefined ? undefined : {
      maxRss: intAttr(attributes, Internal.ATTR_MAX_RSS)
    }),
    ...(fetches === undefined ? undefined : {
      fetches: intAttr(attributes, Internal.ATTR_FETCHES),
      fetchMs: round2(intAttr(attributes, Internal.ATTR_FETCH_TIME)),
      fetchBytes: intAttr(attributes, Internal.ATTR_FETCH_BYTES),
      fetchModules: intAttr(attributes, Internal.ATTR_FETCH_MODULES)
    })
  }
}

/**
 * The files of a run from its trace ({@link runTrace}), each with its worker
 * and its time by phase ({@link RunFileRow}), the first `limit` (20 by
 * default) in the `order` asked for.
 *
 * **Details**
 *
 * `order` is `"duration"` (the longest first, the default), `"start"` (in the
 * order they started), `"end"` (the last to end first: the tail of the run),
 * or the name of a phase (the longest in it first), such as `"acquire"` for
 * the files that waited longest for a worker, or `"load"`. `worker` keeps
 * the files of one worker, so `{ worker: 3, order: "start" }` is the chain of
 * files it ran.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const runFiles = (
  telemetry: Telemetry,
  options?: {
    readonly limit?: number | undefined
    readonly order?: string | undefined
    readonly worker?: number | undefined
  }
): RunFilesResult => {
  const run = indexRun(telemetry)
  const order = options?.order ?? "duration"
  const limit = options?.limit ?? 20
  const rows = run.files
    .filter((file) => options?.worker === undefined || workerOf(file) === options.worker)
    .map((file) => fileRow(run, file))
  const key = (row: RunFileRow): number =>
    order === "duration"
      ? row.durationMs
      : order === "start"
      ? -row.startMs
      : order === "end"
      ? row.endMs
      : row.phases[order] ?? 0
  rows.sort((a, b) => key(b) - key(a) || a.job - b.job)
  const kept = limit <= 0 ? [] : rows.slice(0, limit)
  return { rows: kept, total: rows.length, omitted: rows.length - kept.length }
}

/**
 * The workers of a run from its trace ({@link runTrace}), in the order they
 * were spawned, the first `limit` (50 by default): how many files each ran,
 * how long it took to spawn, and how long it was busy and idle
 * ({@link RunWorkerRow}). {@link runFiles} with `worker` lists its files.
 *
 * @stability unstable
 * @category queries
 * @since 4.3.0
 */
export const runWorkers = (
  telemetry: Telemetry,
  options?: {
    readonly limit?: number | undefined
  }
): RunWorkersResult => {
  const run = indexRun(telemetry)
  const limit = options?.limit ?? 50
  const byWorker = new Map<number, Array<IndexedSpan>>()
  for (const file of run.files) {
    const worker = workerOf(file)
    if (worker === undefined) continue
    const list = byWorker.get(worker)
    if (list === undefined) byWorker.set(worker, [file])
    else list.push(file)
  }
  const rows = Array.from(byWorker, ([worker, files]): RunWorkerRow => {
    let busy = BigInt(0)
    let start = files[0].startNanos
    let end = files[0].endNanos
    let spawn: bigint | undefined
    let reason: string | undefined
    let evicted: number | undefined
    let cpu: number | undefined
    let maxRss: number | undefined
    for (const file of files) {
      const attributes = file.raw.attributes
      if (findAttribute(attributes, Internal.ATTR_CPU) !== undefined) {
        const total = intAttr(attributes, Internal.ATTR_CPU_BEFORE) + intAttr(attributes, Internal.ATTR_CPU)
        if (cpu === undefined || total > cpu) cpu = total
      }
      if (findAttribute(attributes, Internal.ATTR_MAX_RSS) !== undefined) {
        const rss = intAttr(attributes, Internal.ATTR_MAX_RSS)
        if (maxRss === undefined || rss > maxRss) maxRss = rss
      }
      busy += file.durationNanos
      if (file.startNanos < start) start = file.startNanos
      if (file.endNanos > end) end = file.endNanos
      const visit = (node: IndexedSpan) => {
        if (node.raw.name === Internal.PHASE_SPAWN) {
          spawn = (spawn ?? BigInt(0)) + node.durationNanos
          const why = findAttribute(node.raw.attributes, Internal.ATTR_SPAWN_REASON)?.stringValue
          if (typeof why === "string") reason = why
          if (findAttribute(node.raw.attributes, Internal.ATTR_SPAWN_EVICTED) !== undefined) {
            evicted = intAttr(node.raw.attributes, Internal.ATTR_SPAWN_EVICTED)
          }
        }
        for (const child of node.children) visit(run.index.spans[child])
      }
      visit(file)
    }
    return {
      worker,
      files: files.length,
      ...(spawn === undefined ? undefined : { spawnMs: nanosToMs(spawn) }),
      ...(reason === undefined ? undefined : { spawnReason: reason }),
      ...(evicted === undefined ? undefined : { evicted }),
      busyMs: nanosToMs(busy),
      startMs: nanosToMs(start - run.startNanos),
      endMs: nanosToMs(end - run.startNanos),
      idleMs: nanosToMs(end - start > busy ? end - start - busy : BigInt(0)),
      ...(cpu === undefined ? undefined : { cpuMs: round2(cpu) }),
      ...(maxRss === undefined ? undefined : { maxRss })
    }
  }).sort((a, b) => a.worker - b.worker)
  const kept = limit <= 0 ? [] : rows.slice(0, limit)
  return { rows: kept, total: rows.length, omitted: rows.length - kept.length }
}

// -----------------------------------------------------------------------------
// Collection
// -----------------------------------------------------------------------------

const enrichResource = (
  resource: OtlpResource.Resource | undefined,
  extra: ReadonlyArray<OtlpResource.KeyValue>
): OtlpResource.Resource => {
  const byKey = new Map<string, OtlpResource.KeyValue>()
  if (resource !== undefined) {
    for (const kv of resource.attributes ?? []) {
      byKey.set(kv.key, kv)
    }
  }
  for (const kv of extra) {
    byKey.set(kv.key, kv)
  }
  return {
    attributes: Array.from(byKey.values()),
    droppedAttributesCount: resource?.droppedAttributesCount ?? 0
  }
}

/**
 * Joins every OTLP trace, log, and metric payload kept in `run` into a single
 * `TraceData`, `LogsData`, and `MetricsData`, enriching each payload's resource
 * with the job's `file` and `project` and any caller-supplied `resource`
 * options (`serviceName`, `serviceVersion`, `attributes`).
 *
 * **When to use**
 *
 * Use to export a recorded `TestReport.Run` to an OpenTelemetry collector or
 * write OTLP JSON Lines files, one per signal.
 *
 * **Details**
 *
 * {@link fibers} has no OTLP form and is left out, and so is the trace of
 * the run itself, which {@link runTrace} joins.
 *
 * @stability unstable
 * @category export
 * @since 4.3.0
 */
export const collect = (
  run: TestReport.Run<TestAnnotation.Encoded>,
  codecFor: RpcSerialization.CodecFor,
  resource?: {
    readonly serviceName?: string | undefined
    readonly serviceVersion?: string | undefined
    readonly attributes?: Record<string, unknown> | undefined
  } | undefined
): Effect.Effect<
  {
    readonly traces: OtlpTracer.TraceData
    readonly logs: OtlpLogger.LogsData
    readonly metrics: OtlpMetrics.MetricsData
  },
  Schema.SchemaError
> =>
  Effect.gen(function*() {
    const resourceSpans: Array<OtlpTracer.ResourceSpan> = []
    const resourceLogs: Array<OtlpLogger.LogsData["resourceLogs"][number]> = []
    const resourceMetrics: Array<OtlpMetrics.MetricsData["resourceMetrics"][number]> = []

    const callerEntries: Record<string, unknown> = {
      ...resource?.attributes,
      ...(resource?.serviceName !== undefined ? { "service.name": resource.serviceName } : undefined),
      ...(resource?.serviceVersion !== undefined ? { "service.version": resource.serviceVersion } : undefined)
    }

    const collectEncoded = Effect.fnUntraced(function*(
      encoded: TestAnnotation.Encoded,
      extraAttributes: ReadonlyArray<OtlpResource.KeyValue>
    ) {
      const tel = yield* of({ annotations: encoded }, codecFor)
      for (const rs of tel.traces.resourceSpans) {
        resourceSpans.push({
          ...rs,
          resource: enrichResource(rs.resource, extraAttributes)
        })
      }
      for (const rl of tel.logs.resourceLogs) {
        resourceLogs.push({
          ...rl,
          resource: enrichResource(rl.resource, extraAttributes)
        })
      }
      for (const rm of tel.metrics.resourceMetrics) {
        resourceMetrics.push({
          ...rm,
          resource: enrichResource(rm.resource, extraAttributes)
        })
      }
    })

    const visitNode = (
      node: TestReport.Node<TestAnnotation.Encoded>,
      extraAttributes: ReadonlyArray<OtlpResource.KeyValue>
    ): Effect.Effect<void, Schema.SchemaError> => {
      switch (node._tag) {
        case "Dynamic":
          return Effect.void
        case "Test":
          return Effect.gen(function*() {
            for (const attempt of node.attempts) {
              yield* collectEncoded(attempt.annotations, extraAttributes)
            }
            yield* collectEncoded(node.annotations, extraAttributes)
          })
        case "Suite":
          return Effect.gen(function*() {
            yield* collectEncoded(node.annotations, extraAttributes)
            for (const child of node.children) {
              yield* visitNode(child, extraAttributes)
            }
          })
      }
    }

    for (const file of run.files) {
      if (file.root === undefined) continue
      const fileEntries: Record<string, unknown> = {
        ...(file.file !== undefined ? { [Internal.ATTR_TEST_FILE]: file.file } : undefined),
        ...(file.project !== undefined ? { [Internal.ATTR_TEST_PROJECT]: file.project } : undefined),
        ...callerEntries
      }
      const extraAttributes = OtlpResource.entriesToAttributes(Object.entries(fileEntries))
      yield* visitNode(file.root, extraAttributes)
    }

    return {
      traces: { resourceSpans },
      logs: { resourceLogs },
      metrics: { resourceMetrics }
    }
  })
