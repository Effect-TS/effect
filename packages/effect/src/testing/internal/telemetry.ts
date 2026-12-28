import * as Cause from "../../Cause.ts"
import * as Clock from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import * as FiberDiagnostics from "../../FiberDiagnostics.ts"
import * as Logger from "../../Logger.ts"
import * as Metric from "../../Metric.ts"
import { finishSpan, makeOtlpSpan, SpanImpl } from "../../observability/internal/otlpSpan.ts"
import * as OtlpLogger from "../../observability/OtlpLogger.ts"
import * as OtlpMetrics from "../../observability/OtlpMetrics.ts"
import * as OtlpResource from "../../observability/OtlpResource.ts"
import type * as OtlpTracer from "../../observability/OtlpTracer.ts"
import * as Tracer from "../../Tracer.ts"
import * as Version from "../../Version.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import type * as TestClock from "../TestClock.ts"
import * as Fibers from "./fibers.ts"
import { failureFields } from "./inspection.ts"

export const MAX_SPANS = 2000
export const MAX_LOGS = 2000
export const MAX_FIBERS = 2000
// as the OpenTelemetry SDK's default limit
export const MAX_SPAN_EVENTS = 128

export const ATTR_TEST_ID = "effect.test.id"
export const ATTR_TEST_ATTEMPT = "effect.test.attempt"
export const ATTR_TEST_FILE = "effect.test.file"
export const ATTR_TEST_PROJECT = "effect.test.project"
export const ATTR_DROPPED_SPANS = "effect.test.dropped_spans"
export const ATTR_DROPPED_LOGS = "effect.test.dropped_logs"
export const ATTR_TIMED_OUT = "effect.test.timed_out"
export const ATTR_TEST_CLOCK_START = "effect.test_clock.start_time_unix_nano"
export const ATTR_TEST_CLOCK_END = "effect.test_clock.end_time_unix_nano"
export const ATTR_TEST_CLOCK_TIME = "effect.test_clock.time_unix_nano"

// The trace of a run of files, made on the host (`internal/runTrace.ts`): a
// root span for the run, a span per file beneath it, and the phases of each
// file beneath that
export const SPAN_RUN = "run"
export const SPAN_FILE = "file"
// building the layers of a job's workers and loader, once per run, which the
// first file of each waits for
export const PHASE_LAYERS = "layers"
export const PHASE_SNAPSHOTS = "snapshots"
export const PHASE_LOAD = "load"
export const PHASE_ACQUIRE = "acquire"
export const PHASE_SPAWN = "spawn"
// what a worker did before the specs ran, when it did not say how long it
// imported and planned
export const PHASE_START = "start"
export const PHASE_IMPORT = "import"
export const PHASE_PLAN = "plan"
export const PHASE_TESTS = "tests"
// the worker sends the events of the file still on their way to the host
export const PHASE_SEND = "send"
export const PHASE_SETTLE = "settle"
// the worker is closed after its file, or kept for the next one
export const PHASE_RELEASE = "release"

export const ATTR_JOB = "effect.test.job"
export const ATTR_JOBS = "effect.test.jobs"
export const ATTR_MAX_WORKERS = "effect.test.max_workers"
export const ATTR_WORKER = "effect.test.worker"
export const ATTR_WORKER_REUSED = "effect.test.worker.reused"
export const ATTR_WORKER_FILES_BEFORE = "effect.test.worker.files_before"
export const ATTR_FETCHES = "effect.test.fetch.count"
export const ATTR_FETCH_TIME = "effect.test.fetch.time_ms"
export const ATTR_FETCH_BYTES = "effect.test.fetch.bytes"
export const ATTR_FETCH_MODULES = "effect.test.fetch.modules"
// why a worker was spawned for a file: "isolate" (the file runs on a fresh
// worker) or "no idle worker" (none of its kind was free), and the worker
// closed to make room for it, when one was
export const ATTR_SPAWN_REASON = "effect.test.spawn.reason"
export const ATTR_SPAWN_EVICTED = "effect.test.spawn.evicted"
// what the worker's process used, as its platform says (`TestRpc.ResourceUsage`):
// the CPU time of the file, the CPU time the process had used before it, and
// its memory when the file ended
export const ATTR_CPU = "effect.test.cpu_ms"
export const ATTR_CPU_BEFORE = "effect.test.worker.cpu_before_ms"
export const ATTR_RSS = "effect.test.memory.rss"
export const ATTR_MAX_RSS = "effect.test.memory.max_rss"

const liveClock = Clock.Clock.defaultValue()

export const isTestClock = (clock: Clock.Clock): clock is TestClock.TestClock =>
  typeof (clock as Partial<TestClock.TestClock>).adjust === "function" &&
  typeof (clock as Partial<TestClock.TestClock>).setTime === "function" &&
  typeof (clock as Partial<TestClock.TestClock>).stateUnsafe === "function"

export interface RingBuffer<A> {
  push(item: A): void
  pushAll(items: ReadonlyArray<A>): void
  addDropped(count: number): void
  toArray(): Array<A>
  readonly dropped: number
  readonly size: number
}

class CaptureBuffer<A> implements RingBuffer<A> {
  private readonly capacity: number
  private readonly items: Array<A> = []
  private head = 0
  dropped = 0

  constructor(capacity: number) {
    this.capacity = capacity
  }

  push(item: A) {
    if (this.items.length < this.capacity) {
      this.items.push(item)
    } else {
      this.items[this.head] = item
      this.head = (this.head + 1) % this.capacity
      this.dropped++
    }
  }

  pushAll(more: ReadonlyArray<A>) {
    for (let i = 0; i < more.length; i++) this.push(more[i])
  }

  addDropped(count: number) {
    this.dropped += count
  }

  toArray() {
    if (this.head === 0) return this.items.slice()
    return [...this.items.slice(this.head), ...this.items.slice(0, this.head)]
  }

  get size() {
    return this.items.length
  }
}

export const makeRingBuffer = <A>(capacity: number): RingBuffer<A> => new CaptureBuffer(capacity)

class DeferredBuffer<A> implements RingBuffer<A> {
  private readonly capacity: number
  private buffer: RingBuffer<A> | undefined

  private get(): RingBuffer<A> {
    return this.buffer ??= makeRingBuffer(this.capacity)
  }

  constructor(capacity: number) {
    this.capacity = capacity
  }

  push(item: A): void {
    this.get().push(item)
  }

  pushAll(items: ReadonlyArray<A>): void {
    this.get().pushAll(items)
  }

  addDropped(count: number): void {
    this.get().addDropped(count)
  }

  toArray(): Array<A> {
    return this.buffer?.toArray() ?? []
  }

  get dropped(): number {
    return this.buffer?.dropped ?? 0
  }

  get size(): number {
    return this.buffer?.size ?? 0
  }
}

const makeDeferredBuffer = <A>(capacity: number): RingBuffer<A> => new DeferredBuffer(capacity)

// Cause.prettyErrors reads arbitrary properties. Export only the safe
// assertion fields, keeping the user's original error in the span and result.
const prepareCause = (cause: Cause.Cause<unknown>) =>
  Cause.fromReasons(cause.reasons.map((reason) => {
    if (reason._tag === "Interrupt") return reason
    const value = reason._tag === "Fail" ? reason.error : reason.defect
    if (!(value instanceof Error)) return reason
    const fields = failureFields(value)
    if (!fields.assertion) return reason
    const error = { name: fields.name, message: fields.message ?? "Assertion failed", stack: fields.stack }
    return (reason._tag === "Fail" ? Cause.makeFailReason(error) : Cause.makeDieReason(error))
      .annotate(Cause.reasonAnnotations(reason))
  }))

export const exportSpan = (span: SpanImpl) => makeOtlpSpan(span, prepareCause)

interface CaptureState {
  readonly open: Set<CapturedSpan>
  readonly record: (span: CapturedSpan) => void
  closed: boolean
}

// One span holds both the live OTLP state and the test-clock timestamps.
// A span retained by a test releases its clock and capture when it ends.
class CapturedSpan extends SpanImpl {
  #state: CaptureState | undefined
  #clock: TestClock.TestClock | undefined
  readonly #start: bigint
  #end: bigint | undefined
  #events = 0

  constructor(options: Parameters<Tracer.Tracer["span"]>[0], state: CaptureState) {
    super({ ...options, startTime: liveClock.currentTimeNanosUnsafe() })
    this.#state = state
    const clock = Fiber.getCurrent()?.getRef(Clock.Clock)
    this.#clock = clock !== undefined && isTestClock(clock) ? clock : undefined
    this.#start = options.startTime
    state.open.add(this)
  }

  override end = (endTime: bigint, exit: Exit.Exit<unknown, unknown>): void => {
    if (this.#state === undefined || this.#state.closed) return
    this.#state.open.delete(this)
    this.#record(liveClock.currentTimeNanosUnsafe(), endTime, exit)
  }

  override attribute = (key: string, value: unknown): void => {
    if (this.#state?.closed === false) super.attribute(key, value)
  }

  override event = (name: string, _startTime: bigint, attributes?: Record<string, unknown>): void => {
    if (this.#state?.closed !== false || this.#events++ >= MAX_SPAN_EVENTS) return
    super.event(name, liveClock.currentTimeNanosUnsafe(), attributes)
  }

  override addLinks = (links: ReadonlyArray<Tracer.SpanLink>): void => {
    if (this.#state?.closed === false) super.addLinks(links)
  }

  close(now: bigint, markTimedOut: boolean): void {
    if (markTimedOut) super.attribute(ATTR_TIMED_OUT, true)
    this.#record(now, this.#clock?.currentTimeNanosUnsafe() ?? now, Exit.interrupt(0))
  }

  #record(liveEnd: bigint, testEnd: bigint, exit: Exit.Exit<unknown, unknown>): void {
    if (this.#state === undefined || !finishSpan(this, liveEnd, exit)) return
    const { record } = this.#state
    if (this.#clock !== undefined) this.#end = testEnd
    this.#state = undefined
    this.#clock = undefined
    record(this)
  }

  toOtlp(): OtlpTracer.OtlpSpan {
    const span = exportSpan(this)
    return {
      ...span,
      attributes: this.#end !== undefined ?
        [
          ...span.attributes,
          { key: ATTR_TEST_CLOCK_START, value: OtlpResource.unknownToAttributeValue(this.#start) },
          { key: ATTR_TEST_CLOCK_END, value: OtlpResource.unknownToAttributeValue(this.#end) }
        ] :
        span.attributes,
      droppedEventsCount: Math.max(0, this.#events - MAX_SPAN_EVENTS)
    }
  }
}

export interface SpanCapture {
  readonly tracer: Tracer.Tracer
  readonly buffer: RingBuffer<OtlpTracer.OtlpSpan>
  readonly closeOpen: (now: bigint, markTimedOut: boolean) => void
  readonly isClosed: () => boolean
}

export interface LazySpanCapture extends SpanCapture {
  readonly materialize: (root?: SpanImpl) => void
  readonly discard: () => void
}

export const makeLazySpanCapture = (): LazySpanCapture => {
  const buffer = makeDeferredBuffer<OtlpTracer.OtlpSpan>(MAX_SPANS)
  let ended: RingBuffer<CapturedSpan> | undefined
  let rootMaterialized = false
  return {
    ...makeCapture(buffer, (span) => (ended ??= makeRingBuffer(MAX_SPANS)).push(span)),
    discard() {
      ended = undefined
    },
    materialize(root) {
      if (ended) {
        buffer.addDropped(ended.dropped)
        for (const span of ended.toArray()) buffer.push(span.toOtlp())
        ended = undefined
      }
      if (root !== undefined && !rootMaterialized) {
        buffer.push(exportSpan(root))
        rootMaterialized = true
      }
    }
  }
}

export const makeSpanCapture = (
  buffer: RingBuffer<OtlpTracer.OtlpSpan> = makeRingBuffer(MAX_SPANS)
): SpanCapture => makeCapture(buffer, (span) => buffer.push(span.toOtlp()))

const makeCapture = (
  buffer: RingBuffer<OtlpTracer.OtlpSpan>,
  record: CaptureState["record"]
): SpanCapture => {
  const state: CaptureState = { record, open: new Set(), closed: false }
  return {
    tracer: Tracer.make({
      span(options) {
        if (state.closed) return Tracer.nativeTracer.span(options)
        if (!options.sampled) return new SpanImpl({ ...options, startTime: liveClock.currentTimeNanosUnsafe() })
        return new CapturedSpan(options, state)
      }
    }),
    buffer,
    closeOpen(now, markTimedOut) {
      if (state.closed) return
      state.closed = true
      if (state.open.size === 0) return
      // End children before parents so ancestors stay at the tail of the ring buffer.
      const remaining = Array.from(state.open).reverse()
      state.open.clear()
      for (const span of remaining) span.close(now, markTimedOut)
    },
    isClosed: () => state.closed
  }
}

export interface LogCapture {
  readonly logger: Logger.Logger<unknown, void>
  readonly buffer: RingBuffer<OtlpLogger.LogRecord>
  readonly close: () => void
}

export const makeLogCapture = (
  buffer: RingBuffer<OtlpLogger.LogRecord> = makeDeferredBuffer(MAX_LOGS)
): LogCapture => {
  let closed = false
  let format: Logger.Logger<unknown, OtlpLogger.LogRecord> | undefined
  const logger = Logger.make<unknown, void>((options) => {
    if (closed) return
    format ??= OtlpLogger.format()
    const record = format.log(options)
    const clock = options.fiber.getRef(Clock.Clock)
    // OTLP observes the fiber's clock. Reports use live timestamps for
    // correlation and retain simulated time as a separate attribute.
    if (clock !== liveClock) record.observedTimeUnixNano = String(liveClock.currentTimeNanosUnsafe())
    if (isTestClock(clock)) {
      record.timeUnixNano = record.observedTimeUnixNano
      record.attributes.push({
        key: ATTR_TEST_CLOCK_TIME,
        value: OtlpResource.unknownToAttributeValue(clock.currentTimeNanosUnsafe())
      })
    }
    buffer.push(record)
  })

  return {
    logger,
    buffer,
    close() {
      closed = true
    }
  }
}

export interface ResourceIdentity {
  readonly kind: "attempt" | "suite"
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly attempt?: number | undefined
}

export const makeResource = (
  identity: ResourceIdentity,
  extra?: Record<string, unknown> | undefined
): OtlpResource.Resource => {
  const attributes: Record<string, unknown> = {}
  if (identity.kind === "attempt") {
    attributes["test.case.name"] = identity.labels.join(" › ")
    if (identity.labels.length > 1) {
      attributes["test.suite.name"] = identity.labels.slice(0, -1).join(" › ")
    }
    attributes[ATTR_TEST_ID] = identity.id
    if (identity.attempt !== undefined) {
      attributes[ATTR_TEST_ATTEMPT] = identity.attempt
    }
  } else {
    if (identity.labels.length > 0) {
      attributes["test.suite.name"] = identity.labels.join(" › ")
    }
    attributes[ATTR_TEST_ID] = identity.id
  }
  if (extra !== undefined) {
    Object.assign(attributes, extra)
  }
  return OtlpResource.make({ attributes })
}

const compareNanos = (a: string, b: string): number => {
  const ba = BigInt(a)
  const bb = BigInt(b)
  return ba < bb ? -1 : ba > bb ? 1 : 0
}

export const orderSpansTree = (spans: ReadonlyArray<OtlpTracer.OtlpSpan>): Array<OtlpTracer.OtlpSpan> => {
  if (spans.length <= 1) return spans.slice()
  const keyOf = (traceId: string, spanId: string) => `${traceId}:${spanId}`
  const present = new Set<string>()
  for (const span of spans) {
    present.add(keyOf(span.traceId, span.spanId))
  }
  const roots: Array<OtlpTracer.OtlpSpan> = []
  const childrenByParent = new Map<string, Array<OtlpTracer.OtlpSpan>>()
  for (const span of spans) {
    const parentKey = span.parentSpanId !== undefined ? keyOf(span.traceId, span.parentSpanId) : undefined
    if (parentKey === undefined || !present.has(parentKey)) {
      roots.push(span)
    } else {
      let list = childrenByParent.get(parentKey)
      if (list === undefined) {
        list = []
        childrenByParent.set(parentKey, list)
      }
      list.push(span)
    }
  }
  roots.sort((a, b) => compareNanos(a.startTimeUnixNano, b.startTimeUnixNano))
  for (const children of childrenByParent.values()) {
    children.sort((a, b) => compareNanos(a.startTimeUnixNano, b.startTimeUnixNano))
  }
  const ordered: Array<OtlpTracer.OtlpSpan> = []
  const visited = new Set<string>()
  const visit = (span: OtlpTracer.OtlpSpan) => {
    const k = keyOf(span.traceId, span.spanId)
    if (visited.has(k)) return
    visited.add(k)
    ordered.push(span)
    const children = childrenByParent.get(k)
    if (children !== undefined) {
      for (const child of children) {
        visit(child)
      }
    }
  }
  for (const root of roots) {
    visit(root)
  }
  return ordered
}

const effectScope = (): OtlpTracer.ScopeSpan["scope"] => ({
  name: "effect",
  version: Version.getCurrentVersion()
})

export const makeTraceData = (
  spans: ReadonlyArray<OtlpTracer.OtlpSpan>,
  identity: ResourceIdentity,
  droppedSpans: number
): OtlpTracer.TraceData => ({
  resourceSpans: [{
    resource: makeResource(
      identity,
      droppedSpans > 0 ? { [ATTR_DROPPED_SPANS]: droppedSpans } : undefined
    ),
    scopeSpans: [{
      scope: effectScope(),
      spans: orderSpansTree(spans)
    }]
  }]
})

export const makeLogsData = (
  logRecords: ReadonlyArray<OtlpLogger.LogRecord>,
  identity: ResourceIdentity,
  droppedLogs: number
): OtlpLogger.LogsData => ({
  resourceLogs: [{
    resource: makeResource(
      identity,
      droppedLogs > 0 ? { [ATTR_DROPPED_LOGS]: droppedLogs } : undefined
    ),
    scopeLogs: [{
      scope: effectScope(),
      logRecords: logRecords.slice()
    }]
  }]
})

export interface FiberEntry extends TestAnnotation.LeakedFiber {
  readonly parent?: number
  readonly span?: string
}

export interface FiberSnapshot {
  readonly fibers: ReadonlyArray<FiberEntry>
  readonly dropped: number
}

// The live fibers `diagnostics` sees, the first `MAX_FIBERS` in start order,
// each with the id of the span it is in when that span is one of `spanIds`
export const snapshotFibers = (
  diagnostics: FiberDiagnostics.FiberDiagnostics,
  spanIds: ReadonlySet<string>
): FiberSnapshot => {
  const states = FiberDiagnostics.snapshotUnsafe(diagnostics)
  const fibers: Array<FiberEntry> = []
  for (let i = 0; i < states.length && i < MAX_FIBERS; i++) {
    const entry = states[i]
    const span = entry.fiber.cache.span
    fibers.push({
      ...Fibers.describe(entry),
      ...(entry.parent !== undefined ? { parent: entry.parent.id } : undefined),
      ...(span !== undefined && span._tag === "Span" && spanIds.has(span.spanId) ? { span: span.spanId } : undefined)
    })
  }
  return { fibers, dropped: states.length - fibers.length }
}

export const spanIdsOf = (
  buffers: ReadonlyArray<RingBuffer<OtlpTracer.OtlpSpan>>,
  roots: ReadonlyArray<Tracer.Span>
): Set<string> => {
  const ids = new Set<string>()
  for (const buffer of buffers) {
    for (const span of buffer.toArray()) ids.add(span.spanId)
  }
  for (const root of roots) ids.add(root.spanId)
  return ids
}

export const makeMetricsData = (
  registry: Metric.MetricRegistry,
  identity: ResourceIdentity,
  startTimeUnixNano: bigint,
  timeUnixNano: bigint
): OtlpMetrics.MetricsData | undefined => {
  if (registry.size === 0) return undefined
  // Finalization is synchronous and runs after the attempt's services have
  // been restored. Snapshot exactly its registry at the recorded end time.
  const clock: Clock.Clock = Object.create(liveClock, {
    currentTimeNanosUnsafe: { value: () => timeUnixNano }
  })
  const services = Context.add(Context.make(Metric.MetricRegistry, registry), Clock.Clock, clock)
  const metrics = Effect.runSyncWith(services)(OtlpMetrics.snapshot({ startTime: startTimeUnixNano }))
  if (metrics.length === 0) return undefined
  // The snapshot owns these records. An absent optional description may
  // be present as undefined, which cannot cross the JSON annotation codec.
  for (const metric of metrics) {
    if (metric.description === undefined) delete metric.description
  }
  return {
    resourceMetrics: [{
      resource: makeResource(identity),
      scopeMetrics: [{
        scope: effectScope(),
        metrics
      }]
    }]
  }
}
