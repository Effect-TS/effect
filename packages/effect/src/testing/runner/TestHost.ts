/**
 * Manages the live test runs of a host (such as the MCP server or a UI):
 * queues runs so one executes at a time, tracks each run's fiber and live
 * `TestReport.Run`, supports waiting with progress callbacks or stopping on
 * failure, cancels running or queued runs cleanly, and persists finished or
 * stopped runs to `TestStore`.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Clock from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as Deferred from "../../Deferred.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import * as FileSystem from "../../FileSystem.ts"
import * as Layer from "../../Layer.ts"
import * as Path from "../../Path.ts"
import * as Random from "../../Random.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import * as Scope from "../../Scope.ts"
import * as Semaphore from "../../Semaphore.ts"
import * as Stream from "../../Stream.ts"
import { makeFailureCounter } from "../internal/eventFailures.ts"
import { makeAccumulator } from "../internal/reportFold.ts"
import { checkLimits } from "../internal/runLimits.ts"
import * as SnapshotCleanup from "../internal/snapshotCleanup.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as TestSnapshot from "../TestSnapshot.ts"
import * as TestConfig from "./TestConfig.ts"
import type * as TestDiscovery from "./TestDiscovery.ts"
import * as TestReport from "./TestReport.ts"
import * as TestRequest from "./TestRequest.ts"
import * as TestRunner from "./TestRunner.ts"
import * as TestStore from "./TestStore.ts"

const liveClock = Clock.Clock.defaultValue()
const liveRandom = Random.Random.defaultValue()

// -----------------------------------------------------------------------------
// Models & errors
// -----------------------------------------------------------------------------

/**
 * Snapshot of a run (live, queued, or stored), along with the ids of any runs
 * ahead of it in the queue when it is queued.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface RunSnapshot {
  readonly id: string
  readonly createdAt: number
  readonly request: TestRequest.Request
  readonly parentRunId?: string | undefined
  readonly recorded?: TestStore.StoredRun["recorded"]
  readonly run: TestReport.Run<TestAnnotation.Encoded>
  readonly behind?: ReadonlyArray<string> | undefined
}

/**
 * Result of starting or queueing a run (`start` / `replay`).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface StartedRun extends RunSnapshot {
  readonly queued: boolean
}

/**
 * Progress snapshot reported to the `onProgress` callback of `wait`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Progress {
  readonly completed: number
  readonly total: number
  readonly failed: number
  readonly message: string
}

/**
 * Options for {@link make} and {@link layer}.
 *
 * **Details**
 *
 * A numeric `maxWorkers` must be a positive safe integer. Invalid limits
 * cause a `RangeError` defect when the host is built.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface HostOptions {
  readonly root: string
  readonly maxWorkers?: number | "unbounded" | undefined
  readonly codecFor?: RpcSerialization.CodecFor | undefined
}

/**
 * Snapshot acceptance summary for one test file.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const FileAcceptedSnapshots = Schema.Struct({
  file: Schema.String,
  accepted: Schema.Number
})

/**
 * Snapshot acceptance summary for one test file.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface FileAcceptedSnapshots extends Schema.Schema.Type<typeof FileAcceptedSnapshots> {}

/**
 * Result of accepting missing and mismatched snapshots recorded in a run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const AcceptSnapshotsResult = Schema.Struct({
  run: Schema.String,
  accepted: Schema.Number,
  files: Schema.Array(FileAcceptedSnapshots)
})

/**
 * Result of accepting missing and mismatched snapshots recorded in a run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface AcceptSnapshotsResult extends Schema.Schema.Type<typeof AcceptSnapshotsResult> {}

/**
 * Obsolete snapshot keys found in one test file.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const FileObsoleteSnapshots = Schema.Struct({
  file: Schema.String,
  keys: Schema.Array(Schema.String)
})

/**
 * Obsolete snapshot keys found in one test file.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface FileObsoleteSnapshots extends Schema.Schema.Type<typeof FileObsoleteSnapshots> {}

/**
 * Result of checking (and optionally removing) obsolete snapshots for a run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const ObsoleteSnapshotsResult = Schema.Struct({
  run: Schema.String,
  total: Schema.Number,
  removed: Schema.Boolean,
  files: Schema.Array(FileObsoleteSnapshots)
})

/**
 * Result of checking (and optionally removing) obsolete snapshots for a run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ObsoleteSnapshotsResult extends Schema.Schema.Type<typeof ObsoleteSnapshotsResult> {}

/**
 * No live or stored run exists with the requested `id`.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class RunNotFoundError extends Schema.TaggedError<RunNotFoundError>(
  "effect/testing/runner/TestHost/RunNotFoundError"
)("RunNotFoundError", {
  id: Schema.String
}) {
  override get message(): string {
    return `no run found with id "${this.id}"; call list_runs to see available runs`
  }
}

/**
 * Errors raised when resolving a request or replay.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export type StartError =
  | Schema.SchemaError
  | TestRequest.UnknownProjectError
  | TestRequest.NoFilesMatchedError
  | TestDiscovery.DiscoveryError
  | TestConfig.ProjectOverlapError

/**
 * Errors raised when starting a replay.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export type ReplayError =
  | RunNotFoundError
  | TestStore.StoreError
  | StartError
  | TestRequest.NothingToReplayError

// -----------------------------------------------------------------------------
// Service
// -----------------------------------------------------------------------------

/**
 * Manages the live and queued test runs of a host, persisting finished and
 * stopped runs to `TestStore`.
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export class TestHost extends Context.Service<TestHost, {
  /** Resolve a request and start it immediately or enqueue it behind the active run. */
  readonly start: (request: TestRequest.Request) => Effect.Effect<StartedRun, StartError>
  /** Replay an earlier run from its recorded jobs and seeds, optionally narrowed. */
  readonly replay: (
    runId: string,
    options?: TestRequest.ReplayOptions
  ) => Effect.Effect<StartedRun, ReplayError>
  /** Return the current snapshot of a live, queued, or stored run. */
  readonly get: (id: string) => Effect.Effect<RunSnapshot, RunNotFoundError | TestStore.StoreError>
  /**
   * Wait for a live run until it ends, stops, reaches the timeout or has
   * a new failure with `stopOnFailure`. Zero polls immediately. Progress
   * runs with the caller's services at most every 250 ms by default and at
   * completion. The deadline requests interruption of an outstanding callback
   * without waiting for uninterruptible work. Stored runs are read directly.
   */
  readonly wait: <R = never>(
    id: string,
    options?: {
      readonly timeout?: Duration.Input | undefined
      readonly stopOnFailure?: boolean | undefined
      readonly onProgress?: ((progress: Progress) => Effect.Effect<void, never, R>) | undefined
      readonly progressIntervalMs?: number | undefined
    }
  ) => Effect.Effect<RunSnapshot, RunNotFoundError | TestStore.StoreError, R>
  /** Stop a running run or remove a queued run from the queue, persisting what it had. */
  readonly cancel: (id: string) => Effect.Effect<RunSnapshot, RunNotFoundError | TestStore.StoreError>
  /** List live, queued, and stored runs, newest first, filtered and paginated. */
  readonly list: (query?: TestStore.ListQuery) => Effect.Effect<TestStore.ListPage, TestStore.StoreError>
  /** Accept missing and mismatched snapshots recorded in a run without re-running tests. */
  readonly acceptSnapshots: (
    id: string,
    options?: { readonly files?: ReadonlyArray<string> | undefined }
  ) => Effect.Effect<AcceptSnapshotsResult, RunNotFoundError | TestStore.StoreError | TestSnapshot.SnapshotError>
  /**
   * Rediscover snapshot owners and optionally remove keys obsolete for every
   * module sharing the baseline. Omitted owners prevent cleanup. Custom
   * snapshot layers must provide a separate store per source path.
   */
  readonly obsoleteSnapshots: (
    id: string,
    options?: { readonly files?: ReadonlyArray<string> | undefined; readonly remove?: boolean | undefined }
  ) => Effect.Effect<ObsoleteSnapshotsResult, RunNotFoundError | TestStore.StoreError | TestSnapshot.SnapshotError>
}>()("effect/testing/runner/TestHost") {}

// -----------------------------------------------------------------------------
// Implementation
// -----------------------------------------------------------------------------

interface ActiveRun {
  readonly id: string
  readonly createdAt: number
  readonly request: TestRequest.Request
  readonly parentRunId?: string | undefined
  readonly recorded?: TestStore.StoredRun["recorded"]
  readonly jobs: ReadonlyArray<TestRunner.Job>
  readonly bail: number | undefined
  readonly report: ReturnType<typeof makeAccumulator>
  failures: number
  version: number
  fiber: Fiber.Fiber<void, never> | undefined
  readonly waiters: Set<Deferred.Deferred<void>>
  done: boolean
}

const makeRunId = (existing: ReadonlyMap<string, ActiveRun>): string => {
  for (;;) {
    const timePart = (liveClock.currentTimeMillisUnsafe() % 1679616).toString(36).padStart(4, "0")
    const randPart = ((liveRandom.nextIntUnsafe() >>> 0) % 1679616).toString(36).padStart(4, "0")
    const id = `${timePart}${randPart}`
    if (!existing.has(id)) return id
  }
}

const wakeAll = (waiters: Set<Deferred.Deferred<void>>): void => {
  if (waiters.size === 0) return
  const snapshot = Array.from(waiters)
  waiters.clear()
  for (const deferred of snapshot) {
    Deferred.doneUnsafe(deferred, Effect.void)
  }
}

const progressOf = (entry: ActiveRun, behind: ReadonlyArray<string> | undefined): Progress => {
  const total = entry.report.current.files.length
  let completed = 0
  let activeLabel: string | undefined
  for (const file of entry.report.current.files) {
    if (file.endedAt !== undefined || file.status === "skipped") {
      completed++
    } else if (activeLabel === undefined && file.status !== "queued") {
      const name = file.file ?? file.id
      const runningTest = TestReport.tests(file).find((test) => test.status === "running")
      activeLabel = runningTest === undefined ? name : `${name} › ${runningTest.labels.join(" › ")}`
    }
  }
  const failed = entry.failures
  if (entry.report.current.status === "queued") {
    const ahead = behind?.length ?? 0
    return {
      completed: 0,
      total,
      failed: 0,
      message: `queued behind ${ahead} ${ahead === 1 ? "run" : "runs"}`
    }
  }
  const failNote = failed > 0 ? ` (${failed} failed)` : ""
  const detail = activeLabel === undefined ? "" : `: ${activeLabel}`
  return {
    completed,
    total,
    failed,
    message: `${completed}/${total} files${failNote}${detail}`
  }
}

const parseCursor = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0
  const parsed = Number(cursor)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
}

const defaultCodecFor = Schema.toCodecJson as RpcSerialization.CodecFor

const toSnapshotError = (error: unknown, path?: string | undefined): TestSnapshot.SnapshotError =>
  error instanceof TestSnapshot.SnapshotError
    ? error
    : new TestSnapshot.SnapshotError({
      message: error instanceof Error ? error.message : String(error),
      ...(path === undefined ? {} : { path }),
      cause: error
    })

const matchFiles = (
  all: ReadonlyArray<TestReport.File<TestAnnotation.Encoded>>,
  filters: ReadonlyArray<string> | undefined
): ReadonlyArray<TestReport.File<TestAnnotation.Encoded>> => {
  if (filters === undefined || filters.length === 0) return all
  const matched = new Set<TestReport.File<TestAnnotation.Encoded>>()
  for (const filter of filters) {
    const exact = all.filter((file) => file.file === filter || file.id === filter)
    const candidates = exact.length > 0
      ? exact
      : all.filter((file) => (file.file ?? file.id).includes(filter) || file.id.includes(filter))
    for (const file of candidates) matched.add(file)
  }
  return all.filter((file) => matched.has(file))
}

const countAcceptable = (
  file: TestReport.File<TestAnnotation.Encoded>,
  codecFor: RpcSerialization.CodecFor | undefined
): Effect.Effect<number, TestSnapshot.SnapshotError> =>
  Effect.gen(function*() {
    const codec = codecFor ?? defaultCodecFor
    let count = 0
    for (const test of TestReport.tests(file)) {
      const items = yield* TestAnnotation.decode(test.annotations, TestSnapshot.results, codec).pipe(
        Effect.mapError((cause) =>
          new TestSnapshot.SnapshotError({
            message: `Failed to decode snapshot results annotation: ${cause.message}`,
            cause
          })
        )
      )
      for (const item of items) {
        if (item.status !== "missing" && item.status !== "mismatched") continue
        if ((item.file !== undefined && item.actualBytes !== undefined) || item.actual !== undefined) {
          count++
        }
      }
    }
    return count
  })

// Race the join so an uninterruptible finalizer cannot extend the budget.
// Fork in the caller's context and interrupt even if the caller is cancelled.
const bounded = <E, R>(effect: Effect.Effect<void, E, R>, ms: number) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkDetach(effect, { startImmediately: true })
      return yield* restore(
        Fiber.join(fiber).pipe(
          Effect.timeout(ms),
          Effect.provideService(Clock.Clock, liveClock)
        )
      ).pipe(Effect.onError(() => Effect.sync(() => fiber.interruptUnsafe())))
    })
  )

/**
 * Builds a scoped {@link TestHost} for `config` and `options`. When the scope
 * closes, queued and running jobs are stopped and saved. Each save gets
 * up to five seconds on the live clock. If an interrupted save has yet to
 * finish, subsequent runs fall back to memory until it settles. The host
 * keeps the latest 100 unsaved runs until shutdown and logs failures.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make = (
  config: TestConfig.Config,
  options: HostOptions
): Effect.Effect<
  TestHost["Service"],
  never,
  Scope.Scope | FileSystem.FileSystem | Path.Path | TestRunner.Workers | TestStore.TestStore
> =>
  Effect.gen(function*() {
    // Stop admission before interrupting the active fiber so it cannot start another run.
    const scope = yield* Scope.make()
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const workers = yield* TestRunner.Workers
    const store = yield* TestStore.TestStore
    const root = path.resolve(options.root)
    const maxWorkers = options.maxWorkers ?? config.maxWorkers ?? workers.capacity
    checkLimits(maxWorkers, config.bail)
    const codecFor = options.codecFor

    const runnerContext = Context.make(TestRunner.Workers, workers).pipe(
      Context.add(FileSystem.FileSystem, fs),
      Context.add(Path.Path, path)
    )

    const active = new Map<string, ActiveRun>()
    const queue: Array<string> = []
    let current: string | undefined = undefined
    let closing = false

    const behindOf = (id: string): ReadonlyArray<string> | undefined => {
      const idx = queue.indexOf(id)
      if (idx === -1) return undefined
      const ahead: Array<string> = []
      if (current !== undefined) ahead.push(current)
      for (let i = 0; i < idx; i++) ahead.push(queue[i])
      return ahead
    }

    const snapshotOf = (entry: ActiveRun): RunSnapshot => {
      const behind = behindOf(entry.id)
      return {
        id: entry.id,
        createdAt: entry.createdAt,
        request: entry.request,
        parentRunId: entry.parentRunId,
        recorded: entry.recorded,
        run: entry.report.snapshot(),
        ...(behind === undefined ? {} : { behind })
      }
    }

    const notify = (entry: ActiveRun): void => {
      entry.version++
      wakeAll(entry.waiters)
    }

    // Hands a run that ended or was stopped to the storage. A run the storage
    // could not keep stays here, so it can still be read, replayed and listed.
    const unsaved: Array<string> = []
    // At most one write can survive a deadline. Serialize concurrent
    // cancellations too, but never queue behind a timed-out writer.
    const writes = yield* Semaphore.make(1)
    let stalled = false
    const persist = Effect.fnUntraced(function*(entry: ActiveRun) {
      if (stalled) {
        return yield* new TestStore.StoreError({ method: "save", id: entry.id, message: "previous save still pending" })
      }
      let writing = false
      const write = writes.withPermit(Effect.suspend(() => {
        const save = store.save({
          id: entry.id,
          createdAt: entry.createdAt,
          request: entry.request,
          parentRunId: entry.parentRunId,
          recorded: entry.recorded,
          run: entry.report.snapshot()
        })
        writing = true
        return save.pipe(
          Effect.provideService(Clock.Clock, liveClock),
          Effect.ensuring(Effect.sync(() => {
            writing = false
            stalled = false
          }))
        )
      }))
      yield* bounded(write, 5000).pipe(Effect.onError(() =>
        Effect.sync(() => {
          if (writing) stalled = true
        })
      ))
    })
    const settle = (entry: ActiveRun): Effect.Effect<void> =>
      Effect.flatMap(
        Effect.exit(persist(entry)),
        (saved) => {
          if (Exit.isSuccess(saved)) {
            active.delete(entry.id)
            return Effect.void
          }
          unsaved.push(entry.id)
          if (unsaved.length > 100) active.delete(unsaved.shift()!)
          return Effect.logWarning(`Unable to persist test run ${entry.id}`, saved.cause)
        }
      )

    const stopQueued = (entry: ActiveRun) =>
      Effect.uninterruptible(Effect.gen(function*() {
        entry.report.stop(liveClock.currentTimeMillisUnsafe())
        yield* settle(entry)
        entry.done = true
        notify(entry)
      }))

    const launchNext = (): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (closing || current !== undefined || queue.length === 0) return Effect.void
        const nextId = queue.shift()!
        const next = active.get(nextId)
        if (next === undefined) return launchNext()
        return launch(next)
      })

    const launch = (entry: ActiveRun): Effect.Effect<void> =>
      Effect.uninterruptible(
        Effect.gen(function*() {
          current = entry.id
          const stream = TestRunner.stream(entry.jobs, {
            maxWorkers,
            bail: entry.bail,
            codecFor
          })
          const failuresOf = makeFailureCounter()
          const body = Effect.interruptible(
            Stream.runForEach(stream, (event) =>
              Effect.sync(() => {
                entry.report.push(event)
                entry.failures += failuresOf(event)
                notify(entry)
              })).pipe(Effect.provide(runnerContext))
          ).pipe(
            Effect.onExit(() =>
              Effect.gen(function*() {
                if (entry.report.current.status !== "ended") {
                  entry.report.stop(liveClock.currentTimeMillisUnsafe())
                }
                yield* settle(entry)
                entry.done = true
                if (current === entry.id) current = undefined
                notify(entry)
                yield* launchNext()
              })
            )
          )
          const fiber = yield* Effect.forkIn(body, scope, { startImmediately: true })
          entry.fiber = fiber
        })
      )

    const enqueue = (
      request: TestRequest.Request,
      jobs: ReadonlyArray<TestRunner.Job>,
      parentRunId?: string
    ): Effect.Effect<StartedRun> =>
      Effect.uninterruptible(Effect.gen(function*() {
        if (closing) return yield* Effect.interrupt
        const id = makeRunId(active)
        const createdAt = liveClock.currentTimeMillisUnsafe()
        const entry: ActiveRun = {
          id,
          createdAt,
          request,
          parentRunId,
          recorded: jobs.map(({ id, project, file, run }) => ({
            id,
            project,
            file,
            select: run?.select,
            seeds: run?.seeds
          })),
          jobs,
          bail: request.bail ?? config.bail,
          report: makeAccumulator(TestReport.queued(jobs)),
          failures: 0,
          version: 0,
          fiber: undefined,
          waiters: new Set(),
          done: false
        }
        active.set(id, entry)
        if (current === undefined && queue.length === 0 && !closing) {
          yield* launch(entry)
          return { ...snapshotOf(entry), queued: false }
        }
        queue.push(id)
        return { ...snapshotOf(entry), queued: true }
      }))

    yield* Effect.addFinalizer(() =>
      Effect.gen(function*() {
        closing = true
        yield* Scope.close(scope, Exit.void)
        for (const queuedId of queue.splice(0)) {
          const entry = active.get(queuedId)
          if (entry !== undefined) yield* stopQueued(entry)
        }
      })
    )

    const get: TestHost["Service"]["get"] = Effect.fnUntraced(function*(id) {
      const live = active.get(id)
      if (live !== undefined) return snapshotOf(live)
      const stored = yield* store.get(id)
      if (stored !== undefined) return stored
      return yield* new RunNotFoundError({ id })
    })

    const start: TestHost["Service"]["start"] = Effect.fnUntraced(function*(request) {
      const jobs = yield* TestRequest.jobs(config, request, { root }).pipe(Effect.provide(runnerContext))
      return yield* enqueue(request, jobs)
    })

    const replay: TestHost["Service"]["replay"] = Effect.fnUntraced(function*(runId, replayOptions) {
      const original = yield* get(runId)
      const plan = yield* TestRequest.replay(config, original.run, {
        root,
        request: original.request,
        recorded: original.recorded,
        replay: replayOptions,
        codecFor
      }).pipe(Effect.provide(runnerContext))
      return yield* enqueue(plan.request, plan.jobs, runId)
    })

    const wait: TestHost["Service"]["wait"] = Effect.fnUntraced(
      function*<R = never>(id: string, waitOptions?: Parameters<typeof wait<R>>[1]) {
        const entry = active.get(id)
        if (entry === undefined) return yield* get(id)
        const stopOnFailure = waitOptions?.stopOnFailure ?? false
        const onProgress = waitOptions?.onProgress
        const progressIntervalMs = waitOptions?.progressIntervalMs ?? 250
        const timeoutMs = waitOptions?.timeout === undefined
          ? undefined
          : Duration.toMillis(Duration.fromInputUnsafe(waitOptions.timeout))
        const deadline = timeoutMs === undefined || !Number.isFinite(timeoutMs)
          ? undefined
          : liveClock.currentTimeMillisUnsafe() + Math.max(0, timeoutMs)

        const baselineFailures = entry.failures
        let lastVersion = entry.version
        let lastProgressAt = 0

        while (!entry.done) {
          if (stopOnFailure && entry.failures > baselineFailures) break
          const remaining = deadline === undefined ? undefined : deadline - liveClock.currentTimeMillisUnsafe()
          if (remaining !== undefined && remaining <= 0) break

          const waiter = Deferred.makeUnsafe<void>()
          entry.waiters.add(waiter)
          const awaited = Deferred.await(waiter)
          const waitStep = remaining === undefined
            ? awaited
            : Effect.timeoutOption(awaited, Duration.millis(remaining)).pipe(
              Effect.provideService(Clock.Clock, liveClock)
            )
          yield* Effect.ensuring(
            waitStep,
            Effect.sync(() => {
              entry.waiters.delete(waiter)
            })
          )

          if (onProgress !== undefined && entry.version !== lastVersion) {
            lastVersion = entry.version
            const now = liveClock.currentTimeMillisUnsafe()
            if (entry.done || now - lastProgressAt >= progressIntervalMs) {
              lastProgressAt = now
              const send = Effect.ignore(onProgress(progressOf(entry, behindOf(entry.id))))
              if (deadline === undefined) yield* send
              else if (now < deadline) {
                yield* Effect.ignore(bounded(send, deadline - now))
              }
            }
          }
        }

        return snapshotOf(entry)
      }
    )

    const cancel: TestHost["Service"]["cancel"] = Effect.fnUntraced(function*(id) {
      const entry = active.get(id)
      if (entry === undefined) return yield* get(id)

      const queueIdx = queue.indexOf(id)
      if (queueIdx !== -1) {
        queue.splice(queueIdx, 1)
        yield* stopQueued(entry)
        return snapshotOf(entry)
      }

      if (entry.fiber !== undefined) {
        yield* Fiber.interrupt(entry.fiber)
      }
      return snapshotOf(entry)
    })

    const list: TestHost["Service"]["list"] = Effect.fnUntraced(function*(query) {
      const now = liveClock.currentTimeMillisUnsafe()
      const byId = new Map<string, TestStore.RunSummary>()
      // A run can leave active after the store took its snapshot. Keep a
      // reference across the read and prefer committed summaries on overlap.
      const live = Array.from(active.values())
      for (const stored of yield* store.list()) {
        byId.set(stored.id, stored)
      }
      for (const entry of live) {
        if (byId.has(entry.id)) continue
        byId.set(entry.id, TestStore.summaryOf({ ...entry, run: entry.report.current }, { now }))
      }
      let all = Array.from(byId.values())
      all.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      const states = query?.state
      if (states !== undefined && states.length > 0) {
        all = all.filter((item) => states.includes(item.state))
      }
      const limit = Math.min(100, Math.max(1, Math.floor(query?.limit ?? 20)))
      const offset = Math.min(all.length, parseCursor(query?.cursor))
      const items = all.slice(offset, offset + limit)
      const nextOffset = offset + items.length
      const remaining = all.length - nextOffset
      return {
        total: all.length,
        items,
        remaining,
        ...(remaining > 0 ? { nextCursor: String(nextOffset) } : {})
      }
    })

    const acceptSnapshots: TestHost["Service"]["acceptSnapshots"] = Effect.fnUntraced(function*(id, acceptOptions) {
      const snapshot = yield* get(id)
      const files = matchFiles(snapshot.run.files, acceptOptions?.files)
      let totalAccepted = 0
      const acceptedFiles: Array<FileAcceptedSnapshots> = []
      for (const file of files) {
        const count = yield* countAcceptable(file, codecFor)
        if (count === 0) continue
        const layer = yield* TestConfig.snapshotLayer(config, file, { root }).pipe(Effect.provide(runnerContext))
        const acceptEffect = TestSnapshot.accept(file, { codecFor })
        yield* (
          layer === undefined
            ? acceptEffect
            : acceptEffect.pipe(Effect.provide(layer))
        ).pipe(
          Effect.provideService(TestSnapshot.Store, TestSnapshot.Store.defaultValue()),
          Effect.mapError((error) => toSnapshotError(error, file.file ?? file.id))
        )
        totalAccepted += count
        acceptedFiles.push({ file: file.file ?? file.id, accepted: count })
      }
      return { run: snapshot.id, accepted: totalAccepted, files: acceptedFiles }
    })

    const obsoleteSnapshots: TestHost["Service"]["obsoleteSnapshots"] = Effect.fnUntraced(
      function*(id, obsoleteOptions) {
        const snapshot = yield* get(id)
        const files = matchFiles(snapshot.run.files, obsoleteOptions?.files)
        const remove = obsoleteOptions?.remove === true
        let total = 0
        const obsoleteFiles: Array<FileObsoleteSnapshots> = []
        if (files.length === 0) return { run: id, total, removed: remove, files: [] }
        const jobs = yield* TestConfig.jobs(config, { root, skipRegressions: true }).pipe(
          Effect.provide(runnerContext),
          Effect.mapError((error) => toSnapshotError(error))
        )
        const groups = yield* SnapshotCleanup.groups(config, root, jobs, files).pipe(Effect.provide(runnerContext))
        for (const group of groups) {
          const file = group.files[0]
          const keys = yield* SnapshotCleanup.obsolete(group, remove, codecFor).pipe(
            Effect.mapError((error) => toSnapshotError(error, file.file ?? file.id))
          )
          if (keys.length > 0) {
            total += keys.length
            obsoleteFiles.push({ file: file.file ?? file.id, keys: [...keys] })
          }
        }
        return { run: snapshot.id, total, removed: remove, files: obsoleteFiles }
      }
    )

    return TestHost.of({ start, replay, get, wait, cancel, list, acceptSnapshots, obsoleteSnapshots })
  })

/**
 * Provides a scoped {@link TestHost} layer for `config` and `options`.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = (
  config: TestConfig.Config,
  options: HostOptions
): Layer.Layer<
  TestHost,
  never,
  FileSystem.FileSystem | Path.Path | TestRunner.Workers | TestStore.TestStore
> => Layer.effect(TestHost, make(config, options))
