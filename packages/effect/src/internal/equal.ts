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

const emptyObject = {}

const ownDataValue = (o: object, key: PropertyKey): unknown => Object.getOwnPropertyDescriptor(o, key)?.value

const getDataValue = (proto: object, key: PropertyKey): unknown => {
  for (let p: object | null = proto; p !== null && Object.getPrototypeOf(p) !== null; p = Object.getPrototypeOf(p)) {
    const desc = Object.getOwnPropertyDescriptor(p, key)
    if (desc !== undefined) return desc.value
  }
  return undefined
}

const getAccessor = (proto: object, key: string): ((this: unknown) => unknown) | undefined => {
  for (let p: object | null = proto; p !== null && Object.getPrototypeOf(p) !== null; p = Object.getPrototypeOf(p)) {
    const desc = Object.getOwnPropertyDescriptor(p, key)
    if (desc !== undefined) return desc.get
  }
  return undefined
}

const checkNodeGetter = (getter: (this: unknown) => unknown, u: object): boolean => {
  try {
    return typeof getter.call(u) === "number"
  } catch {
    return false
  }
}

const checkRangeGetter = (getter: (this: unknown) => unknown, u: object): boolean => {
  try {
    const container = getter.call(u)
    return typeof container === "object" && container !== null
  } catch {
    return false
  }
}

let cachedNodeCtor: unknown
let cachedNodeGetter: ((this: unknown) => unknown) | undefined
const getGlobalNodeGetter = (): ((this: unknown) => unknown) | undefined => {
  const ctor = (globalThis as any).Node
  if (ctor !== cachedNodeCtor) {
    cachedNodeCtor = ctor
    const getter = typeof ctor === "function" && ctor.prototype != null &&
        getDataValue(ctor.prototype, "DOCUMENT_NODE") === 9
      ? getAccessor(ctor.prototype, "nodeType")
      : undefined
    cachedNodeGetter = getter !== undefined && !checkNodeGetter(getter, emptyObject) ? getter : undefined
  }
  return cachedNodeGetter
}

let cachedRangeCtor: unknown
let cachedRangeGetter: ((this: unknown) => unknown) | undefined
const getGlobalRangeGetter = (): ((this: unknown) => unknown) | undefined => {
  const ctor = (globalThis as any).AbstractRange ?? (globalThis as any).Range
  if (ctor !== cachedRangeCtor) {
    cachedRangeCtor = ctor
    const getter = typeof ctor === "function" && ctor.prototype != null
      ? getAccessor(ctor.prototype, "startContainer")
      : undefined
    cachedRangeGetter = getter !== undefined && !checkRangeGetter(getter, emptyObject) ? getter : undefined
  }
  return cachedRangeGetter
}

const isForeignDomNode = (u: object, proto: object): boolean => {
  for (let p: object | null = proto; p !== null && Object.getPrototypeOf(p) !== null; p = Object.getPrototypeOf(p)) {
    const getter = Object.getOwnPropertyDescriptor(p, "nodeType")?.get
    if (getter !== undefined) {
      return ownDataValue(p, "ELEMENT_NODE") === 1 &&
        ownDataValue(p, "DOCUMENT_NODE") === 9 &&
        Object.getOwnPropertyDescriptor(p, "ownerDocument")?.get !== undefined &&
        checkNodeGetter(getter, u) &&
        !checkNodeGetter(getter, emptyObject)
    }
  }
  return false
}

const isForeignDomRange = (u: object, proto: object): boolean => {
  for (let p: object | null = proto; p !== null && Object.getPrototypeOf(p) !== null; p = Object.getPrototypeOf(p)) {
    const getter = Object.getOwnPropertyDescriptor(p, "startContainer")?.get
    if (getter !== undefined) {
      const tag = ownDataValue(p, Symbol.toStringTag)
      return (tag === "AbstractRange" || tag === "Range" ||
        typeof ownDataValue(p, "compareBoundaryPoints") === "function") &&
        Object.getOwnPropertyDescriptor(p, "endContainer")?.get !== undefined &&
        Object.getOwnPropertyDescriptor(p, "startOffset")?.get !== undefined &&
        Object.getOwnPropertyDescriptor(p, "endOffset")?.get !== undefined &&
        Object.getOwnPropertyDescriptor(p, "collapsed")?.get !== undefined &&
        checkRangeGetter(getter, u) &&
        !checkRangeGetter(getter, emptyObject)
    }
  }
  return false
}

/**
 * DOM nodes and ranges compare and hash by reference: walking their properties
 * traverses the document and can throw. Uses DOM brand checks so nodes and
 * ranges from other realms and detached documents match without misclassifying
 * ordinary objects.
 *
 * @internal
 */
export const isDomReference = (u: object): boolean => {
  const proto = Object.getPrototypeOf(u)
  if (proto === null || proto === Object.prototype || Object.getPrototypeOf(proto) === null) {
    return false
  }
  if ("nodeType" in u && "ownerDocument" in u) {
    const getter = getGlobalNodeGetter()
    if ((getter !== undefined && checkNodeGetter(getter, u)) || isForeignDomNode(u, proto)) {
      return true
    }
  }
  if ("startContainer" in u && "endContainer" in u && "collapsed" in u) {
    const getter = getGlobalRangeGetter()
    if ((getter !== undefined && checkRangeGetter(getter, u)) || isForeignDomRange(u, proto)) {
      return true
    }
  }
  return false
}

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
