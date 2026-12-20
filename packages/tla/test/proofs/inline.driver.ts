import * as E from "effect/Effect"

// The inline proof assumes total callbacks. Exercise defect conversion
// before and near each budget boundary through the real interpreter.
let enabled = 12
let calls = 0
let target = 0
let ordered = true
let correct = true
export const start = (offset: 0 | 1 | 2, first: boolean, twice: boolean) => {
  if (!enabled) return
  enabled = 0
  const depth = (twice ? 63 : 31) + offset
  target = first ? 1 : depth - 1
  let op = E.succeed(0)
  for (let i = 0; i < depth; i++) {
    op = E.map(op, (value) => {
      if (calls !== i || value !== i) ordered = false
      calls++
      if (calls === target) throw calls
      return value + 1
    })
  }
  const exit = E.runFork(op).pollUnsafe()
  const reason = exit?._tag === "Failure" ? exit.cause.reasons[0] : undefined
  correct = reason?._tag === "Die" && reason.defect === target
}
export const continuations = (): boolean => ordered && calls === target
export const terminal = (): boolean => correct
