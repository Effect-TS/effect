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

/**
 * Tags of the web types that compare and hash by their `entries()`. A
 * `webKind` above `0` indexes this array from `1`.
 *
 * @internal
 */
export const webEntryTags = ["URLSearchParams", "Headers", "FormData"]

const ownValue = (o: unknown, key: PropertyKey): unknown =>
  o == null ? undefined : Object.getOwnPropertyDescriptor(o, key)?.value

// happy-dom leaves these prototypes untagged.
const untaggedNames: ReadonlyArray<unknown> = ["Blob", "Headers", "FormData"]

/**
 * Classifies objects whose state is not visible through their properties.
 *
 * - `1`, `2`, `3`: `URLSearchParams`, `Headers`, `FormData` (see
 *   {@link webEntryTags}), which keep their entries in internal slots.
 * - `-1`: values compared and hashed by reference. Walking the properties of
 *   DOM nodes and ranges traverses the document and can throw, and `Blob`
 *   (including `File`) contents can only be read asynchronously.
 * - `0`: everything else.
 *
 * `Node.prototype` owns `DOCUMENT_NODE` and `nodeType` in every realm. Browsers
 * tag `AbstractRange.prototype` (the base of `Range` and `StaticRange`);
 * happy-dom's `Range.prototype` instead owns `compareBoundaryPoints` and
 * `startOffset`. happy-dom's `Blob`, `Headers`, and `FormData` prototypes have
 * no `Symbol.toStringTag`, so for those names only, an untagged prototype falls
 * back to its constructor's name. Only own data descriptors are read, so no
 * getter runs and the checks work across realms without resolving any global.
 *
 * @internal
 */
export const webKind = (u: object): number => {
  for (let p = Object.getPrototypeOf(u); p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    const tag = ownValue(p, Symbol.toStringTag)
    if (
      tag === "AbstractRange" ||
      (Object.hasOwn(p, "DOCUMENT_NODE") && Object.hasOwn(p, "nodeType")) ||
      (Object.hasOwn(p, "compareBoundaryPoints") && Object.hasOwn(p, "startOffset"))
    ) return -1
    let name = tag
    if (name === undefined) {
      name = ownValue(ownValue(p, "constructor"), "name")
      if (!untaggedNames.includes(name)) continue
    }
    if (name === "Blob" && Object.hasOwn(p, "arrayBuffer") && Object.hasOwn(p, "slice")) return -1
    if (Object.hasOwn(p, "append") && typeof ownValue(p, "entries") === "function") {
      const index = webEntryTags.indexOf(name as string)
      if (index >= 0) return index + 1
    }
  }
  return 0
}

/**
 * Whether index reads on an array may return values its prototype supplies for
 * holes. Arrays inheriting directly from this realm's `Array.prototype` are
 * read by value and checked with `Object.hasOwn` only for `undefined`; other
 * arrays (custom prototypes, subclasses, other realms) check own presence at
 * every index. Index keys on `Array.prototype` itself are not supported.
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
