import * as E from "effect/Effect"

// Place a map chain around the inline operation budget and its next multiple.
// The check is independent of whether succeedWith returns a primitive or
// dispatches directly to the next continuation.
let enabled = 18
let calls = 0
let target = 0
let ordered = true
let correct = true
export const start = (offset: 0 | 1 | 2, stop: 0 | 1 | 2, twice: boolean) => {
  if (!enabled) return
  enabled = 0
  const depth = (twice ? 63 : 31) + offset
  target = stop === 0 ? depth : stop === 1 ? 1 : depth - 1
  let op = E.succeed(0)
  for (let i = 0; i < depth; i++) {
    op = E.map(op, (value) => {
      if (calls !== i || value !== i) ordered = false
      calls++
      if (stop && calls === target) throw calls
      return value + 1
    })
  }
  const exit = E.runFork(op).pollUnsafe()
  const reason = exit?._tag === "Failure" ? exit.cause.reasons[0] : undefined
  correct = stop ?
    reason?._tag === "Die" && reason.defect === target :
    exit?._tag === "Success" && exit.value === depth
}
export const continuations = (): boolean => ordered && calls === target
export const terminal = (): boolean => correct
