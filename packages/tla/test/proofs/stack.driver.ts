import type { Cause } from "effect/Cause"
import * as E from "effect/Effect"
import type { Exit } from "effect/Exit"

// The two positions are independent. Identity admits empty and singleton stacks.
const frames: Array<number> = []
let enabled = 9
let started = false
let expected = 0
let observed = 0
let calls = 0
let expectedCalls = 0
let evaluations = 0
let eager = false

// Positive values are successes. -1 is a typed error and -2 a defect.
const failure = (cause: Cause<number>) => {
  if (cause.reasons.length !== 1) return 0
  const r = cause.reasons[0]
  if (r._tag === "Fail" && r.error === 1) return -1
  if (r._tag === "Die" && r.defect === 2) return -2
  return 0
}
const value = (exit: Exit<number, number>) => exit._tag === "Success" ? exit.value : failure(exit.cause)

// Independent left fold over the prescribed handler semantics. Record the
// selected arm and position so two identical handlers cannot mask reordering.
const reduce = (input: number, frame: number, position: number) => {
  if (
    frame === 0 || ((frame === 1 || frame === 2) && input < 0) ||
    (frame === 3 && input >= 0) || (frame === 5 && input === -2)
  ) return input
  expectedCalls = expectedCalls * 10 + position + (input < 0 ? 4 : 0)
  if (frame === 2) return -1
  if (frame === 8) return input
  return input > 0 ? input + position : position - input
}

type Op = E.Effect<number, number>
const wrap = (op: Op, frame: number, position: number): Op => {
  const record = (x: number) => {
    calls = calls * 10 + position + (x < 0 ? 4 : 0)
    return Math.abs(x) + position
  }
  const recover = (e: number) => record(-e)
  const handle = (cause: Cause<number>) => record(failure(cause))
  switch (frame) {
    case 1:
      return E.map(op, record)
    case 2:
      return E.flatMap(op, (x) => {
        record(x)
        return E.fail(1)
      })
    case 3:
      return E.catchCause(op, (cause) => E.succeed(handle(cause)))
    case 4:
      return E.matchCauseEffect(op, {
        onSuccess: (x) => E.succeed(record(x)),
        onFailure: (cause) => E.succeed(handle(cause))
      })
    case 5:
      return E.match(op, { onSuccess: record, onFailure: recover })
    case 6:
      return E.matchCause(op, { onSuccess: record, onFailure: handle })
    case 7:
      return E.map(E.exit(op), (exit) => record(value(exit)))
    case 8:
      return E.onExit(op, (exit) =>
        E.sync(() => {
          record(value(exit))
        }))
    default:
      return op
  }
}

export const push = (frame: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8) => {
  if (frames.length === 2) return
  frames.push(frame)
  enabled = frames.length === 2 ? 3 : 9
}

export const start = (leaf: 0 | 1 | 2) => {
  if (frames.length !== 2 || started) return
  started = true
  enabled = 0
  expected = leaf === 0 ? 1 : -leaf
  let op: Op = E.suspend(() => {
    evaluations++
    if (leaf === 1) return E.fail(1)
    return E.sync(() => {
      evaluations++
      if (leaf === 2) throw 2
      return 1
    })
  })
  for (let i = 0; i < frames.length; i++) {
    op = wrap(op, frames[i], i + 1)
    expected = reduce(expected, frames[i], i + 1)
  }
  eager = evaluations !== 0 || calls !== 0
  const exit = E.runFork(op).pollUnsafe()
  observed = exit ? value(exit) : 0
  if (evaluations !== (leaf === 1 ? 1 : 2)) eager = true
}
export const outcome = (): boolean => !started || (enabled === 0 && observed !== 0 && observed === expected)
export const dispatch = (): boolean => calls === expectedCalls
export const evaluation = (): boolean => !eager
