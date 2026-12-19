import { all, type Effect, fail, runFork, succeed, sync } from "effect/Effect"
import type { Result } from "effect/Result"

let ran = false
let valid = true
let executions = 0
export const start = (limit: 1 | 2 | 3, capture: boolean, discard: boolean) => {
  if (ran) return
  ran = true
  const concurrency = limit === 3 ? "unbounded" as const : limit === 2 ? 2 : undefined
  const options = { concurrency, mode: capture ? "result" as const : "default" as const, discard }
  const value = (actual: unknown, n: number) => {
    if (!capture) return actual === n
    const result = actual as Result<number, number>
    return n < 0
      ? result?._tag === "Failure" && result.failure === n
      : result?._tag === "Success" && result.success === n
  }
  // Reuse each description twice. Successful collections must be fresh.
  const check = (program: Effect<unknown, number>, fails: boolean, matches: (out: unknown) => boolean) => {
    let previous: unknown
    for (let i = 0; i < 2; i++) {
      const exit = runFork(program).pollUnsafe()
      if (fails && !capture) {
        if (
          exit?._tag !== "Failure" || exit.cause.reasons.length !== 1 || exit.cause.reasons[0]._tag !== "Fail" ||
          exit.cause.reasons[0].error !== -1
        ) valid = false
      } else if (
        exit?._tag !== "Success" ||
        (discard ? exit.value !== undefined : exit.value === previous || !matches(exit.value))
      ) valid = false
      else previous = exit.value
    }
  }
  if (!discard) {
    let reads = 0
    const lazy = all({
      a: fail(-1),
      get b() {
        reads++
        return succeed(2)
      }
    }, options)
    if (reads !== 0) valid = false
    check(
      lazy,
      true,
      (out) => value((out as Record<string, unknown>).a, -1) && value((out as Record<string, unknown>).b, 2)
    )
    if (Number(reads) !== 2) valid = false
  }
  const array = (...expected: Array<number>) => (out: unknown) =>
    Array.isArray(out) && out.length === expected.length && expected.every((n, i) => value(out[i], n))
  const repeated = sync(() => {
    executions++
    return 7
  })
  const duplicates = all([repeated, repeated], options)
  if (executions) valid = false
  check(duplicates, false, array(7, 7))
  check(all([], options), false, array())
  check(all([succeed(3)], options), false, array(3))
  check(all(new Set([succeed(9), succeed(4)]), options), false, array(9, 4))
  let iterations = 0
  const iterable = {
    [Symbol.iterator]() {
      iterations++
      return [succeed(5), succeed(1)][Symbol.iterator]()
    }
  }
  const sequence = all(iterable, options)
  if (iterations) valid = false
  check(sequence, false, array(5, 1))
  if (iterations !== 2) valid = false
  check(all([succeed(1), fail(-1), succeed(3)], options), true, array(1, -1, 3))
  check(all({}, options), false, (out) => Reflect.ownKeys(out as object).length === 0)
  const symbol = Symbol("field")
  // Observe visits even when discard and result together hide the output
  // and any typed errors from incorrectly included fields.
  const visits: Array<number> = []
  const field = (n: number) =>
    sync(() => {
      visits.push(n)
      return n
    })
  const fields = { a: field(1), [symbol]: field(2), ["__proto__"]: field(3) }
  Object.setPrototypeOf(fields, { inherited: field(4) })
  Object.defineProperty(fields, "hidden", { value: field(5) })
  check(all(fields, options), false, (out) => {
    const record = out as Record<PropertyKey, unknown>
    return Object.getPrototypeOf(record) === Object.prototype && Reflect.ownKeys(record).length === 3 &&
      Object.hasOwn(record, "__proto__") && value(record.a, 1) && value(record[symbol], 2) &&
      value(record["__proto__"], 3)
  })
  if (visits.join(",") !== "1,3,2,1,3,2") valid = false
  check(all({ a: fail(-1), b: succeed(2) }, options), true, (out) => {
    const record = out as Record<string, unknown>
    return Reflect.ownKeys(record).length === 2 && value(record.a, -1) && value(record.b, 2)
  })
}
export const shapes = (): boolean => valid
export const multiplicity = (): boolean => !ran || executions === 4
