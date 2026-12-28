/**
 * Snapshot testing for `effect/testing`: compares values against stored
 * baselines through a {@link Store} provided as a layer.
 *
 * A test checks a value with {@link check}. Direct runs provide a store such
 * as {@link layerFileSystem} or {@link layerMemory}; runner jobs provide one on
 * `TestRunner.Job.snapshots` so workers forward snapshot operations to the
 * host. Outcomes are recorded on each test as the {@link results} annotation,
 * which {@link accept} and {@link obsolete} read from a report.
 *
 * **Example** (Checking a snapshot in memory)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestSnapshot } from "effect/testing"
 *
 * const spec = Test.root("invoice")(function*() {
 *   yield* Test.test("renders the total")(function*() {
 *     yield* TestSnapshot.check("total: 42.00 EUR")
 *   })
 * })
 *
 * const program = Test.run(spec).pipe(
 *   Effect.provide(TestSnapshot.layerMemory({
 *     "invoice › renders the total": "total: 42.00 EUR"
 *   }))
 * )
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Deferred from "../Deferred.ts"
import * as Effect from "../Effect.ts"
import * as FileSystem from "../FileSystem.ts"
import * as Formatter from "../Formatter.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as Path from "../Path.ts"
import type * as PlatformError from "../PlatformError.ts"
import * as Predicate from "../Predicate.ts"
import type * as RpcSerialization from "../rpc/RpcSerialization.ts"
import * as Schema from "../Schema.ts"
import * as SchemaIssue from "../SchemaIssue.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"
import * as Fold from "./internal/reportFold.ts"
import * as InternalSnapshot from "./internal/snapshot.ts"
import * as TestExecutor from "./runner/TestExecutor.ts"
import type * as TestReport from "./runner/TestReport.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestFailure from "./TestFailure.ts"

const KEY_SEPARATOR = " › "
const FILE_HEADER = "# effect/testing snapshots v1"
const ENTRY_END = "# ---"
const LINE_INDENT = "  "

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * A snapshot store operation failed, such as a missing store, an invalid file
 * path, a `.snap` file that did not decode, or a file system error.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class SnapshotError extends Schema.TaggedError<SnapshotError>(
  "effect/testing/TestSnapshot/SnapshotError"
)("SnapshotError", {
  message: Schema.String,
  path: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect({ includeStack: true }))
}) {}

/**
 * The error returned when a snapshot operation runs without a {@link Store}
 * provided in context.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export const noStoreError: SnapshotError = new SnapshotError({
  message: "no snapshot store was provided"
})

// -----------------------------------------------------------------------------
// Store
// -----------------------------------------------------------------------------

/**
 * The snapshots of one test file: key-value text entries stored together and
 * standalone binary files stored by relative path.
 *
 * @stability unstable
 * @category store
 * @since 4.3.0
 */
export interface Store {
  readonly get: (key: string) => Effect.Effect<Option.Option<string>, SnapshotError>
  readonly set: (key: string, text: string) => Effect.Effect<void, SnapshotError>
  readonly remove: (key: string) => Effect.Effect<void, SnapshotError>
  readonly keys: Effect.Effect<ReadonlyArray<string>, SnapshotError>
  readonly getFile: (path: string) => Effect.Effect<Option.Option<Uint8Array>, SnapshotError>
  readonly setFile: (path: string, bytes: Uint8Array) => Effect.Effect<void, SnapshotError>
}

const missingStore: Store = {
  get: () => Effect.fail(noStoreError),
  set: () => Effect.fail(noStoreError),
  remove: () => Effect.fail(noStoreError),
  keys: Effect.fail(noStoreError),
  getFile: () => Effect.fail(noStoreError),
  setFile: () => Effect.fail(noStoreError)
}

/**
 * The {@link Store} in context for the current test file.
 *
 * **Details**
 *
 * Provided as a `Context.Reference` so test files (`Test.Root`) require no
 * services at compile time. Its default fails every operation with
 * `"no snapshot store was provided"`.
 *
 * @stability unstable
 * @category store
 * @since 4.3.0
 */
export const Store: Context.Reference<Store> = Context.Reference<Store>(
  "effect/testing/TestSnapshot/Store",
  { defaultValue: () => missingStore }
)

// -----------------------------------------------------------------------------
// Results annotation
// -----------------------------------------------------------------------------

/**
 * Outcome of one snapshot check.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Status = Schema.Literals(["matched", "added", "updated", "missing", "mismatched"])

/**
 * Outcome of one snapshot check.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Status = typeof Status.Type

/**
 * One snapshot check recorded on a test.
 *
 * **Details**
 *
 * `actual` (or `actualBytes` for a standalone `{ file }` snapshot) is carried
 * only when the check differed from the stored baseline (`"missing"` or
 * `"mismatched"`).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Result = Schema.Struct({
  key: Schema.String,
  status: Status,
  file: Schema.optional(Schema.String),
  actual: Schema.optional(Schema.String),
  actualBytes: Schema.optional(Schema.Uint8Array)
})

/**
 * One snapshot check recorded on a test.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Result extends Schema.Schema.Type<typeof Result> {}

const sameResultSlot = (a: Result, b: Result): boolean => a.key === b.key && a.file === b.file

/**
 * The snapshot checks recorded during a test attempt, one entry per key taken.
 *
 * @stability unstable
 * @category annotations
 * @since 4.3.0
 */
export const results: TestAnnotation.TestAnnotation<ReadonlyArray<Result>> = TestAnnotation.make(
  "effect/testing/SnapshotResults",
  {
    schema: Schema.Array(Result),
    initial: [],
    combine: (existing, incoming) => {
      if (existing.length === 0) return incoming
      if (incoming.length === 0) return existing
      const merged = existing.slice()
      for (const next of incoming) {
        const index = merged.findIndex((item) => sameResultSlot(item, next))
        if (index >= 0) {
          merged[index] = next
        } else {
          merged.push(next)
        }
      }
      return merged
    },
    render: (items) => {
      if (items.length === 0) return undefined
      const counts = { matched: 0, added: 0, updated: 0, missing: 0, mismatched: 0 }
      for (const item of items) counts[item.status]++
      const parts: Array<string> = []
      if (counts.matched > 0) parts.push(`${counts.matched} matched`)
      if (counts.added > 0) parts.push(`${counts.added} added`)
      if (counts.updated > 0) parts.push(`${counts.updated} updated`)
      if (counts.missing > 0) parts.push(`${counts.missing} missing`)
      if (counts.mismatched > 0) parts.push(`${counts.mismatched} mismatched`)
      return `snapshots: ${parts.join(", ")}`
    }
  }
)

// -----------------------------------------------------------------------------
// `.snap` codec (indented block text)
// -----------------------------------------------------------------------------

const needsQuotedKey = (key: string): boolean =>
  key.length === 0 ||
  key === "---" ||
  key.startsWith("\"") ||
  key.includes("\n") ||
  key.includes("\r") ||
  key.trim() !== key

const encodeKey = (key: string): string => (needsQuotedKey(key) ? JSON.stringify(key) : key)

const decodeKey = (raw: string): string | undefined => {
  if (raw.startsWith("\"")) {
    try {
      const parsed: unknown = JSON.parse(raw)
      return typeof parsed === "string" ? parsed : undefined
    } catch {
      return undefined
    }
  }
  if (raw.length === 0 || raw === "---") return undefined
  return raw
}

const encodeSnapshotFile = (entries: Readonly<Record<string, string>>): string => {
  const keys = Object.keys(entries).sort(compareStrings)
  const out: Array<string> = [FILE_HEADER]
  for (const key of keys) {
    out.push("")
    out.push(`# ${encodeKey(key)}`)
    const text = entries[key]
    if (text.length > 0) {
      for (const line of text.split("\n")) {
        out.push(`${LINE_INDENT}${line}`)
      }
    }
    out.push(ENTRY_END)
  }
  return `${out.join("\n")}\n`
}

const decodeSnapshotFile = (
  input: string
): Effect.Effect<Record<string, string>, SchemaIssue.Issue> => {
  const lines = input.split("\n")
  if (lines[0] !== FILE_HEADER) {
    return Effect.fail(
      new SchemaIssue.InvalidValue({
        message: `Invalid snapshot file header on line 1: expected "${FILE_HEADER}"`
      })
    )
  }

  const entries: Record<string, string> = {}
  const seen = new Set<string>()
  let i = 1
  while (i < lines.length) {
    const line = lines[i]
    if (line === "") {
      i++
      continue
    }
    if (!line.startsWith("# ")) {
      return Effect.fail(
        new SchemaIssue.InvalidValue({
          message: `Unexpected content on line ${i + 1}: expected a snapshot key line starting with "# "`
        })
      )
    }
    const key = decodeKey(line.slice(2))
    if (key === undefined) {
      return Effect.fail(
        new SchemaIssue.InvalidValue({
          message: `Invalid snapshot key on line ${i + 1}`
        })
      )
    }
    if (seen.has(key)) {
      return Effect.fail(
        new SchemaIssue.InvalidValue({
          message: `Duplicate snapshot key "${key}" on line ${i + 1}`
        })
      )
    }
    seen.add(key)
    i++

    const body: Array<string> = []
    let closed = false
    while (i < lines.length) {
      const contentLine = lines[i]
      if (contentLine === ENTRY_END) {
        closed = true
        i++
        break
      }
      if (!contentLine.startsWith(LINE_INDENT)) {
        return Effect.fail(
          new SchemaIssue.InvalidValue({
            message: `Expected indented snapshot line or "${ENTRY_END}" on line ${i + 1}`
          })
        )
      }
      body.push(contentLine.slice(LINE_INDENT.length))
      i++
    }
    if (!closed) {
      return Effect.fail(
        new SchemaIssue.InvalidValue({
          message: `Unterminated snapshot entry "${key}": missing "${ENTRY_END}"`
        })
      )
    }
    Object.defineProperty(entries, key, {
      value: body.length === 0 ? "" : body.join("\n"),
      enumerable: true,
      writable: true,
      configurable: true
    })
  }

  return Effect.succeed(entries)
}

/**
 * Schema codec for the `.snap` indented block text format.
 *
 * **Details**
 *
 * Entries are written sorted by key, with every line of text indented by two
 * spaces and terminated by `# ---`. Keys with unusual characters (such as
 * newlines, leading or trailing whitespace, empty keys, `"---"`, or a leading
 * quote) are JSON-quoted on the key line so every key and text value
 * round-trips losslessly.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const SnapshotFile: Schema.Codec<Readonly<Record<string, string>>, string> = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Record(Schema.String, Schema.String),
    SchemaTransformation.transformEffect({
      decode: (input) => decodeSnapshotFile(input),
      encode: (entries) => Effect.succeed(encodeSnapshotFile(entries))
    })
  )
)

// -----------------------------------------------------------------------------
// Built-in stores
// -----------------------------------------------------------------------------

const toRecord = (map: ReadonlyMap<string, string>): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [key, value] of map) {
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return out
}

const copyBytes = (bytes: Uint8Array): Uint8Array => new Uint8Array(bytes)

// Tracking happens in the worker, while the host resolves paths. Require one
// portable spelling at both ends so aliases cannot acquire independent owners.
const validateFile = (file: string): Effect.Effect<void, SnapshotError> =>
  /[:\\\0]/.test(file) || file.split("/").some((part) => part === "" || part === "." || part === "..")
    ? Effect.fail(
      new SnapshotError({ message: `Expected a canonical relative snapshot path, got "${file}"`, path: file })
    )
    : Effect.void

/**
 * Creates an in-memory {@link Store}, optionally seeded with initial text
 * entries and standalone files.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const makeMemory = (
  entries?: Readonly<Record<string, string>>,
  files?: Readonly<Record<string, Uint8Array | string>>
): Store => {
  const map = new Map<string, string>()
  if (entries !== undefined) {
    for (const key of Object.keys(entries)) {
      map.set(key, entries[key])
    }
  }
  const fileMap = new Map<string, Uint8Array>()
  if (files !== undefined) {
    for (const key of Object.keys(files)) {
      const value = files[key]
      fileMap.set(key, typeof value === "string" ? textEncoder.encode(value) : copyBytes(value))
    }
  }
  return {
    get: (key) =>
      Effect.sync(() => {
        const value = map.get(key)
        return value === undefined ? Option.none() : Option.some(value)
      }),
    set: (key, text) =>
      Effect.sync(() => {
        map.set(key, text)
      }),
    remove: (key) =>
      Effect.sync(() => {
        map.delete(key)
      }),
    keys: Effect.sync(() => Array.from(map.keys()).sort(compareStrings)),
    getFile: (path) =>
      Effect.sync(() => {
        const value = fileMap.get(path)
        return value === undefined ? Option.none() : Option.some(copyBytes(value))
      }),
    setFile: (path, bytes) =>
      Effect.sync(() => {
        fileMap.set(path, copyBytes(bytes))
      })
  }
}

/**
 * Provides an in-memory {@link Store} as a layer.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerMemory = (
  entries?: Readonly<Record<string, string>>,
  files?: Readonly<Record<string, Uint8Array | string>>
): Layer.Layer<never> => Layer.sync(Store, () => makeMemory(entries, files))

/**
 * Options for {@link layerFileSystem}.
 *
 * **Details**
 *
 * - `path`: computes the `.snap` file path from the test file path. Defaults to
 *   `__snapshots__/<file name>.snap` beside the test file.
 * - `directory`: computes the directory for standalone `{ file }` snapshots
 *   from the test file path. Defaults to `__snapshots__/<file name>` beside the
 *   test file.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export interface FileSystemOptions {
  readonly path?: ((file: string) => string) | undefined
  readonly directory?: ((file: string) => string) | undefined
}

// A detached flush may outlive the file deadline. Serialize readers and
// writers of that baseline within this host, including across separate runs.
const reservations = new Map<string, Deferred.Deferred<void>>()

const isNotFound = (error: PlatformError.PlatformError): boolean => error.reason._tag === "NotFound"

/**
 * Provides a file-backed {@link Store} for one test file.
 *
 * **Details**
 *
 * The `.snap` file is read lazily on first use and kept in memory. Calls to
 * `set` and `remove` mutate the in-memory map, and the file is written once
 * when the layer's scope closes, only if something changed, atomically through
 * a temporary file and rename with entries sorted by key. A `.snap` file that
 * fails to decode fails every snapshot operation of that file and is never
 * overwritten. Standalone `{ file }` snapshots are written immediately on
 * `setFile` and rejected if the path leaves the configured `directory`.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerFileSystem = (
  file: string,
  options?: FileSystemOptions
): Layer.Layer<never, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    Store,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path

      const defaultBase = path.join(path.dirname(file), "__snapshots__", path.basename(file))
      const snapPath = options?.path !== undefined ? options.path(file) : `${defaultBase}.snap`
      const fileDir = options?.directory !== undefined ? options.directory(file) : defaultBase

      const destination = path.resolve(snapPath)
      yield* Effect.acquireRelease(
        Effect.gen(function*() {
          while (true) {
            const previous = reservations.get(destination)
            if (previous === undefined) {
              const released = Deferred.makeUnsafe<void>()
              reservations.set(destination, released)
              return released
            }
            yield* Deferred.await(previous)
          }
        }),
        (released) =>
          Effect.sync(() => {
            reservations.delete(destination)
            Deferred.doneUnsafe(released, Effect.void)
          }),
        { interruptible: true }
      )

      let dirty = false

      const readSnapFile: Effect.Effect<Map<string, string>, SnapshotError> = Effect.gen(function*() {
        const raw = yield* fs.readFileString(snapPath).pipe(
          Effect.map(Option.some),
          Effect.catchIf(isNotFound, () => Effect.succeed(Option.none())),
          Effect.mapError((cause) =>
            new SnapshotError({
              message: `Failed to read snapshot file "${snapPath}": ${cause.message}`,
              path: snapPath,
              cause
            })
          )
        )
        if (Option.isNone(raw)) return new Map<string, string>()
        const decoded = yield* Schema.decodeUnknownEffect(SnapshotFile)(raw.value).pipe(
          Effect.mapError((cause) =>
            new SnapshotError({
              message: `Failed to decode snapshot file "${snapPath}": ${cause.message}`,
              path: snapPath,
              cause
            })
          )
        )
        const map = new Map<string, string>()
        for (const key of Object.keys(decoded)) {
          map.set(key, decoded[key])
        }
        return map
      })

      // Share one result, including decode errors. If the last reader leaves
      // before completion, the next reader starts a fresh load.
      const load = yield* Effect.cached(readSnapFile)

      const writeAtomic = (target: string, data: string | Uint8Array): Effect.Effect<void, SnapshotError> =>
        Effect.scoped(
          Effect.gen(function*() {
            const dir = path.dirname(target)
            yield* fs.makeDirectory(dir, { recursive: true })
            const tmp = yield* fs.makeTempFileScoped({ directory: dir, prefix: ".snap-", suffix: ".tmp" })
            yield* typeof data === "string" ? fs.writeFileString(tmp, data) : fs.writeFile(tmp, data)
            yield* fs.rename(tmp, target)
          })
        ).pipe(
          Effect.mapError((cause) =>
            cause instanceof SnapshotError
              ? cause
              : new SnapshotError({
                message: `Failed to write snapshot file "${target}": ${cause.message}`,
                path: target,
                cause
              })
          )
        )

      const resolveFilePath = (relative: string): Effect.Effect<string, SnapshotError> => {
        const resolvedDir = path.resolve(fileDir)
        const resolved = path.resolveWithin(resolvedDir, relative)
        if (Option.isNone(resolved) || resolved.value === resolvedDir) {
          return Effect.fail(
            new SnapshotError({
              message: `Snapshot file "${relative}" escapes snapshot directory "${fileDir}"`,
              path: relative
            })
          )
        }
        return Effect.as(Effect.andThen(validateFile(relative), load), resolved.value)
      }

      yield* Effect.addFinalizer(() =>
        Effect.suspend(() => {
          if (!dirty) return Effect.void
          return load.pipe(
            Effect.flatMap((entries) => Schema.encodeEffect(SnapshotFile)(toRecord(entries))),
            Effect.mapError((cause) =>
              new SnapshotError({
                message: `Failed to encode snapshot file "${snapPath}": ${cause.message}`,
                path: snapPath,
                cause
              })
            ),
            Effect.flatMap((encoded) => writeAtomic(snapPath, encoded)),
            Effect.orDie
          )
        })
      )

      return {
        get: (key) =>
          Effect.map(load, (map) => {
            const value = map.get(key)
            return value === undefined ? Option.none() : Option.some(value)
          }),
        set: (key, text) =>
          Effect.map(load, (map) => {
            if (map.get(key) !== text) {
              map.set(key, text)
              dirty = true
            }
          }),
        remove: (key) =>
          Effect.map(load, (map) => {
            if (map.delete(key)) {
              dirty = true
            }
          }),
        keys: Effect.map(load, (map) => Array.from(map.keys()).sort(compareStrings)),
        getFile: (relative) =>
          Effect.flatMap(resolveFilePath(relative), (target) =>
            fs.readFile(target).pipe(
              Effect.map(Option.some),
              Effect.catchIf(isNotFound, () => Effect.succeed(Option.none())),
              Effect.mapError((cause) =>
                new SnapshotError({
                  message: `Failed to read snapshot file "${target}": ${cause.message}`,
                  path: target,
                  cause
                })
              )
            )),
        setFile: (relative, bytes) => Effect.flatMap(resolveFilePath(relative), (target) => writeAtomic(target, bytes))
      } satisfies Store
    })
  )

// -----------------------------------------------------------------------------
// Checking
// -----------------------------------------------------------------------------

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

const snapshotValueEqual = (a: string | Uint8Array, b: string | Uint8Array): boolean =>
  typeof a === "string" && typeof b === "string"
    ? a === b
    : a instanceof Uint8Array && b instanceof Uint8Array
    ? bytesEqual(a, b)
    : false

const sameLabels = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  a.length === b.length && a.every((label, index) => label === b[index])

const snapshotAssertionError = (
  site: Error,
  reason: string,
  values?: { readonly expected?: unknown; readonly actual?: unknown }
): TestFailure.AssertionError =>
  new TestFailure.AssertionError({
    message: `snapshot: ${reason}`,
    operator: "snapshot",
    ...(values?.expected !== undefined ? { expected: values.expected } : {}),
    ...(values?.actual !== undefined ? { actual: values.actual } : {}),
    ...(site.stack === undefined
      ? {}
      : { stack: site.stack.replace(/^Error/, () => `AssertionError: snapshot: ${reason}`) })
  })

const formatKey = (labels: ReadonlyArray<string>, name: string | undefined): string =>
  name === undefined ? labels.join(KEY_SEPARATOR) : [...labels, name].join(KEY_SEPARATOR)

const encodeWithSchema = (
  schema: Schema.Top,
  value: unknown
): Effect.Effect<string, SnapshotError, any> =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(value).pipe(
    Effect.map((encoded) => JSON.stringify(encoded, null, 2) ?? "undefined"),
    Effect.mapError((cause) =>
      new SnapshotError({
        message: `Failed to encode snapshot value with schema: ${cause.message}`,
        cause
      })
    )
  )

const serializeText = (
  value: unknown,
  schema: Schema.Top | undefined
): Effect.Effect<string, SnapshotError, any> => {
  if (schema !== undefined) return encodeWithSchema(schema, value)
  if (typeof value === "string") return Effect.succeed(value.replace(/\r\n/g, "\n"))
  return Effect.succeed(Formatter.format(value, { space: 2 }))
}

const serializeFile = (
  value: unknown,
  schema: Schema.Top | undefined
): Effect.Effect<{ readonly bytes: Uint8Array; readonly text: string | undefined }, SnapshotError, any> => {
  if (schema !== undefined) {
    return Effect.map(encodeWithSchema(schema, value), (text) => ({
      bytes: textEncoder.encode(text),
      text
    }))
  }
  if (value instanceof Uint8Array) {
    return Effect.succeed({ bytes: copyBytes(value), text: undefined })
  }
  if (typeof value === "string") {
    return Effect.succeed({ bytes: textEncoder.encode(value), text: value })
  }
  return Effect.fail(
    new SnapshotError({
      message: "File snapshots require a string, a Uint8Array, or a schema"
    })
  )
}

const makeResult = (
  key: string,
  status: Status,
  file: string | undefined,
  actual?: string | undefined,
  actualBytes?: Uint8Array | undefined
): Result => ({
  key,
  status,
  ...(file !== undefined ? { file } : {}),
  ...(actual !== undefined ? { actual } : {}),
  ...(actualBytes !== undefined ? { actualBytes } : {})
})

/**
 * Compares `value` with the stored baseline in the current {@link Store}.
 *
 * **Details**
 *
 * - Without `{ file }`, the snapshot key is the running test's labels joined
 *   with ` › `, plus `options.name` when given. Strings are stored verbatim
 *   (with `\r\n` normalized to `\n`); values with `{ schema }` are encoded with
 *   `Schema.toCodecJson` as two-space indented JSON; all other values use
 *   `Formatter.format(value, { space: 2 })`.
 * - With `{ file }`, `value` is a `string`, a `Uint8Array`, or encoded with
 *   `{ schema }`, stored as a standalone file in the store's configured
 *   directory and compared byte-for-byte. Use a relative path with `/` between
 *   segments and no empty, `.` or `..` segments, backslashes or colons.
 * - Taking the same key twice in one attempt with different values fails the
 *   test. Two tests cannot own the same text key. They can share a standalone
 *   file when both produce identical bytes.
 * - Behaviour on missing or mismatched baselines follows
 *   `TestExecutor.RunOptions.updateSnapshots` (`"none"`, `"new"`, or `"all"`).
 *
 * @stability unstable
 * @category checking
 * @since 4.3.0
 */
export const check: {
  <S extends Schema.Top>(
    value: S["Type"],
    options: {
      readonly schema: S
      readonly name?: string | undefined
      readonly file?: string | undefined
    }
  ): Effect.Effect<void, SnapshotError | TestFailure.AssertionError, S["EncodingServices"]>
  (
    value: string | Uint8Array,
    options: {
      readonly file: string
      readonly name?: string | undefined
    }
  ): Effect.Effect<void, SnapshotError | TestFailure.AssertionError>
  (
    value: unknown,
    options?: {
      readonly name?: string | undefined
    }
  ): Effect.Effect<void, SnapshotError | TestFailure.AssertionError>
} = ((
  value: unknown,
  options?: {
    readonly name?: string | undefined
    readonly schema?: Schema.Top | undefined
    readonly file?: string | undefined
  }
): Effect.Effect<void, SnapshotError | TestFailure.AssertionError, any> => {
  const site = new Error()
  return Effect.gen(function*() {
    const current = yield* TestExecutor.CurrentTest
    const snapshot = yield* InternalSnapshot.CurrentSnapshot
    if (current === undefined || snapshot === undefined) {
      return yield* Effect.fail(
        new SnapshotError({ message: "TestSnapshot.check must be called inside a running test" })
      )
    }

    const file = options?.file
    const key = file !== undefined ? file : formatKey(current.labels, options?.name)
    const trackingKey = file !== undefined ? `file:${file}` : `snap:${key}`

    const store = yield* Store
    const mode = snapshot.updateSnapshots
    if (file === undefined) {
      const owner = snapshot.runKeys.get(trackingKey)
      if (owner !== undefined && owner.id !== current.id) {
        const message = sameLabels(owner.labels, current.labels)
          ? `Two tests share the labels "${current.labels.join(KEY_SEPARATOR)}"; rename one`
          : `Two tests share the snapshot key "${key}"; rename one`
        return yield* Effect.fail(snapshotAssertionError(site, message))
      }
      if (owner === undefined) snapshot.runKeys.set(trackingKey, { id: current.id, labels: current.labels })
    } else {
      yield* validateFile(file)
    }

    const serialized = file === undefined
      ? { text: yield* serializeText(value, options?.schema), bytes: undefined }
      : yield* serializeFile(value, options?.schema)
    const actual = serialized.bytes === undefined ? serialized.text : serialized.bytes
    const display = (raw: string | Uint8Array): string | Uint8Array =>
      raw instanceof Uint8Array && serialized.text !== undefined ? textDecoder.decode(raw) : raw
    const problem = (reason: string, expected?: string | Uint8Array) =>
      Effect.fail(snapshotAssertionError(site, reason, {
        expected: expected === undefined ? undefined : display(expected),
        actual: serialized.text ?? actual
      }))

    const previous = snapshot.attemptKeys.get(trackingKey)
    if (file !== undefined) {
      // Serialization may yield while another test claims this file.
      const shared = snapshot.runKeys.get(trackingKey)
      if (shared === undefined) {
        snapshot.runKeys.set(trackingKey, { id: current.id, labels: current.labels, value: actual })
      } else if (shared.id !== current.id) {
        if (shared.value === undefined || !snapshotValueEqual(shared.value, actual)) {
          return yield* problem(`Two tests share the snapshot file "${file}"; give each a distinct file`, shared.value)
        }
      } else if (previous === undefined) {
        shared.value = actual
      }
    }

    const label = file === undefined ? `Snapshot "${key}"` : `Snapshot file "${file}"`
    if (previous !== undefined) {
      if (snapshotValueEqual(previous.value, actual)) return yield* Deferred.await(previous.deferred)
      const hint = file === undefined ? ": give each a name" : ""
      return yield* problem(`${label} was taken twice with different values${hint}`, previous.value)
    }

    const record = (status: Status) =>
      TestAnnotation.record(results, [
        status === "missing" || status === "mismatched"
          ? makeResult(key, status, file, serialized.text, serialized.bytes)
          : makeResult(key, status, file)
      ])
    const repeated = snapshot.repeatKeys.get(trackingKey)
    if (repeated !== undefined && !snapshotValueEqual(repeated, actual)) {
      yield* record("mismatched")
      return yield* problem(`${label} produced a different value on repeat`, repeated)
    }

    const deferred = Deferred.makeUnsafe<void, SnapshotError | TestFailure.AssertionError>()
    snapshot.attemptKeys.set(trackingKey, { value: actual, deferred })
    return yield* Effect.gen(function*() {
      const existing: Option.Option<string | Uint8Array> = file === undefined
        ? yield* store.get(key)
        : yield* store.getFile(file)
      const missing = Option.isNone(existing)
      if (!missing && snapshotValueEqual(existing.value, actual)) {
        return yield* record("matched")
      }
      if (mode === "all" || (missing && mode === "new")) {
        yield* typeof actual === "string" ? store.set(key, actual) : store.setFile(key, actual)
        return yield* record(missing ? "added" : "updated")
      }
      yield* record(missing ? "missing" : "mismatched")
      return yield* missing
        ? problem(`${label} is missing`)
        : problem(`${label} did not match`, existing.value)
    }).pipe(Effect.onExit((exit) => Deferred.done(deferred, exit)))
  })
}) as any

// -----------------------------------------------------------------------------
// Post-run operations: accept & obsolete
// -----------------------------------------------------------------------------

const defaultCodecFor = Schema.toCodecJson as RpcSerialization.CodecFor

const isAnnotationMap = (
  annotations: TestAnnotation.AnnotationMap | TestAnnotation.Encoded
): annotations is TestAnnotation.AnnotationMap =>
  Predicate.hasProperty(annotations, "~effect/testing/TestAnnotation/AnnotationMap")

const readResults = (
  annotations: TestAnnotation.AnnotationMap | TestAnnotation.Encoded,
  codecFor: RpcSerialization.CodecFor | undefined
): Effect.Effect<ReadonlyArray<Result>, SnapshotError> =>
  isAnnotationMap(annotations)
    ? Effect.succeed(TestAnnotation.get(annotations, results))
    : TestAnnotation.decode(annotations, results, codecFor ?? defaultCodecFor).pipe(
      Effect.mapError((cause) =>
        new SnapshotError({
          message: `Failed to decode snapshot results annotation: ${cause.message}`,
          cause
        })
      )
    )

/**
 * Writes every `"missing"` and `"mismatched"` snapshot recorded in `report` to
 * the {@link Store} in context, so a failed run can be accepted without
 * re-running.
 *
 * **Details**
 *
 * Accepts either a direct `TestReport.Report` (from `Test.run`) or one
 * `TestReport.File` of a runner's `TestReport.Run` (from `TestRunner.run`).
 * When `report` holds serialized annotations (`TestAnnotation.Encoded`), they
 * are decoded with `options.codecFor` (the JSON codec by default).
 *
 * @stability unstable
 * @category reporting
 * @since 4.3.0
 */
export const accept = (
  report:
    | TestReport.Report<TestAnnotation.AnnotationMap | TestAnnotation.Encoded>
    | TestReport.File<TestAnnotation.AnnotationMap | TestAnnotation.Encoded>,
  options?: { readonly codecFor?: RpcSerialization.CodecFor | undefined }
): Effect.Effect<void, SnapshotError> =>
  Effect.gen(function*() {
    const store = yield* Store
    for (const test of Fold.tests(report)) {
      const items = yield* readResults(test.annotations, options?.codecFor)
      for (const item of items) {
        if (item.status !== "missing" && item.status !== "mismatched") continue
        if (item.file !== undefined && item.actualBytes !== undefined) {
          yield* validateFile(item.file)
          yield* store.setFile(item.file, item.actualBytes)
        } else if (item.actual !== undefined) {
          yield* store.set(item.key, item.actual)
        }
      }
    }
  })

const hasLabelPrefix = (key: string, labels: ReadonlyArray<string>): boolean => {
  if (labels.length === 0) return true
  const prefix = labels.join(KEY_SEPARATOR)
  return key === prefix || key.startsWith(`${prefix}${KEY_SEPARATOR}`)
}

const abortsObsoleteCause = (cause: Cause.Cause<unknown>): boolean =>
  Cause.hasInterruptsOnly(cause) ||
  cause.reasons.some((reason) =>
    Cause.isFailReason(reason) &&
    (reason.error instanceof TestFailure.NoTestsError || reason.error instanceof TestFailure.InvalidSpecError)
  )

/**
 * Computes the keys in the current {@link Store} that are obsolete according to
 * `report`.
 *
 * **Details**
 *
 * Accepts either a direct `TestReport.Report` (from `Test.run`) or one
 * `TestReport.File` of a runner's `TestReport.Run` (from `TestRunner.run`).
 * When `report` holds serialized annotations (`TestAnnotation.Encoded`), they
 * are decoded with `options.codecFor` (the JSON codec by default).
 *
 * Returns an empty array if the file did not run to the end (for example, it
 * bailed, failed as a file, or was interrupted). Entries under an unmade
 * `Test.dynamic` are kept. Otherwise an entry is obsolete when either:
 *
 * - no discovered test has the entry's labels (even under a partial selection,
 *   because discovery lists every test of the file), or
 * - its test passed and did not take the key.
 *
 * Entries of tests that were not selected, ignored, failed, or skipped by
 * `bail` are kept. Standalone `{ file }` snapshots are not tracked.
 *
 * @stability unstable
 * @category reporting
 * @since 4.3.0
 */
export const obsolete = (
  report:
    | TestReport.Report<TestAnnotation.AnnotationMap | TestAnnotation.Encoded>
    | TestReport.File<TestAnnotation.AnnotationMap | TestAnnotation.Encoded>,
  options?: { readonly codecFor?: RpcSerialization.CodecFor | undefined }
): Effect.Effect<ReadonlyArray<string>, SnapshotError> =>
  Effect.gen(function*() {
    const store = yield* Store
    const keys = yield* store.keys
    if (keys.length === 0) return []

    if (report._tag === "File") {
      if (
        report.root === undefined ||
        report.failure !== undefined ||
        report.status === "queued" ||
        report.status === "running" ||
        report.status === "skipped"
      ) {
        return []
      }
    }

    const root = report.root
    if (root === undefined) return []
    if (root._tag === "Suite" && root.status === "failed" && root.children.length === 0) {
      return []
    }

    const discoveredTests: Array<{
      readonly test: TestReport.Test<TestAnnotation.AnnotationMap | TestAnnotation.Encoded>
      readonly baseKey: string
      readonly takenKeys: ReadonlySet<string>
    }> = []
    const unmadeDynamics: Array<TestReport.Dynamic> = []

    for (const node of Fold.walk(root)) {
      switch (node._tag) {
        case "Suite":
          if (node.status === "pending" || node.status === "running" || node.status === "skipped") {
            return []
          }
          if (node.failure !== undefined && abortsObsoleteCause(node.failure)) {
            return []
          }
          break
        case "Dynamic":
          unmadeDynamics.push(node)
          break
        case "Test": {
          if (node.status === "pending" || node.status === "running" || node.status === "skipped") {
            return []
          }
          if (node.result?._tag === "Failed" && Cause.hasInterruptsOnly(node.result.cause)) {
            return []
          }
          const items = yield* readResults(node.annotations, options?.codecFor)
          const taken = new Set<string>()
          for (const item of items) {
            if (item.file === undefined) taken.add(item.key)
          }
          discoveredTests.push({
            test: node,
            baseKey: node.labels.join(KEY_SEPARATOR),
            takenKeys: taken
          })
          break
        }
      }
    }

    const result: Array<string> = []
    for (const key of keys) {
      if (unmadeDynamics.some((dynamic) => hasLabelPrefix(key, dynamic.labels))) {
        continue
      }

      const matching = discoveredTests.filter(
        (entry) => key === entry.baseKey || key.startsWith(`${entry.baseKey}${KEY_SEPARATOR}`)
      )

      if (matching.length === 0) {
        result.push(key)
        continue
      }

      const taken = matching.some((entry) => entry.takenKeys.has(key))
      if (taken) continue

      const allPassed = matching.every((entry) => entry.test.status === "passed")
      if (allPassed) {
        result.push(key)
      }
    }

    return result
  })
