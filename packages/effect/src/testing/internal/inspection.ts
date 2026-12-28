import * as Fiber from "../../Fiber.ts"
import * as Redactable from "../../Redactable.ts"
import * as Redacted from "../../Redacted.ts"
import type * as Schema from "../../Schema.ts"

export const isRedactable = (u: unknown): boolean => Redactable.isRedactable(u) || Redacted.isRedacted(u)
export const maxItems = 100
export const maxDepth = 10
export const truncate = (text: string): string => text.length > 4096 ? text.slice(0, 4096) + "…" : text

export const field = <A>(value: object, key: PropertyKey, visit: (value: unknown) => A): A | string => {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  if (descriptor === undefined) return "<empty>"
  return "value" in descriptor ? visit(descriptor.value) : "<accessor>"
}

// Preserve structured diffs without calling getters, iterators or toJSON.
export const diagnostic = (input: unknown): Schema.Json => inspect(input)

export const inspect = (input: unknown, clipped?: () => void, collections = false, evidence = false): Schema.Json => {
  const omit = () => {
    clipped?.()
    return "…"
  }
  const text = (value: string) => {
    if (value.length > 4096) clipped?.()
    return truncate(value)
  }
  const ancestors = new Set<object>()
  let remaining = evidence ? 1024 : maxItems
  const visit = (value: unknown): Schema.Json => {
    if (--remaining < 0) return omit()
    if (value === null || typeof value === "boolean") return value
    if (typeof value === "number" && Number.isFinite(value) && !(evidence && Object.is(value, -0))) return value
    if (evidence) {
      if (typeof value === "function" || typeof value === "symbol") return omit()
      if (typeof value === "bigint" || typeof value === "undefined" || typeof value === "number") {
        return [typeof value, Object.is(value, -0) ? "-0" : text(String(value))]
      }
    }
    if (typeof value === "function") return "[Function]"
    if (typeof value !== "object") return text(String(value))
    if (isRedactable(value)) return evidence ? ["Redacted"] : "<redacted>"
    if (Fiber.isFiber(value)) return evidence ? omit() : "[Fiber]"
    if (ancestors.has(value)) return evidence ? omit() : "[Circular]"
    if (ancestors.size >= maxDepth) return omit()
    ancestors.add(value)
    try {
      if (evidence && value instanceof Date) return ["Date", String(Date.prototype.getTime.call(value))]
      // Inspect actual collection slots without calling overridden iterators.
      if (collections && (value instanceof Map || value instanceof Set)) {
        const map = value instanceof Map
        const entries = map ? Map.prototype.entries.call(value) : Set.prototype.values.call(value)
        const items: Array<Schema.Json> = []
        for (const entry of entries) {
          if (remaining <= 0) {
            items.push(omit())
            break
          }
          items.push(visit(entry))
        }
        if (evidence) return [map ? "Map" : "Set", items]
        return map ? { _tag: "Map", entries: items } : { _tag: "Set", values: items }
      }
      if (Array.isArray(value)) {
        const items: Array<Schema.Json> = []
        const length = Object.getOwnPropertyDescriptor(value, "length")?.value
        for (let i = 0; i < length; i++) {
          if (remaining <= 0) {
            items.push(omit())
            break
          }
          if (evidence && !Object.hasOwn(Object.getOwnPropertyDescriptor(value, i) ?? {}, "value")) return omit()
          items.push(field(value, i, visit))
          if (items.length >= maxItems) {
            if (i + 1 < length) clipped?.()
            break
          }
        }
        return evidence ? ["Array", items] : items
      }
      // Include typed failure data even for nested errors. Stack text varies
      // between runs. Assertion locations are compared separately.
      const error = evidence && value instanceof Error
      const fields: Record<string, Schema.Json> = Object.create(null)
      let count = 0
      for (const key in value) {
        if (!Object.hasOwn(value, key) || (error && key === "stack")) continue
        if (remaining <= 0 || ++count > maxItems) {
          fields["…"] = omit()
          break
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (evidence && descriptor && !("value" in descriptor)) return omit()
        if (descriptor === undefined || (!evidence && "value" in descriptor && descriptor.value === undefined)) continue
        fields[text(key)] = "value" in descriptor ? visit(descriptor.value) : "<accessor>"
      }
      if (error) {
        const info = errorFields(value)
        if (!info) return omit()
        const cause = Object.getOwnPropertyDescriptor(value, "cause")
        if (cause && !cause.enumerable) {
          if (!("value" in cause)) return omit()
          fields.cause = visit(cause.value)
        }
        return ["Error", text(info.name), text(info.message), fields]
      }
      return evidence ? ["Object", fields] : fields
    } finally {
      ancestors.delete(value)
    }
  }
  try {
    return visit(input)
  } catch {
    clipped?.()
    return "[inspection threw]"
  }
}

// Preserve ordinary Error stacks on the wire without invoking a custom
// stack accessor. Some runtimes implement the native stack as a getter.
const nativeStack = Object.getOwnPropertyDescriptor(new Error(), "stack")?.get
// Only read data properties, including inherited Error names. Even V8's
// native lazy stack getter can invoke a custom name or message accessor.
const read = (value: object, key: string): unknown => {
  for (let obj: object | null = value; obj; obj = Object.getPrototypeOf(obj)) {
    const descriptor = Object.getOwnPropertyDescriptor(obj, key)
    if (descriptor) return descriptor.value
  }
}

const stackOf = (error: object, native: boolean, inheritedAssertionName = false): string | undefined => {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, "stack")
    if (nativeStack && descriptor?.get === nativeStack) {
      if (native) return nativeStack.call(error)
      // Chai supplies its name through an inherited getter. Shadow it only
      // during synchronous native stack formatting, leaving the prototype
      // and all existing own properties intact.
      if (inheritedAssertionName && !Object.hasOwn(error, "name") && Object.isExtensible(error)) {
        Object.defineProperty(error, "name", { value: "AssertionError", configurable: true })
        try {
          return nativeStack.call(error)
        } finally {
          Reflect.deleteProperty(error, "name")
        }
      }
    }
    return typeof descriptor?.value === "string" ? descriptor.value : undefined
  } catch {
    return
  }
}

export const errorFields = (error: Error, includeStack = false) => {
  try {
    const name = read(error, "name")
    const message = read(error, "message")
    if (typeof name !== "string" || typeof message !== "string") return
    const operator = read(error, "operator")
    const stack = includeStack || typeof operator === "string" ? stackOf(error, true) : undefined
    return { name, message, operator, stack }
  } catch {
    return
  }
}

// Diagnostics can retain the readable fields of a foreign assertion even
// when its accessors prevent exact replay.
export const failureFields = (value: object) => {
  const own = (key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value
  const name = read(value, "name")
  const message = read(value, "message")
  const tag = read(value, "_tag")
  const assertion = name === "AssertionError" || own("code") === "ERR_ASSERTION" ||
    (Object.hasOwn(value, "actual") && Object.hasOwn(value, "expected"))
  const show = read(value, "showDiff") !== false
  const operator = show ? read(value, "operator") : undefined
  return {
    assertion,
    name: assertion ? "AssertionError" : typeof tag === "string" ? tag : typeof name === "string" && name || "Error",
    message: typeof message === "string" ? message : undefined,
    stack: stackOf(
      value,
      typeof name === "string" && typeof message === "string",
      assertion && name === undefined && typeof message === "string"
    ),
    cause: read(value, "cause"),
    actual: show ? own("actual") : undefined,
    expected: show ? own("expected") : undefined,
    operator: typeof operator === "string" && operator.length > 0 ? operator : undefined
  }
}
