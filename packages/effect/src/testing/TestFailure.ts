/**
 * Structured representations of why a test, suite, or file failed.
 *
 * While tests run, bodies, hooks, layers, and helpers fail or throw with
 * ordinary runtime values and `Error` instances. When a phase ends, the runner
 * converts `Cause<unknown>` once via {@link fromCause} into a
 * `Cause<TestFailure>` whose variants are plain Schemas, so in-process reports
 * and cross-process worker runs carry the same data.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Duration from "../Duration.ts"
import * as Formatter from "../Formatter.ts"
import { identity } from "../Function.ts"
import * as Predicate from "../Predicate.ts"
import { getRedacted, type Redactable, symbolRedactable } from "../Redactable.ts"
import * as Redacted from "../Redacted.ts"
import type { StackFrame } from "../References.ts"
import * as Schema from "../Schema.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"

const InvalidSpecMarker = "~effect/testing/TestFailure/InvalidSpec"
const CheckErrorMarker = "~effect/testing/TestProperty/CheckError"
const LoadErrorMarker = "~effect/testing/TestLoader/LoadError"
const WorkerErrorMarker = "~effect/workers/WorkerError"
const RpcClientErrorMarker = "~effect/rpc/RpcClientError"

const MAX_TEXT = 16_384
const MAX_DEPTH = 4
const MAX_ENTRIES = 64

// -----------------------------------------------------------------------------
// Location & Value
// -----------------------------------------------------------------------------

/**
 * A 1-based source location in UTF-16 code units, with `file` normalized to
 * forward slashes.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export const Location = Schema.Struct({
  file: Schema.String,
  line: Schema.Int,
  column: Schema.Int
})

/**
 * A 1-based source location in UTF-16 code units.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Location extends Schema.Schema.Type<typeof Location> {}

/**
 * One child entry of a snapshotted {@link Value}, optionally labeled by its
 * property name or map key.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface ValueEntry {
  readonly label?: string | undefined
  readonly value: Value
}

/**
 * A bounded, serializable snapshot of a runtime value captured when a
 * {@link TestFailure} is built.
 *
 * **Details**
 *
 * `text` always holds a formatted representation. Optional `type`, `children`,
 * and `truncated` allow structural inspection and diffing without retaining
 * live object graphs or unredacted secrets.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Value {
  readonly text: string
  readonly type?: string | undefined
  readonly children?: ReadonlyArray<ValueEntry> | undefined
  readonly truncated?: boolean | undefined
}

/**
 * Schema for a {@link ValueEntry}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const ValueEntry: Schema.Codec<ValueEntry, ValueEntry> = Schema.Struct({
  label: Schema.optional(Schema.String),
  value: Schema.suspend((): Schema.Codec<Value, Value> => Value)
})

/**
 * Schema for a {@link Value}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const Value: Schema.Codec<Value, Value> = Schema.Struct({
  text: Schema.String,
  type: Schema.optional(Schema.String),
  children: Schema.optional(Schema.Array(ValueEntry)),
  truncated: Schema.optional(Schema.Boolean)
})

const capText = (text: string): { readonly text: string; readonly truncated?: true } =>
  text.length > MAX_TEXT ? { text: text.slice(0, MAX_TEXT), truncated: true } : { text }

const safeGet = (input: object, key: PropertyKey): unknown => {
  try {
    return (input as Record<PropertyKey, unknown>)[key]
  } catch {
    return "[property access threw]"
  }
}

const constructorNameOf = (input: object, fallback: string): string => {
  try {
    const ctor = (input as { readonly constructor?: unknown }).constructor
    if (typeof ctor === "function" && typeof ctor.name === "string" && ctor.name.length > 0) {
      return ctor.name
    }
  } catch {
    // ignore throwing constructor getter
  }
  return fallback
}

const convertValue = (input: unknown, depth: number, ancestors: WeakSet<object>): Value => {
  if (input === null) return { text: "null", type: "null" }
  if (input === undefined) return { text: "undefined", type: "undefined" }

  const kind = typeof input
  if (
    kind === "boolean" ||
    kind === "number" ||
    kind === "bigint" ||
    kind === "symbol" ||
    kind === "string"
  ) {
    return { ...capText(Formatter.format(input)), type: kind }
  }

  if (kind === "function") {
    const name = (input as { readonly name?: unknown }).name
    return {
      text: typeof name === "string" && name.length > 0 ? `[Function: ${name}]` : "[Function]",
      type: "function"
    }
  }

  const obj = input as object
  if (ancestors.has(obj)) return { text: "[Circular]", type: "Circular" }
  if (Redacted.isRedacted(obj)) return { text: "<redacted>", type: "Redacted" }

  if (symbolRedactable in obj) {
    ancestors.add(obj)
    try {
      return convertValue(getRedacted(obj as Redactable), depth, ancestors)
    } catch {
      return { text: "[redaction threw]", type: "Redacted" }
    } finally {
      ancestors.delete(obj)
    }
  }

  if (obj instanceof Date) return { text: Formatter.format(obj), type: "Date" }
  if (obj instanceof RegExp) return { text: String(obj), type: "RegExp" }
  if (obj instanceof Error) return { ...capText(Formatter.format(obj)), type: obj.name || "Error" }
  if (obj instanceof ArrayBuffer) return { ...capText(Formatter.format(obj)), type: "ArrayBuffer" }
  if (ArrayBuffer.isView(obj)) {
    return { ...capText(Formatter.format(obj)), type: constructorNameOf(obj, "ArrayBufferView") }
  }
  if (obj instanceof WeakMap) return { ...capText(Formatter.format(obj)), type: "WeakMap" }
  if (obj instanceof WeakSet) return { ...capText(Formatter.format(obj)), type: "WeakSet" }
  if (obj instanceof Promise) return { ...capText(Formatter.format(obj)), type: "Promise" }

  ancestors.add(obj)
  try {
    if (Array.isArray(obj)) {
      const formatted = capText(Formatter.format(obj, { space: 2 }))
      if (obj.length === 0) return { ...formatted, type: "Array" }
      if (depth >= MAX_DEPTH) return { ...formatted, type: "Array", truncated: true }
      const limit = Math.min(obj.length, MAX_ENTRIES)
      const children: Array<ValueEntry> = []
      for (let i = 0; i < limit; i++) {
        children.push({ value: convertValue(obj[i], depth + 1, ancestors) })
      }
      const truncated = formatted.truncated || obj.length > MAX_ENTRIES
      return {
        text: formatted.text,
        type: "Array",
        children,
        ...(truncated ? { truncated: true } : {})
      }
    }

    if (obj instanceof Map) {
      const formatted = capText(Formatter.format(obj, { space: 2 }))
      if (obj.size === 0) return { ...formatted, type: "Map" }
      if (depth >= MAX_DEPTH) return { ...formatted, type: "Map", truncated: true }
      const children: Array<ValueEntry> = []
      let count = 0
      for (const [key, value] of obj.entries()) {
        if (count >= MAX_ENTRIES) break
        children.push({
          label: capText(Formatter.format(key)).text,
          value: convertValue(value, depth + 1, ancestors)
        })
        count++
      }
      const truncated = formatted.truncated || obj.size > MAX_ENTRIES
      return {
        text: formatted.text,
        type: "Map",
        children,
        ...(truncated ? { truncated: true } : {})
      }
    }

    if (obj instanceof Set) {
      const formatted = capText(Formatter.format(obj, { space: 2 }))
      if (obj.size === 0) return { ...formatted, type: "Set" }
      if (depth >= MAX_DEPTH) return { ...formatted, type: "Set", truncated: true }
      const children: Array<ValueEntry> = []
      let count = 0
      for (const item of obj.values()) {
        if (count >= MAX_ENTRIES) break
        children.push({ value: convertValue(item, depth + 1, ancestors) })
        count++
      }
      const truncated = formatted.truncated || obj.size > MAX_ENTRIES
      return {
        text: formatted.text,
        type: "Set",
        children,
        ...(truncated ? { truncated: true } : {})
      }
    }

    if (Symbol.iterator in obj && typeof (obj as Record<PropertyKey, unknown>)[Symbol.iterator] === "function") {
      const type = constructorNameOf(obj, "Iterable")
      const formatted = capText(Formatter.format(obj, { space: 2 }))
      try {
        const iterator = (obj as Iterable<unknown>)[Symbol.iterator]()
        if (depth >= MAX_DEPTH) {
          const first = iterator.next()
          return first.done ? { ...formatted, type } : { ...formatted, type, truncated: true }
        }
        const children: Array<ValueEntry> = []
        let more = false
        for (let step = iterator.next(); !step.done; step = iterator.next()) {
          if (children.length >= MAX_ENTRIES) {
            more = true
            break
          }
          children.push({ value: convertValue(step.value, depth + 1, ancestors) })
        }
        const truncated = formatted.truncated || more
        return {
          text: formatted.text,
          type,
          ...(children.length > 0 ? { children } : {}),
          ...(truncated ? { truncated: true } : {})
        }
      } catch {
        return { ...formatted, type }
      }
    }

    const rawTag = safeGet(obj, "_tag")
    const type = typeof rawTag === "string" && rawTag.length > 0 ? rawTag : constructorNameOf(obj, "Object")
    const formatted = capText(Formatter.format(obj, { space: 2 }))
    let keys: Array<string>
    try {
      keys = Object.keys(obj).filter((key) => !key.startsWith("~"))
    } catch {
      keys = []
    }
    if (keys.length === 0) return { ...formatted, type }
    if (depth >= MAX_DEPTH) return { ...formatted, type, truncated: true }
    const limit = Math.min(keys.length, MAX_ENTRIES)
    const children: Array<ValueEntry> = []
    for (let i = 0; i < limit; i++) {
      const key = keys[i]
      children.push({ label: key, value: convertValue(safeGet(obj, key), depth + 1, ancestors) })
    }
    const truncated = formatted.truncated || keys.length > MAX_ENTRIES
    return {
      text: formatted.text,
      type,
      children,
      ...(truncated ? { truncated: true } : {})
    }
  } finally {
    ancestors.delete(obj)
  }
}

/**
 * Snapshots any runtime value into a bounded, serializable {@link Value}.
 *
 * **Details**
 *
 * Redacts `Redacted` and `Redactable` values immediately, replaces circular
 * references with `"[Circular]"`, and sets `truncated: true` when text length
 * (`16_384` UTF-16 code units), nesting depth (`4`), or entry count (`64`)
 * exceeds its bound.
 *
 * @stability unstable
 * @category converting
 * @since 4.1.8
 */
export const toValue = (input: unknown): Value => convertValue(input, 0, new WeakSet())

// -----------------------------------------------------------------------------
// TestFailure variants
// -----------------------------------------------------------------------------

const SuspendedTestFailure = Schema.suspend((): Schema.Codec<TestFailure, TestFailure> => TestFailure)

const SuspendedFailureCause = Schema.suspend(
  (): Schema.Codec<Cause.Cause<TestFailure>, Cause.Cause<TestFailure>> => FailureCause
)

/**
 * An assertion failed, optionally carrying snapshotted `expected` and `actual`
 * values, the assertion name, a source location, stack trace, and nested cause.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface AssertionFailed {
  readonly _tag: "AssertionFailed"
  readonly message: string
  readonly assertion?: string | undefined
  readonly expected?: Value | undefined
  readonly actual?: Value | undefined
  readonly location?: Location | undefined
  readonly stack?: string | undefined
  readonly cause?: TestFailure | undefined
}

/**
 * Schema for {@link AssertionFailed}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const AssertionFailed = Schema.TaggedStruct("AssertionFailed", {
  message: Schema.String,
  assertion: Schema.optional(Schema.String),
  expected: Schema.optional(Value),
  actual: Schema.optional(Value),
  location: Schema.optional(Location),
  stack: Schema.optional(Schema.String),
  cause: Schema.optional(SuspendedTestFailure)
})

/**
 * Schema for an unsupported regular-expression pattern diagnostic reported
 * during property generation.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const UnsupportedPattern = Schema.TaggedStruct("UnsupportedPattern", {
  path: Schema.Array(Schema.Union([Schema.String, Schema.Number])),
  source: Schema.String,
  flags: Schema.String
})

/**
 * An unsupported regular-expression pattern diagnostic reported during
 * property generation.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface UnsupportedPattern extends Schema.Schema.Type<typeof UnsupportedPattern> {}

/**
 * A property check found a counterexample and shrank it.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Falsified {
  readonly _tag: "Falsified"
  readonly shrunkInput: Value
  readonly initialInput: Value
  readonly runs: number
  readonly discards: number
  readonly shrinks: number
  readonly replay: string
  readonly cause?: Cause.Cause<TestFailure> | undefined
}

/**
 * Schema for {@link Falsified}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const Falsified = Schema.TaggedStruct("Falsified", {
  shrunkInput: Value,
  initialInput: Value,
  runs: Schema.Int,
  discards: Schema.Int,
  shrinks: Schema.Int,
  replay: Schema.String,
  cause: Schema.optional(SuspendedFailureCause)
})

/**
 * Schema for an exhausted property check that discarded too many candidates.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const Exhausted = Schema.TaggedStruct("Exhausted", {
  runs: Schema.Int,
  discards: Schema.Int,
  seed: Schema.Union([Schema.String, Schema.Number]),
  diagnostics: Schema.Array(UnsupportedPattern)
})

/**
 * An exhausted property check that discarded too many candidates.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Exhausted extends Schema.Schema.Type<typeof Exhausted> {}

/**
 * Schema for a property replay that no longer matched its recorded failure.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const ReplayMismatch = Schema.TaggedStruct("ReplayMismatch", {
  reason: Schema.Literals(["AttemptDiscarded", "PropertyPassed", "ShrinkPathUnavailable", "ShrinkPassed"])
})

/**
 * A property replay that no longer matched its recorded failure.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface ReplayMismatch extends Schema.Schema.Type<typeof ReplayMismatch> {}

/**
 * Outcome of a failed property check: {@link Falsified}, {@link Exhausted}, or
 * {@link ReplayMismatch}.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type PropertyResult = Falsified | Exhausted | ReplayMismatch

/**
 * Schema for {@link PropertyResult}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const PropertyResult = Schema.Union([Falsified, Exhausted, ReplayMismatch])

/**
 * A property check failed, carrying its structured {@link PropertyResult} and
 * optional call-site location and stack.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface PropertyFailed {
  readonly _tag: "PropertyFailed"
  readonly result: PropertyResult
  readonly location?: Location | undefined
  readonly stack?: string | undefined
}

/**
 * Schema for {@link PropertyFailed}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const PropertyFailed = Schema.TaggedStruct("PropertyFailed", {
  result: PropertyResult,
  location: Schema.optional(Location),
  stack: Schema.optional(Schema.String)
})

/**
 * Schema for the lifecycle phase in which a timeout occurred.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const TimeoutPhase = Schema.Literals(["setup", "test", "cleanup", "file"])

/**
 * The lifecycle phase in which a timeout occurred.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type TimeoutPhase = typeof TimeoutPhase.Type

/**
 * Schema for a test, suite phase, or file exceeding its configured timeout.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const TimedOut = Schema.TaggedStruct("TimedOut", {
  timeout: Schema.Duration,
  phase: TimeoutPhase
})

/**
 * A test, suite phase, or file exceeded its configured timeout.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface TimedOut extends Schema.Schema.Type<typeof TimedOut> {}

/**
 * Schema for a test marked `failing: true` that succeeded instead of failing.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const FailingTestPassed = Schema.TaggedStruct("FailingTestPassed", {})

/**
 * A test marked `failing: true` succeeded instead of failing.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface FailingTestPassed extends Schema.Schema.Type<typeof FailingTestPassed> {}

/**
 * Schema for which spec-structure rule was violated.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const InvalidSpecRule = Schema.Literals(["SuiteChild", "DynamicResult", "DefaultExport"])

/**
 * Which spec-structure rule was violated.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type InvalidSpecRule = typeof InvalidSpecRule.Type

/**
 * Schema for an invalid spec declaration or file default export.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const InvalidSpec = Schema.TaggedStruct("InvalidSpec", {
  rule: InvalidSpecRule,
  given: Schema.String,
  location: Schema.optional(Location),
  stack: Schema.optional(Schema.String)
})

/**
 * An invalid spec declaration or file default export.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface InvalidSpec extends Schema.Schema.Type<typeof InvalidSpec> {}

/**
 * Schema for a run whose specs define no tests (`RunOptions.failOnNoTests`).
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const NoTestsFound = Schema.TaggedStruct("NoTestsFound", {})

/**
 * A run whose specs define no tests (`RunOptions.failOnNoTests`).
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface NoTestsFound extends Schema.Schema.Type<typeof NoTestsFound> {}

/**
 * A test module failed to load, wrapping the underlying {@link TestFailure}.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface LoadFailed {
  readonly _tag: "LoadFailed"
  readonly specifier: string
  readonly cause: TestFailure
}

/**
 * Schema for {@link LoadFailed}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const LoadFailed = Schema.TaggedStruct("LoadFailed", {
  specifier: Schema.String,
  cause: SuspendedTestFailure
})

/**
 * Schema for a started test that did not finish before its file ended.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const Incomplete = Schema.TaggedStruct("Incomplete", {})

/**
 * A started test did not finish before its file ended.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Incomplete extends Schema.Schema.Type<typeof Incomplete> {}

/**
 * A worker or transport protocol error interrupted a file run.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface WorkerFailed {
  readonly _tag: "WorkerFailed"
  readonly message: string
  readonly cause?: TestFailure | undefined
}

/**
 * Schema for {@link WorkerFailed}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const WorkerFailed = Schema.TaggedStruct("WorkerFailed", {
  message: Schema.String,
  cause: Schema.optional(SuspendedTestFailure)
})

/**
 * Any other runtime error, defect, or non-`Error` value recorded as a failure.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface UnexpectedError {
  readonly _tag: "UnexpectedError"
  readonly message: string
  readonly name?: string | undefined
  readonly value?: Value | undefined
  readonly location?: Location | undefined
  readonly stack?: string | undefined
  readonly cause?: TestFailure | undefined
}

/**
 * Schema for {@link UnexpectedError}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const UnexpectedError = Schema.TaggedStruct("UnexpectedError", {
  message: Schema.String,
  name: Schema.optional(Schema.String),
  value: Schema.optional(Value),
  location: Schema.optional(Location),
  stack: Schema.optional(Schema.String),
  cause: Schema.optional(SuspendedTestFailure)
})

/**
 * Discriminated union of all structured failure kinds produced by `effect/testing`.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type TestFailure =
  | AssertionFailed
  | PropertyFailed
  | TimedOut
  | FailingTestPassed
  | InvalidSpec
  | NoTestsFound
  | LoadFailed
  | Incomplete
  | WorkerFailed
  | UnexpectedError

/**
 * Schema for {@link TestFailure}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const TestFailure: Schema.Codec<TestFailure, TestFailure> = Schema.Union([
  AssertionFailed,
  PropertyFailed,
  TimedOut,
  FailingTestPassed,
  InvalidSpec,
  NoTestsFound,
  LoadFailed,
  Incomplete,
  WorkerFailed,
  UnexpectedError
])

const FailureCause: Schema.Codec<Cause.Cause<TestFailure>, Cause.Cause<TestFailure>> = Schema.Cause(
  TestFailure,
  TestFailure
)

/**
 * Codec that accepts any `unknown` runtime value on the TypeScript side and
 * encodes it as a {@link TestFailure} via {@link fromUnknown}, decoding back as
 * that {@link TestFailure}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.1.8
 */
export const FailureFromUnknown: Schema.Codec<unknown, TestFailure> = TestFailure.pipe(
  Schema.decodeTo(
    Schema.Unknown,
    SchemaTransformation.transform({
      decode: identity,
      encode: (input) => fromUnknown(input)
    })
  )
)

// -----------------------------------------------------------------------------
// Guards
// -----------------------------------------------------------------------------

const TestFailureTags = new Set<string>([
  "AssertionFailed",
  "PropertyFailed",
  "TimedOut",
  "FailingTestPassed",
  "InvalidSpec",
  "NoTestsFound",
  "LoadFailed",
  "Incomplete",
  "WorkerFailed",
  "UnexpectedError"
])

const isTestFailureSchema = Schema.is(TestFailure)

/**
 * Checks whether a value is a structured {@link TestFailure}.
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isTestFailure = (u: unknown): u is TestFailure =>
  Predicate.isObject(u) &&
  !Predicate.isError(u) &&
  typeof (u as { readonly _tag?: unknown })._tag === "string" &&
  TestFailureTags.has((u as { readonly _tag: string })._tag) &&
  isTestFailureSchema(u)

// -----------------------------------------------------------------------------
// Stack & Location extraction
// -----------------------------------------------------------------------------

const normalizeFile = (raw: string): string => {
  let file = raw.trim()
  if (file.startsWith("file://")) {
    try {
      const url = new URL(file)
      file = decodeURIComponent(url.pathname)
      if (/^\/[A-Za-z]:\//.test(file)) file = file.slice(1)
    } catch {
      file = file.slice("file://".length)
    }
  }
  return file.replace(/\\/g, "/")
}

const parseRawFrame = (line: string): Location | undefined => {
  const trimmed = line.trim()
  if (trimmed.length === 0) return undefined

  let target: string | undefined
  if (trimmed.startsWith("at ")) {
    let rest = trimmed.slice(3).trim()
    if (rest.startsWith("async ")) rest = rest.slice(6).trim()
    if (rest.startsWith("new ")) rest = rest.slice(4).trim()
    const open = rest.lastIndexOf("(")
    const close = rest.lastIndexOf(")")
    if (open !== -1 && close > open && close === rest.length - 1) {
      target = rest.slice(open + 1, close).trim()
    } else {
      target = rest
    }
  } else {
    const atIndex = trimmed.indexOf("@")
    if (atIndex !== -1) {
      target = trimmed.slice(atIndex + 1).trim()
    }
  }

  if (target === undefined || target.length === 0) return undefined
  if (target.startsWith("eval at ") || target.includes(" (eval at ")) return undefined

  const match = /^(.*):(\d+):(\d+)$/.exec(target)
  if (match === null) return undefined

  const rawFile = match[1].trim()
  if (
    rawFile.length === 0 ||
    rawFile === "<anonymous>" ||
    rawFile === "native" ||
    rawFile.startsWith("node:") ||
    rawFile.startsWith("bun:") ||
    rawFile.startsWith("deno:") ||
    rawFile.startsWith("[")
  ) {
    return undefined
  }

  const lineNum = Number(match[2])
  const columnNum = Number(match[3])
  if (!Number.isSafeInteger(lineNum) || !Number.isSafeInteger(columnNum) || lineNum < 1 || columnNum < 1) {
    return undefined
  }

  return { file: normalizeFile(rawFile), line: lineNum, column: columnNum }
}

// Parent directory of this module's `testing/` folder (e.g. `.../packages/effect/src/`),
// derived once from a stack frame so internal core frames can be skipped without `node:*`.
const detectEffectInternalPrefix = (): string | undefined => {
  const stack = new Error().stack
  if (typeof stack !== "string") return undefined
  for (const line of stack.split("\n")) {
    const loc = parseRawFrame(line)
    if (loc === undefined) continue
    const marker = loc.file.lastIndexOf("/testing/TestFailure.")
    if (marker !== -1) return loc.file.slice(0, marker + 1)
  }
  return undefined
}

const effectInternalPrefix = detectEffectInternalPrefix()

// Skip frames originating in core library sources, and prefer user frames over `node_modules`.
const isEffectInternalFile = (file: string): boolean =>
  effectInternalPrefix !== undefined && file.startsWith(effectInternalPrefix)

const parseLocation = (stack: string | undefined): Location | undefined => {
  if (typeof stack !== "string" || stack.length === 0) return undefined
  let fallback: Location | undefined
  for (const line of stack.split("\n")) {
    const loc = parseRawFrame(line)
    if (loc === undefined || isEffectInternalFile(loc.file)) continue
    if (!loc.file.includes("/node_modules/")) return loc
    if (fallback === undefined) fallback = loc
  }
  return fallback
}

// -----------------------------------------------------------------------------
// Conversion
// -----------------------------------------------------------------------------

interface InvalidSpecPayload {
  readonly rule: InvalidSpecRule
  readonly given: string
  readonly site?: Error | undefined
}

interface CheckErrorPayload {
  readonly result: {
    readonly _tag: string
    readonly [key: string]: unknown
  }
  readonly site?: Error | undefined
}

const isForeignAssertionError = (error: Error): boolean => {
  if (error.name === "AssertionError") return true
  const record = error as unknown as Record<string, unknown>
  if (record.code === "ERR_ASSERTION") return true
  if (typeof record.assertion === "string") return true
  if (Object.hasOwn(error, "actual") && Object.hasOwn(error, "expected")) return true
  return false
}

const convertPropertyResult = (raw: Record<string, unknown>, seen: WeakSet<object>): PropertyResult | undefined => {
  switch (raw._tag) {
    case "Falsified": {
      const failure = raw.failure as { readonly _tag?: unknown; readonly error?: unknown } | undefined
      let nestedCause: Cause.Cause<TestFailure> | undefined
      if (failure !== undefined && failure._tag === "PropertyError") {
        nestedCause = Cause.isCause(failure.error)
          ? fromCauseInternal(failure.error, seen)
          : fromCauseInternal(Cause.fail(failure.error), seen)
      }
      return {
        _tag: "Falsified",
        shrunkInput: toValue(raw.shrunkInput),
        initialInput: toValue(raw.initialInput),
        runs: typeof raw.runs === "number" ? raw.runs : 0,
        discards: typeof raw.discards === "number" ? raw.discards : 0,
        shrinks: typeof raw.shrinks === "number" ? raw.shrinks : 0,
        replay: typeof raw.replay === "string" ? raw.replay : "",
        ...(nestedCause !== undefined ? { cause: nestedCause } : {})
      }
    }
    case "Exhausted": {
      const rawDiagnostics = Array.isArray(raw.diagnostics) ? raw.diagnostics : []
      const diagnostics: Array<UnsupportedPattern> = []
      for (const item of rawDiagnostics) {
        if (Predicate.isObject(item) && (item as Record<string, unknown>)._tag === "UnsupportedPattern") {
          const rec = item as Record<string, unknown>
          const rawPath = Array.isArray(rec.path) ? rec.path : []
          diagnostics.push({
            _tag: "UnsupportedPattern",
            path: rawPath.map((segment) =>
              typeof segment === "number" ? segment : typeof segment === "string" ? segment : String(segment)
            ),
            source: typeof rec.source === "string" ? rec.source : "",
            flags: typeof rec.flags === "string" ? rec.flags : ""
          })
        }
      }
      return {
        _tag: "Exhausted",
        runs: typeof raw.runs === "number" ? raw.runs : 0,
        discards: typeof raw.discards === "number" ? raw.discards : 0,
        seed: typeof raw.seed === "number" || typeof raw.seed === "string" ? raw.seed : "",
        diagnostics
      }
    }
    case "ReplayMismatch": {
      const reason = raw.reason
      if (
        reason === "AttemptDiscarded" ||
        reason === "PropertyPassed" ||
        reason === "ShrinkPathUnavailable" ||
        reason === "ShrinkPassed"
      ) {
        return { _tag: "ReplayMismatch", reason }
      }
      return undefined
    }
    default:
      return undefined
  }
}

const fromUnknownInternal = (input: unknown, seen: WeakSet<object>): TestFailure => {
  if (isTestFailure(input)) return input

  if (Predicate.hasProperty(input, InvalidSpecMarker)) {
    const payload = input[InvalidSpecMarker] as InvalidSpecPayload | undefined
    if (
      payload !== undefined &&
      (payload.rule === "SuiteChild" || payload.rule === "DynamicResult" || payload.rule === "DefaultExport") &&
      typeof payload.given === "string"
    ) {
      const stack = payload.site?.stack ?? (Predicate.isError(input) ? input.stack : undefined)
      const location = parseLocation(stack)
      return {
        _tag: "InvalidSpec",
        rule: payload.rule,
        given: payload.given,
        ...(location !== undefined ? { location } : {}),
        ...(typeof stack === "string" ? { stack } : {})
      }
    }
  }

  if (Predicate.hasProperty(input, CheckErrorMarker)) {
    const marker = input[CheckErrorMarker] as CheckErrorPayload | undefined
    const rawResult = marker?.result ?? (input as { readonly result?: Record<string, unknown> }).result
    if (Predicate.isObject(rawResult)) {
      const result = convertPropertyResult(rawResult as Record<string, unknown>, seen)
      if (result !== undefined) {
        const stack = marker?.site?.stack ?? (Predicate.isError(input) ? input.stack : undefined)
        const location = parseLocation(stack)
        return {
          _tag: "PropertyFailed",
          result,
          ...(location !== undefined ? { location } : {}),
          ...(typeof stack === "string" ? { stack } : {})
        }
      }
    }
  }

  if (Predicate.hasProperty(input, LoadErrorMarker)) {
    const record = input as { readonly specifier?: unknown; readonly cause?: unknown }
    if (typeof record.specifier === "string") {
      seen.add(input)
      const nested = record.cause !== undefined && !(Predicate.isObject(record.cause) && seen.has(record.cause))
        ? fromUnknownInternal(record.cause, seen)
        : UnexpectedError.make({ message: "Unknown load failure" })
      return {
        _tag: "LoadFailed",
        specifier: record.specifier,
        cause: nested
      }
    }
  }

  if (Predicate.hasProperty(input, WorkerErrorMarker) || Predicate.hasProperty(input, RpcClientErrorMarker)) {
    seen.add(input)
    const record = input as {
      readonly message?: unknown
      readonly reason?: { readonly cause?: unknown; readonly message?: unknown } | undefined
    }
    const msg = typeof record.message === "string" && record.message.length > 0
      ? record.message
      : typeof record.reason?.message === "string"
      ? record.reason.message
      : "Worker failed"
    const rawCause = record.reason?.cause
    const cause = rawCause !== undefined && !(Predicate.isObject(rawCause) && seen.has(rawCause))
      ? fromUnknownInternal(rawCause, seen)
      : undefined
    return {
      _tag: "WorkerFailed",
      message: msg,
      ...(cause !== undefined ? { cause } : {})
    }
  }

  if (Predicate.isError(input) && isForeignAssertionError(input)) {
    seen.add(input)
    const record = input as unknown as Record<string, unknown>
    const assertion = typeof record.assertion === "string" && record.assertion.length > 0
      ? record.assertion
      : typeof record.operator === "string" && record.operator.length > 0 && record.showDiff !== false
      ? record.operator
      : undefined

    const rawActual = record.actual
    const rawExpected = record.expected
    let expected: Value | undefined
    let actual: Value | undefined
    if (!(rawActual === undefined && rawExpected === undefined)) {
      if (record.showDiff === false) {
        if (rawActual !== undefined) actual = toValue(rawActual)
        if (rawExpected !== undefined) expected = toValue(rawExpected)
      } else {
        expected = toValue(rawExpected)
        actual = toValue(rawActual)
      }
    }

    const stack = typeof input.stack === "string" ? input.stack : undefined
    const location = parseLocation(stack)
    const rawCause = input.cause
    const cause = rawCause !== undefined && !(Predicate.isObject(rawCause) && seen.has(rawCause))
      ? fromUnknownInternal(rawCause, seen)
      : undefined

    return {
      _tag: "AssertionFailed",
      message: input.message,
      ...(assertion !== undefined ? { assertion } : {}),
      ...(expected !== undefined ? { expected } : {}),
      ...(actual !== undefined ? { actual } : {}),
      ...(location !== undefined ? { location } : {}),
      ...(stack !== undefined ? { stack } : {}),
      ...(cause !== undefined ? { cause } : {})
    }
  }

  if (Predicate.isError(input)) {
    seen.add(input)
    const record = input as unknown as Record<string, unknown>
    const rawTag = record._tag
    const rawName = typeof rawTag === "string" && rawTag.length > 0 ? rawTag : input.name
    const name = typeof rawName === "string" && rawName.length > 0 ? rawName : undefined

    const extra: Record<string, unknown> = {}
    let hasExtra = false
    for (const key of Object.keys(input)) {
      if (key === "name" || key === "message" || key === "stack" || key === "cause" || key.startsWith("~")) continue
      extra[key] = safeGet(input, key)
      hasExtra = true
    }
    const value = hasExtra ? toValue(extra) : undefined

    const stack = typeof input.stack === "string" ? input.stack : undefined
    const location = parseLocation(stack)
    const rawCause = input.cause
    const cause = rawCause !== undefined && !(Predicate.isObject(rawCause) && seen.has(rawCause))
      ? fromUnknownInternal(rawCause, seen)
      : undefined

    return {
      _tag: "UnexpectedError",
      message: input.message,
      ...(name !== undefined ? { name } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(location !== undefined ? { location } : {}),
      ...(stack !== undefined ? { stack } : {}),
      ...(cause !== undefined ? { cause } : {})
    }
  }

  const msg = typeof input === "string" ? input : capText(Formatter.format(input)).text
  const rawTag = Predicate.isObject(input) ? safeGet(input, "_tag") : undefined
  const name = typeof rawTag === "string" && rawTag.length > 0 ? rawTag : undefined
  return {
    _tag: "UnexpectedError",
    message: msg,
    ...(name !== undefined ? { name } : {}),
    value: toValue(input)
  }
}

/**
 * Converts any runtime failure value into a structured {@link TestFailure}.
 *
 * **Details**
 *
 * Returns an existing {@link TestFailure} unchanged, classifies known runner,
 * property, loader, worker, and assertion errors into their dedicated
 * variants, and captures any other value as an {@link UnexpectedError}.
 *
 * @stability unstable
 * @category converting
 * @since 4.1.8
 */
export const fromUnknown = (input: unknown): TestFailure => fromUnknownInternal(input, new WeakSet())

const withReasonAnnotations = (
  failure: TestFailure,
  annotations: Context.Context<never>
): TestFailure => {
  if (
    (failure._tag !== "AssertionFailed" &&
      failure._tag !== "PropertyFailed" &&
      failure._tag !== "InvalidSpec" &&
      failure._tag !== "UnexpectedError") ||
    failure.location !== undefined
  ) {
    return failure
  }
  let current: StackFrame | undefined = Context.getOrUndefined(annotations, Cause.StackTrace)
  if (current === undefined) return failure
  let location: Location | undefined
  const lines: Array<string> = []
  while (current !== undefined) {
    const text = current.stack()
    if (typeof text === "string" && text.length > 0) {
      lines.push(text)
      if (location === undefined) {
        location = parseLocation(text)
      }
    }
    current = current.parent
  }
  if (location === undefined && (failure.stack !== undefined || lines.length === 0)) {
    return failure
  }
  return {
    ...failure,
    ...(location !== undefined ? { location } : {}),
    ...(failure.stack === undefined && lines.length > 0 ? { stack: lines.join("\n") } : {})
  }
}

const fromCauseInternal = (
  cause: Cause.Cause<unknown>,
  seen: WeakSet<object>
): Cause.Cause<TestFailure> =>
  Cause.fromReasons(
    cause.reasons.map((reason): Cause.Reason<TestFailure> => {
      if (Cause.isFailReason(reason)) {
        return Cause.makeFailReason(
          withReasonAnnotations(fromUnknownInternal(reason.error, seen), Cause.reasonAnnotations(reason))
        )
      }
      if (Cause.isDieReason(reason)) {
        return Cause.makeDieReason(
          withReasonAnnotations(fromUnknownInternal(reason.defect, seen), Cause.reasonAnnotations(reason))
        )
      }
      return reason
    })
  )

/**
 * Converts every `Fail` and `Die` reason in a `Cause` into a
 * {@link TestFailure} while preserving `Fail`, `Die`, and `Interrupt` reason
 * structure and filling missing source locations from `Cause.StackTrace`
 * annotations.
 *
 * @stability unstable
 * @category converting
 * @since 4.1.8
 */
export const fromCause = (cause: Cause.Cause<unknown>): Cause.Cause<TestFailure> =>
  fromCauseInternal(cause, new WeakSet())

// -----------------------------------------------------------------------------
// Inspection & Formatting
// -----------------------------------------------------------------------------

/**
 * Extracts every {@link TestFailure} from both `Fail` and `Die` reasons of a
 * cause, skipping `Interrupt` reasons.
 *
 * @stability unstable
 * @category getters
 * @since 4.1.8
 */
export const failures = (cause: Cause.Cause<TestFailure>): ReadonlyArray<TestFailure> => {
  const out: Array<TestFailure> = []
  for (const reason of cause.reasons) {
    if (Cause.isFailReason(reason)) {
      out.push(reason.error)
    } else if (Cause.isDieReason(reason)) {
      out.push(isTestFailure(reason.defect) ? reason.defect : fromUnknown(reason.defect))
    }
  }
  return out
}

/**
 * Formats a concise plain-text summary for any {@link TestFailure}.
 *
 * @stability unstable
 * @category formatting
 * @since 4.1.8
 */
export const message = (failure: TestFailure): string => {
  switch (failure._tag) {
    case "AssertionFailed":
      return failure.message
    case "PropertyFailed": {
      const r = failure.result
      switch (r._tag) {
        case "Falsified":
          return `Property falsified after ${r.runs} run(s) and ${r.shrinks} shrink(s) (shrunk input: ${r.shrunkInput.text}, replay: ${r.replay})`
        case "Exhausted":
          return `Property exhausted after ${r.runs} run(s) and ${r.discards} discard(s) (seed: ${r.seed})`
        case "ReplayMismatch":
          return `Property replay mismatch: ${r.reason}`
      }
    }
    case "TimedOut":
      return failure.phase === "test"
        ? `Timeout of ${Duration.format(failure.timeout)} exceeded`
        : `Timeout of ${Duration.format(failure.timeout)} exceeded in ${failure.phase}`
    case "FailingTestPassed":
      return "Expected the test to fail, but it passed"
    case "InvalidSpec":
      switch (failure.rule) {
        case "SuiteChild":
          return `A suite holds specs and hooks only, received ${failure.given}`
        case "DynamicResult":
          return `Test.dynamic must make a suite or a test, received ${failure.given}`
        case "DefaultExport":
          return `The default export of a test file must be made by Test.root, received ${failure.given}`
      }
    case "NoTestsFound":
      return "No tests found"
    case "LoadFailed":
      return `Could not load ${failure.specifier}: ${message(failure.cause)}`
    case "Incomplete":
      return "Test did not finish before its file ended"
    case "WorkerFailed":
      return failure.message
    case "UnexpectedError":
      return failure.message
  }
}
