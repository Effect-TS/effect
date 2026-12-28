/**
 * Persistent storage for finished and stopped test runs, keeping each
 * `TestReport.Run` beside the `TestRequest.Request` it was started with.
 *
 * **Details**
 *
 * {@link TestStore} is a service that the caller provides, so where runs live
 * and how many are kept is theirs to choose. {@link layerKeyValueStore}
 * implements it over `KeyValueStore` (`effect/persistence`), so memory,
 * directory, SQL, and browser storage layers work out of the box. Runs are
 * encoded with the run's own codec (`codecFor`, JSON by default), keeping
 * annotation codecs intact.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Layer from "../../Layer.ts"
import * as KeyValueStore from "../../persistence/KeyValueStore.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import * as Semaphore from "../../Semaphore.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"
import * as TestReport from "./TestReport.ts"
import * as TestRequest from "./TestRequest.ts"

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * A persisted test run: its unique `id`, when it was created (`createdAt`),
 * the `TestRequest.Request` it was started with, and the `TestReport.Run`
 * itself.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const StoredRun = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.Number,
  request: TestRequest.Request,
  parentRunId: Schema.optional(Schema.String),
  recorded: Schema.optional(Schema.Array(TestRequest.RecordedJob)),
  run: TestReport.Run
})

/**
 * A persisted test run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface StoredRun extends Schema.Schema.Type<typeof StoredRun> {}

/**
 * Lightweight summary of a run for listing without loading its full tree.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const RunSummary = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.Number,
  state: TestReport.RunStatus,
  counts: TestReport.Counts,
  durationMs: Schema.optional(Schema.Number)
})

/**
 * Lightweight summary of a run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface RunSummary extends Schema.Schema.Type<typeof RunSummary> {}

/**
 * Query for listing runs: filter by run `state`, then page with `limit` and
 * `cursor`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const ListQuery = Schema.Struct({
  state: Schema.optional(
    Schema.Array(TestReport.RunStatus).annotate({ description: "Keep the runs in one of these states." })
  ),
  limit: Schema.optional(Schema.Int.annotate({ description: "How many runs a page has. 20 by default, at most 100." })),
  cursor: Schema.optional(Schema.String.annotate({ description: "The nextCursor of the page before." }))
})

/**
 * Query for listing runs.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ListQuery extends Schema.Schema.Type<typeof ListQuery> {}

/**
 * A bounded page of run summaries.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const ListPage = Schema.Struct({
  total: Schema.Number,
  items: Schema.Array(RunSummary),
  remaining: Schema.Number,
  nextCursor: Schema.optional(Schema.String)
})

/**
 * A bounded page of run summaries.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ListPage extends Schema.Schema.Type<typeof ListPage> {}

/**
 * Derives a {@link RunSummary} from a run record (live or stored).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const summaryOf = (
  entry: {
    readonly id: string
    readonly createdAt: number
    readonly run: TestReport.Run<TestAnnotation.Encoded>
  },
  options?: { readonly now?: number | undefined }
): RunSummary => {
  const counts = TestReport.summarize(entry.run)
  const end = entry.run.endedAt ?? (entry.run.status === "running" ? options?.now : undefined)
  const durationMs = entry.run.startedAt !== undefined && end !== undefined
    ? Math.max(0, end - entry.run.startedAt)
    : undefined
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    state: entry.run.status,
    counts: {
      files: entry.run.files.length,
      passed: counts.passed,
      failed: counts.failed,
      flaky: counts.flaky,
      ignored: counts.ignored,
      skipped: counts.skipped,
      excluded: counts.excluded
    },
    ...(durationMs === undefined ? {} : { durationMs })
  }
}

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * An operation on {@link TestStore} failed (backing store error or malformed
 * stored value).
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class StoreError extends Schema.TaggedError<StoreError>(
  "effect/testing/runner/TestStore/StoreError"
)("StoreError", {
  method: Schema.String,
  id: Schema.optional(Schema.String),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect({ includeStack: true }))
}) {}

// -----------------------------------------------------------------------------
// Service
// -----------------------------------------------------------------------------

/**
 * Service for storing and retrieving finished or stopped test runs alongside
 * their originating requests.
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export class TestStore extends Context.Service<TestStore, {
  /** Save a finished or stopped run beside the request it was started with. */
  readonly save: (entry: StoredRun) => Effect.Effect<void, StoreError>
  /** Retrieve a stored run by its id, or `undefined` if not found. */
  readonly get: (id: string) => Effect.Effect<StoredRun | undefined, StoreError>
  /** List summaries of stored runs, newest first. */
  readonly list: () => Effect.Effect<ReadonlyArray<RunSummary>, StoreError>
}>()("effect/testing/runner/TestStore") {}

// -----------------------------------------------------------------------------
// KeyValueStore implementation
// -----------------------------------------------------------------------------

/**
 * Options for {@link makeKeyValueStore} and {@link layerKeyValueStore}.
 *
 * **Details**
 *
 * - `prefix`: key prefix in the underlying `KeyValueStore` (default `"effect-testing/runs/"`).
 * - `maxRuns`: optional cap on how many runs are kept; when exceeded, the
 *   oldest runs are pruned on save.
 * - `codecFor`: the codec of the runs stored (default `Schema.toCodecJson`),
 *   so annotations keep the codec of their run.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export interface KeyValueStoreOptions {
  readonly prefix?: string | undefined
  readonly maxRuns?: number | undefined
  readonly codecFor?: RpcSerialization.CodecFor | undefined
}

const defaultCodecFor = Schema.toCodecJson as RpcSerialization.CodecFor
const metaCodec = Schema.fromJsonString(Schema.toCodecJson(Schema.Struct({
  ...RunSummary.fields,
  slot: Schema.optional(Schema.Literals(["run", "run2", "bin", "bin2"]))
})))
const encodeMeta = Schema.encodeEffect(metaCodec)
const decodeMeta = Schema.decodeUnknownEffect(metaCodec)

const failStore = (method: string, id?: string) => (cause: unknown) =>
  new StoreError({
    method,
    ...(id === undefined ? {} : { id }),
    message: `${method} failed${id === undefined ? "" : ` for run "${id}"`}: ${cause}`,
    cause
  })

/**
 * Builds a {@link TestStore} backed by `KeyValueStore`.
 *
 * **Details**
 *
 * Share a single store instance per key prefix. Operations are serialized
 * within that instance. A replacement becomes readable when its summary
 * is written. Retention runs afterwards and retries leftover body removals
 * on the next save.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const makeKeyValueStore = (
  options?: KeyValueStoreOptions
): Effect.Effect<TestStore["Service"], never, KeyValueStore.KeyValueStore> =>
  Effect.gen(function*() {
    const rawStore = yield* KeyValueStore.KeyValueStore
    const kvs = KeyValueStore.prefix(rawStore, options?.prefix ?? "effect-testing/runs/")
    const codec = (options?.codecFor ?? defaultCodecFor)(StoredRun)
    const encodeRun = Schema.encodeEffect(codec)
    const decodeRun = Schema.decodeUnknownEffect(codec)
    const maxRuns = options?.maxRuns

    // One writer per store. A summary publishes one complete body. Alternate
    // slots so a failed replacement cannot overwrite the last committed body.
    const lock = yield* Semaphore.make(1)
    const metaKey = (id: string) => `meta:${id}`
    const readMeta = Effect.fnUntraced(function*(id: string, method: string) {
      const fail = failStore(method, id)
      const raw = yield* Effect.mapError(kvs.get(metaKey(id)), fail)
      if (raw === undefined) return
      const meta = yield* Effect.mapError(decodeMeta(raw), fail)
      if (meta.id !== id) return yield* fail("summary id does not match its key")
      // Older summaries predate the slot field and prefer binary bodies.
      const slot = meta.slot ?? ((yield* Effect.mapError(kvs.has(`bin:${id}`), fail)) ? "bin" : "run")
      return { ...meta, slot }
    })

    const scan = Effect.fnUntraced(function*(keys: ReadonlyArray<string>) {
      const summaries = []
      for (const key of keys) {
        if (!key.startsWith("meta:")) continue
        const meta = yield* readMeta(key.slice(5), "list")
        if (meta !== undefined) summaries.push(meta)
      }
      return summaries.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    })

    const list = Effect.fnUntraced(function*() {
      const summaries = yield* scan(yield* Effect.mapError(kvs.keys, failStore("list")))
      return summaries.map(({ slot: _, ...summary }) => summary)
    })

    const save = Effect.fnUntraced(function*(entry: StoredRun) {
      const { id } = entry
      const fail = failStore("save", id)
      const encoded = yield* Effect.mapError(encodeRun(entry), fail)
      const previous = yield* readMeta(id, "save")
      const slot = encoded instanceof Uint8Array
        ? previous?.slot === "bin" || previous?.slot === "run" ? "bin2" : "bin"
        : previous?.slot === "run"
        ? "run2"
        : "run"
      const meta = yield* Effect.mapError(encodeMeta({ ...summaryOf(entry), slot }), fail)
      const body = encoded instanceof Uint8Array ? encoded : JSON.stringify(encoded)
      const key = `${slot}:${id}`
      yield* Effect.mapError(kvs.set(key, body), fail)
      yield* Effect.mapError(kvs.set(metaKey(id), meta), fail).pipe(
        // A backend may acknowledge a write after interruption. Only
        // roll back when the summary still points elsewhere.
        Effect.onError(() =>
          Effect.ignore(Effect.flatMap(
            kvs.get(metaKey(id)),
            (current) => current === meta ? Effect.void : kvs.remove(key)
          ))
        )
      )
      if (previous) yield* Effect.mapError(kvs.remove(`${previous.slot}:${id}`), fail)
      if (maxRuns !== undefined && maxRuns >= 0) {
        const keys = yield* Effect.mapError(kvs.keys, fail)
        const all = yield* scan(keys)
        const keep = new Set(all.slice(0, maxRuns).map((m) => `${m.slot}:${m.id}`))
        // Unpublish first. A later pass also reclaims bodies left behind
        // by interrupted writes or failed removals.
        for (const stale of all.slice(maxRuns)) {
          yield* Effect.mapError(kvs.remove(metaKey(stale.id)), failStore("save", stale.id))
        }
        for (const key of keys) {
          if (/^(run|bin)2?:/.test(key) && !keep.has(key)) yield* Effect.mapError(kvs.remove(key), fail)
        }
      }
    })

    const get = Effect.fnUntraced(function*(id: string) {
      const meta = yield* readMeta(id, "get")
      if (!meta) return
      const key = `${meta.slot}:${id}`
      const fail = failStore("get", id)
      const raw = meta.slot.startsWith("bin")
        ? yield* Effect.mapError(kvs.getUint8Array(key), fail)
        : yield* Effect.mapError(kvs.get(key), fail)
      if (raw === undefined) return yield* fail("missing run body")
      const data = typeof raw === "string" ? yield* Effect.try({ try: () => JSON.parse(raw), catch: fail }) : raw
      const entry = yield* Effect.mapError(decodeRun(data), fail)
      if (entry.id !== id) return yield* fail("run id does not match its key")
      return entry
    })

    return TestStore.of({
      save: (entry) => lock.withPermit(save(entry)),
      get: (id) => lock.withPermit(get(id)),
      list: () => lock.withPermit(list())
    })
  })

/**
 * Provides {@link TestStore} over `KeyValueStore`.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerKeyValueStore = (
  options?: KeyValueStoreOptions
): Layer.Layer<TestStore, never, KeyValueStore.KeyValueStore> => Layer.effect(TestStore, makeKeyValueStore(options))

/**
 * Provides an in-memory {@link TestStore} backed by `KeyValueStore.layerMemory`.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerMemory = (options?: KeyValueStoreOptions): Layer.Layer<TestStore> =>
  layerKeyValueStore(options).pipe(Layer.provide(KeyValueStore.layerMemory))
