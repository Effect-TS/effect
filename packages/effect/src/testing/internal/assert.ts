/** @internal */
import * as BigDecimal from "../../BigDecimal.ts"
import * as ByteSize from "../../ByteSize.ts"
import * as Cause from "../../Cause.ts"
import * as Chunk from "../../Chunk.ts"
import type * as Clock from "../../Clock.ts"
import * as Context from "../../Context.ts"
import * as DateTime from "../../DateTime.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Equal from "../../Equal.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import * as Formatter from "../../Formatter.ts"
import * as HashMap from "../../HashMap.ts"
import * as HashSet from "../../HashSet.ts"
import { byReferenceInstances, toBytes } from "../../internal/equal.ts"
import * as MutableHashMap from "../../MutableHashMap.ts"
import * as MutableHashSet from "../../MutableHashSet.ts"
import * as MutableList from "../../MutableList.ts"
import * as Option from "../../Option.ts"
import * as Order from "../../Order.ts"
import * as Predicate from "../../Predicate.ts"
import * as Rational from "../../Rational.ts"
import * as Result from "../../Result.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import * as SemVer from "../../SemVer.ts"
import * as Trie from "../../Trie.ts"
import type {
  AssertionError,
  Branch,
  Description,
  Matcher,
  Mismatch,
  RawAssertionFailure,
  Segment
} from "../Assert.ts"

/** @internal */
export const MatcherTypeId = "~effect/testing/Matcher" as const
/** @internal */
export const AssertionFailureTypeId = "~effect/testing/AssertionFailure" as const
/** @internal */
export const MultipleFailuresTypeId = "~effect/testing/Assert/MultipleFailures" as const

const TrieTypeId = "~effect/Trie"
const errorSiteKeys = new Set(["line", "column", "sourceURL", "originalLine", "originalColumn"])

// -----------------------------------------------------------------------------
// Soft assertion collector & barriers
// -----------------------------------------------------------------------------

/** @internal */
export interface SoftCollector {
  readonly errors: Array<AssertionError>
}

/** @internal */
export const SoftCollectorRef = Context.Reference<SoftCollector | undefined>(
  "~effect/testing/Assert/SoftCollector",
  { defaultValue: () => undefined }
)

const syncSoftStack: Array<SoftCollector | undefined> = []

/** @internal */
export const getActiveCollector = (): SoftCollector | undefined => {
  if (syncSoftStack.length > 0) {
    return syncSoftStack[syncSoftStack.length - 1]
  }
  const fiber = Fiber.getCurrent()
  return fiber !== undefined ? fiber.getRef(SoftCollectorRef) : undefined
}

/** @internal */
export const pushSyncCollector = (collector: SoftCollector | undefined): void => {
  syncSoftStack.push(collector)
}

/** @internal */
export const removeSyncCollector = (collector: SoftCollector | undefined): void => {
  const index = syncSoftStack.lastIndexOf(collector)
  if (index !== -1) {
    syncSoftStack.splice(index, 1)
  }
}

/** @internal */
export const withSyncBarrier = <A>(fn: () => A): A => {
  syncSoftStack.push(undefined)
  try {
    return fn()
  } finally {
    syncSoftStack.pop()
  }
}

// -----------------------------------------------------------------------------
// Type & runtime guards
// -----------------------------------------------------------------------------

/** @internal */
export const isMatcher = (u: unknown): u is Matcher<never> =>
  Predicate.isObject(u) && MatcherTypeId in u

/** @internal */
export const isTrie = (u: unknown): u is Trie.Trie<unknown> =>
  Predicate.hasProperty(u, TrieTypeId)

/** @internal */
export const isPromiseLike = (u: unknown): u is PromiseLike<unknown> =>
  (Predicate.isObject(u) || typeof u === "function") &&
  typeof (u as { readonly then?: unknown }).then === "function"

/** @internal */
export const isUnrunEffect = (u: unknown): boolean =>
  Effect.isEffect(u) && !Exit.isExit(u) && !(u instanceof Error)

/** @internal */
export const detectNotRun = (actual: unknown, expected: unknown): string | undefined => {
  if (isUnrunEffect(actual) && !isUnrunEffect(expected)) {
    return "Received an un-run Effect — did you forget yield* / Effect.runPromise?"
  }
  if (Fiber.isFiber(actual) && !Fiber.isFiber(expected)) {
    return "Received a Fiber — did you forget yield* Fiber.join / Fiber.await?"
  }
  if (isPromiseLike(actual) && !isPromiseLike(expected)) {
    return "Received a Promise — did you forget await?"
  }
  return undefined
}

const isMutableListBucket = (u: unknown): boolean => {
  if (!Predicate.isObject(u) || Object.getPrototypeOf(u) !== Object.prototype) return false
  const rec = u as Record<string, unknown>
  return Array.isArray(rec.array) && typeof rec.offset === "number" && typeof rec.mutable === "boolean" &&
    "next" in rec
}

/** @internal */
export const isMutableList = (u: unknown): u is MutableList.MutableList<unknown> => {
  if (!Predicate.isObject(u) || Object.getPrototypeOf(u) !== Object.prototype) return false
  const keys = Object.keys(u)
  if (keys.length !== 3) return false
  const rec = u as Record<string, unknown>
  if (typeof rec.length !== "number" || !("head" in rec) || !("tail" in rec)) return false
  if (rec.head !== undefined && !isMutableListBucket(rec.head)) return false
  if (rec.tail !== undefined && !isMutableListBucket(rec.tail)) return false
  return true
}

/** @internal */
export interface TestClockLike extends Clock.Clock {
  readonly adjust: (duration: Duration.Input) => Effect.Effect<void>
  readonly setTime: (timestamp: number) => Effect.Effect<void>
  readonly withLive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

/** @internal */
export const isTestClock = (clock: Clock.Clock): clock is TestClockLike =>
  typeof (clock as unknown as Record<string, unknown>).adjust === "function" &&
  typeof (clock as unknown as Record<string, unknown>).setTime === "function" &&
  typeof (clock as unknown as Record<string, unknown>).withLive === "function"

/** @internal */
export const kindName = (u: unknown): string => {
  if (u === null) return "null"
  if (u === undefined) return "undefined"
  if (typeof u !== "object") return typeof u
  if (Array.isArray(u)) return "Array"
  if (Option.isOption(u)) return "Option"
  if (Result.isResult(u)) return "Result"
  if (Exit.isExit(u)) return "Exit"
  if (Cause.isCause(u)) return "Cause"
  if (Chunk.isChunk(u)) return "Chunk"
  if (HashMap.isHashMap(u)) return "HashMap"
  if (MutableHashMap.isMutableHashMap(u)) return "MutableHashMap"
  if (HashSet.isHashSet(u)) return "HashSet"
  if (MutableHashSet.isMutableHashSet(u)) return "MutableHashSet"
  if (isTrie(u)) return "Trie"
  if (Context.isContext(u)) return "Context"
  const proto = Object.getPrototypeOf(u)
  if (proto === null || proto === Object.prototype) return "Object"
  const ctor = (u as { readonly constructor?: unknown }).constructor
  if (typeof ctor === "function" && typeof ctor.name === "string" && ctor.name.length > 0) {
    return ctor.name
  }
  return "Object"
}

const isPlainPrototype = (proto: unknown): boolean => proto === Object.prototype || proto === null

// -----------------------------------------------------------------------------
// Lazy message formatting (Redacted-safe via Formatter.format)
// -----------------------------------------------------------------------------

const formatSegment = (segment: Segment): string => {
  switch (segment._tag) {
    case "Key":
      return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment.key)
        ? `.${segment.key}`
        : `[${Formatter.format(segment.key)}]`
    case "Symbol":
      return `[${String(segment.key)}]`
    case "Index":
      return `[${segment.index}]`
    case "MapKey":
      return `[${Formatter.format(segment.key)}]`
    case "Step":
      return `<${segment.label}>`
  }
}

const formatPath = (path: ReadonlyArray<Segment>): string => {
  if (path.length === 0) return ""
  let out = ""
  for (let i = 0; i < path.length; i++) {
    const seg = path[i]
    if (i === 0 && seg._tag === "Key") {
      out += seg.key
    } else if (seg._tag === "Step") {
      out += i === 0 ? `<${seg.label}>` : `.${formatSegment(seg)}`
    } else {
      out += formatSegment(seg)
    }
  }
  return out
}

const formatMismatch = (m: Mismatch): string => {
  const pathText = formatPath(m.path)
  const prefix = pathText.length > 0 ? `at ${pathText}: ` : ""
  if (typeof m.message === "string" && m.message.length > 0) {
    return `${prefix}${m.message}`
  }
  const hasActual = Object.hasOwn(m, "actual")
  const hasExpected = Object.hasOwn(m, "expected")
  switch (m.code) {
    case "Unequal":
      return `${prefix}expected ${Formatter.format(m.expected)}, got ${Formatter.format(m.actual)}`
    case "Missing":
      return hasExpected
        ? `${prefix}missing expected value ${Formatter.format(m.expected)}`
        : `${prefix}missing expected key`
    case "Unexpected":
      return hasActual
        ? `${prefix}unexpected value ${Formatter.format(m.actual)}`
        : `${prefix}unexpected entry`
    case "Kind": {
      const exp = m.params?.expected
      const act = m.params?.actual
      if (typeof exp === "string" && typeof act === "string") {
        return `${prefix}expected ${exp}, got ${act}`
      }
      return `${prefix}incompatible kinds`
    }
    case "ByReference":
      return `${prefix}expected same reference (${Formatter.format(m.expected)}), got ${Formatter.format(m.actual)}`
    case "NotIdentical":
      return `${prefix}expected strictly equal (Object.is) ${Formatter.format(m.expected)}, got ${Formatter.format(m.actual)}`
    case "Identical":
      return `${prefix}expected values not to be strictly equal (Object.is), got ${Formatter.format(m.actual)}`
    case "MissingElement":
      return `${prefix}missing element ${Formatter.format(m.expected)}`
    case "UnexpectedElement":
      return `${prefix}unexpected element ${Formatter.format(m.actual)}`
    default: {
      if (hasExpected && hasActual) {
        return `${prefix}${m.code}: expected ${Formatter.format(m.expected)}, got ${Formatter.format(m.actual)}`
      }
      if (hasActual) {
        return `${prefix}${m.code}: got ${Formatter.format(m.actual)}`
      }
      if (hasExpected) {
        return `${prefix}${m.code}: expected ${Formatter.format(m.expected)}`
      }
      return `${prefix}${m.code}`
    }
  }
}

/** @internal */
export const formatAssertionMessage = (payload: RawAssertionFailure): string => {
  const head = payload.label !== undefined && payload.label.length > 0
    ? `${payload.label}`
    : `${payload.assertion} failed`

  const parts: Array<string> = []
  if (payload.mismatches !== undefined && payload.mismatches.length > 0) {
    const limit = Math.min(payload.mismatches.length, 5)
    for (let i = 0; i < limit; i++) {
      parts.push(formatMismatch(payload.mismatches[i]))
    }
    if (payload.mismatches.length > limit) {
      parts.push(`...and ${payload.mismatches.length - limit} more mismatch(es)`)
    }
  } else if (Object.hasOwn(payload, "expected") && Object.hasOwn(payload, "actual")) {
    parts.push(`expected ${Formatter.format(payload.expected)}, got ${Formatter.format(payload.actual)}`)
  } else if (Object.hasOwn(payload, "actual")) {
    parts.push(`got ${Formatter.format(payload.actual)}`)
  }

  const waited = payload.waited !== undefined
    ? ` (after ${payload.waited.attempts} attempt(s), ${payload.waited.elapsedMillis}ms on ${payload.waited.clock} clock)`
    : ""

  if (parts.length === 0) {
    return `${head}${waited}`
  }
  if (payload.label !== undefined && payload.label.length > 0) {
    return `${head}${waited}: ${parts.join("; ")}`
  }
  return `${payload.assertion}${waited}: ${parts.join("; ")}`
}

// -----------------------------------------------------------------------------
// Payload & AssertionError creation
// -----------------------------------------------------------------------------

/** @internal */
export interface FailureOptions {
  readonly assertion: string
  readonly label?: string | undefined
  readonly description?: Description | undefined
  readonly mismatches?: ReadonlyArray<Mismatch> | undefined
  readonly hasExpected?: boolean | undefined
  readonly expected?: unknown
  readonly hasActual?: boolean | undefined
  readonly actual?: unknown
  readonly waited?: RawAssertionFailure["waited"]
  readonly site?: Error | undefined
  readonly cause?: unknown
}

/** @internal */
export const makeRawPayload = (options: FailureOptions): RawAssertionFailure => {
  const payload: {
    assertion: string
    label?: string | undefined
    description?: Description | undefined
    mismatches?: ReadonlyArray<Mismatch> | undefined
    expected?: unknown
    actual?: unknown
    waited?: RawAssertionFailure["waited"]
    site?: Error | undefined
    cause?: unknown
  } = {
    assertion: options.assertion
  }
  if (options.label !== undefined) payload.label = options.label
  if (options.description !== undefined) payload.description = options.description
  if (options.mismatches !== undefined) payload.mismatches = options.mismatches
  if (options.hasExpected) payload.expected = options.expected
  if (options.hasActual) payload.actual = options.actual
  if (options.waited !== undefined) payload.waited = options.waited
  if (options.site !== undefined) payload.site = options.site
  if (options.cause !== undefined) payload.cause = options.cause
  return payload
}

// -----------------------------------------------------------------------------
// Structural + Equal Comparison Engine
// -----------------------------------------------------------------------------

const hasVisited = (visited: WeakMap<object, WeakSet<object>>, a: object, e: object): boolean => {
  const set = visited.get(a)
  return set !== undefined && set.has(e)
}

const addVisited = (visited: WeakMap<object, WeakSet<object>>, a: object, e: object): void => {
  let set = visited.get(a)
  if (set === undefined) {
    set = new WeakSet()
    visited.set(a, set)
  }
  set.add(e)
}

const removeVisited = (visited: WeakMap<object, WeakSet<object>>, a: object, e: object): void => {
  visited.get(a)?.delete(e)
}

const prefixMismatches = (
  mismatches: ReadonlyArray<Mismatch>,
  prefix: ReadonlyArray<Segment>
): ReadonlyArray<Mismatch> => {
  if (prefix.length === 0 || mismatches.length === 0) return mismatches
  return mismatches.map((m) => ({
    ...m,
    path: [...prefix, ...m.path]
  }))
}

const compareSequences = (
  actual: ReadonlyArray<unknown>,
  expected: ReadonlyArray<unknown>,
  path: ReadonlyArray<Segment>,
  visited: WeakMap<object, WeakSet<object>>
): Array<Mismatch> => {
  const out: Array<Mismatch> = []
  const minLen = Math.min(actual.length, expected.length)
  for (let i = 0; i < minLen; i++) {
    const inner = compareEqual(actual[i], expected[i], [...path, { _tag: "Index", index: i }], visited)
    for (let j = 0; j < inner.length; j++) out.push(inner[j])
  }
  for (let i = minLen; i < expected.length; i++) {
    out.push({ path: [...path, { _tag: "Index", index: i }], code: "Missing", expected: expected[i] })
  }
  for (let i = minLen; i < actual.length; i++) {
    out.push({ path: [...path, { _tag: "Index", index: i }], code: "Unexpected", actual: actual[i] })
  }
  return out
}

const compareKeyedEntries = (
  actualEntries: ReadonlyArray<readonly [unknown, unknown]>,
  expectedEntries: ReadonlyArray<readonly [unknown, unknown]>,
  lookup: (key: unknown) => Option.Option<unknown>,
  path: ReadonlyArray<Segment>,
  visited: WeakMap<object, WeakSet<object>>
): Array<Mismatch> => {
  const out: Array<Mismatch> = []
  const matchedActualIndices = new Set<number>()
  const actualKeyToIndex = new Map<unknown, number>()
  for (let i = 0; i < actualEntries.length; i++) {
    actualKeyToIndex.set(actualEntries[i][0], i)
  }

  for (let i = 0; i < expectedEntries.length; i++) {
    const [eKey, eVal] = expectedEntries[i]
    const direct = lookup(eKey)
    if (Option.isSome(direct)) {
      const idx = actualKeyToIndex.get(eKey)
      if (idx !== undefined) {
        matchedActualIndices.add(idx)
      } else {
        for (let k = 0; k < actualEntries.length; k++) {
          if (!matchedActualIndices.has(k) && compareEqual(actualEntries[k][0], eKey, [], new WeakMap()).length === 0) {
            matchedActualIndices.add(k)
            break
          }
        }
      }
      const inner = compareEqual(direct.value, eVal, [...path, { _tag: "MapKey", key: eKey }], visited)
      for (let j = 0; j < inner.length; j++) out.push(inner[j])
      continue
    }

    // Fallback: structural key search among unmatched entries
    let foundIdx = -1
    if (Predicate.isObject(eKey)) {
      for (let k = 0; k < actualEntries.length; k++) {
        if (!matchedActualIndices.has(k) && compareEqual(actualEntries[k][0], eKey, [], new WeakMap()).length === 0) {
          foundIdx = k
          break
        }
      }
    }
    if (foundIdx !== -1) {
      matchedActualIndices.add(foundIdx)
      const inner = compareEqual(actualEntries[foundIdx][1], eVal, [...path, { _tag: "MapKey", key: eKey }], visited)
      for (let j = 0; j < inner.length; j++) out.push(inner[j])
    } else {
      out.push({ path: [...path, { _tag: "MapKey", key: eKey }], code: "Missing", expected: eVal })
    }
  }

  for (let i = 0; i < actualEntries.length; i++) {
    if (!matchedActualIndices.has(i)) {
      const [aKey, aVal] = actualEntries[i]
      out.push({ path: [...path, { _tag: "MapKey", key: aKey }], code: "Unexpected", actual: aVal })
    }
  }

  return out
}

const isSimplePrimitive = (u: unknown): boolean =>
  u === null ||
  u === undefined ||
  typeof u === "boolean" ||
  typeof u === "number" ||
  typeof u === "bigint" ||
  typeof u === "string" ||
  typeof u === "symbol"

/**
 * Unordered matching using an O(N + M) frequency map fast path for primitives,
 * and Kuhn's maximum bipartite matching for general values and Matchers.
 *
 * @internal
 */
export const matchUnordered = (
  actuals: ReadonlyArray<unknown>,
  expecteds: ReadonlyArray<unknown>,
  subsetOnly: boolean,
  path: ReadonlyArray<Segment>
): Array<Mismatch> => {
  // Fast path: all primitives (no Matchers or objects)
  let allPrimitive = true
  for (let i = 0; i < actuals.length; i++) {
    if (!isSimplePrimitive(actuals[i])) {
      allPrimitive = false
      break
    }
  }
  if (allPrimitive) {
    for (let i = 0; i < expecteds.length; i++) {
      if (!isSimplePrimitive(expecteds[i])) {
        allPrimitive = false
        break
      }
    }
  }

  if (allPrimitive) {
    const counts = new Map<unknown, number>()
    for (let i = 0; i < actuals.length; i++) {
      const v = actuals[i] === 0 ? 0 : actuals[i]
      counts.set(v, (counts.get(v) ?? 0) + 1)
    }
    const out: Array<Mismatch> = []
    for (let i = 0; i < expecteds.length; i++) {
      const raw = expecteds[i]
      const v = raw === 0 ? 0 : raw
      const count = counts.get(v) ?? 0
      if (count > 0) {
        counts.set(v, count - 1)
      } else {
        out.push({ path, code: "MissingElement", expected: raw })
      }
    }
    if (!subsetOnly) {
      for (const [v, remaining] of counts.entries()) {
        for (let r = 0; r < remaining; r++) {
          out.push({ path, code: "UnexpectedElement", actual: v })
        }
      }
    }
    return out
  }

  // General path: Kuhn's maximum bipartite matching
  const n = actuals.length
  const m = expecteds.length
  const adj: Array<Array<number>> = Array.from({ length: m }, () => [])
  for (let ei = 0; ei < m; ei++) {
    const exp = expecteds[ei]
    for (let ai = 0; ai < n; ai++) {
      if (compareEqual(actuals[ai], exp, [], new WeakMap()).length === 0) {
        adj[ei].push(ai)
      }
    }
  }

  const matchActual = new Int32Array(n).fill(-1)
  const matchExpected = new Int32Array(m).fill(-1)

  const dfs = (ei: number, seen: Uint8Array): boolean => {
    const neighbors = adj[ei]
    for (let k = 0; k < neighbors.length; k++) {
      const ai = neighbors[k]
      if (seen[ai] === 1) continue
      seen[ai] = 1
      if (matchActual[ai] === -1 || dfs(matchActual[ai], seen)) {
        matchActual[ai] = ei
        matchExpected[ei] = ai
        return true
      }
    }
    return false
  }

  for (let ei = 0; ei < m; ei++) {
    dfs(ei, new Uint8Array(n))
  }

  const out: Array<Mismatch> = []
  for (let ei = 0; ei < m; ei++) {
    if (matchExpected[ei] === -1) {
      out.push({ path, code: "MissingElement", expected: expecteds[ei] })
    }
  }
  if (!subsetOnly) {
    for (let ai = 0; ai < n; ai++) {
      if (matchActual[ai] === -1) {
        out.push({ path, code: "UnexpectedElement", actual: actuals[ai] })
      }
    }
  }
  return out
}

/** @internal */
export const compareCauses = (
  actual: Cause.Cause<unknown>,
  expected: Cause.Cause<unknown>,
  path: ReadonlyArray<Segment>,
  visited: WeakMap<object, WeakSet<object>> = new WeakMap()
): Array<Mismatch> => {
  const out: Array<Mismatch> = []
  const aReasons = actual.reasons
  const eReasons = expected.reasons
  const minLen = Math.min(aReasons.length, eReasons.length)

  for (let i = 0; i < minLen; i++) {
    const aR = aReasons[i]
    const eR = eReasons[i]
    const rPath: ReadonlyArray<Segment> = [...path, { _tag: "Index", index: i }]
    if (aR._tag !== eR._tag) {
      out.push({
        path: rPath,
        code: "Kind",
        actual: aR,
        expected: eR,
        params: { expected: eR._tag, actual: aR._tag }
      })
      continue
    }
    if (Cause.isFailReason(aR) && Cause.isFailReason(eR)) {
      const inner = compareEqual(aR.error, eR.error, [...rPath, { _tag: "Key", key: "error" }], visited)
      for (let j = 0; j < inner.length; j++) out.push(inner[j])
    } else if (Cause.isDieReason(aR) && Cause.isDieReason(eR)) {
      const inner = compareEqual(aR.defect, eR.defect, [...rPath, { _tag: "Key", key: "defect" }], visited)
      for (let j = 0; j < inner.length; j++) out.push(inner[j])
    } else if (Cause.isInterruptReason(aR) && Cause.isInterruptReason(eR)) {
      if (aR.fiberId !== eR.fiberId) {
        out.push({
          path: [...rPath, { _tag: "Key", key: "fiberId" }],
          code: "Unequal",
          actual: aR.fiberId,
          expected: eR.fiberId
        })
      }
    }
  }

  for (let i = minLen; i < eReasons.length; i++) {
    out.push({ path: [...path, { _tag: "Index", index: i }], code: "Missing", expected: eReasons[i] })
  }
  for (let i = minLen; i < aReasons.length; i++) {
    out.push({ path: [...path, { _tag: "Index", index: i }], code: "Unexpected", actual: aReasons[i] })
  }
  return out
}

const compareBytes = (
  aBytes: Uint8Array | undefined,
  eBytes: Uint8Array | undefined,
  actual: unknown,
  expected: unknown,
  path: ReadonlyArray<Segment>
): Array<Mismatch> => {
  if (aBytes === undefined || eBytes === undefined) {
    return aBytes === eBytes ? [] : [{ path, code: "Unequal", actual, expected }]
  }
  const out: Array<Mismatch> = []
  const minLen = Math.min(aBytes.length, eBytes.length)
  for (let i = 0; i < minLen; i++) {
    if (aBytes[i] !== eBytes[i]) {
      out.push({
        path: [...path, { _tag: "Index", index: i }],
        code: "Unequal",
        actual: aBytes[i],
        expected: eBytes[i]
      })
      if (out.length >= 16) break
    }
  }
  if (aBytes.length !== eBytes.length) {
    out.push({
      path: [...path, { _tag: "Step", label: "byteLength" }],
      code: "Unequal",
      actual: aBytes.length,
      expected: eBytes.length
    })
  }
  return out
}

const ownObjectKeys = (obj: object, isErrorObj: boolean): Array<PropertyKey> => {
  const names = Object.getOwnPropertyNames(obj)
  const syms = Object.getOwnPropertySymbols(obj)
  const out: Array<PropertyKey> = []
  for (let i = 0; i < names.length; i++) {
    const k = names[i]
    if (isErrorObj) {
      if (k === "stack") continue
      if (errorSiteKeys.has(k) && !Object.prototype.propertyIsEnumerable.call(obj, k)) continue
    }
    out.push(k)
  }
  for (let i = 0; i < syms.length; i++) {
    out.push(syms[i])
  }
  return out
}

/** @internal */
export const compareEqual = (
  actual: unknown,
  expected: unknown,
  path: ReadonlyArray<Segment> = [],
  visited: WeakMap<object, WeakSet<object>> = new WeakMap()
): ReadonlyArray<Mismatch> => {
  // 1. Matcher at any depth
  if (isMatcher(expected)) {
    return prefixMismatches(expected.match(actual), path)
  }

  // 2. Un-run Effect / Fiber / Promise detection
  const notRunMessage = detectNotRun(actual, expected)
  if (notRunMessage !== undefined) {
    return [{ path, code: "NotRun", actual, expected, message: notRunMessage }]
  }

  // 3. byReferenceInstances
  if (
    (Predicate.isObject(actual) && byReferenceInstances.has(actual)) ||
    (Predicate.isObject(expected) && byReferenceInstances.has(expected))
  ) {
    return actual === expected
      ? []
      : [{ path, code: "ByReference", actual, expected }]
  }

  // 4. Primitives & identity (-0 === +0, NaN === NaN)
  if (actual === expected) return []
  if (typeof actual === "number" && typeof expected === "number" && Number.isNaN(actual) && Number.isNaN(expected)) {
    return []
  }
  if (!Predicate.isObject(actual) || !Predicate.isObject(expected)) {
    return [{ path, code: "Unequal", actual, expected }]
  }

  // 5. Cycle guard
  if (hasVisited(visited, actual, expected)) return []
  addVisited(visited, actual, expected)

  try {
    // 6. Composite Effect containers (walked structurally for nested paths & Matchers)
    if (Option.isOption(actual) || Option.isOption(expected)) {
      if (!Option.isOption(actual) || !Option.isOption(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      if (Option.isNone(actual) && Option.isNone(expected)) return []
      if (Option.isSome(actual) && Option.isSome(expected)) {
        return compareEqual(actual.value, expected.value, [...path, { _tag: "Key", key: "value" }], visited)
      }
      return [{ path, code: "Unequal", actual, expected }]
    }

    if (Result.isResult(actual) || Result.isResult(expected)) {
      if (!Result.isResult(actual) || !Result.isResult(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      if (Result.isSuccess(actual) && Result.isSuccess(expected)) {
        return compareEqual(actual.success, expected.success, [...path, { _tag: "Key", key: "success" }], visited)
      }
      if (Result.isFailure(actual) && Result.isFailure(expected)) {
        return compareEqual(actual.failure, expected.failure, [...path, { _tag: "Key", key: "failure" }], visited)
      }
      return [{ path, code: "Unequal", actual, expected }]
    }

    if (Exit.isExit(actual) || Exit.isExit(expected)) {
      if (!Exit.isExit(actual) || !Exit.isExit(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      if (Exit.isSuccess(actual) && Exit.isSuccess(expected)) {
        return compareEqual(actual.value, expected.value, [...path, { _tag: "Key", key: "value" }], visited)
      }
      if (Exit.isFailure(actual) && Exit.isFailure(expected)) {
        return compareCauses(actual.cause, expected.cause, [...path, { _tag: "Key", key: "cause" }], visited)
      }
      return [{ path, code: "Unequal", actual, expected }]
    }

    if (Cause.isCause(actual) || Cause.isCause(expected)) {
      if (!Cause.isCause(actual) || !Cause.isCause(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareCauses(actual, expected, path, visited)
    }

    if (Array.isArray(actual) || Array.isArray(expected)) {
      if (!Array.isArray(actual) || !Array.isArray(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareSequences(actual, expected, path, visited)
    }

    if (Chunk.isChunk(actual) || Chunk.isChunk(expected)) {
      if (!Chunk.isChunk(actual) || !Chunk.isChunk(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareSequences(Chunk.toReadonlyArray(actual), Chunk.toReadonlyArray(expected), path, visited)
    }

    if (isMutableList(actual) && isMutableList(expected)) {
      return compareSequences(MutableList.toArray(actual), MutableList.toArray(expected), path, visited)
    }

    if (actual instanceof Map || expected instanceof Map) {
      if (
        !(actual instanceof Map) ||
        !(expected instanceof Map) ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
      ) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareKeyedEntries(
        Array.from(actual.entries()),
        Array.from(expected.entries()),
        (k) => actual.has(k) ? Option.some(actual.get(k)) : Option.none(),
        path,
        visited
      )
    }

    if (HashMap.isHashMap(actual) || HashMap.isHashMap(expected)) {
      if (!HashMap.isHashMap(actual) || !HashMap.isHashMap(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareKeyedEntries(
        Array.from(HashMap.entries(actual)),
        Array.from(HashMap.entries(expected)),
        (k) => HashMap.get(actual, k),
        path,
        visited
      )
    }

    if (MutableHashMap.isMutableHashMap(actual) || MutableHashMap.isMutableHashMap(expected)) {
      if (!MutableHashMap.isMutableHashMap(actual) || !MutableHashMap.isMutableHashMap(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareKeyedEntries(
        Array.from(actual),
        Array.from(expected),
        (k) => MutableHashMap.get(actual, k),
        path,
        visited
      )
    }

    if (isTrie(actual) || isTrie(expected)) {
      if (!isTrie(actual) || !isTrie(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareKeyedEntries(
        Array.from(Trie.entries(actual)),
        Array.from(Trie.entries(expected)),
        (k) => typeof k === "string" ? Trie.get(actual, k) : Option.none(),
        path,
        visited
      )
    }

    if (actual instanceof Set || expected instanceof Set) {
      if (
        !(actual instanceof Set) ||
        !(expected instanceof Set) ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
      ) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return matchUnordered(Array.from(actual), Array.from(expected), false, path)
    }

    if (HashSet.isHashSet(actual) || HashSet.isHashSet(expected)) {
      if (!HashSet.isHashSet(actual) || !HashSet.isHashSet(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return matchUnordered(Array.from(actual), Array.from(expected), false, path)
    }

    if (MutableHashSet.isMutableHashSet(actual) || MutableHashSet.isMutableHashSet(expected)) {
      if (!MutableHashSet.isMutableHashSet(actual) || !MutableHashSet.isMutableHashSet(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return matchUnordered(Array.from(actual), Array.from(expected), false, path)
    }

    if (Context.isContext(actual) || Context.isContext(expected)) {
      if (!Context.isContext(actual) || !Context.isContext(expected)) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareKeyedEntries(
        Array.from(actual.mapUnsafe.entries()),
        Array.from(expected.mapUnsafe.entries()),
        (k) => typeof k === "string" && actual.mapUnsafe.has(k) ? Option.some(actual.mapUnsafe.get(k)) : Option.none(),
        path,
        visited
      )
    }

    if (actual instanceof Date || expected instanceof Date) {
      if (
        !(actual instanceof Date) ||
        !(expected instanceof Date) ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
      ) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      const at = actual.getTime()
      const et = expected.getTime()
      if (at === et || (Number.isNaN(at) && Number.isNaN(et))) return []
      return [{ path, code: "Unequal", actual, expected }]
    }

    if (actual instanceof RegExp || expected instanceof RegExp) {
      if (
        !(actual instanceof RegExp) ||
        !(expected instanceof RegExp) ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
      ) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return actual.source === expected.source && actual.flags === expected.flags
        ? []
        : [{ path, code: "Unequal", actual, expected }]
    }

    if (actual instanceof ArrayBuffer || expected instanceof ArrayBuffer) {
      if (
        !(actual instanceof ArrayBuffer) ||
        !(expected instanceof ArrayBuffer) ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
      ) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareBytes(toBytes(actual, 8), toBytes(expected, 8), actual, expected, path)
    }

    if (
      typeof SharedArrayBuffer !== "undefined" &&
      (actual instanceof SharedArrayBuffer || expected instanceof SharedArrayBuffer)
    ) {
      if (
        !(actual instanceof SharedArrayBuffer) ||
        !(expected instanceof SharedArrayBuffer) ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
      ) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      return compareBytes(toBytes(actual, 9), toBytes(expected, 9), actual, expected, path)
    }

    if (ArrayBuffer.isView(actual) || ArrayBuffer.isView(expected)) {
      if (
        !ArrayBuffer.isView(actual) ||
        !ArrayBuffer.isView(expected) ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
      ) {
        return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
      }
      const aBytes = actual instanceof DataView
        ? toBytes(actual, 7)
        : new Uint8Array(actual.buffer, actual.byteOffset, actual.byteLength)
      const eBytes = expected instanceof DataView
        ? toBytes(expected, 7)
        : new Uint8Array(expected.buffer, expected.byteOffset, expected.byteLength)
      return compareBytes(aBytes, eBytes, actual, expected, path)
    }

    // 7. Atomic Equal values (Duration, DateTime, BigDecimal, Rational, SemVer, Redacted, Graph, custom Equal)
    // Calls a[Equal.symbol](e) directly — never Equal.equals / Hash.hash (avoiding WeakMap cache staleness!)
    if (Equal.isEqual(actual) || Equal.isEqual(expected)) {
      if (Equal.isEqual(actual) && Equal.isEqual(expected)) {
        return actual[Equal.symbol](expected) ? [] : [{ path, code: "Unequal", actual, expected }]
      }
      return [{ path, code: "Kind", actual, expected, params: { expected: kindName(expected), actual: kindName(actual) } }]
    }

    // 8. Prototype agreement for plain objects, Data.Class, Schema.Class, Error, and general classes
    const protoA = Object.getPrototypeOf(actual)
    const protoE = Object.getPrototypeOf(expected)
    if (protoA !== protoE && !(isPlainPrototype(protoA) && isPlainPrototype(protoE))) {
      return [{
        path,
        code: "Kind",
        actual,
        expected,
        params: { expected: kindName(expected), actual: kindName(actual) }
      }]
    }

    // 9. Own property comparison (plus Error name/message)
    const isErr = actual instanceof Error && expected instanceof Error
    const out: Array<Mismatch> = []

    if (isErr) {
      if (actual.name !== expected.name) {
        out.push({
          path: [...path, { _tag: "Key", key: "name" }],
          code: "Unequal",
          actual: actual.name,
          expected: expected.name
        })
      }
      if (actual.message !== expected.message) {
        out.push({
          path: [...path, { _tag: "Key", key: "message" }],
          code: "Unequal",
          actual: actual.message,
          expected: expected.message
        })
      }
    }

    const aKeys = ownObjectKeys(actual, isErr)
    const eKeys = ownObjectKeys(expected, isErr)
    const aKeySet = new Set<PropertyKey>(aKeys)
    const eKeySet = new Set<PropertyKey>(eKeys)
    const aRec = actual as Record<PropertyKey, unknown>
    const eRec = expected as Record<PropertyKey, unknown>

    for (let i = 0; i < eKeys.length; i++) {
      const k = eKeys[i]
      if (isErr && (k === "name" || k === "message")) continue
      const seg: Segment = typeof k === "symbol" ? { _tag: "Symbol", key: k } : { _tag: "Key", key: String(k) }
      if (!aKeySet.has(k)) {
        out.push({ path: [...path, seg], code: "Missing", expected: eRec[k] })
      } else {
        const inner = compareEqual(aRec[k], eRec[k], [...path, seg], visited)
        for (let j = 0; j < inner.length; j++) out.push(inner[j])
      }
    }

    for (let i = 0; i < aKeys.length; i++) {
      const k = aKeys[i]
      if (isErr && (k === "name" || k === "message")) continue
      if (!eKeySet.has(k)) {
        const seg: Segment = typeof k === "symbol" ? { _tag: "Symbol", key: k } : { _tag: "Key", key: String(k) }
        out.push({ path: [...path, seg], code: "Unexpected", actual: aRec[k] })
      }
    }

    return out
  } finally {
    removeVisited(visited, actual, expected)
  }
}

/** @internal */
export const comparePartial = (
  actual: unknown,
  expected: unknown,
  path: ReadonlyArray<Segment> = [],
  visited: WeakMap<object, WeakSet<object>> = new WeakMap()
): ReadonlyArray<Mismatch> => {
  if (isMatcher(expected)) {
    return prefixMismatches(expected.match(actual), path)
  }
  const notRunMessage = detectNotRun(actual, expected)
  if (notRunMessage !== undefined) {
    return [{ path, code: "NotRun", actual, expected, message: notRunMessage }]
  }
  if (!Predicate.isObject(expected)) {
    return compareEqual(actual, expected, path, visited)
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      return [{ path, code: "Kind", actual, expected, params: { expected: "Array", actual: kindName(actual) } }]
    }
    const out: Array<Mismatch> = []
    const minLen = Math.min(actual.length, expected.length)
    for (let i = 0; i < minLen; i++) {
      const inner = comparePartial(actual[i], expected[i], [...path, { _tag: "Index", index: i }], visited)
      for (let j = 0; j < inner.length; j++) out.push(inner[j])
    }
    for (let i = minLen; i < expected.length; i++) {
      out.push({ path: [...path, { _tag: "Index", index: i }], code: "Missing", expected: expected[i] })
    }
    for (let i = minLen; i < actual.length; i++) {
      out.push({ path: [...path, { _tag: "Index", index: i }], code: "Unexpected", actual: actual[i] })
    }
    return out
  }
  if (!isPlainPrototype(Object.getPrototypeOf(expected))) {
    return compareEqual(actual, expected, path, visited)
  }
  if (!Predicate.isObject(actual)) {
    return [{ path, code: "Kind", actual, expected, params: { expected: "Object", actual: kindName(actual) } }]
  }
  if (hasVisited(visited, actual, expected)) return []
  addVisited(visited, actual, expected)
  try {
    const out: Array<Mismatch> = []
    const eKeys = Object.keys(expected)
    const aRec = actual as Record<string, unknown>
    const eRec = expected as Record<string, unknown>
    for (let i = 0; i < eKeys.length; i++) {
      const k = eKeys[i]
      const seg: Segment = { _tag: "Key", key: k }
      if (!(k in actual)) {
        out.push({ path: [...path, seg], code: "Missing", expected: eRec[k] })
      } else {
        const inner = comparePartial(aRec[k], eRec[k], [...path, seg], visited)
        for (let j = 0; j < inner.length; j++) out.push(inner[j])
      }
    }
    return out
  } finally {
    removeVisited(visited, actual, expected)
  }
}

// -----------------------------------------------------------------------------
// SchemaIssue & Cause -> Mismatch conversion
// -----------------------------------------------------------------------------

const propertyKeyToSegment = (key: PropertyKey): Segment =>
  typeof key === "number"
    ? { _tag: "Index", index: key }
    : typeof key === "symbol"
    ? { _tag: "Symbol", key }
    : { _tag: "Key", key }

/** @internal */
export const schemaIssueToMismatches = (
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<Segment> = []
): ReadonlyArray<Mismatch> => {
  switch (issue._tag) {
    case "Pointer":
      return schemaIssueToMismatches(issue.issue, [...path, ...issue.path.map(propertyKeyToSegment)])
    case "Composite":
      return issue.issues.flatMap((sub) => schemaIssueToMismatches(sub, path))
    case "Encoding":
      return schemaIssueToMismatches(issue.issue, [...path, { _tag: "Step", label: "encoding" }])
    case "AnyOf": {
      const branches: Array<Branch> = issue.issues.map((sub) => ({
        mismatches: schemaIssueToMismatches(sub, [])
      }))
      return [{
        path,
        code: "AnyOf",
        ...(SchemaIssue.hasInput(issue) ? { actual: issue.input } : {}),
        branches
      }]
    }
    case "Filter": {
      const rep = issue.filter.annotations?.representation as
        | { readonly id?: unknown; readonly payload?: unknown }
        | undefined
      const input = SchemaIssue.hasInput(issue)
        ? { has: true, value: issue.input }
        : SchemaIssue.hasInput(issue.issue)
        ? { has: true, value: issue.issue.input }
        : { has: false, value: undefined }
      if (rep !== undefined && typeof rep === "object" && rep !== null && typeof rep.id === "string") {
        const params: Record<string, unknown> = {}
        if (rep.payload !== undefined) params.payload = rep.payload
        return [{
          path,
          code: rep.id,
          ...(input.has ? { actual: input.value } : {}),
          ...(Object.keys(params).length > 0 ? { params } : {}),
          message: SchemaIssue.defaultFormatter(issue)
        }]
      }
      const expectedAnn = issue.filter.annotations?.expected
      return [{
        path,
        code: "Filter",
        ...(input.has ? { actual: input.value } : {}),
        ...(typeof expectedAnn === "string" ? { params: { expected: expectedAnn } } : {}),
        message: SchemaIssue.defaultFormatter(issue)
      }]
    }
    case "MissingKey":
      return [{
        path,
        code: "Missing",
        ...(SchemaIssue.hasInput(issue) ? { actual: issue.input } : {}),
        message: "Missing key"
      }]
    case "UnexpectedKey":
      return [{
        path,
        code: "Unexpected",
        ...(SchemaIssue.hasInput(issue) ? { actual: issue.input } : {}),
        message: "Unexpected key"
      }]
    case "InvalidType":
      return [{
        path,
        code: "InvalidType",
        ...(SchemaIssue.hasInput(issue) ? { actual: issue.input } : {}),
        params: { expected: issue.ast._tag },
        message: SchemaIssue.defaultFormatter(issue)
      }]
    case "InvalidValue":
      return [{
        path,
        code: "InvalidValue",
        ...(SchemaIssue.hasInput(issue) ? { actual: issue.input } : {}),
        message: SchemaIssue.defaultFormatter(issue)
      }]
    case "Forbidden":
      return [{
        path,
        code: "Forbidden",
        ...(SchemaIssue.hasInput(issue) ? { actual: issue.input } : {}),
        message: SchemaIssue.defaultFormatter(issue)
      }]
    case "OneOf":
      return [{
        path,
        code: "OneOf",
        ...(SchemaIssue.hasInput(issue) ? { actual: issue.input } : {}),
        params: { matches: issue.successes.length },
        message: SchemaIssue.defaultFormatter(issue)
      }]
  }
}

/** @internal */
export const extractSchemaIssueMismatches = (
  value: unknown,
  path: ReadonlyArray<Segment> = []
): ReadonlyArray<Mismatch> | undefined => {
  if (Schema.isSchemaError(value)) {
    return schemaIssueToMismatches(value.issue, path)
  }
  if (SchemaIssue.isIssue(value)) {
    return schemaIssueToMismatches(value, path)
  }
  return undefined
}

/** @internal */
export const causeToMismatches = (
  cause: Cause.Cause<unknown>,
  path: ReadonlyArray<Segment> = []
): ReadonlyArray<Mismatch> => {
  if (cause.reasons.length === 0) {
    return [{ path, code: "EmptyCause", message: "Exit failed with an empty cause" }]
  }
  const out: Array<Mismatch> = []
  for (let i = 0; i < cause.reasons.length; i++) {
    const reason = cause.reasons[i]
    const rPath: ReadonlyArray<Segment> = cause.reasons.length === 1
      ? path
      : [...path, { _tag: "Index", index: i }]
    if (Cause.isFailReason(reason)) {
      const schemaMismatches = extractSchemaIssueMismatches(reason.error, rPath)
      if (schemaMismatches !== undefined) {
        for (let j = 0; j < schemaMismatches.length; j++) out.push(schemaMismatches[j])
      } else {
        out.push({ path: rPath, code: "Fail", actual: reason.error })
      }
    } else if (Cause.isDieReason(reason)) {
      out.push({ path: rPath, code: "Die", actual: reason.defect })
    } else if (Cause.isInterruptReason(reason)) {
      out.push({
        path: rPath,
        code: "Interrupt",
        params: reason.fiberId !== undefined ? { fiberId: reason.fiberId } : undefined
      })
    }
  }
  return out
}

// -----------------------------------------------------------------------------
// Natural Order resolution
// -----------------------------------------------------------------------------

/** @internal */
export const isInvalidOrderValue = (u: unknown): boolean =>
  (typeof u === "number" && Number.isNaN(u)) ||
  (u instanceof Date && Number.isNaN(u.getTime()))

/** @internal */
export const resolveNaturalOrder = (u: unknown): Order.Order<any> | undefined => {
  if (typeof u === "number") return Order.Number
  if (typeof u === "bigint") return Order.BigInt
  if (typeof u === "string") return Order.String
  if (u instanceof Date) return Order.Date
  if (Duration.isDuration(u)) return Duration.Order
  if (DateTime.isDateTime(u)) return DateTime.Order
  if (BigDecimal.isBigDecimal(u)) return BigDecimal.Order
  if (Rational.isRational(u)) return Rational.Order
  if (ByteSize.isByteSize(u)) return ByteSize.Order
  if (SemVer.isSemVer(u)) return SemVer.Order
  return undefined
}
