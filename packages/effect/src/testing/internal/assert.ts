import * as Cause from "../../Cause.ts"
import * as Chunk from "../../Chunk.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import * as Formatter from "../../Formatter.ts"
import * as HashMap from "../../HashMap.ts"
import * as HashSet from "../../HashSet.ts"
import { ownEnumerableKeys } from "../../internal/record.ts"
import * as Option from "../../Option.ts"
import * as Redactable from "../../Redactable.ts"
import * as Redacted from "../../Redacted.ts"
import * as Result from "../../Result.ts"

// -----------------------------------------------------------------------------
// Guards
// -----------------------------------------------------------------------------

/** @internal */
export const isRedactable = (u: unknown): boolean => Redactable.isRedactable(u) || Redacted.isRedacted(u)

// -----------------------------------------------------------------------------
// Formatting
// -----------------------------------------------------------------------------

// Inspect data properties and known collections without replaying arbitrary iterables.
// In particular a nested fiber can reach the whole service context.
const limit = 4096
const truncate = (text: string): string => text.length > limit ? text.slice(0, limit) + "…" : text

/** @internal */
export const format = (input: unknown): string => {
  const ancestors = new Set<object>()
  let remaining = 100

  function list<A>(items: Iterable<A>, render: (item: A) => string): string {
    const parts: Array<string> = []
    for (const item of items) {
      if (remaining <= 0 || parts.length >= 100) {
        parts.push("…")
        break
      }
      parts.push(render(item))
    }
    return parts.join(",")
  }

  function field(value: object, key: PropertyKey): string {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined) return "<empty>"
    return "value" in descriptor ? visit(descriptor.value) : "<accessor>"
  }

  function visit(value: unknown): string {
    if (--remaining < 0) return "…"
    if (typeof value === "string") return Formatter.format(truncate(value))
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return Formatter.format(value)
    if (isRedactable(value)) return "<redacted>"
    if (Fiber.isFiber(value)) return `Fiber(${value.id})`
    if (ancestors.has(value)) return "[Circular]"
    if (ancestors.size >= 10) return "…"
    ancestors.add(value)
    try {
      if (Option.isOption(value)) return Option.isSome(value) ? `some(${visit(value.value)})` : "none()"
      if (Result.isResult(value)) {
        return Result.isSuccess(value)
          ? `success(${visit(value.success)})`
          : `failure(${visit(value.failure)})`
      }
      if (Exit.isExit(value)) {
        return Exit.isSuccess(value)
          ? `Success(${visit(value.value)})`
          : `Failure(${visit(value.cause)})`
      }
      if (Cause.isCause(value)) return `Cause(${visit(value.reasons)})`
      if (Cause.isReason(value)) {
        const payload = Cause.isFailReason(value)
          ? value.error
          : Cause.isDieReason(value)
          ? value.defect
          : value.fiberId
        return `${value._tag}(${visit(payload)})`
      }
      if (Array.isArray(value)) return `[${list(Array.prototype.keys.call(value), (i) => field(value, i))}]`
      if (Chunk.isChunk(value)) return `Chunk([${list(value, visit)}])`
      if (HashMap.isHashMap(value)) return `HashMap([${list(value, visit)}])`
      if (HashSet.isHashSet(value)) return `HashSet([${list(value, visit)}])`
      if (value instanceof Map) return `Map([${list(Map.prototype.entries.call(value), visit)}])`
      if (value instanceof Set) return `Set([${list(Set.prototype.values.call(value), visit)}])`
      if (value instanceof Date || value instanceof RegExp) return Formatter.format(value)
      if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        return `${value.constructor.name}([${list(Array.prototype.values.call(value), visit)}])`
      }
      if (typeof value === "function") return `[Function ${value.name}]`
      if (value instanceof Promise) return "[Promise]"
      if (!(value instanceof Error) && Symbol.iterator in value) return "[Iterable]"
      const fields = list(ownEnumerableKeys(value), (key) => `${Formatter.formatPropertyKey(key)}:${field(value, key)}`)
      if (value instanceof Error) {
        const message = value.message ? `: ${value.message}` : ""
        const cause = Object.hasOwn(value, "cause") ? ` (cause: ${field(value, "cause")})` : ""
        return `${value.name}${message}${fields ? ` {${fields}}` : ""}${cause}`
      }
      return `{${fields}}`
    } finally {
      ancestors.delete(value)
    }
  }

  try {
    return truncate(visit(input))
  } catch {
    return "[inspection threw]"
  }
}

// -----------------------------------------------------------------------------
// Failures
// -----------------------------------------------------------------------------

/**
 * What an assertion reports. `actual` and `expected` count as present when
 * the key is, so `undefined` is a reportable value.
 *
 * The message reads `<label or assertion>: <body> (<note>)`. The body is
 * `reason` when given, else "expected `expectation`, got `actual`", else
 * "expected `expected`, got `actual`".
 *
 * @internal
 */
export interface FailureOptions {
  readonly assertion: string
  readonly label: string | undefined
  readonly reason?: string | undefined
  readonly expectation?: string | undefined
  readonly note?: string | undefined
  readonly expected?: unknown
  readonly actual?: unknown
  readonly cause?: unknown
}

const formatBody = (options: FailureOptions): string | undefined => {
  if (options.reason !== undefined) return options.reason
  const expected = options.expectation ?? ("expected" in options ? format(options.expected) : undefined)
  if (!("actual" in options)) return expected === undefined ? undefined : `expected ${expected}`
  const actual = format(options.actual)
  return expected === undefined ? `got ${actual}` : `expected ${expected}, got ${actual}`
}

/** @internal */
export const formatMessage = (options: FailureOptions): string => {
  const body = formatBody(options)
  const label = options.label || options.assertion
  const message = body === undefined ? options.label || `${options.assertion} failed` : `${label}: ${body}`
  return options.note === undefined ? message : `${message} (${options.note})`
}
