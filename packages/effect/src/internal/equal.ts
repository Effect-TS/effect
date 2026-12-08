// Shared state and helpers for `Equal.ts` and `Hash.ts`.

// JavaScriptCore (Bun, Safari) stamps the construction site onto every Error as
// non-enumerable own properties. Like `stack`, they describe where the error was
// created, not what it is.
const errorSiteKeys = ["line", "column", "sourceURL", "originalLine", "originalColumn"]

const ownKeys = (obj: object): Array<PropertyKey> => {
  const names = Object.getOwnPropertyNames(obj)
  const syms = Object.getOwnPropertySymbols(obj)
  return syms.length > 0 ? [...names, ...syms] : names
}

/** @internal */
export const getAllObjectKeys = (obj: object): Array<PropertyKey> | Set<PropertyKey> => {
  const own = ownKeys(obj)
  const proto = Object.getPrototypeOf(obj)
  if (proto === Object.prototype || proto === null) return own
  const keys = new Set<PropertyKey>(own)

  if (obj instanceof Error) {
    keys.delete("stack")
    for (const key of errorSiteKeys) {
      if (!Object.prototype.propertyIsEnumerable.call(obj, key)) keys.delete(key)
    }
  }

  let current = proto
  while (current !== null && current !== Object.prototype) {
    for (const key of ownKeys(current)) keys.add(key)
    current = Object.getPrototypeOf(current)
  }
  if (typeof obj.constructor === "function" && proto === obj.constructor.prototype) {
    keys.delete("constructor")
  }

  return keys
}

/** @internal */
export const byReferenceInstances = new WeakSet<object>()

const ownValue = (o: unknown, key: PropertyKey): unknown =>
  o == null ? undefined : Object.getOwnPropertyDescriptor(o, key)?.value

/**
 * Classifies built-in web objects whose state lives outside own properties:
 * - `"URLSearchParams" | "Headers" | "FormData"`: compare/hash by `entries()`.
 * - `null`: compare/hash by reference (DOM nodes/ranges, `Blob`/`File`).
 * - `undefined`: ordinary objects.
 *
 * Reads only own data descriptors so no getters run and globals (`FormData`,
 * `Headers`) are never resolved. Falls back to `constructor.name` only for
 * happy-dom's untagged `Blob`, `Headers`, and `FormData` prototypes.
 *
 * @internal
 */
export const webKind = (u: object): "URLSearchParams" | "Headers" | "FormData" | null | undefined => {
  for (let p = Object.getPrototypeOf(u); p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    if (
      (Object.hasOwn(p, "DOCUMENT_NODE") && Object.hasOwn(p, "nodeType")) ||
      (Object.hasOwn(p, "compareBoundaryPoints") && Object.hasOwn(p, "startOffset"))
    ) return null
    const tagged = Object.hasOwn(p, Symbol.toStringTag)
    if (!tagged && !Object.hasOwn(p, "append") && !Object.hasOwn(p, "slice")) continue
    const name = tagged ? ownValue(p, Symbol.toStringTag) : ownValue(ownValue(p, "constructor"), "name")
    switch (name) {
      case "AbstractRange":
        if (tagged) return null
        break
      case "Blob":
        if (Object.hasOwn(p, "arrayBuffer") && Object.hasOwn(p, "slice")) return null
        break
      case "URLSearchParams":
      case "Headers":
      case "FormData":
        if (
          (tagged || name !== "URLSearchParams") &&
          Object.hasOwn(p, "append") && typeof ownValue(p, "entries") === "function"
        ) return name
    }
  }
  return undefined
}

/**
 * True when an array's prototype may supply values for holes (subclasses,
 * custom prototypes, or cross-realm arrays). Indexed properties on
 * `Array.prototype` itself are not supported.
 *
 * @internal
 */
export const mayInheritIndices = (u: ArrayLike<unknown>): boolean =>
  Array.isArray(u) && Object.getPrototypeOf(u) !== Array.prototype

/** @internal */
export const objectKind = (u: object): number =>
  Array.isArray(u) ?
    5 :
    ArrayBuffer.isView(u) ?
    (u instanceof DataView ? 7 : 6) :
    Object.getPrototypeOf(u) === Object.prototype ?
    0 :
    u instanceof Date ?
    1 :
    u instanceof RegExp ?
    2 :
    u instanceof Map ?
    3 :
    u instanceof Set ?
    4 :
    u instanceof ArrayBuffer ?
    8 :
    typeof SharedArrayBuffer !== "undefined" && u instanceof SharedArrayBuffer ?
    9 :
    0

/**
 * Returns `undefined` for detached buffers, which can no longer be read.
 *
 * @internal
 */
export const toBytes = (u: ArrayBufferLike | DataView, kind: number): Uint8Array | undefined => {
  try {
    return kind === 7 ?
      new Uint8Array((u as DataView).buffer, (u as DataView).byteOffset, (u as DataView).byteLength) :
      new Uint8Array(u as ArrayBufferLike)
  } catch {
    return undefined
  }
}

/**
 * Back-edge count used to avoid caching entry-point-dependent hashes and
 * comparisons.
 *
 * @internal
 */
export let backEdges = 0

/** @internal */
export const addBackEdge = (): void => {
  backEdges++
}

/** @internal */
export const hashCache = new WeakMap<object, number>()

// 32-bit MurmurHash3 finalizer.
/** @internal */
export const mix = (h: number): number => {
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  return h ^ (h >>> 16)
}

/**
 * Data-first `Hash.combine` used by `Hash.ts` and runtime data types so
 * hashing does not pull in `Function.dual`.
 *
 * @internal
 */
export const combine = (self: number, b: number): number => mix(Math.imul(self, 0x9e3779b1) + Math.imul(b, 0x85ebca6b))
