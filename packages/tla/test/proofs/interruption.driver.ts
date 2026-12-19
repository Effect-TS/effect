import * as E from "effect/Effect"

let enabled = 8
let complete = false
let steps = 0
let expected = 0
let cleanups = 0
let recovered = false

// Request interruption from inside the running fiber. A mask delays delivery
// until restoration. An ordinary catch must not swallow runtime interruption.
export const start = (masked: boolean, again: boolean, fail: boolean) => {
  if (!enabled) return
  enabled = 0
  const request = E.withFiber((fiber) => {
    fiber.interruptUnsafe(41)
    if (again) fiber.interruptUnsafe(42)
    return E.sync(() => {
      steps++
    })
  })
  const op = E.flatMap(request, () => fail ? E.fail(1) : E.succeed(2))
  const guarded = E.catchCause(masked ? E.uninterruptible(op) : op, () => {
    recovered = true
    return E.succeed(3)
  })
  const exit = E.runFork(E.onExit(guarded, () =>
    E.sync(() => {
      cleanups++
    }))).pollUnsafe()
  expected = Number(masked)
  if (exit?._tag !== "Failure") return
  const interrupts = exit.cause.reasons.filter((r) => r._tag === "Interrupt")
  complete = interrupts.length === (again ? 2 : 1) && interrupts[0].fiberId === 41 &&
    (!again || interrupts[1].fiberId === 42)
}
export const deferred = (): boolean => enabled > 0 || (complete && steps === expected)
export const finalized = (): boolean => cleanups === (enabled ? 0 : 1)
export const recovery = (): boolean => !recovered
