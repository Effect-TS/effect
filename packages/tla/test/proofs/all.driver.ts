import { all, callback, type Effect, fail, runFork, succeed } from "effect/Effect"
import { type Fiber, getCurrent } from "effect/Fiber"
import type { Result } from "effect/Result"

let entered = false
let capture = false
let skip = false
let failedAt = -1
let expected = [0, 0, 0]
let error = false
const starts: Array<number> = []
let premature = false
let notifications = 0
const children: Array<Fiber<unknown, unknown>> = []
const resume: Array<(effect: Effect<number, number>) => void> = []
const cleanup: Array<(effect: Effect<void>) => void> = []
const handle: { parent?: Fiber<void | ReadonlyArray<number | Result<number, number>>, number> } = {}

const task = (i: number) =>
  callback<number, number>((done) => {
    starts.push(i)
    children[i] = getCurrent()!
    resume[i] = done
    return callback<void>((ack) => {
      cleanup[i] = ack
    })
  })
export const start = (collectErrors: boolean, discard: boolean) => {
  if (entered) return
  entered = true
  capture = collectErrors
  skip = discard
  try {
    const program = all([task(0), task(1), task(2)], { concurrency: 2, mode: capture ? "result" : "default", discard })
    if (starts.length) error = true
    handle.parent = runFork(program)
    handle.parent.addObserver(() => {
      notifications++
      if (children.some((f) => !f.pollUnsafe())) premature = true
    })
  } catch {
    error = true
  }
}
export const finish = (i: 0 | 1 | 2, bad: boolean) => {
  if (!children[i] || children[i].pollUnsafe() || cleanup[i]) return
  if (bad && !capture && failedAt < 0) failedAt = starts.length
  expected[i] = bad ? -i - 1 : i + 1
  try {
    resume[i](bad ? fail(-i - 1) : succeed(i + 1))
  } catch {
    error = true
  }
}
export const release = (i: 0 | 1 | 2) => {
  if (expected[i] !== 0 || !cleanup[i] || children[i].pollUnsafe()) return
  expected[i] = 4
  try {
    cleanup[i](succeed(undefined))
  } catch {
    error = true
  }
}
export const supported = (): boolean => !error
export const interruptsSiblings = (): boolean =>
  error || children.every((_, i) => failedAt < 0 ? !cleanup[i] : expected[i] !== 0 || !!cleanup[i])
export const interruptedExit = (): boolean =>
  children.every((f, i) => {
    if (expected[i] !== 4) return true
    const exit = f.pollUnsafe()
    return exit?._tag === "Failure" && exit.cause.reasons.length === 1 && exit.cause.reasons[0]._tag === "Interrupt" &&
      exit.cause.reasons[0].fiberId === handle.parent!.id
  })
export const stopsStarting = (): boolean => failedAt < 0 || starts.length === failedAt
export const bounded = (): boolean =>
  !entered || error ||
  (starts.length <= 3 && starts.every((v, i) => v === i) &&
    children.filter((f) => !f.pollUnsafe()).length === (failedAt < 0
        ? Math.min(2, expected.filter((x) => x === 0).length)
        : failedAt - expected.filter((x) => x !== 0).length))
export const joins = (): boolean =>
  !entered || error ||
  (!premature && (children.some((f) => !f.pollUnsafe())
    ? notifications === 0 && !handle.parent!.pollUnsafe()
    : notifications === 1 && handle.parent!.pollUnsafe()?._tag === (failedAt >= 0 ? "Failure" : "Success")))
export const collects = (): boolean => {
  const exit = handle.parent?.pollUnsafe()
  if (!exit) return true
  if (exit._tag === "Failure") {
    const reasons = exit.cause.reasons
    return reasons.length === 1 && reasons[0]._tag === "Fail" &&
      reasons[0].error === expected.find((value) => value < 0)
  }
  const output = exit.value
  if (skip) return output === undefined
  return output !== undefined && output.length === 3 &&
    expected.every((value, i) =>
      value !== 0 &&
      (!capture
        ? output[i] === value
        : typeof output[i] !== "number" && (value < 0
          ? output[i]._tag === "Failure" && output[i].failure === value
          : output[i]._tag === "Success" && output[i].success === value))
    )
}

export const childOutcomes = (): boolean =>
  children.every((fiber, i) => {
    const value = expected[i]
    const exit = fiber.pollUnsafe()
    if (value === 0) return !exit
    if (value === 4) return true // checked by interruptedExit
    if (!capture && value < 0) {
      return exit?._tag === "Failure" && exit.cause.reasons.length === 1 && exit.cause.reasons[0]._tag === "Fail" &&
        exit.cause.reasons[0].error === value
    }
    if (exit?._tag !== "Success") return false
    if (!capture) return exit.value === value
    const result = exit.value as Result<number, number>
    return value < 0
      ? result._tag === "Failure" && result.failure === value
      : result._tag === "Success" && result.success === value
  })
