import * as Cause from "../Cause.ts"
import * as Chunk from "../Chunk.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as Formatter from "../Formatter.ts"
import * as HashMap from "../HashMap.ts"
import * as HashSet from "../HashSet.ts"
import * as Option from "../Option.ts"
import * as Redactable from "../Redactable.ts"
import * as Redacted from "../Redacted.ts"
import * as Result from "../Result.ts"
import { ownEnumerableKeys } from "./record.ts"

/** @internal */
export const isRedactable = (u: unknown): boolean => Redactable.isRedactable(u) || Redacted.isRedacted(u)

const FORMAT_LIMIT = 4096
const truncate = (text: string): string => text.length > FORMAT_LIMIT ? text.slice(0, FORMAT_LIMIT) + "…" : text

// The regular formatter can call user-defined toString methods, read getters
// and drain iterables. Diagnostics must leave the inspected values alone.
/** @internal */
export function formatDiagnostic(input: unknown): string {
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

  function collection(name: string, items: Iterable<unknown>): string {
    return `${name}([${list(items, visit)}])`
  }

  function field(value: object, key: PropertyKey): string {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined) return "<empty>"
    return "value" in descriptor ? visit(descriptor.value) : "<accessor>"
  }

  // Only inspect the public payload of Effect values. In particular, a fiber's
  // context can contain services that must never appear in a failure.
  function renderEffect(value: object): string | undefined {
    if (isRedactable(value)) return "<redacted>"
    if (Fiber.isFiber(value)) return `Fiber(${value.id})`
    if (Option.isOption(value)) return Option.isSome(value) ? `some(${visit(value.value)})` : "none()"
    if (Result.isResult(value)) {
      return Result.isSuccess(value) ? `success(${visit(value.success)})` : `failure(${visit(value.failure)})`
    }
    if (Exit.isExit(value)) {
      return Exit.isSuccess(value) ? `Success(${visit(value.value)})` : `Failure(${visit(value.cause)})`
    }
    if (Cause.isCause(value)) return `Cause(${visit(value.reasons)})`
    if (Cause.isReason(value)) {
      switch (value._tag) {
        case "Fail":
          return `Fail(${visit(value.error)})`
        case "Die":
          return `Die(${visit(value.defect)})`
        case "Interrupt":
          return `Interrupt(${visit(value.fiberId)})`
      }
    }
    if (Chunk.isChunk(value)) return collection("Chunk", value)
    if (HashMap.isHashMap(value)) return collection("HashMap", value)
    if (HashSet.isHashSet(value)) return collection("HashSet", value)
  }

  function visit(value: unknown): string {
    if (--remaining < 0) return "…"
    if (typeof value === "string") return Formatter.format(truncate(value))
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return Formatter.format(value)
    if (ancestors.has(value)) return "[Circular]"
    if (ancestors.size >= 10) return "…"
    ancestors.add(value)
    try {
      const custom = renderEffect(value)
      if (custom !== undefined) return custom
      if (Array.isArray(value)) return `[${list(Array.prototype.keys.call(value), (i) => field(value, i))}]`
      if (value instanceof Map) return collection("Map", Map.prototype.entries.call(value))
      if (value instanceof Set) return collection("Set", Set.prototype.values.call(value))
      if (value instanceof Date || value instanceof RegExp) return Formatter.format(value)
      if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        const name = value.constructor?.name || "TypedArray"
        return collection(name, Array.prototype.values.call(value))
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
