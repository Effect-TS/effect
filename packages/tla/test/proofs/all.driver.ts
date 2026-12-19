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
    return exit?._tag === "Failure" && exit.cause.reasons.some((r) => r._tag === "Interrupt")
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
    ? !handle.parent!.pollUnsafe()
    : handle.parent!.pollUnsafe()?._tag === (failedAt >= 0 ? "Failure" : "Success")))
export const collects = (): boolean => {
  const exit = handle.parent?.pollUnsafe()
  if (!exit) return true
  if (exit._tag === "Failure") {
    return exit.cause.reasons.some((r) => r._tag === "Fail" && r.error < 0 && expected.includes(r.error))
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
