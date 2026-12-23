/**
 * Formats JavaScript values into readable strings.
 *
 * `format` is intended for logs, diagnostics, and error messages. It handles
 * primitives, objects, arrays, dates, regular expressions, maps, sets, class
 * instances, errors, circular references, and redactable values. `formatJson`
 * wraps JSON formatting with redaction and circular-reference handling, and the
 * module also includes helpers for property keys, paths, and dates.
 *
 * @stability stable
 * @since 4.0.0
 */
import { hasProperty } from "./internal/predicate.ts"
import { getRedacted, redact, symbolRedactable } from "./Redactable.ts"

/**
 * A callable interface representing a function that converts a `Value` into a `Format`, which defaults to `string`.
 *
 * **When to use**
 *
 * Use when you want to type a formatting or rendering function generically, or when you are building a pipeline that accepts pluggable formatters.
 *
 * **Details**
 *
 * This is a pure callable type and carries no runtime implementation. It is contravariant in `Value` and covariant in `Format`.
 *
 * **Example** (Defining a custom formatter)
 *
 * ```ts import.meta.vitest
 * import type { Formatter } from "effect"
 *
 * const upper: Formatter.Formatter<string> = (s) => s.toUpperCase()
 *
 * upper("hello") // => "HELLO"
 * ```
 *
 * @see {@link format}
 * @see {@link formatJson}
 * @stability stable
 * @category models
 * @since 4.0.0
 */
export interface Formatter<in Value, out Format = string> {
  (value: Value): Format
}

/**
 * Converts any JavaScript value into a human-readable string.
 *
 * **When to use**
 *
 * Use when you need to format arbitrary JavaScript values for debugging,
 * logging, or error messages.
 *
 * **Details**
 *
 * - Output is **not** valid JSON; use {@link formatJson} when you need
 *   parseable JSON.
 * - Handles `BigInt`, `Symbol`, `Set`, `Map`, `Date`, `RegExp`, and class
 *   instances that `JSON.stringify` cannot represent.
 * - Circular references are shown as `"[Circular]"` instead of throwing.
 * - Failures while inspecting a value are rendered as diagnostic placeholders instead of throwing.
 * - Primitives: stringified naturally (`null`, `undefined`, `123`, `true`).
 *   Strings are JSON-quoted.
 * - Objects with a custom `toString` (not `Object.prototype.toString`):
 *   `toString()` is called unless `ignoreToString` is `true`.
 * - Errors with a `cause`: formatted as `"<message> (cause: <cause>)"`.
 * - Iterables (`Set`, `Map`, etc.): formatted as
 *   `ClassName([...elements])`.
 * - Class instances: wrapped as `ClassName({...})`.
 * - When listing object properties, includes own string and symbol keys,
 *   including non-enumerable ones. Inherited properties are not listed.
 * - `Redactable` values are automatically redacted.
 * - Arrays/objects with 0–1 entries are inline; larger ones are
 *   pretty-printed when `space` is set.
 * - `space` — indentation unit (number of spaces, or a string like
 *   `"\t"`). Defaults to `0` (compact).
 * - `ignoreToString` — skip calling `toString()`. Defaults to `false`.
 *
 * **Gotchas**
 *
 * When called synchronously from a `toString` method that
 * {@link formatDiagnostic} is rendering, `format` continues that traversal
 * instead of starting its own: the output follows the diagnostic rules and
 * limits, `ignoreToString` is honored, and `space` is ignored.
 *
 * **Example** (Formatting compact output)
 *
 * ```ts import.meta.vitest
 * import { Formatter } from "effect"
 *
 * Formatter.format({ a: 1, b: [2, 3] }) // => "{\"a\":1,\"b\":[2,3]}"
 * ```
 *
 * **Example** (Pretty-printed output)
 *
 * ```ts import.meta.vitest
 * import { Formatter } from "effect"
 *
 * const output = Formatter.format({ a: 1, b: [2, 3] }, { space: 2 })
 * output // => "{\n  \"a\": 1,\n  \"b\": [\n    2,\n    3\n  ]\n}"
 * ```
 *
 * **Example** (Handling circular references)
 *
 * ```ts import.meta.vitest
 * import { Formatter } from "effect"
 *
 * const obj: any = { name: "loop" }
 * obj.self = obj
 * Formatter.format(obj) // => "{\"name\":\"loop\",\"self\":[Circular]}"
 * ```
 *
 * @see {@link formatDiagnostic}
 * @see {@link formatJson}
 * @see {@link Formatter}
 * @stability stable
 * @category formatting
 * @since 2.0.0
 */
export function format(input: unknown, options?: {
  readonly space?: number | string | undefined
  readonly ignoreToString?: boolean | undefined
}): string {
  if (activeDiagnostic) return activeDiagnostic(input, options?.ignoreToString === true)
  const space = options?.space ?? 0
  const ancestors = new WeakSet<object>()
  const gap = !space ? "" : (typeof space === "number" ? " ".repeat(space) : space)
  const ind = (d: number) => gap.repeat(d)

  const wrap = (v: unknown, body: string): string => {
    const ctor = (v as any)?.constructor
    return ctor && ctor !== Object.prototype.constructor && ctor.name ? `${ctor.name}(${body})` : body
  }

  const ownKeys = (o: object): Array<PropertyKey> => {
    try {
      return Reflect.ownKeys(o)
    } catch {
      return ["[ownKeys threw]"]
    }
  }

  function recur(v: unknown, d = 0): string {
    try {
      return recurUnsafe(v, d)
    } catch {
      if ((typeof v === "object" && v !== null) || typeof v === "function") ancestors.delete(v)
      return "[inspection threw]"
    }
  }

  function recurUnsafe(v: unknown, d = 0): string {
    if (typeof v === "string") return JSON.stringify(v)

    if (
      typeof v === "number" ||
      v == null ||
      typeof v === "boolean" ||
      typeof v === "symbol"
    ) return Object.is(v, -0) ? "-0" : String(v)

    if (typeof v === "bigint") return String(v) + "n"

    if (typeof v === "object" || typeof v === "function") {
      if (ancestors.has(v)) return CIRCULAR
      ancestors.add(v)

      let output: string
      if (symbolRedactable in v) {
        output = recur(getRedacted(v as any), d)
      } else if (Array.isArray(v)) {
        output = !gap || v.length <= 1
          ? `[${v.map((x) => recur(x, d)).join(",")}]`
          : `[\n${ind(d + 1)}${v.map((x) => recur(x, d + 1)).join(",\n" + ind(d + 1))}\n${ind(d)}]`
      } else if (v instanceof Date) {
        output = formatDate(v)
      } else if (
        !options?.ignoreToString &&
        hasProperty(v, "toString") &&
        typeof v["toString"] === "function" &&
        v["toString"] !== Object.prototype.toString &&
        v["toString"] !== Array.prototype.toString
      ) {
        const s = safeToString(v)
        output = v instanceof Error && v.cause !== undefined ? `${s} (cause: ${recur(v.cause, d)})` : s
      } else if (Symbol.iterator in v) {
        output = `${v.constructor.name}(${recur(Array.from(v as any), d)})`
      } else {
        const keys = ownKeys(v)
        if (!gap || keys.length <= 1) {
          const body = `{${keys.map((k) => `${formatPropertyKey(k)}:${recur(safeGet(v, k), d)}`).join(",")}}`
          output = wrap(v, body)
        } else {
          const body = `{\n${
            keys.map((k) => `${ind(d + 1)}${formatPropertyKey(k)}: ${recur(safeGet(v, k), d + 1)}`).join(",\n")
          }\n${ind(d)}}`
          output = wrap(v, body)
        }
      }
      ancestors.delete(v)
      return output
    }

    return String(v)
  }

  return recur(input, 0)
}

/**
 * Formats a value for a diagnostic message with limits on depth, visited values, and output length.
 *
 * **When to use**
 *
 * Use to describe an arbitrary value in a failure message, where the value may
 * be large, cyclic, or expensive to inspect.
 *
 * **Details**
 *
 * - Errors are rendered with their string representation, so `message`
 *   getters are read, followed by their enumerable fields and `cause`. An
 *   error with a custom `toString` is rendered by that method alone.
 * - Other property accessors are shown as `<accessor>` without being read,
 *   and arbitrary iterables are left unconsumed.
 * - Calls to `format` made synchronously by a custom `toString` continue
 *   the same traversal, sharing its limits and cycle detection.
 * - `maxDepth` — how many objects deep to descend. Defaults to `10`.
 * - `maxValues` — how many values to visit in total, and how many entries of
 *   one collection to list. Defaults to `100`.
 * - `maxLength` — the length of the output and of each string value before
 *   it is cut. Defaults to `4096`.
 *
 * **Gotchas**
 *
 * - Custom `toString` methods, error `message` getters, and redaction
 *   methods can still execute user code.
 * - Two values that differ only beyond a limit produce the same output. Raise
 *   the limits when the output is used to tell values apart.
 *
 * **Example** (Limiting diagnostic output)
 *
 * ```ts import.meta.vitest
 * import { Formatter } from "effect"
 *
 * Formatter.formatDiagnostic([[[1]]], { maxDepth: 2 }) // => "[[…]]"
 * ```
 *
 * @see {@link format}
 * @stability unstable
 * @category formatting
 * @since 4.2.2
 */
export function formatDiagnostic(input: unknown, options?: {
  readonly maxDepth?: number | undefined
  readonly maxValues?: number | undefined
  readonly maxLength?: number | undefined
}): string {
  const maxDepth = options?.maxDepth ?? 10
  const maxValues = options?.maxValues ?? 100
  const maxLength = options?.maxLength ?? 4096
  const ancestors = new Set<object>()
  let remaining = maxValues
  let ignoreToString = false
  let stringifying: object | undefined

  const truncate = (s: string): string => s.length > maxLength ? s.slice(0, maxLength) + "…" : s

  function list<A>(items: Iterable<A>, render: (item: A) => string): string {
    const parts: Array<string> = []
    for (const item of items) {
      if (remaining <= 0 || parts.length >= maxValues) {
        parts.push("…")
        break
      }
      parts.push(render(item))
    }
    return parts.join(",")
  }

  function property(value: object, key: PropertyKey): string {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor) return "<empty>"
    return "value" in descriptor ? visit(descriptor.value) : "<accessor>"
  }

  function fields(value: object): string {
    const keys = Reflect.ownKeys(value).filter((key) =>
      Object.prototype.propertyIsEnumerable.call(value, key) &&
      (!(value instanceof Error) || (key !== "name" && key !== "message" && key !== "cause"))
    )
    return list(keys, (key) => `${formatPropertyKey(key)}:${property(value, key)}`)
  }

  function structure(value: object): string {
    if (Symbol.iterator in value) return "[Iterable]"
    const ctor = dataProperty(value, "constructor")
    const body = `{${fields(value)}}`
    return ctor && ctor !== Object && ctor.name ? `${ctor.name}(${body})` : body
  }

  function customToString(value: object): Function | undefined {
    if (ignoreToString) return undefined
    const method = dataProperty(value, "toString")
    return typeof method === "function" && method !== Object.prototype.toString &&
        method !== Array.prototype.toString
      ? method
      : undefined
  }

  // Runs a string conversion with nested `format` calls routed back into this traversal.
  function stringify(value: object, method: Function): string {
    const previousDiagnostic = activeDiagnostic
    const previousTarget = stringifying
    activeDiagnostic = nested
    stringifying = value
    try {
      const s = method.call(value)
      return typeof s === "string" ? s : String(s)
    } catch {
      return "[toString threw]"
    } finally {
      activeDiagnostic = previousDiagnostic
      stringifying = previousTarget
    }
  }

  function nested(value: unknown, skipToString: boolean): string {
    const previous = ignoreToString
    ignoreToString = skipToString
    try {
      // A `toString` that formats its own receiver structurally is not a cycle.
      return skipToString && value === stringifying ? structure(value as object) : visit(value)
    } catch {
      return "[inspection threw]"
    } finally {
      ignoreToString = previous
    }
  }

  function visit(value: unknown): string {
    if (--remaining < 0 || ancestors.size >= maxDepth) return "…"
    if (typeof value === "string") return JSON.stringify(truncate(value))
    if (typeof value === "bigint") return `${value}n`
    if (value === null || (typeof value !== "object" && typeof value !== "function")) {
      return Object.is(value, -0) ? "-0" : String(value)
    }
    if (ancestors.has(value)) return CIRCULAR
    ancestors.add(value)
    try {
      if (symbolRedactable in value) return visit(getRedacted(value as any))
      if (Array.isArray(value)) return `[${list(Array.prototype.keys.call(value), (i) => property(value, i))}]`
      if (value instanceof Date) return formatDate(value)
      if (value instanceof Promise) return "[Promise]"
      if (value instanceof Error) {
        const method = customToString(value)
        const custom = method !== undefined && method !== Error.prototype.toString
        const head = stringify(value, custom ? method : Error.prototype.toString)
        let body = ""
        if (!custom) {
          // Listing an error's keys can throw, so keep the message when it does.
          try {
            body = fields(value)
          } catch {
            body = "[inspection threw]"
          }
        }
        const cause = Object.hasOwn(value, "cause") ? ` (cause: ${property(value, "cause")})` : ""
        return `${head}${body ? ` {${body}}` : ""}${cause}`
      }
      if (value instanceof Map) return `Map([${list(Map.prototype.entries.call(value), visit)}])`
      if (value instanceof Set) return `Set([${list(Set.prototype.values.call(value), visit)}])`
      if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        return `${dataProperty(value, "constructor").name}([${list(Array.prototype.values.call(value), visit)}])`
      }
      const method = customToString(value)
      return method ? stringify(value, method) : structure(value)
    } catch {
      return "[inspection threw]"
    } finally {
      ancestors.delete(value)
    }
  }

  return truncate(visit(input))
}

let activeDiagnostic: ((value: unknown, ignoreToString: boolean) => string) | undefined

function dataProperty(value: object, key: PropertyKey): any {
  for (let current: object | null = value; current !== null; current = Object.getPrototypeOf(current)) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key)
    if (descriptor) return descriptor.value
  }
}

const CIRCULAR = "[Circular]"

/**
 * @internal
 */
export function formatPropertyKey(name: PropertyKey): string {
  return typeof name === "string" ? JSON.stringify(name) : String(name)
}

/**
 * Formats an array of property keys as a bracket-notation path string.
 *
 * @internal
 */
export function formatPath(path: ReadonlyArray<PropertyKey>): string {
  return path.map((key) => `[${formatPropertyKey(key)}]`).join("")
}

/**
 * Formats a `Date` as an ISO 8601 string, returning `"Invalid Date"` for
 * invalid dates instead of throwing.
 *
 * @internal
 */
export function formatDate(date: Date): string {
  try {
    return date.toISOString()
  } catch {
    return "Invalid Date"
  }
}

function safeToString(input: any): string {
  try {
    const s = input.toString()
    return typeof s === "string" ? s : String(s)
  } catch {
    return "[toString threw]"
  }
}

function safeGet(input: object, key: PropertyKey): unknown {
  try {
    return (input as any)[key]
  } catch {
    return "[property access threw]"
  }
}

/**
 * Stringifies a value to JSON safely, silently dropping circular references.
 *
 * **When to use**
 *
 * Use when you need valid JSON output, unlike `format`, and the input may
 * contain circular references that should be silently omitted rather than
 * throwing a `TypeError`.
 *
 * **Details**
 *
 * Uses `JSON.stringify` internally with a replacer that tracks the current
 * object ancestry. Circular references are replaced with `undefined`, which
 * omits them from object output. `Redactable` values are automatically redacted
 * before serialization. `BigInt` values are stringified with an `n` suffix.
 * `Error` instances without a `toJSON` property include their enumerable
 * properties plus `name` and `message`. Errors with `toJSON` keep their custom
 * representation. Other values follow standard `JSON.stringify` behavior. The
 * `space` parameter controls indentation and defaults to `0`.
 *
 * **Gotchas**
 *
 * When the root input is `undefined`, a symbol, or a function, `formatJson`
 * returns `"null"` instead of the `undefined` returned by `JSON.stringify`.
 * Nested values retain standard `JSON.stringify` behavior.
 *
 * **Example** (Formatting compact JSON)
 *
 * ```ts import.meta.vitest
 * import { Formatter } from "effect"
 *
 * Formatter.formatJson({ name: "Alice", age: 30 }) // => "{\"name\":\"Alice\",\"age\":30}"
 * ```
 *
 * **Example** (Handling circular references)
 *
 * ```ts import.meta.vitest
 * import { Formatter } from "effect"
 *
 * const obj: any = { name: "test" }
 * obj.self = obj
 * Formatter.formatJson(obj) // => "{\"name\":\"test\"}"
 * ```
 *
 * **Example** (Pretty-printed JSON)
 *
 * ```ts import.meta.vitest
 * import { Formatter } from "effect"
 *
 * const output = Formatter.formatJson({ name: "Alice", age: 30 }, { space: 2 })
 * output // => "{\n  \"name\": \"Alice\",\n  \"age\": 30\n}"
 * ```
 *
 * @see {@link format}
 * @see {@link Formatter}
 * @stability stable
 * @category serialization
 * @since 4.0.0
 */
export function formatJson(input: unknown, options?: {
  readonly space?: number | string | undefined
}): string {
  const ancestors: Array<object> = []
  let sources: WeakMap<object, object> | undefined
  return JSON.stringify(
    input,
    function(this: object, key: string, value: unknown) {
      const original = Object.getOwnPropertyDescriptor(sources?.get(this) ?? this, key)?.value
      const redacted = hasProperty(original, symbolRedactable)
        ? redact(original)
        : redact(value)
      if (typeof redacted === "bigint") {
        return format(redacted)
      }
      if (typeof redacted !== "object" || redacted === null) {
        return redacted
      }
      const current = redacted instanceof Error && !hasProperty(redacted, "toJSON")
        ? { ...redacted, name: redacted.name, message: redacted.message }
        : redacted
      while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
        ancestors.pop()
      }
      if (ancestors.includes(redacted)) {
        return undefined // circular reference
      }
      ancestors.push(redacted)
      if (current !== redacted) {
        ancestors.push(current)
      }
      // Leave boxed primitives intact so JSON.stringify can unbox them natively.
      if (!hasGetter(current) || isJsonPrimitiveWrapper(current)) {
        return current
      }
      const view = redactingView(current)
      ;(sources ??= new WeakMap()).set(view, current)
      ancestors.push(view)
      return view
    },
    options?.space
  ) ?? "null"
}

// Annex B `__lookupGetter__` finds a getter without allocating a property
// descriptor. Engines without it fall back to the descriptor.
const lookupGetter: ((this: object, key: string) => unknown) | undefined = (Object.prototype as any).__lookupGetter__

function hasGetter(object: object): boolean {
  const keys = Object.getOwnPropertyNames(object)
  for (let i = 0; i < keys.length; i++) {
    const getter = lookupGetter !== undefined
      ? lookupGetter.call(object, keys[i])
      : Object.getOwnPropertyDescriptor(object, keys[i])?.get
    if (getter !== undefined) {
      return true
    }
  }
  return false
}

// JSON.stringify reads a getter once, then calls toJSON on the result before
// the replacer sees it, so getter results are redacted at the read. A Proxy
// would do, but not every engine has one, so each key becomes a getter that
// reads the source lazily, with the source as receiver.
function redactingView(object: object): object {
  const view = Array.isArray(object) ? [] : {}
  // JSON.stringify reads every array index, regardless of enumerability
  const keys = Array.isArray(object)
    ? Array.from({ length: object.length }, (_, i) => String(i))
    : Object.keys(object)
  for (const key of keys) {
    Object.defineProperty(view, key, {
      enumerable: true,
      get: () => {
        const value = Reflect.get(object, key)
        return Object.getOwnPropertyDescriptor(object, key)?.get !== undefined ? redact(value) : value
      }
    })
  }
  return view
}

function isJsonPrimitiveWrapper(object: object): boolean {
  // Built-in valueOf checks internal slots across realms without calling user code.
  for (const valueOf of [Number.prototype.valueOf, Boolean.prototype.valueOf, String.prototype.valueOf]) {
    try {
      Reflect.apply(valueOf, object, [])
      return true
    } catch {
      // Try the next wrapper type.
    }
  }
  return false
}
