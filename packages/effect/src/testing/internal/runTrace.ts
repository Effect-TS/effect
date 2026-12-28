// The trace of a run of files, made on the host: a root span for the run, a
// span per file beneath it, and the phases of each file beneath that. The
// phases a worker runs (importing the file, planning it, running its specs,
// settling what it left) are timed by the worker and reach the host on the
// end of the file's root suite (`phases`), which the host takes off the event
// before the run sees it.
import type * as Cause from "../../Cause.ts"
import * as Clock from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as OtlpResource from "../../observability/OtlpResource.ts"
import * as OtlpTracer from "../../observability/OtlpTracer.ts"
import * as Option from "../../Option.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import type * as Tracer from "../../Tracer.ts"
import * as Version from "../../Version.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as T from "./telemetry.ts"
import * as TestTelemetry from "./telemetryAnnotations.ts"

const liveClock = Clock.Clock.defaultValue()

// -----------------------------------------------------------------------------
// What a worker reports
// -----------------------------------------------------------------------------

// Times on the live clock, in milliseconds with a fraction
const WorkerPhases = Schema.Struct({
  importStart: Schema.Number,
  importEnd: Schema.Number,
  discovered: Schema.optional(Schema.Number),
  rootEnded: Schema.optional(Schema.Number),
  sent: Schema.optional(Schema.Number),
  settled: Schema.optional(Schema.Number),
  fetches: Schema.Number,
  fetchTime: Schema.Number,
  fetchBytes: Schema.Number,
  fetchModules: Schema.Number,
  cpuStart: Schema.optional(Schema.Number),
  cpuEnd: Schema.optional(Schema.Number),
  rss: Schema.optional(Schema.Number),
  maxRss: Schema.optional(Schema.Number)
})

export interface WorkerPhases extends Schema.Schema.Type<typeof WorkerPhases> {}

// Recorded by a worker on the end of a file's root suite, taken off by the host
export const phases: TestAnnotation.TestAnnotation<WorkerPhases | undefined> = TestAnnotation.make(
  "effect/testing/WorkerPhases",
  {
    schema: Schema.UndefinedOr(WorkerPhases),
    initial: undefined,
    combine: (self, that) => that ?? self
  }
)

export const nowMillis = (): number => Number(liveClock.currentTimeNanosUnsafe()) / 1_000_000

const millisToNanos = (millis: number): bigint => BigInt(Math.round(millis * 1_000_000))

// What a worker's host answered for the modules it fetched, counted while a
// file runs on it
export interface Fetches {
  count: number
  millis: number
  bytes: number
  readonly modules: Set<string>
}

export const makeFetches = (): Fetches => ({ count: 0, millis: 0, bytes: 0, modules: new Set() })

export const resetFetches = (fetches: Fetches): void => {
  fetches.count = 0
  fetches.millis = 0
  fetches.bytes = 0
  fetches.modules.clear()
}

// -----------------------------------------------------------------------------
// The host's trace
// -----------------------------------------------------------------------------

const traceData = (
  spans: ReadonlyArray<OtlpTracer.OtlpSpan>,
  attributes: Record<string, unknown>
): OtlpTracer.TraceData => ({
  resourceSpans: [{
    resource: OtlpResource.make({ attributes }),
    scopeSpans: [{
      scope: { name: "effect", version: Version.getCurrentVersion() },
      spans: T.orderSpansTree(spans)
    }]
  }]
})

const encode = (data: OtlpTracer.TraceData, codecFor: RpcSerialization.CodecFor) =>
  Effect.orDie(TestAnnotation.serialize(TestAnnotation.add(TestAnnotation.empty, TestTelemetry.traces, data), codecFor))

const startSpan = (
  tracer: Tracer.Tracer,
  name: string,
  parent: Tracer.AnySpan | undefined,
  startTime: bigint
): Tracer.Span =>
  tracer.span({
    name,
    parent: parent === undefined ? Option.none() : Option.some(parent),
    annotations: Context.empty(),
    links: [],
    startTime,
    kind: "internal",
    root: parent === undefined,
    sampled: true
  })

export interface RunTrace {
  readonly root: Tracer.Span
  readonly file: (job: number, entry: {
    readonly file?: string | undefined
    readonly project?: string | undefined
  }) => FileTrace
  // ends the run's span: its payload, serialized, for `RunEnded`
  readonly end: (codecFor: RpcSerialization.CodecFor) => Effect.Effect<TestAnnotation.Encoded>
}

export const makeRunTrace = (options: {
  readonly jobs: number
  readonly maxWorkers: number | "unbounded"
}): RunTrace => {
  const spans: Array<OtlpTracer.OtlpSpan> = []
  const tracer = OtlpTracer.makeWith({ onEnd: (span) => void spans.push(span) })
  const root = startSpan(tracer, T.SPAN_RUN, undefined, liveClock.currentTimeNanosUnsafe())
  root.attribute(T.ATTR_JOBS, options.jobs)
  if (options.maxWorkers !== "unbounded") root.attribute(T.ATTR_MAX_WORKERS, options.maxWorkers)
  return {
    root,
    file: (job, entry) => makeFileTrace(root, job, entry),
    end: (codecFor) =>
      Effect.suspend(() => {
        root.end(liveClock.currentTimeNanosUnsafe(), Exit.void)
        return encode(traceData(spans, { [T.ATTR_JOBS]: options.jobs }), codecFor)
      })
  }
}

// The worker a file runs on, as the pool of the run knows it
export interface WorkerInfo {
  readonly id: number
  // how many files it ran before this one
  readonly filesBefore: number
  // when and why it was spawned, for the file it was spawned for
  readonly spawned?: {
    readonly start: bigint
    readonly end: bigint
    readonly reason: string
    readonly evicted?: number | undefined
  } | undefined
}

export interface FileTrace {
  readonly span: Tracer.Span
  // runs `effect` as a phase of the file
  readonly phase: <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly worker: (worker: WorkerInfo) => void
  // the worker is asked to run the file now
  readonly sent: () => void
  // an event of the file crossed from its worker: the end of its root suite
  // comes back without what the worker timed
  readonly onEvent: <E>(event: E) => E
  // the file could not run to its end
  readonly fail: (cause: Cause.Cause<unknown>, timedOut: boolean) => void
  // ends every span of the file: its payload, serialized, for `FileEnded`
  readonly end: (codecFor: RpcSerialization.CodecFor) => Effect.Effect<TestAnnotation.Encoded>
}

const makeFileTrace = (
  root: Tracer.Span,
  job: number,
  entry: { readonly file?: string | undefined; readonly project?: string | undefined }
): FileTrace => {
  const spans: Array<OtlpTracer.OtlpSpan> = []
  const tracer = OtlpTracer.makeWith({ onEnd: (span) => void spans.push(span) })
  const span = startSpan(tracer, T.SPAN_FILE, root, liveClock.currentTimeNanosUnsafe())
  span.attribute(T.ATTR_JOB, job)
  if (entry.file !== undefined) span.attribute(T.ATTR_TEST_FILE, entry.file)
  if (entry.project !== undefined) span.attribute(T.ATTR_TEST_PROJECT, entry.project)
  let spawned: WorkerInfo["spawned"]
  let sentAt: bigint | undefined
  let discoveredAt: bigint | undefined
  let reported: unknown
  let failure: { readonly cause: Cause.Cause<unknown>; readonly at: bigint; readonly timedOut: boolean } | undefined

  const closed = (
    name: string,
    parent: Tracer.Span,
    start: bigint,
    end: bigint,
    exit: Exit.Exit<unknown, unknown> = Exit.void
  ): Tracer.Span => {
    const child = startSpan(tracer, name, parent, start)
    if (failure?.timedOut === true && Exit.isFailure(exit)) child.attribute(T.ATTR_TIMED_OUT, true)
    child.end(end, exit)
    return child
  }

  // the span still open when the file failed ends then, with its failure
  const failedExit = (): Exit.Exit<unknown, unknown> =>
    failure === undefined ? Exit.void : Exit.failCause(failure.cause)

  // Whether the times of a worker fit what the host saw: in order, after the
  // file was sent and before it ended, give or take the skew of two clocks. A
  // test that fakes the clock of its process can make them not fit.
  const fits = (reported: WorkerPhases, end: bigint): boolean => {
    if (sentAt === undefined) return false
    const skew = BigInt(1_000_000_000)
    const times = [
      reported.importStart,
      reported.importEnd,
      reported.discovered,
      reported.rootEnded,
      reported.sent,
      reported.settled
    ].flatMap((time) => time === undefined ? [] : [millisToNanos(time)])
    // event times are whole milliseconds of `Date.now()`, samples are not
    const order = BigInt(50_000_000)
    return times.every((time, i) =>
      time >= sentAt! - skew && time <= end + skew && (i === 0 || time >= times[i - 1] - order)
    )
  }

  const workerSpans = Effect.fnUntraced(function*(codecFor: RpcSerialization.CodecFor) {
    const end = failure?.at ?? liveClock.currentTimeNanosUnsafe()
    const decoded = reported === undefined
      ? undefined
      : Option.getOrUndefined(yield* Effect.option(Schema.decodeUnknownEffect(codecFor(phases.schema))(reported)))
    if (decoded !== undefined && fits(decoded, end)) {
      span.attribute(T.ATTR_FETCHES, decoded.fetches)
      span.attribute(T.ATTR_FETCH_TIME, decoded.fetchTime)
      span.attribute(T.ATTR_FETCH_BYTES, decoded.fetchBytes)
      span.attribute(T.ATTR_FETCH_MODULES, decoded.fetchModules)
      if (decoded.cpuStart !== undefined && decoded.cpuEnd !== undefined) {
        span.attribute(T.ATTR_CPU, decoded.cpuEnd - decoded.cpuStart)
        span.attribute(T.ATTR_CPU_BEFORE, decoded.cpuStart)
      }
      if (decoded.rss !== undefined) span.attribute(T.ATTR_RSS, decoded.rss)
      if (decoded.maxRss !== undefined) span.attribute(T.ATTR_MAX_RSS, decoded.maxRss)
      const importEnd = millisToNanos(decoded.importEnd)
      closed(T.PHASE_IMPORT, span, millisToNanos(decoded.importStart), importEnd)
      if (decoded.discovered === undefined) return
      const discovered = millisToNanos(decoded.discovered)
      closed(T.PHASE_PLAN, span, importEnd, discovered)
      if (decoded.rootEnded === undefined) return
      const rootEnded = millisToNanos(decoded.rootEnded)
      closed(T.PHASE_TESTS, span, discovered, rootEnded)
      const sent = decoded.sent === undefined ? rootEnded : millisToNanos(decoded.sent)
      if (decoded.sent !== undefined) closed(T.PHASE_SEND, span, rootEnded, sent)
      if (decoded.settled !== undefined) closed(T.PHASE_SETTLE, span, sent, millisToNanos(decoded.settled))
      return
    }
    // the worker said nothing, as when it died or the file timed out: what
    // the host saw of it
    if (sentAt === undefined) return
    if (discoveredAt === undefined) {
      closed(T.PHASE_START, span, sentAt, end, failedExit())
      return
    }
    closed(T.PHASE_START, span, sentAt, discoveredAt)
    closed(T.PHASE_TESTS, span, discoveredAt, end, failedExit())
  })

  return {
    span,
    phase: (name, effect) =>
      Effect.suspend(() => {
        const start = liveClock.currentTimeNanosUnsafe()
        return Effect.onExit(effect, (exit) =>
          Effect.sync(() => {
            const child = closed(name, span, start, liveClock.currentTimeNanosUnsafe(), exit)
            // a worker spawned for the file was spawned while it was acquired
            if (name === T.PHASE_ACQUIRE && spawned !== undefined) {
              const spawn = startSpan(tracer, T.PHASE_SPAWN, child, spawned.start)
              spawn.attribute(T.ATTR_SPAWN_REASON, spawned.reason)
              if (spawned.evicted !== undefined) spawn.attribute(T.ATTR_SPAWN_EVICTED, spawned.evicted)
              spawn.end(spawned.end, Exit.void)
            }
          }))
      }),
    worker: (worker) => {
      span.attribute(T.ATTR_WORKER, worker.id)
      span.attribute(T.ATTR_WORKER_REUSED, worker.filesBefore > 0)
      span.attribute(T.ATTR_WORKER_FILES_BEFORE, worker.filesBefore)
      spawned = worker.spawned
    },
    sent: () => {
      sentAt = liveClock.currentTimeNanosUnsafe()
    },
    onEvent: <E>(event: E): E => {
      const tagged = event as { readonly _tag: string; readonly annotations?: TestAnnotation.Encoded }
      if (tagged._tag === "Discovered") {
        discoveredAt ??= liveClock.currentTimeNanosUnsafe()
        return event
      }
      if (tagged._tag !== "SuiteEnded" || tagged.annotations === undefined) return event
      if (!Object.hasOwn(tagged.annotations, phases.id)) return event
      const { [phases.id]: value, ...rest } = tagged.annotations
      reported = value
      return { ...tagged, annotations: rest } as E
    },
    fail: (cause, timedOut) => {
      failure ??= { cause, at: liveClock.currentTimeNanosUnsafe(), timedOut }
    },
    end: Effect.fnUntraced(function*(codecFor) {
      yield* workerSpans(codecFor)
      if (failure?.timedOut === true) span.attribute(T.ATTR_TIMED_OUT, true)
      span.end(failure?.at ?? liveClock.currentTimeNanosUnsafe(), failedExit())
      return yield* encode(
        traceData(spans, {
          [T.ATTR_JOB]: job,
          ...(entry.file === undefined ? undefined : { [T.ATTR_TEST_FILE]: entry.file }),
          ...(entry.project === undefined ? undefined : { [T.ATTR_TEST_PROJECT]: entry.project })
        }),
        codecFor
      )
    })
  }
}
