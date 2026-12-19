import { all, callback, die, type Effect, fail, interrupt, runFork, succeed, sync } from "effect/Effect"
import type { Fiber } from "effect/Fiber"
import type { Result } from "effect/Result"

let capacity = 0
let capture = false
let skip = false
let outcome = -1
let started = 0
let tail = 0
let finished = [false, false]
let cancelled = [false, false]
const handles: { parent?: Fiber<unknown, number> } = {}
const resume: Array<(exit: Effect<number>) => void> = []
const task = (i: number) =>
  callback<number>((done) => {
    started++
    resume[i] = done
    return sync(() => {
      cancelled[i] = true
    })
  })

// A synchronous exit after two suspensions is reached immediately at
// unbounded concurrency, after one completion at two, and after both at one.
export const start = (limit: 1 | 2 | 3, result: boolean, discard: boolean, kind: 0 | 1 | 2 | 3) => {
  if (capacity) return
  capacity = limit
  capture = result
  skip = discard
  outcome = kind
  handles.parent = runFork(all({
    head: succeed(0),
    a: task(0),
    b: task(1),
    middle: kind === 0 ? succeed(3) : kind === 1 ? fail(-1) : kind === 2 ? die("defect") : interrupt,
    last: sync(() => {
      tail++
      return 4
    })
  }, {
    concurrency: limit === 3 ? "unbounded" : limit === 2 ? 2 : undefined,
    mode: result ? "result" : "default",
    discard
  }))
}
export const finish = (i: 0 | 1) => {
  if (!resume[i] || finished[i] || cancelled[i]) return
  finished[i] = true
  resume[i](succeed(i + 1))
}
const reached = () => finished.filter(Boolean).length + capacity > 2
const stops = () => outcome >= 2 || (outcome === 1 && !capture)
export const admission = (): boolean =>
  !capacity || (
    started === (capacity === 1 && !finished[0] ? 1 : 2) &&
    tail === (reached() && !stops() ? 1 : 0) &&
    cancelled.every((c, i) => c === (reached() && stops() && !finished[i]))
  )
export const orderedRecord = (): boolean => {
  if (!capacity) return true
  const exit = handles.parent!.pollUnsafe()
  if (reached() && stops()) {
    if (exit?._tag !== "Failure" || exit.cause.reasons.length !== 1) return false
    const reason = exit.cause.reasons[0]
    return outcome === 1
      ? reason._tag === "Fail" && reason.error === -1
      : outcome === 2
      ? reason._tag === "Die" && reason.defect === "defect"
      : reason._tag === "Interrupt"
  }
  if (!finished.every(Boolean)) return !exit
  if (exit?._tag !== "Success") return false
  if (skip) return exit.value === undefined
  const record = exit.value as Record<string, number | Result<number, number>>
  const keys = Object.keys(record)
  return keys.join(",") === "head,a,b,middle,last" && keys.every((key, i) => {
    const item = record[key]
    if (!capture) return item === i
    if (typeof item === "number") return false
    return i === 3 && outcome === 1
      ? item._tag === "Failure" && item.failure === -1
      : item._tag === "Success" && item.success === i
  })
}
