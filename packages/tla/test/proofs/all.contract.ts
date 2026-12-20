import * as Cause from "effect/Cause"
import type * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import type * as Exit from "effect/Exit"
import * as Result from "effect/Result"

// An occurrence is a position, even when two positions hold the same effect.
// Iterables use iteration order. Record keys are the own enumerable keys.
export type Child = Effect.Effect<unknown, unknown, never>
export type Input = Iterable<Child> | Readonly<Record<PropertyKey, Child>>
export type Limit = number | "unbounded"
export interface Options {
  readonly concurrency?: Limit | undefined
  readonly mode?: "default" | "result" | undefined
  readonly discard?: boolean | undefined
}
export interface Invocation {
  readonly input: Input
  readonly options?: Options | undefined
  readonly interruptible: boolean
}

type Outcome = Exit.Exit<unknown, unknown>
type Reason = Cause.Reason<unknown>
export type Event =
  | { readonly type: "start"; readonly index: number; readonly interruptible: boolean | "unobserved" }
  | { readonly type: "finish"; readonly index: number; readonly exit: Outcome }
  | { readonly type: "request"; readonly index: number }
  | { readonly type: "cancel" }
  | { readonly type: "publish"; readonly exit: Outcome }

export const assumptions = {
  inputs: "Stable finite input, total property access and iteration, stable hash-consistent equality.",
  events: "Events are serialized. A started occurrence reports its true exit once after its finalizers finish.",
  cancellation: "Cancel denotes delivery to an interruptible parent. A request need not stop a child immediately.",
  fairness: "Continuously runnable work is eventually scheduled. Iteration terminates.",
  termination: "Only conditional completion assumes that each started child eventually exits, including finalizers.",
  isolation:
    "The only way to run an input occurrence is through its supplied effect. No ambient alias can run it during construction."
} as const

// Stronger interpretations not settled by the public API are kept visible.
export const openQuestions = {
  numeric: "Proposed policy rounds fractions up, treats NaN as sequential and positive infinity as unbounded.",
  descriptors: "Writable, configurable own enumerable result properties are proposed for records.",
  scheduling: "Concurrent admission in input order and filling free slots are proposed scheduling guarantees.",
  causes: "The public docs do not specify aggregation order, deduplication, Done, or mixed defects in result mode.",
  race:
    "On cancellation we require an interruption and preservation of cleanup failures, without fixing interrupt IDs or ordering relative to the parent interrupt."
} as const

function capacity(call: Invocation) {
  const limit = call.options?.concurrency
  return limit === "unbounded" ? Infinity : Number.isNaN(limit) ? 1 : Math.max(1, Math.ceil(limit ?? 1))
}

const keysOf = (value: object) =>
  Reflect.ownKeys(value).filter((k) => Object.prototype.propertyIsEnumerable.call(value, k))

function elect(reasons: ReadonlyArray<Reason>): ReadonlyArray<Reason> {
  if (!reasons.some(Cause.isDieReason)) return reasons
  return reasons.map((r) =>
    r._tag === "Fail" && !Cause.isDone(r.error)
      ? Object.assign(Cause.makeDieReason(r.error), { annotations: r.annotations })
      : r
  )
}

function expected(exit: Outcome, result: boolean) {
  if (exit._tag === "Success") return { value: result ? Result.succeed(exit.value) : exit.value }
  const reasons = exit.cause.reasons
  if (result) {
    const first = reasons.find(Cause.isFailReason)
    if (first && !reasons.some(Cause.isDieReason)) return { value: Result.fail(first.error) }
  }
  return { failure: result ? elect(reasons) : reasons }
}

function sameReason(a: Reason, b: Reason) {
  if (
    a._tag !== b._tag ||
    ![...a.annotations].every(([k, v]) => b.annotations.has(k) && Object.is(b.annotations.get(k), v))
  ) return false
  switch (a._tag) {
    case "Die":
      return b._tag === "Die" && Object.is(a.defect, b.defect)
    case "Fail":
      return b._tag === "Fail" && Object.is(a.error, b.error)
    case "Interrupt":
      return b._tag === "Interrupt" && a.fiberId === b.fiberId
  }
}

function sameValue(a: unknown, b: unknown, result: boolean) {
  if (!result) return orderedValues.equal(a, b)
  if (!Result.isResult(a) || !Result.isResult(b)) return false
  return Result.isSuccess(a) ?
    Result.isSuccess(b) && Object.is(a.success, b.success) :
    Result.isFailure(b) && Object.is(a.failure, b.failure)
}

// All state below is a fold of public events. No source state is available.
export function initial(call: Invocation) {
  const iterable = Symbol.iterator in call.input &&
    typeof (call.input as Iterable<Child>)[Symbol.iterator] === "function"
  const keys = iterable ? Array.from(call.input as Iterable<Child>, (_, i) => String(i)) : keysOf(call.input)
  return {
    call,
    keys,
    iterable,
    limit: capacity(call),
    started: new Set<number>(),
    live: new Set<number>(),
    requested: new Set<number>(),
    values: new Map<number, unknown>(),
    failure: undefined as ReadonlyArray<Reason> | undefined,
    cancelled: false,
    published: false,
    combined: false
  }
}
export type History = ReturnType<typeof initial>
const stopped = (h: History) => h.cancelled || h.failure !== undefined
const success = (event: Event) => event.type === "publish" && event.exit._tag === "Success"
const collected = (h: History, event: Event) => success(event) && !h.call.options?.discard

function correctShape(h: History, value: unknown) {
  if (typeof value !== "object" || value === null || h.iterable !== Array.isArray(value)) return false
  if (Array.isArray(value) && value.length !== h.keys.length) return false
  return keysOf(value).length === h.keys.length && h.keys.every((k) => {
    const d = Object.getOwnPropertyDescriptor(value, k)
    return d?.enumerable && d.configurable && d.writable && "value" in d
  })
}

// Each safety predicate holds for every prefix and its next event.
export const firstFailure = "retain first default failure"
export const discarded = { name: "discard", constant: undefined } as const
export const orderedValues = {
  name: "ordered values and result variants",
  position: (index: number) => index,
  equal: Object.is
} as const

export const always = {
  "completion belongs to a started child": (h, e) => e.type !== "finish" || h.live.has(e.index),
  "one publication": (h, e) => !h.published || e.type !== "publish",
  "no work after publication": (h, e) => !h.published || e.type === "publish",
  "valid occurrence": (h, e) =>
    e.type !== "start" || (Number.isInteger(e.index) && e.index >= 0 && e.index < h.keys.length),
  "start once": (h, e) => e.type !== "start" || !h.started.has(e.index),
  "sequential order": (h, e) => e.type !== "start" || h.limit !== 1 || e.index === h.started.size,
  "sequential exclusion": (h, e) => e.type !== "start" || h.limit !== 1 || h.live.size === 0,
  "concurrent order": (h, e) => e.type !== "start" || h.limit === 1 || e.index === h.started.size,
  "concurrency bound": (h, e) => e.type !== "start" || h.live.size < h.limit,
  "inherited interruptibility": (h, e) => e.type !== "start" || e.interruptible === h.call.interruptible,
  "stop admission": (h, e) => e.type !== "start" || !stopped(h),
  "interrupt only outstanding work": (h, e) => e.type !== "request" || (stopped(h) && h.live.has(e.index)),
  "join including finalizers": (h, e) => e.type !== "publish" || h.live.size === 0,
  "successful coverage": (h, e) => !success(e) || h.values.size === h.keys.length,
  "failure mode": (h, e) => e.type !== "publish" || (e.exit._tag === "Failure") === stopped(h),
  [discarded.name]: (h, e) =>
    !success(e) || !h.call.options?.discard ||
    (e.type === "publish" && e.exit._tag === "Success" && e.exit.value === discarded.constant),
  "result shape": (h, e) =>
    !collected(h, e) || (e.type === "publish" && e.exit._tag === "Success" && correctShape(h, e.exit.value)),
  [orderedValues.name]: (h, e) => {
    if (!collected(h, e) || e.type !== "publish" || e.exit._tag !== "Success") return true
    const output = e.exit.value as Record<PropertyKey, unknown>
    return output != null &&
      h.keys.every((key, i) =>
        sameValue(h.values.get(orderedValues.position(i)), output[key], h.call.options?.mode === "result")
      )
  },
  [firstFailure]: (h, e) => {
    if (
      e.type !== "publish" || e.exit._tag !== "Failure" || !h.failure || h.cancelled ||
      h.call.options?.mode === "result" || h.combined
    ) return true
    const actual = e.exit.cause.reasons
    return actual.length === h.failure.length && h.failure.every((r, i) => sameReason(r, actual[i]))
  },
  "parent interruption": (h, e) =>
    !h.cancelled || e.type !== "publish" ||
    (e.exit._tag === "Failure" && e.exit.cause.reasons.some(Cause.isInterruptReason)),
  "causes and cleanup failures": (h, e) => {
    if (e.type !== "publish" || e.exit._tag !== "Failure") return true
    const relevant = (r: Reason) => !h.cancelled || r._tag !== "Interrupt"
    const wanted = (h.failure ?? []).filter(relevant)
    const actual = e.exit.cause.reasons.filter(relevant)
    return wanted.length === actual.length && wanted.every((r, i) => sameReason(r, actual[i]))
  }
} satisfies Record<string, (h: History, e: Event) => boolean>

// Temporal obligations. On every fair maximal run, each pending condition
// must eventually clear. A finite unfinished prefix cannot prove progress.
const pending = {
  "fill available capacity": (h: History) => !stopped(h) && h.started.size < h.keys.length && h.live.size < h.limit,
  "request interruption or observe completion": (h: History) =>
    stopped(h) && [...h.live].some((i) => !h.requested.has(i)),
  "publish after cleanup": (h: History) =>
    !h.published && h.live.size === 0 && (stopped(h) || h.started.size === h.keys.length),
  "conditional completion": (h: History) => !h.published
}

export const eventually = {
  "fill available capacity": { pending: pending["fill available capacity"], assumes: ["fairness"] },
  "request interruption or observe completion": {
    pending: pending["request interruption or observe completion"],
    assumes: ["fairness"]
  },
  "publish after cleanup": { pending: pending["publish after cleanup"], assumes: ["fairness"] },
  "conditional completion": { pending: pending["conditional completion"], assumes: ["fairness", "termination"] }
} as const

export function observe(h: History, event: Event) {
  switch (event.type) {
    case "start":
      h.started.add(event.index)
      h.live.add(event.index)
      break
    case "request":
      h.requested.add(event.index)
      break
    case "finish": {
      if (!h.live.delete(event.index)) throw new Error("Invalid child notification")
      const outcome = expected(event.exit, h.call.options?.mode === "result")
      if (outcome.failure === undefined) h.values.set(event.index, outcome.value)
      else if (!stopped(h)) h.failure = outcome.failure
      else {
        const late = outcome.failure.filter((r) => r._tag !== "Interrupt")
        if (late.length) {
          h.combined = true
          const prior = h.failure
          if (!prior) h.failure = late
          else {
            const combined = [...prior, ...late]
            const unique = !prior.length
              ? late
              : combined.filter((r, i) => !combined.slice(0, i).some((earlier) => Equal.equals(earlier, r)))
            h.failure = elect(unique)
          }
        }
      }
      break
    }
    case "cancel":
      h.cancelled = true
      break
    case "publish":
      h.published = true
      break
  }
}

// The domain is independent of the compiler. A backend that cannot
// quantify a partition must retain it as an outstanding obligation.
export const inputs = ["array", "iterable", "record", "custom"] as const
export const specification = {
  inputs,
  construction: "returns an Effect without starting input effects",
  returns: (api: Pick<typeof Effect, "isEffect">, program: Child) => api.isEffect(program),
  alphabet: ["start", "finish", "request", "cancel", "publish"] as const satisfies ReadonlyArray<Event["type"]>,
  assumptions,
  openQuestions,
  initial,
  always,
  eventually,
  observe
}
