import { all, callback, die, type Effect, fail, runFork, succeed, uninterruptible } from "effect/Effect"
import type { Exit } from "effect/Exit"
import { type Fiber, getCurrent } from "effect/Fiber"

const children: Array<Fiber<unknown, unknown>> = []
const finish: Array<(exit: Effect<void, string>) => void> = []
const cleanup: Array<(exit: Effect<void>) => void> = []
const handles: { parent?: Fiber<unknown, string> } = {}
let scenario = -1
let notifications = 0
let invalid = false
let released = [false, false, false]
let extra = false
const task = (i: number) =>
  callback<void, string>((done) => {
    if (i !== children.length) invalid = true
    children.push(getCurrent()!)
    finish[i] = done
    return callback<void>((ack) => {
      if (cleanup[i]) invalid = true
      cleanup[i] = ack
    })
  })

// Typed failure, defect, external cancellation, cancellation during cleanup,
// and a typed failure with uninterruptible siblings.
export const start = (kind: 0 | 1 | 2 | 3 | 4) => {
  if (scenario !== -1) return
  scenario = kind
  const program = all([task(0), task(1), task(2), task(3)], { concurrency: 3 })
  const parent = runFork(kind === 4 ? uninterruptible(program) : program)
  handles.parent = parent
  parent.addObserver(() => {
    notifications++
    if (children.some((child) => !child.pollUnsafe())) invalid = true
  })
  if (kind !== 2) {
    released[1] = true
    finish[1](kind === 1 ? die("primary") : fail("primary"))
  }
  if (kind === 2 || kind === 3) parent.interruptUnsafe(99)
}
export const release = (i: 0 | 1 | 2, bad: boolean) => {
  if (scenario < 0 || released[i] || (bad && i !== 2)) return
  released[i] = true
  if (bad) extra = true
  if (scenario === 4) finish[i](bad ? fail("secondary") : succeed(undefined))
  else cleanup[i](bad ? die("cleanup") : succeed(undefined))
}

const reasons = (exit: Exit<unknown, unknown> | undefined, expected: Array<string>) =>
  exit?._tag === "Failure" && exit.cause.reasons.length === expected.length &&
  exit.cause.reasons.every((r, i) =>
    expected[i] === (r._tag === "Fail" ? "F" + r.error : r._tag === "Die" ? "D" + r.defect : "I" + r.fiberId)
  )

export const siblings = (): boolean =>
  scenario < 0 || (!invalid && children.length === 3 && children.every((child, i) => {
    const exit = child.pollUnsafe()
    if (i === 1 && scenario !== 2) return !cleanup[i] && reasons(exit, [scenario === 1 ? "Dprimary" : "Fprimary"])
    if (!!cleanup[i] !== (scenario !== 4)) return false
    if (!released[i]) return !exit
    if (scenario === 4) return i === 2 && extra ? reasons(exit, ["Fsecondary"]) : exit?._tag === "Success"
    const expected = ["I" + handles.parent!.id]
    if (i === 2 && extra) expected.push("Dcleanup")
    return reasons(exit, expected)
  }))
export const parentCause = (): boolean => {
  if (scenario < 0) return true
  const exit = handles.parent!.pollUnsafe()
  if (!released.every(Boolean)) return !exit && notifications === 0
  const expected: Array<string> = []
  if (scenario === 2 || scenario === 3) expected.push("I99")
  if (scenario !== 2) expected.push(scenario === 1 || (extra && scenario !== 4) ? "Dprimary" : "Fprimary")
  if (extra) expected.push(scenario === 4 ? "Fsecondary" : "Dcleanup")
  return notifications === 1 && reasons(exit, expected)
}
