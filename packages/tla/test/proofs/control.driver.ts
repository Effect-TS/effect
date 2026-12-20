import * as Data from "effect/Data"
import * as E from "effect/Effect"
import type { Fiber } from "effect/Fiber"

let enabled = 9
let count = 0
let total = 0
let checks = 0
let target = 0
let shouldFail = false
let correct = true
let same = true

// Induction handles successful While runs. Keep the generator protocol
// and failures that cross the WithFiber and YieldableError boundaries.
export const start = (length: 0 | 1 | 2, failAt: 0 | 1 | 2, iterator: boolean) => {
  if (!enabled || failAt > length || (!iterator && failAt === 0)) return
  enabled = 0
  shouldFail = failAt > 0
  target = shouldFail ? failAt - 1 : length
  const error = new Data.Error({ code: 7 })
  const seen: Array<Fiber<unknown, unknown>> = []
  const more = () => {
    checks++
    return count < length
  }
  const body = () =>
    E.withFiber((fiber) => {
      seen.push(fiber)
      if (count + 1 === failAt) return error
      return E.withFiberSucceed((current) => {
        seen.push(current)
        return count + 1
      })
    })
  const step = (n: number) => {
    count++
    total += n
  }
  const loop = iterator ?
    E.gen(function*() {
      while (more()) step(yield* body())
    }) :
    E.whileLoop({ while: more, body, step })
  const fiber = E.runFork(loop)
  const exit = fiber.pollUnsafe()
  const reason = exit?._tag === "Failure" ? exit.cause.reasons[0] : undefined
  correct = shouldFail
    ? reason?._tag === "Fail" && reason.error === error && exit?._tag === "Failure" && exit.cause.reasons.length === 1
    : exit?._tag === "Success" && exit.value === undefined
  same = seen.length === target * 2 + Number(shouldFail) && seen.every((f) => f === fiber)
}

export const steps = (): boolean =>
  enabled > 0 ||
  (checks === target + 1 && count === target && total === target * (target + 1) / 2)
export const result = (): boolean => correct
export const identity = (): boolean => same
