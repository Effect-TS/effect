/**
 * Assertions for Effect values and plain JavaScript data. Use them in any
 * test framework or directly in application code.
 *
 * `equals` uses `Equal.equals` by default and accepts a custom `Equivalence`.
 * Use `strictEquals` for identity or supply an `Equivalence` to compare
 * specific fields by your own rules.
 *
 * `Equal.equals` and `Hash.hash` cache results for objects. Treat values as
 * immutable after comparing or hashing them. For mutable test data, compare
 * snapshots that also copy any nested values you plan to change.
 *
 * Assertions such as `isSome`, `isSuccess`, and `isExitSuccess` narrow an
 * `Option`, `Result`, or `Exit` respectively. Their counterparts `some`,
 * `success`, and `exitSuccess` also check the contents.
 *
 * A failed assertion throws an {@link AssertionError}. Its `operator` names
 * the assertion, `actual` and `expected` retain the original values, and
 * `message` describes the mismatch. On runtimes without
 * `Error.captureStackTrace`, the stack may include internal assertion frames.
 *
 * @stability unstable
 * @since 4.2.2
 */
import * as Cause from "../Cause.ts"
import * as Chunk from "../Chunk.ts"
import * as Data from "../Data.ts"
import * as Equal from "../Equal.ts"
import type * as Equivalence from "../Equivalence.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as Formatter from "../Formatter.ts"
import * as Hash from "../Hash.ts"
import * as HashMap from "../HashMap.ts"
import * as HashSet from "../HashSet.ts"
import { ownEnumerableKeys } from "../internal/record.ts"
import { type CallSite, captureSite, frames, setStack } from "../internal/tracer.ts"
import * as Option from "../Option.ts"
import * as Order from "../Order.ts"
import * as Predicate from "../Predicate.ts"
import * as Redactable from "../Redactable.ts"
import * as Redacted from "../Redacted.ts"
import * as Result from "../Result.ts"

// -----------------------------------------------------------------------------
// Diagnostics & Formatting
// -----------------------------------------------------------------------------

const isRedactable = (u: unknown): boolean => Redactable.isRedactable(u) || Redacted.isRedacted(u)

const FORMAT_LIMIT = 4096
const truncate = (text: string): string => text.length > FORMAT_LIMIT ? text.slice(0, FORMAT_LIMIT) + "…" : text

// Inspect data properties and known collections without invoking getters or
// replaying arbitrary iterables. Fibers are rendered by ID so their service
// context is never traversed.
const format = (input: unknown): string => {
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
        const name = value.constructor?.name || "TypedArray"
        return `${name}([${list(Array.prototype.values.call(value), visit)}])`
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

interface FailureOptions {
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

const formatMessage = (options: FailureOptions): string => {
  const body = formatBody(options)
  const label = options.label || options.assertion
  const message = body === undefined ? options.label || `${options.assertion} failed` : `${label}: ${body}`
  return options.note === undefined ? message : `${message} (${options.note})`
}

// -----------------------------------------------------------------------------
// Error & Stack Framing
// -----------------------------------------------------------------------------

/**
 * Error thrown by a failed assertion. It preserves the original compared
 * values, the assertion name, and the caller's stack.
 *
 * **Details**
 *
 * JSON and inspection use bounded, redacted descriptions of the values.
 * Arbitrary iterables are shown as `[Iterable]` to avoid consuming them.
 * Read `actual`, `expected` and `cause` directly for the original data.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.2
 */
export class AssertionError extends Data.TaggedError("AssertionError")<{
  readonly message: string
  readonly actual?: unknown
  readonly expected?: unknown
  readonly operator?: string | undefined
  readonly cause?: unknown
  readonly stack?: string | undefined
}> {
  override toJSON() {
    return {
      _tag: this._tag,
      message: this.message,
      operator: this.operator,
      stack: this.stack,
      ...(Object.hasOwn(this, "actual") ? { actual: format(this.actual) } : {}),
      ...(Object.hasOwn(this, "expected") ? { expected: format(this.expected) } : {}),
      ...(Object.hasOwn(this, "cause") ? { cause: format(this.cause) } : {})
    }
  }
}

const stackHeader = (name: string, message: string): string => `${name}: ${message.replace(/[\r\n]+/g, " ")}`

// Keep the assertion on the stack when calling fatal. A tail call can discard
// the boundary before captureStackTrace sees it on JavaScriptCore.
function fatal(boundary: Function, options: FailureOptions): never {
  const site = captureSite(boundary)
  const error = new AssertionError({
    message: formatMessage(options),
    operator: options.assertion,
    ...("actual" in options ? { actual: options.actual } : {}),
    ...("expected" in options ? { expected: options.expected } : {}),
    ...("cause" in options ? { cause: options.cause } : {})
  })
  setStack(error, stackHeader(error.name, error.message) + frames(site))
  throw error
}

const atSite = (error: AssertionError, site: CallSite): AssertionError => {
  const trace = frames(site)
  if (trace) setStack(error, stackHeader(error.name, error.message) + trace)
  return error
}

// -----------------------------------------------------------------------------
// Equal, Equivalence & Hash
// -----------------------------------------------------------------------------

/**
 * Asserts that `actual` equals `expected` by `Equal.equals`, or by a supplied
 * `Equivalence`.
 *
 * **Details**
 *
 * `Equal.equals` is the equality every Effect data type implements, and it
 * compares plain objects, arrays, `Map`s, `Set`s and `Date`s by structure, so
 * one assertion covers them all.
 *
 * Both arguments share an inferred type. Supply it explicitly when the
 * values have different views of the same data, for example
 * `equals<ReadonlyArray<number>>(actual, expected)`.
 *
 * **Gotchas**
 *
 * - The default comparison can reuse cached results after an object changes.
 *   For a mutable log of strings, compare a snapshot with
 *   `Assert.equals([...log], expected)` at each step.
 * - Distinct promises can compare equal because `Equal.equals` cannot see
 *   their results. Await them to compare results or use {@link strictEquals}
 *   to compare references.
 *
 * **Example** (Comparing a field with signed zero)
 *
 * ```ts import.meta.vitest
 * import { Equivalence } from "effect"
 * import { Assert } from "effect/testing"
 *
 * const equivalence = Equivalence.Struct({ total: Object.is })
 * Assert.equals({ total: -0 }, { total: 0 })
 * Assert.notEquals({ total: -0 }, { total: 0 }, { equivalence })
 * ```
 *
 * @stability unstable
 * @category equality
 * @since 4.2.2
 */
export function equals<A>(
  actual: A,
  expected: A,
  options?: string | {
    readonly message?: string | undefined
    readonly equivalence?: Equivalence.Equivalence<A> | undefined
  }
): void {
  const label = Predicate.isString(options) ? options : options?.message
  const equivalent = Predicate.isString(options) ? Equal.equals : options?.equivalence ?? Equal.equals
  if (!equivalent(actual, expected)) {
    fatal(equals, { assertion: "equals", label, actual, expected })
  }
}

/**
 * Asserts that `actual` does not equal `expected` by `Equal.equals`, or by a
 * supplied `Equivalence`.
 *
 * **Gotchas**
 *
 * The default comparison shares the caching behavior of {@link equals}.
 * Mutating a previously compared object can leave a stale result.
 *
 * @stability unstable
 * @category equality
 * @since 4.2.2
 */
export function notEquals<A>(
  actual: A,
  expected: A,
  options?: string | {
    readonly message?: string | undefined
    readonly equivalence?: Equivalence.Equivalence<A> | undefined
  }
): void {
  const label = Predicate.isString(options) ? options : options?.message
  const equivalent = Predicate.isString(options) ? Equal.equals : options?.equivalence ?? Equal.equals
  if (equivalent(actual, expected)) {
    fatal(notEquals, {
      assertion: "notEquals",
      label,
      actual,
      expectation: `a value not equal to ${format(expected)}`
    })
  }
}

/**
 * Asserts that `actual` and `expected` have the same `Hash.hash`.
 *
 * **When to use**
 *
 * Use when testing an `Equal` implementation. `Equal.equals` compares
 * hashes before it asks `[Equal.symbol]`, so values whose hashes differ are
 * never equal. This assertion helps identify a hash mismatch.
 *
 * **Gotchas**
 *
 * `Hash.hash` caches object hashes. Treat objects as immutable after hashing.
 *
 * @stability unstable
 * @category equality
 * @since 4.2.2
 */
export function sameHash<A>(actual: A, expected: A, message?: string): void {
  const actualHash = Hash.hash(actual)
  const expectedHash = Hash.hash(expected)
  if (actualHash !== expectedHash) {
    fatal(sameHash, {
      assertion: "sameHash",
      label: message,
      actual,
      expected,
      note: `hash ${actualHash} is not ${expectedHash}`
    })
  }
}

/**
 * Asserts strict identity (`Object.is(actual, expected)`).
 *
 * **Details**
 *
 * The types are checked as for {@link equals}. It does not narrow `actual`:
 * a `let` that a closure changes keeps its type for the next check. To
 * narrow, use the assertion made for it ({@link isTrue}, {@link hasTag},
 * {@link defined}, …).
 *
 * **Gotchas**
 *
 * `Object.is` tells `-0` from `0`, as `===` does not: compare numbers that
 * may be either with {@link equals}.
 *
 * @stability unstable
 * @category equality
 * @since 4.2.2
 */
export function strictEquals<A>(actual: A, expected: A, message?: string): void {
  if (!Object.is(actual, expected)) {
    fatal(strictEquals, {
      assertion: "strictEquals",
      label: message,
      actual,
      expected,
      note: actual === expected
        ? "-0 and 0 are not the same under Object.is: use equals to compare numbers"
        : undefined
    })
  }
}

/**
 * Asserts that `actual` and `expected` are not strictly identical
 * (`!Object.is(actual, expected)`).
 *
 * @stability unstable
 * @category equality
 * @since 4.2.2
 */
export function notStrictEquals<A>(actual: A, expected: A, message?: string): void {
  if (Object.is(actual, expected)) {
    fatal(notStrictEquals, {
      assertion: "notStrictEquals",
      label: message,
      actual,
      expectation: "a value that is not the same reference"
    })
  }
}

/**
 * Unconditionally fails the current test with an optional message and raw
 * details, returning `never` to narrow control flow.
 *
 * @stability unstable
 * @category control flow
 * @since 4.2.2
 */
export function fail(
  message?: string,
  details?: { readonly actual?: unknown; readonly expected?: unknown }
): never {
  fatal(fail, {
    assertion: "fail",
    label: message,
    ...(details !== undefined && Object.hasOwn(details, "actual") ? { actual: details.actual } : {}),
    ...(details !== undefined && Object.hasOwn(details, "expected") ? { expected: details.expected } : {})
  })
}

/**
 * Asserts that a code path is unreachable, failing with the unexpected runtime
 * value if executed.
 *
 * @stability unstable
 * @category control flow
 * @since 4.2.2
 */
export function unreachable(value?: never, message?: string): never {
  fatal(unreachable, {
    assertion: "unreachable",
    label: message,
    expectation: "this code not to be reached",
    ...(arguments.length >= 1 ? { actual: value } : {})
  })
}

// -----------------------------------------------------------------------------
// Order
// -----------------------------------------------------------------------------

type OrderOptions<A> = {
  readonly order: Order.Order<A>
  readonly message?: string | undefined
}

type Comparison = {
  (actual: number, bound: number, options?: string | Partial<OrderOptions<number>>): void
  <A>(actual: NoInfer<A>, bound: NoInfer<A>, options: OrderOptions<A>): void
}

const isOrderedNumber = (value: unknown): value is number => Predicate.isNumber(value) && !Number.isNaN(value)

const makeComparison = (
  assertion: string,
  phrase: string,
  check: typeof Order.isLessThan
): Comparison => {
  const numeric = check(Order.Number)
  return function compare(actual: unknown, bound: unknown, options?: string | Partial<OrderOptions<any>>): void {
    const order = Predicate.isString(options) ? undefined : options?.order
    const passed = order !== undefined
      ? check(order)(actual, bound)
      : isOrderedNumber(actual) && isOrderedNumber(bound) && numeric(actual, bound)
    if (!passed) {
      fatal(compare, {
        assertion,
        label: Predicate.isString(options) ? options : options?.message,
        actual,
        expected: bound,
        expectation: `a value ${phrase} ${format(bound)}`
      })
    }
  }
}

/**
 * Asserts that `actual` is greater than `bound`.
 * The default comparison accepts numbers except `NaN`. Supply an `Order`
 * to define the comparison for any type.
 *
 * @stability unstable
 * @category ordering
 * @since 4.2.2
 */
export const greaterThan = makeComparison("greaterThan", "greater than", Order.isGreaterThan)

/**
 * Asserts that `actual` is greater than or equal to `bound`.
 * The default comparison accepts numbers except `NaN`. Supply an `Order`
 * to define the comparison for any type.
 *
 * @stability unstable
 * @category ordering
 * @since 4.2.2
 */
export const greaterThanOrEqualTo = makeComparison(
  "greaterThanOrEqualTo",
  "greater than or equal to",
  Order.isGreaterThanOrEqualTo
)

/**
 * Asserts that `actual` is less than `bound`.
 * The default comparison accepts numbers except `NaN`. Supply an `Order`
 * to define the comparison for any type.
 *
 * @stability unstable
 * @category ordering
 * @since 4.2.2
 */
export const lessThan = makeComparison("lessThan", "less than", Order.isLessThan)

/**
 * Asserts that `actual` is less than or equal to `bound`.
 * The default comparison accepts numbers except `NaN`. Supply an `Order`
 * to define the comparison for any type.
 *
 * @stability unstable
 * @category ordering
 * @since 4.2.2
 */
export const lessThanOrEqualTo = makeComparison("lessThanOrEqualTo", "less than or equal to", Order.isLessThanOrEqualTo)

/**
 * Asserts that `actual` falls within the inclusive range `[minimum, maximum]`.
 * The default comparison accepts numbers except `NaN`. Supply an `Order`
 * to define the comparison for any type.
 *
 * @stability unstable
 * @category ordering
 * @since 4.2.2
 */
export function between(
  actual: number,
  minimum: number,
  maximum: number,
  options?: string | Partial<OrderOptions<number>>
): void
export function between<A>(
  actual: NoInfer<A>,
  minimum: NoInfer<A>,
  maximum: NoInfer<A>,
  options: OrderOptions<A>
): void
export function between(
  actual: unknown,
  minimum: unknown,
  maximum: unknown,
  options?: string | Partial<OrderOptions<any>>
): void {
  const order = Predicate.isString(options) ? undefined : options?.order
  const inRange = order === undefined
    ? isOrderedNumber(actual) && isOrderedNumber(minimum) && isOrderedNumber(maximum) &&
      Order.isBetween(Order.Number)(actual, { minimum, maximum })
    : Order.isBetween(order)(actual, { minimum, maximum })
  if (!inRange) {
    fatal(between, {
      assertion: "between",
      label: Predicate.isString(options) ? options : options?.message,
      actual,
      expectation: `a value in [${format(minimum)}, ${format(maximum)}]`
    })
  }
}

type SortedOptions = { readonly strict?: boolean | undefined }

/**
 * Asserts that adjacent values are in ascending order, stopping at the first
 * violation. Set `strict` to reject equal neighbors.
 *
 * **Details**
 *
 * The default comparison accepts numbers except `NaN`. Supply an `Order`
 * for other types or use `Order.flip` for descending order.
 *
 * @stability unstable
 * @category ordering
 * @since 4.2.2
 */
export function sorted(
  values: Iterable<number>,
  options?: string | (SortedOptions & Partial<OrderOptions<number>>)
): void
export function sorted<A>(values: Iterable<NoInfer<A>>, options: SortedOptions & OrderOptions<A>): void
export function sorted(
  values: Iterable<unknown>,
  options?: string | (SortedOptions & Partial<OrderOptions<any>>)
): void {
  const label = Predicate.isString(options) ? options : options?.message
  requireIterable(sorted, "sorted", values, label)
  const explicit = Predicate.isString(options) ? undefined : options?.order
  const strict = Predicate.isString(options) ? false : options?.strict === true
  const order: Order.Order<any> = explicit ?? Order.Number
  const inOrder = strict ? Order.isLessThan(order) : Order.isLessThanOrEqualTo(order)
  let previous: unknown
  let index = 0
  for (const value of values) {
    if (explicit === undefined && !isOrderedNumber(value)) {
      fatal(sorted, {
        assertion: "sorted",
        label,
        actual: value,
        expectation: `a number other than NaN at index ${index}`
      })
    }
    if (index > 0 && !inOrder(previous, value)) {
      fatal(sorted, {
        assertion: "sorted",
        label,
        actual: [previous, value],
        expectation: `values in ${strict ? "strictly " : ""}ascending order at indices ${index - 1} and ${index}`
      })
    }
    previous = value
    index++
  }
}

/**
 * Asserts that the number `actual` is within `delta` of `expected`.
 *
 * **Details**
 *
 * `delta` is a finite, non-negative absolute tolerance that defaults to `1e-5`.
 *
 * @stability unstable
 * @category ordering
 * @since 4.2.2
 */
export function closeTo(
  actual: number,
  expected: number,
  delta = 1e-5,
  message?: string
): void {
  if (!Number.isFinite(delta) || delta < 0) {
    fatal(closeTo, {
      assertion: "closeTo",
      label: message,
      actual: delta,
      expectation: "a finite non-negative tolerance"
    })
  }
  const passed = Predicate.isNumber(actual) && Predicate.isNumber(expected) &&
    (actual === expected || Math.abs(actual - expected) <= delta)
  if (!passed) {
    fatal(closeTo, {
      assertion: "closeTo",
      label: message,
      actual,
      expected,
      expectation: `a number within ${delta} of ${format(expected)}`
    })
  }
}

// -----------------------------------------------------------------------------
// Option
// -----------------------------------------------------------------------------

/**
 * Asserts that an `Option` is `Some`, narrowing it to `Option.Some<A>`.
 *
 * @stability unstable
 * @category option
 * @since 4.2.2
 */
export function isSome<A>(self: Option.Option<A> | null | undefined, message?: string): asserts self is Option.Some<A> {
  if (!Option.isOption(self) || Option.isNone(self)) {
    fatal(isSome, { assertion: "isSome", label: message, actual: self, expectation: "a Some" })
  }
}

/**
 * Asserts that an `Option` is `None`, narrowing it to `Option.None<A>`.
 *
 * @stability unstable
 * @category option
 * @since 4.2.2
 */
export function isNone<A>(self: Option.Option<A> | null | undefined, message?: string): asserts self is Option.None<A> {
  if (!Option.isOption(self) || Option.isSome(self)) {
    fatal(isNone, { assertion: "isNone", label: message, actual: self, expected: Option.none() })
  }
}

/**
 * Asserts that an `Option` is `Some` and that its value equals `expected` by
 * `Equal.equals`, narrowing it to `Option.Some<A>`.
 *
 * @stability unstable
 * @category option
 * @since 4.2.2
 */
export function some<A>(
  self: Option.Option<A> | null | undefined,
  expected: A,
  message?: string
): asserts self is Option.Some<A> {
  if (!Option.isOption(self) || Option.isNone(self) || !Equal.equals(self.value, expected)) {
    fatal(some, { assertion: "some", label: message, actual: self, expected: Option.some(expected) })
  }
}

// -----------------------------------------------------------------------------
// Result
// -----------------------------------------------------------------------------

/**
 * Asserts that a `Result` is a `Success`, narrowing it to
 * `Result.Success<A, E>`.
 *
 * @stability unstable
 * @category result
 * @since 4.2.2
 */
export function isSuccess<A, E>(
  self: Result.Result<A, E> | null | undefined,
  message?: string
): asserts self is Result.Success<A, E> {
  if (!Result.isResult(self) || Result.isFailure(self)) {
    fatal(isSuccess, {
      assertion: "isSuccess",
      label: message,
      actual: self,
      expectation: "a successful Result"
    })
  }
}

/**
 * Asserts that a `Result` is a `Failure`, narrowing it to
 * `Result.Failure<A, E>`.
 *
 * @stability unstable
 * @category result
 * @since 4.2.2
 */
export function isFailure<A, E>(
  self: Result.Result<A, E> | null | undefined,
  message?: string
): asserts self is Result.Failure<A, E> {
  if (!Result.isResult(self) || Result.isSuccess(self)) {
    fatal(isFailure, { assertion: "isFailure", label: message, actual: self, expectation: "a failed Result" })
  }
}

/**
 * Asserts that a `Result` is a `Success` whose value equals `expected` by
 * `Equal.equals`, narrowing it to `Result.Success<A, E>`.
 *
 * @stability unstable
 * @category result
 * @since 4.2.2
 */
export function success<A, E>(
  self: Result.Result<A, E> | null | undefined,
  expected: A,
  message?: string
): asserts self is Result.Success<A, E> {
  if (!Result.isResult(self) || Result.isFailure(self) || !Equal.equals(self.success, expected)) {
    fatal(success, { assertion: "success", label: message, actual: self, expected: Result.succeed(expected) })
  }
}

/**
 * Asserts that a `Result` is a `Failure` whose error equals `expected` by
 * `Equal.equals`, narrowing it to `Result.Failure<A, E>`.
 *
 * @stability unstable
 * @category result
 * @since 4.2.2
 */
export function failure<A, E>(
  self: Result.Result<A, E> | null | undefined,
  expected: E,
  message?: string
): asserts self is Result.Failure<A, E> {
  if (!Result.isResult(self) || Result.isSuccess(self) || !Equal.equals(self.failure, expected)) {
    fatal(failure, { assertion: "failure", label: message, actual: self, expected: Result.fail(expected) })
  }
}

// -----------------------------------------------------------------------------
// Cause & Exit
// -----------------------------------------------------------------------------

const isTraceAnnotation = (key: string): boolean =>
  key === Cause.StackTrace.key || key === Cause.InterruptorStackTrace.key

const sameAnnotations = (actual: Cause.Reason<unknown>, expected: Cause.Reason<unknown>): boolean => {
  const actualMap = Cause.reasonAnnotations(actual).mapUnsafe
  const expectedMap = Cause.reasonAnnotations(expected).mapUnsafe
  if (actualMap === expectedMap) return true
  let checked = 0
  for (const [key, value] of actualMap) {
    if (isTraceAnnotation(key)) continue
    if (!expectedMap.has(key) || !Equal.equals(value, expectedMap.get(key))) return false
    checked++
  }
  let expectedSize = 0
  for (const key of expectedMap.keys()) {
    if (!isTraceAnnotation(key)) expectedSize++
  }
  return checked === expectedSize
}

const sameReason = (actual: Cause.Reason<unknown>, expected: Cause.Reason<unknown>): boolean => {
  if (Cause.isFailReason(actual)) {
    if (!Cause.isFailReason(expected) || !Equal.equals(actual.error, expected.error)) return false
  } else if (Cause.isDieReason(actual)) {
    if (!Cause.isDieReason(expected) || !Equal.equals(actual.defect, expected.defect)) return false
  } else if (!Cause.isInterruptReason(expected) || actual.fiberId !== expected.fiberId) {
    return false
  }
  return sameAnnotations(actual, expected)
}

const sameCause = (actual: Cause.Cause<unknown>, expected: Cause.Cause<unknown>): boolean =>
  actual === expected || (
    actual.reasons.length === expected.reasons.length &&
    actual.reasons.every((reason, i) => sameReason(reason, expected.reasons[i]))
  )

type CauseOrExit = Cause.Cause<unknown> | Exit.Exit<unknown, unknown>

const causeOf = (self: CauseOrExit): Cause.Cause<unknown> =>
  Cause.isCause(self) ? self : Exit.isExit(self) && Exit.isFailure(self) ? self.cause : Cause.empty

/**
 * Asserts that a `Cause` or `Exit` contains at least one typed failure.
 *
 * @stability unstable
 * @category cause
 * @since 4.2.2
 */
export function hasFails(self: CauseOrExit, message?: string): void {
  if (!Cause.hasFails(causeOf(self))) {
    fatal(hasFails, { assertion: "hasFails", label: message, actual: self, expectation: "at least one failure" })
  }
}

/**
 * Asserts that a `Cause` or `Exit` contains at least one defect.
 *
 * @stability unstable
 * @category cause
 * @since 4.2.2
 */
export function hasDies(self: CauseOrExit, message?: string): void {
  if (!Cause.hasDies(causeOf(self))) {
    fatal(hasDies, { assertion: "hasDies", label: message, actual: self, expectation: "at least one defect" })
  }
}

/**
 * Asserts that a `Cause` or `Exit` contains at least one interruption.
 *
 * @stability unstable
 * @category cause
 * @since 4.2.2
 */
export function hasInterrupts(self: CauseOrExit, message?: string): void {
  if (!Cause.hasInterrupts(causeOf(self))) {
    fatal(hasInterrupts, {
      assertion: "hasInterrupts",
      label: message,
      actual: self,
      expectation: "at least one interruption"
    })
  }
}

/**
 * Asserts that a `Cause` or `Exit` contains one or more interruptions
 * and no other reasons.
 *
 * @stability unstable
 * @category cause
 * @since 4.2.2
 */
export function hasInterruptsOnly(self: CauseOrExit, message?: string): void {
  if (!Cause.hasInterruptsOnly(causeOf(self))) {
    fatal(hasInterruptsOnly, {
      assertion: "hasInterruptsOnly",
      label: message,
      actual: self,
      expectation: "one or more interruptions and no other reasons"
    })
  }
}

const checkCause = (
  boundary: Function,
  assertion: string,
  actual: Cause.Cause<unknown>,
  expected: Cause.Cause<unknown>,
  label: string | undefined
): void => {
  if (!Cause.isCause(actual) || !Cause.isCause(expected) || !sameCause(actual, expected)) {
    fatal(boundary, { assertion, label, actual, expected })
  }
}

/**
 * Asserts that two causes have the same reasons in the same order. Compares
 * errors and defects with `Equal.equals` and ignores runtime stack trace
 * annotations, as in {@link exitFailure}.
 *
 * @stability unstable
 * @category cause
 * @since 4.2.2
 */
export function causeEquals<E>(actual: Cause.Cause<E>, expected: Cause.Cause<E>, message?: string): void {
  checkCause(causeEquals, "causeEquals", actual, expected, message)
}

/**
 * Asserts that `self` equals `Cause.fail(error)` under {@link causeEquals}.
 * Use {@link hasFails} when other reasons are allowed.
 *
 * @stability unstable
 * @category cause
 * @since 4.2.2
 */
export function causeFail<E>(self: Cause.Cause<E>, error: E, message?: string): void {
  checkCause(causeFail, "causeFail", self, Cause.fail(error), message)
}

/**
 * Asserts that `self` equals `Cause.die(defect)` under {@link causeEquals}.
 * Use {@link hasDies} when other reasons are allowed.
 *
 * @stability unstable
 * @category cause
 * @since 4.2.2
 */
export function causeDie(self: Cause.Cause<unknown>, defect: unknown, message?: string): void {
  checkCause(causeDie, "causeDie", self, Cause.die(defect), message)
}

/**
 * Asserts that an `Exit` is a `Success`, narrowing it to `Exit.Success<A, E>`.
 *
 * @stability unstable
 * @category exit
 * @since 4.2.2
 */
export function isExitSuccess<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  message?: string
): asserts self is Exit.Success<A, E> {
  if (!Exit.isExit(self) || Exit.isFailure(self)) {
    fatal(isExitSuccess, {
      assertion: "isExitSuccess",
      label: message,
      actual: self,
      expectation: "a successful Exit"
    })
  }
}

/**
 * Asserts that an `Exit` is a `Failure`, narrowing it to `Exit.Failure<A, E>`.
 *
 * @stability unstable
 * @category exit
 * @since 4.2.2
 */
export function isExitFailure<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  message?: string
): asserts self is Exit.Failure<A, E> {
  if (!Exit.isExit(self) || Exit.isSuccess(self)) {
    fatal(isExitFailure, {
      assertion: "isExitFailure",
      label: message,
      actual: self,
      expectation: "a failed Exit"
    })
  }
}

/**
 * Asserts that an `Exit` is a `Success` whose value equals `expected` by
 * `Equal.equals`, narrowing it to `Exit.Success<A, E>`.
 *
 * @stability unstable
 * @category exit
 * @since 4.2.2
 */
export function exitSuccess<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  expected: A,
  message?: string
): asserts self is Exit.Success<A, E> {
  if (!Exit.isExit(self) || Exit.isFailure(self) || !Equal.equals(self.value, expected)) {
    fatal(exitSuccess, {
      assertion: "exitSuccess",
      label: message,
      actual: self,
      expected: Exit.succeed(expected)
    })
  }
}

const checkExitFailure = (
  boundary: Function,
  assertion: string,
  actual: Exit.Exit<unknown, unknown> | null | undefined,
  expected: Cause.Cause<unknown>,
  label: string | undefined
): void => {
  if (
    !Exit.isExit(actual) || Exit.isSuccess(actual) || !Cause.isCause(expected) || !sameCause(actual.cause, expected)
  ) {
    fatal(boundary, {
      assertion,
      label,
      actual,
      expected: Cause.isCause(expected) ? Exit.failCause(expected) : expected
    })
  }
}

/**
 * Asserts that an `Exit` is a `Failure` whose cause equals `expected`,
 * narrowing it to `Exit.Failure<A, E>`.
 *
 * **Details**
 *
 * The causes have the same reasons in the same order, with errors and
 * defects compared by `Equal.equals`. The stack traces that the runtime
 * attaches to reasons (`Cause.StackTrace`, `Cause.InterruptorStackTrace`) are
 * ignored, so the exit of a traced effect matches a bare `Cause.fail(error)`;
 * every other annotation is compared.
 *
 * @stability unstable
 * @category exit
 * @since 4.2.2
 */
export function exitFailure<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  expected: Cause.Cause<E>,
  message?: string
): asserts self is Exit.Failure<A, E> {
  checkExitFailure(exitFailure, "exitFailure", self, expected, message)
}

/**
 * Asserts that `self` failed with exactly `Cause.fail(error)`, ignoring
 * runtime stack traces as in {@link exitFailure}.
 *
 * @stability unstable
 * @category exit
 * @since 4.2.2
 */
export function exitFail<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  error: E,
  message?: string
): asserts self is Exit.Failure<A, E> {
  checkExitFailure(exitFail, "exitFail", self, Cause.fail(error), message)
}

/**
 * Asserts that `self` failed with exactly `Cause.die(defect)`, ignoring
 * runtime stack traces as in {@link exitFailure}.
 *
 * @stability unstable
 * @category exit
 * @since 4.2.2
 */
export function exitDie<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  defect: unknown,
  message?: string
): asserts self is Exit.Failure<A, E> {
  checkExitFailure(exitDie, "exitDie", self, Cause.die(defect), message)
}

// -----------------------------------------------------------------------------
// Booleans & Nullability
// -----------------------------------------------------------------------------

/**
 * Asserts that a condition is `true`, narrowing through it as an `if` does.
 *
 * **Details**
 *
 * `Assert.isTrue(Option.isSome(x))` narrows `x` to `Some`, and
 * `Assert.isTrue(flag)` narrows `flag` to `true`. Only `true` passes: `null`
 * and `undefined` fail.
 *
 * @stability unstable
 * @category boolean
 * @since 4.2.2
 */
export function isTrue(self: boolean | null | undefined, message?: string): asserts self
export function isTrue(self: unknown, message?: string): asserts self is true
export function isTrue(self: unknown, message?: string): void {
  if (self !== true) {
    fatal(isTrue, { assertion: "isTrue", label: message, actual: self, expected: true })
  }
}

/**
 * Asserts that a boolean is `false`, narrowing it to literal `false`.
 *
 * **Details**
 *
 * Only `false` passes: `null` and `undefined` fail.
 *
 * @stability unstable
 * @category boolean
 * @since 4.2.2
 */
export function isFalse(self: unknown, message?: string): asserts self is false {
  if (self !== false) {
    fatal(isFalse, { assertion: "isFalse", label: message, actual: self, expected: false })
  }
}

/**
 * Asserts that `self` is truthy (`Boolean(self) === true`), narrowing out
 * falsy union members.
 *
 * @stability unstable
 * @category boolean
 * @since 4.2.2
 */
export function ok<A>(self: A, message?: string): asserts self {
  if (!self) {
    fatal(ok, { assertion: "ok", label: message, actual: self, expectation: "a truthy value" })
  }
}

/**
 * Asserts that `self` is falsy (`Boolean(self) === false`).
 *
 * @stability unstable
 * @category boolean
 * @since 4.2.2
 */
export function falsy(self: unknown, message?: string): void {
  if (self) {
    fatal(falsy, { assertion: "falsy", label: message, actual: self, expectation: "a falsy value" })
  }
}

/**
 * Asserts that `self` is not `undefined`, narrowing it to
 * `Exclude<A, undefined>`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.2.2
 */
export function defined<A>(self: A, message?: string): asserts self is Exclude<A, undefined> {
  if (Predicate.isUndefined(self)) {
    fatal(defined, { assertion: "defined", label: message, actual: self, expectation: "a defined value" })
  }
}

/**
 * Asserts that `self` is neither `null` nor `undefined`, and returns it.
 *
 * **When to use**
 *
 * Use when a lookup is passed straight on, inside an expression, where an
 * assertion that narrows cannot go.
 *
 * **Example** (Using a lookup inline)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const scores = new Map([["ada", 3]])
 * Assert.strictEquals(Assert.present(scores.get("ada")) + 1, 4)
 * ```
 *
 * @stability unstable
 * @category nullability
 * @since 4.2.2
 */
export function present<A>(self: A, message?: string): NonNullable<A> {
  if (self === null || self === undefined) {
    fatal(present, {
      assertion: "present",
      label: message,
      actual: self,
      expectation: "a value other than null or undefined"
    })
  }
  return self
}

/**
 * Asserts that `self` is `undefined`, narrowing it to `undefined`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.2.2
 */
export function isUndefined(self: unknown, message?: string): asserts self is undefined {
  if (!Predicate.isUndefined(self)) {
    fatal(isUndefined, { assertion: "isUndefined", label: message, actual: self, expected: undefined })
  }
}

/**
 * Asserts that `self` is `null`, narrowing it to `null`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.2.2
 */
export function isNull(self: unknown, message?: string): asserts self is null {
  if (!Predicate.isNull(self)) {
    fatal(isNull, { assertion: "isNull", label: message, actual: self, expected: null })
  }
}

/**
 * Asserts that `self` is not `null`, narrowing it to `Exclude<A, null>`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.2.2
 */
export function notNull<A>(self: A, message?: string): asserts self is Exclude<A, null> {
  if (Predicate.isNull(self)) {
    fatal(notNull, {
      assertion: "notNull",
      label: message,
      actual: self,
      expectation: "a value other than null"
    })
  }
}

/**
 * Asserts that `self` is neither `null` nor `undefined`, narrowing it to
 * `NonNullable<A>`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.2.2
 */
export function notNullish<A>(self: A, message?: string): asserts self is NonNullable<A> {
  if (Predicate.isNullish(self)) {
    fatal(notNullish, {
      assertion: "notNullish",
      label: message,
      actual: self,
      expectation: "a value other than null or undefined"
    })
  }
}

/**
 * Asserts that `self` is `null` or `undefined`, narrowing it to
 * `null | undefined`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.2.2
 */
export function nullish(self: unknown, message?: string): asserts self is null | undefined {
  if (Predicate.isNotNullish(self)) {
    fatal(nullish, { assertion: "nullish", label: message, actual: self, expectation: "null or undefined" })
  }
}

// -----------------------------------------------------------------------------
// Guards & Types
// -----------------------------------------------------------------------------

/**
 * Asserts that `self` satisfies `predicate`. A refinement also narrows the
 * type of `self`.
 *
 * **Example** (Checking a decoded value)
 *
 * ```ts import.meta.vitest
 * import { Predicate } from "effect"
 * import { Assert } from "effect/testing"
 *
 * const value: unknown = "ok"
 * Assert.satisfies(value, Predicate.isString)
 * Assert.strictEquals(value.length, 2)
 * ```
 *
 * @stability unstable
 * @category guards
 * @since 4.2.2
 */
export function satisfies<A, B extends A>(
  self: A,
  predicate: Predicate.Refinement<A, B>,
  message?: string
): asserts self is B
export function satisfies<A>(self: A, predicate: Predicate.Predicate<A>, message?: string): void
export function satisfies<A>(self: A, predicate: Predicate.Predicate<A>, message?: string): void {
  if (!predicate(self)) {
    fatal(satisfies, {
      assertion: "satisfies",
      label: message,
      actual: self,
      expectation: "a value satisfying the predicate"
    })
  }
}

/**
 * Asserts that `self` is a string, narrowing it to `string`.
 *
 * @stability unstable
 * @category types
 * @since 4.2.2
 */
export function isString(self: unknown, message?: string): asserts self is string {
  if (!Predicate.isString(self)) {
    fatal(isString, { assertion: "isString", label: message, actual: self, expectation: "a string" })
  }
}

/**
 * Asserts that `self` is a number, narrowing it to `number`.
 *
 * **Gotchas**
 *
 * `NaN` is a number and passes: check for it with {@link isNaN}, or compare
 * with {@link equals}.
 *
 * @stability unstable
 * @category types
 * @since 4.2.2
 */
export function isNumber(self: unknown, message?: string): asserts self is number {
  if (!Predicate.isNumber(self)) {
    fatal(isNumber, { assertion: "isNumber", label: message, actual: self, expectation: "a number" })
  }
}

/**
 * Asserts that `self` is a boolean, narrowing it to `boolean`.
 *
 * @stability unstable
 * @category types
 * @since 4.2.2
 */
export function isBoolean(self: unknown, message?: string): asserts self is boolean {
  if (!Predicate.isBoolean(self)) {
    fatal(isBoolean, { assertion: "isBoolean", label: message, actual: self, expectation: "a boolean" })
  }
}

/**
 * Asserts that `self` is an array (`Array.isArray`), narrowing it to
 * `ReadonlyArray<unknown>`, or to the array members of its type.
 *
 * @stability unstable
 * @category types
 * @since 4.2.2
 */
export function isArray(self: unknown, message?: string): asserts self is ReadonlyArray<unknown> {
  if (!Array.isArray(self)) {
    fatal(isArray, { assertion: "isArray", label: message, actual: self, expectation: "an array" })
  }
}

/**
 * Asserts that `self` is an object other than an array or a function, as
 * `Predicate.isObject` checks, and makes its properties readable.
 *
 * **Example** (Reading a decoded body)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const body: unknown = JSON.parse(`{"result":"ok"}`)
 * Assert.isObject(body)
 * Assert.strictEquals(body.result, "ok")
 * ```
 *
 * @stability unstable
 * @category types
 * @since 4.2.2
 */
export function isObject(self: unknown, message?: string): asserts self is Record<PropertyKey, unknown> {
  if (!Predicate.isObject(self)) {
    fatal(isObject, {
      assertion: "isObject",
      label: message,
      actual: self,
      expectation: "an object other than an array or a function"
    })
  }
}

/**
 * Asserts that `self` is `NaN` (`Number.isNaN`), narrowing it to `number`.
 *
 * @stability unstable
 * @category types
 * @since 4.2.2
 */
export function isNaN(self: unknown, message?: string): asserts self is number {
  if (!Number.isNaN(self)) {
    fatal(isNaN, { assertion: "isNaN", label: message, actual: self, expected: Number.NaN })
  }
}

/**
 * Asserts that `value` is an instance of `constructor`, narrowing it to
 * `InstanceType<C>`.
 *
 * @stability unstable
 * @category types
 * @since 4.2.2
 */
export function instanceOf<C extends abstract new(...args: ReadonlyArray<any>) => any>(
  value: unknown,
  constructor: C,
  message?: string
): asserts value is InstanceType<C> {
  if (!Predicate.isFunction(constructor)) {
    fatal(instanceOf, { assertion: "instanceOf", label: message, actual: constructor, expectation: "a constructor" })
  }
  if (!(value instanceof constructor)) {
    fatal(instanceOf, {
      assertion: "instanceOf",
      label: message,
      actual: value,
      expectation: `an instance of ${constructor.name || "the constructor"}`
    })
  }
}

/**
 * Asserts that `value` is not an instance of `constructor`. The type of
 * `value` stays unchanged because unrelated classes can share the same shape.
 *
 * @stability unstable
 * @category types
 * @since 4.2.2
 */
export function notInstanceOf(
  value: unknown,
  constructor: abstract new(...args: ReadonlyArray<any>) => unknown,
  message?: string
): void {
  if (!Predicate.isFunction(constructor)) {
    fatal(notInstanceOf, {
      assertion: "notInstanceOf",
      label: message,
      actual: constructor,
      expectation: "a constructor"
    })
  }
  if (value instanceof constructor) {
    fatal(notInstanceOf, {
      assertion: "notInstanceOf",
      label: message,
      actual: value,
      expectation: `a value that is not an instance of ${constructor.name || "the constructor"}`
    })
  }
}

// -----------------------------------------------------------------------------
// Objects & Tags
// -----------------------------------------------------------------------------

// A union of keys establishes the presence of just one of them.
type PresentProperty<K extends PropertyKey> = K extends unknown ? { readonly [P in K]: unknown } : never

/**
 * Asserts that `self` has an own or inherited property named `key`, even
 * when its value is `undefined`.
 *
 * **Details**
 *
 * The check uses `key in self` without reading the property. Use {@link defined}
 * on the value to exclude `undefined`, or {@link propertyEquals} to compare it.
 *
 * @stability unstable
 * @category objects
 * @since 4.2.2
 */
export function hasProperty<const K extends PropertyKey>(
  self: unknown,
  key: K,
  message?: string
): asserts self is PresentProperty<K> {
  if (!Predicate.hasProperty(self, key)) {
    fatal(hasProperty, {
      assertion: "hasProperty",
      label: message,
      actual: self,
      expectation: `an object with property ${Formatter.formatPropertyKey(key)}`
    })
  }
}

/**
 * Asserts that `self` has property `key` and its value equals `expected` by
 * `Equal.equals`. A property holding `undefined` can match, but a missing
 * property always fails.
 *
 * **Example** (Checking a field in a decoded response)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const response: unknown = JSON.parse(`{"status":"ok"}`)
 * Assert.propertyEquals(response, "status", "ok")
 * ```
 *
 * @stability unstable
 * @category objects
 * @since 4.2.2
 */
export function propertyEquals(
  self: unknown,
  key: PropertyKey,
  expected: unknown,
  message?: string
): void {
  if (!Predicate.hasProperty(self, key)) {
    fatal(propertyEquals, {
      assertion: "propertyEquals",
      label: message,
      actual: self,
      expectation: `an object with property ${Formatter.formatPropertyKey(key)}`
    })
  }
  const value = self[key]
  if (!Equal.equals(value, expected)) {
    fatal(propertyEquals, {
      assertion: "propertyEquals",
      label: message,
      actual: isRedactable(self) ? self : value,
      expected,
      expectation: `property ${Formatter.formatPropertyKey(key)} to equal ${format(expected)}`
    })
  }
}

/**
 * Asserts that `self` does not have property `key` (`!(key in self)`).
 *
 * @stability unstable
 * @category objects
 * @since 4.2.2
 */
export function notHasProperty(self: unknown, key: PropertyKey, message?: string): void {
  if (Predicate.hasProperty(self, key)) {
    fatal(notHasProperty, {
      assertion: "notHasProperty",
      label: message,
      actual: self,
      reason: `expected no property ${Formatter.formatPropertyKey(key)}`
    })
  }
}

/**
 * Asserts that a tagged value has `_tag === expectedTag`, narrowing it to the
 * matching union member.
 *
 * **Details**
 *
 * `_tag` is the discriminant every Effect sum type and tagged class shares, so
 * this narrows an `Option`, a `Result`, an `Exit`, a `Data.TaggedEnum` member,
 * or a tagged error alike.
 *
 * @stability unstable
 * @category objects
 * @since 4.2.2
 */
export function hasTag<A extends { readonly _tag: string }, const T extends A["_tag"]>(
  self: A | null | undefined,
  expectedTag: T,
  message?: string
): asserts self is A & { readonly _tag: T } {
  if (!Predicate.isObjectKeyword(self)) {
    fatal(hasTag, {
      assertion: "hasTag",
      label: message,
      actual: self,
      expectation: `a value tagged ${expectedTag}`
    })
  }
  const tag = self._tag
  if (tag !== expectedTag) {
    fatal(hasTag, {
      assertion: "hasTag",
      label: message,
      actual: isRedactable(self) || tag === undefined ? self : tag,
      expected: expectedTag
    })
  }
}

/**
 * Asserts that a tagged value has a tag other than `excludedTag` without
 * narrowing its type.
 *
 * **Details**
 *
 * `null` and `undefined` fail, as for {@link hasTag}.
 *
 * @stability unstable
 * @category objects
 * @since 4.2.2
 */
export function notHasTag<A extends { readonly _tag: string }>(
  self: A | null | undefined,
  excludedTag: A["_tag"],
  message?: string
): void {
  if (!Predicate.isObjectKeyword(self)) {
    fatal(notHasTag, {
      assertion: "notHasTag",
      label: message,
      actual: self,
      expectation: `a value not tagged ${excludedTag}`
    })
  }
  if (Predicate.isTagged(self, excludedTag)) {
    const redacted = isRedactable(self)
    fatal(notHasTag, {
      assertion: "notHasTag",
      label: message,
      actual: redacted ? self : excludedTag,
      expectation: redacted ? "a different tag" : `a tag other than ${format(excludedTag)}`
    })
  }
}

// -----------------------------------------------------------------------------
// Strings
// -----------------------------------------------------------------------------

const statelessRegExp = (pattern: RegExp): RegExp => new RegExp(pattern.source, pattern.flags)

const requireString = (boundary: Function, assertion: string, actual: unknown, message: string | undefined): void => {
  if (!Predicate.isString(actual)) fatal(boundary, { assertion, label: message, actual, expectation: "a string" })
}

const requireRegExp = (boundary: Function, assertion: string, pattern: unknown, message: string | undefined): void => {
  if (!(pattern instanceof RegExp)) {
    fatal(boundary, { assertion, label: message, actual: pattern, expectation: "a RegExp" })
  }
}

/**
 * Asserts that `actual` matches `pattern` without mutating `pattern.lastIndex`
 * and returns the `RegExpExecArray`.
 *
 * @stability unstable
 * @category strings
 * @since 4.2.2
 */
export function match(actual: string, pattern: RegExp, message?: string): RegExpExecArray {
  requireRegExp(match, "match", pattern, message)
  const found = Predicate.isString(actual) ? statelessRegExp(pattern).exec(actual) : null
  if (found === null) {
    fatal(match, {
      assertion: "match",
      label: message,
      actual,
      expectation: `a string matching ${String(pattern)}`
    })
  }
  return found
}

/**
 * Asserts that `actual` does not match `pattern` without mutating
 * `pattern.lastIndex`.
 *
 * @stability unstable
 * @category strings
 * @since 4.2.2
 */
export function notMatch(actual: string, pattern: RegExp, message?: string): void {
  requireString(notMatch, "notMatch", actual, message)
  requireRegExp(notMatch, "notMatch", pattern, message)
  const found = statelessRegExp(pattern).exec(actual)
  if (found !== null) {
    fatal(notMatch, {
      assertion: "notMatch",
      label: message,
      actual,
      expectation: `a string not matching ${String(pattern)}`,
      note: `matched ${format(found[0])}`
    })
  }
}

/**
 * Asserts that the string `actual` contains `substring`.
 *
 * @stability unstable
 * @category strings
 * @since 4.2.2
 */
export function includes(actual: string, substring: string, message?: string): void {
  requireString(includes, "includes", actual, message)
  requireString(includes, "includes", substring, message)
  if (!actual.includes(substring)) {
    fatal(includes, {
      assertion: "includes",
      label: message,
      actual,
      expected: substring,
      expectation: `a string including ${format(substring)}`
    })
  }
}

/**
 * Asserts that the string `actual` does not contain `substring`.
 *
 * @stability unstable
 * @category strings
 * @since 4.2.2
 */
export function notIncludes(actual: string, substring: string, message?: string): void {
  requireString(notIncludes, "notIncludes", actual, message)
  requireString(notIncludes, "notIncludes", substring, message)
  if (actual.includes(substring)) {
    fatal(notIncludes, {
      assertion: "notIncludes",
      label: message,
      actual,
      expectation: `a string not including ${format(substring)}`
    })
  }
}

/**
 * Asserts that `actual` starts with `prefix`.
 *
 * @stability unstable
 * @category strings
 * @since 4.2.2
 */
export function startsWith(actual: string, prefix: string, message?: string): void {
  requireString(startsWith, "startsWith", actual, message)
  requireString(startsWith, "startsWith", prefix, message)
  if (!actual.startsWith(prefix)) {
    fatal(startsWith, {
      assertion: "startsWith",
      label: message,
      actual,
      expected: prefix,
      expectation: `a string starting with ${format(prefix)}`
    })
  }
}

/**
 * Asserts that `actual` ends with `suffix`.
 *
 * @stability unstable
 * @category strings
 * @since 4.2.2
 */
export function endsWith(actual: string, suffix: string, message?: string): void {
  requireString(endsWith, "endsWith", actual, message)
  requireString(endsWith, "endsWith", suffix, message)
  if (!actual.endsWith(suffix)) {
    fatal(endsWith, {
      assertion: "endsWith",
      label: message,
      actual,
      expected: suffix,
      expectation: `a string ending with ${format(suffix)}`
    })
  }
}

// -----------------------------------------------------------------------------
// Collections
// -----------------------------------------------------------------------------

const requireIterable = (boundary: Function, assertion: string, actual: unknown, message: string | undefined): void => {
  if (!Predicate.isIterable(actual)) fatal(boundary, { assertion, label: message, actual, expectation: "an iterable" })
}

const requireCollection = (
  boundary: Function,
  assertion: string,
  value: unknown,
  message: string | undefined
): void => {
  if (Predicate.isString(value)) {
    fatal(boundary, {
      assertion,
      label: message,
      actual: value,
      expectation: "a collection",
      note: "use includes or notIncludes for strings"
    })
  }
  requireIterable(boundary, assertion, value, message)
}

const iterableHas = <A>(self: Iterable<A>, element: A): boolean => {
  for (const item of self) {
    if (Equal.equals(item, element)) return true
  }
  return false
}

const bucketByHash = <A>(items: ReadonlyArray<A>): Map<number, Array<number>> => {
  const buckets = new Map<number, Array<number>>()
  for (let i = 0; i < items.length; i++) {
    const h = Hash.hash(items[i])
    const bucket = buckets.get(h)
    if (bucket !== undefined) bucket.push(i)
    else buckets.set(h, [i])
  }
  return buckets
}

const collectRemaining = <A>(items: ReadonlyArray<A>, buckets: Map<number, Array<number>>): Array<A> => {
  const indices: Array<number> = []
  for (const bucket of buckets.values()) {
    for (const index of bucket) indices.push(index)
  }
  indices.sort((a, b) => a - b)
  return indices.map((index) => items[index])
}

/**
 * Asserts that a collection contains an element equal to `element` by
 * `Equal.equals`. Use {@link includes} for strings.
 *
 * @stability unstable
 * @category collections
 * @since 4.2.2
 */
export function contains<A>(self: Iterable<A> & object, element: A, message?: string): void {
  requireCollection(contains, "contains", self, message)
  if (!iterableHas(self, element)) {
    fatal(contains, {
      assertion: "contains",
      label: message,
      actual: self,
      expected: element,
      expectation: `an iterable containing ${format(element)}`
    })
  }
}

/**
 * Asserts that `actual` contains every element of `expected` by `Equal.equals`,
 * in any order. Both collections must be non-string iterables.
 * A single match covers repeated expectations. Use
 * {@link sameMembers} to compare counts and reject extra elements.
 *
 * @stability unstable
 * @category collections
 * @since 4.2.2
 */
export function containsAll<A>(actual: Iterable<A> & object, expected: Iterable<A> & object, message?: string): void {
  requireCollection(containsAll, "containsAll", actual, message)
  requireCollection(containsAll, "containsAll", expected, message)
  if (actual === expected) return
  const required = Array.from(expected)
  if (Predicate.isIterator(expected)) expected = required
  if (required.length === 0) return
  const buckets = bucketByHash(required)
  let remaining = required.length
  for (const element of actual) {
    const h = Hash.hash(element)
    const bucket = buckets.get(h)
    if (bucket === undefined) continue
    for (let i = bucket.length - 1; i >= 0; i--) {
      if (Equal.equals(element, required[bucket[i]])) {
        bucket.splice(i, 1)
        remaining--
      }
    }
    if (bucket.length === 0) buckets.delete(h)
    if (remaining === 0) return
  }
  fatal(containsAll, {
    assertion: "containsAll",
    label: message,
    actual,
    expected,
    reason: `missing ${format(collectRemaining(required, buckets))}`
  })
}

/**
 * Asserts that a collection has no element equal to `element` by
 * `Equal.equals`. Use {@link notIncludes} for strings.
 *
 * @stability unstable
 * @category collections
 * @since 4.2.2
 */
export function notContains<A>(self: Iterable<A> & object, element: A, message?: string): void {
  requireCollection(notContains, "notContains", self, message)
  if (iterableHas(self, element)) {
    fatal(notContains, {
      assertion: "notContains",
      label: message,
      actual: self,
      expectation: `an iterable not containing ${format(element)}`
    })
  }
}

/**
 * Asserts that every element of `self` satisfies `predicate`. Stops at the
 * first element that fails. An empty iterable passes.
 *
 * @see {@link someSatisfy}
 * @see {@link noneSatisfy}
 * @stability unstable
 * @category collections
 * @since 4.2.2
 */
export function allSatisfy<A>(self: Iterable<A>, predicate: Predicate.Predicate<A>, message?: string): void {
  requireIterable(allSatisfy, "allSatisfy", self, message)
  for (const element of self) {
    if (!predicate(element)) {
      fatal(allSatisfy, {
        assertion: "allSatisfy",
        label: message,
        actual: self,
        reason: "expected every element to satisfy the predicate"
      })
    }
  }
}

/**
 * Asserts that at least one element of `self` satisfies `predicate`. Stops
 * at the first match. An empty iterable fails.
 *
 * @see {@link allSatisfy}
 * @see {@link noneSatisfy}
 * @stability unstable
 * @category collections
 * @since 4.2.2
 */
export function someSatisfy<A>(self: Iterable<A>, predicate: Predicate.Predicate<A>, message?: string): void {
  requireIterable(someSatisfy, "someSatisfy", self, message)
  for (const element of self) {
    if (predicate(element)) return
  }
  fatal(someSatisfy, {
    assertion: "someSatisfy",
    label: message,
    actual: self,
    reason: "expected at least one element to satisfy the predicate"
  })
}

/**
 * Asserts that no element of `self` satisfies `predicate`. Stops at the
 * first match. An empty iterable passes.
 *
 * @see {@link allSatisfy}
 * @see {@link someSatisfy}
 * @stability unstable
 * @category collections
 * @since 4.2.2
 */
export function noneSatisfy<A>(self: Iterable<A>, predicate: Predicate.Predicate<A>, message?: string): void {
  requireIterable(noneSatisfy, "noneSatisfy", self, message)
  for (const element of self) {
    if (predicate(element)) {
      fatal(noneSatisfy, {
        assertion: "noneSatisfy",
        label: message,
        actual: self,
        reason: "expected no element to satisfy the predicate"
      })
    }
  }
}

/**
 * Asserts that two iterables have the same elements, in any order, each as
 * often in one as in the other, compared by `Equal.equals`.
 *
 * **Details**
 *
 * The element types are checked as for {@link equals}. The failure lists
 * the elements missing from `actual` and those it has in excess.
 *
 * **Example** (Comparing without order)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * Assert.sameMembers([3, 1, 2], [1, 2, 3])
 * Assert.sameMembers([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 1 }])
 * ```
 *
 * @stability unstable
 * @category collections
 * @since 4.2.2
 */
export function sameMembers<A>(actual: Iterable<A>, expected: Iterable<A>, message?: string): void {
  requireIterable(sameMembers, "sameMembers", actual, message)
  requireIterable(sameMembers, "sameMembers", expected, message)
  if (actual === expected) return
  const actualItems = Array.from(actual)
  if (Predicate.isIterator(actual)) actual = actualItems
  if (Predicate.isIterator(expected)) expected = Array.from(expected)
  const buckets = bucketByHash(actualItems)
  const missing: Array<unknown> = []
  for (const element of expected) {
    const h = Hash.hash(element)
    const bucket = buckets.get(h)
    let matched = false
    if (bucket !== undefined) {
      for (let i = 0; i < bucket.length; i++) {
        if (Equal.equals(actualItems[bucket[i]], element)) {
          bucket.splice(i, 1)
          if (bucket.length === 0) buckets.delete(h)
          matched = true
          break
        }
      }
    }
    if (!matched) missing.push(element)
  }
  const excess = collectRemaining(actualItems, buckets)
  if (missing.length > 0 || excess.length > 0) {
    fatal(sameMembers, {
      assertion: "sameMembers",
      label: message,
      actual,
      expected,
      note: [
        ...(missing.length > 0 ? [`missing ${format(missing)}`] : []),
        ...(excess.length > 0 ? [`not expected ${format(excess)}`] : [])
      ].join(", ")
    })
  }
}

// -----------------------------------------------------------------------------
// Synchronous Exceptions
// -----------------------------------------------------------------------------

const checkSynchronous = (
  boundary: Function,
  assertion: string,
  actual: unknown,
  label: string | undefined
): void => {
  if (Predicate.isPromiseLike(actual)) {
    // The assertion fails immediately. Don't leave a rejected promise unhandled.
    void Promise.resolve(actual).catch(() => {})
    fatal(boundary, { assertion, label, actual, note: "the function returned a Promise" })
  }
}

/**
 * Runs `thunk` and returns the value it throws synchronously. When given an
 * error class, checks that the value is an instance of that class.
 *
 * **Example** (Inspecting a thrown error)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const error = Assert.throws(() => {
 *   throw new RangeError("out of range: 5")
 * }, RangeError)
 * Assert.match(error.message, /out of range/)
 * ```
 *
 * @stability unstable
 * @category exceptions
 * @since 4.2.2
 */
export function throws<E extends Error>(
  thunk: () => unknown,
  errorClass: abstract new(...args: Array<any>) => E,
  message?: string
): E
export function throws(thunk: () => unknown, errorClass?: undefined, message?: string): unknown
export function throws(
  thunk: () => unknown,
  errorClass?: abstract new(...args: Array<any>) => Error,
  message?: string
): unknown {
  if (!Predicate.isFunction(thunk)) {
    fatal(throws, { assertion: "throws", label: message, actual: thunk, expectation: "a function" })
  }
  if (errorClass !== undefined && !Predicate.isFunction(errorClass)) {
    fatal(throws, { assertion: "throws", label: message, actual: errorClass, expectation: "a constructor" })
  }
  let returned: unknown
  try {
    returned = thunk()
  } catch (error) {
    if (errorClass === undefined || error instanceof errorClass) return error
    fatal(throws, {
      assertion: "throws",
      label: message,
      actual: error,
      expectation: `an instance of ${errorClass.name || "the constructor"}`,
      cause: error
    })
  }
  checkSynchronous(throws, "throws", returned, message)
  fatal(throws, { assertion: "throws", label: message, actual: returned, expectation: "the function to throw" })
}

/**
 * Runs `thunk` and returns its result, failing if it throws synchronously or
 * returns a promise or other thenable. A returned Effect passes through unchanged.
 *
 * @stability unstable
 * @category exceptions
 * @since 4.2.2
 */
export function doesNotThrow<A>(thunk: () => A, message?: string): A {
  if (!Predicate.isFunction(thunk)) {
    fatal(doesNotThrow, { assertion: "doesNotThrow", label: message, actual: thunk, expectation: "a function" })
  }
  let returned: A
  try {
    returned = thunk()
  } catch (error) {
    fatal(doesNotThrow, {
      assertion: "doesNotThrow",
      label: message,
      actual: error,
      expectation: "the function not to throw",
      cause: error
    })
  }
  checkSynchronous(doesNotThrow, "doesNotThrow", returned, message)
  return returned
}

// -----------------------------------------------------------------------------
// Custom Helpers
// -----------------------------------------------------------------------------

/**
 * Points assertion failures thrown by a helper or rejected by its returned
 * promise at the call to the helper.
 *
 * **Details**
 *
 * The helper updates the original assertion error's stack when writable.
 * Only native promises from the current realm are wrapped. Other return
 * values, including custom thenables, Effects and Exits, pass through unchanged.
 *
 * **Gotchas**
 *
 * Runtimes without `Error.captureStackTrace` may include internal frames
 * before the helper's caller.
 *
 * @stability unstable
 * @category combinators
 * @since 4.2.2
 */
export function helper<F extends (...args: Array<any>) => any>(fn: F): F {
  function wrapped(this: unknown, ...args: Array<unknown>): unknown {
    let out: unknown
    try {
      out = fn.apply(this, args)
    } catch (err) {
      throw err instanceof AssertionError ? atSite(err, captureSite(wrapped)) : err
    }
    // Capture before the wrapper returns and the async work loses this frame.
    if (out instanceof Promise) {
      const site = captureSite(wrapped)
      return out.catch((err) => {
        throw err instanceof AssertionError ? atSite(err, site) : err
      })
    }
    return out
  }
  for (const key of Reflect.ownKeys(fn)) {
    if (key === "prototype" || key === "caller" || key === "arguments") continue
    Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(fn, key)!)
  }
  return wrapped as F
}
