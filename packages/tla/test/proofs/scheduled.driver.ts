import { all, andThen, callback, type Effect, fail, runFork, succeed, whileLoop } from "effect/Effect"
import type { Exit } from "effect/Exit"
import { type Fiber, getCurrent } from "effect/Fiber"
import { dispatch, install, pending } from "./immediates.ts"

const children: Array<Fiber<unknown, unknown>> = []
const resume: Array<(effect: Effect<number, number>) => void> = []
const handle: { parent?: Fiber<ReadonlyArray<number>, number> } = {}
const order: Array<number> = []
const progress: Array<() => number> = []
let entered = false
let invalid = false
let offered = [0, 0]
let stepped = [false, false]
let failed = -1
let cancelled = false
let notifications = 0

const task = (i: number) =>
  callback<number, number>((done) => {
    children[i] = getCurrent()!
    resume[i] = done
  })

export const start = () => {
  if (entered) return
  entered = true
  install()
  handle.parent = runFork(all([task(0), task(1)], { concurrency: 2 }))
  handle.parent.addObserver(() => {
    notifications++
    if (children.some((child) => !child.pollUnsafe())) invalid = true
  })
}

export const finish = (i: 0 | 1, bad: boolean) => {
  if (!entered || cancelled || failed >= 0 || offered[i] !== 0) return
  offered[i] = bad ? -i - 1 : i + 1
  order.push(i)
  // Cross the default operation budget using ordinary Effect instructions.
  let count = 0
  progress[i] = () => count
  const tick = succeed(undefined)
  const work = whileLoop({
    while: () => count < 2048,
    body: () => tick,
    step: () => {
      count++
    }
  })
  resume[i](andThen(work, bad ? fail(offered[i]) : succeed(offered[i])))
  if (count <= 0 || count >= 2048) invalid = true
}

export const step = () => {
  if (!order.length) return
  const i = order.shift()!
  if (!cancelled && failed < 0) {
    stepped[i] = true
    if (offered[i] < 0) failed = i
  }
  // Even a stale continuation must be safe to invoke after interruption.
  const before = progress[i]()
  dispatch()
  if (!stepped[i] && progress[i]() !== before) invalid = true
}

export const cancel = () => {
  if (!entered || cancelled || failed >= 0 || stepped.every(Boolean)) return
  cancelled = true
  handle.parent!.interruptUnsafe()
}

const interrupted = (exit: Exit<unknown, unknown> | undefined) =>
  exit?._tag === "Failure" && exit.cause.reasons.length === 1 && exit.cause.reasons[0]._tag === "Interrupt"
const rejected = (exit: Exit<unknown, unknown> | undefined, value: number) =>
  exit?._tag === "Failure" && exit.cause.reasons.length === 1 && exit.cause.reasons[0]._tag === "Fail" &&
  exit.cause.reasons[0].error === value

export const dispatched = (): boolean =>
  !entered ||
  (!invalid && children.length === 2 && pending() === order.length)
export const childExits = (): boolean =>
  !entered || children.every((child, i) => {
    const exit = child.pollUnsafe()
    if (!stepped[i]) return cancelled || failed >= 0 ? interrupted(exit) : !exit
    if (progress[i]() !== 2048) return false
    return offered[i] < 0 ? rejected(exit, offered[i]) : exit?._tag === "Success" && exit.value === offered[i]
  })
export const parentExit = (): boolean => {
  if (!entered) return true
  const exit = handle.parent!.pollUnsafe()
  if (cancelled) return notifications === 1 && interrupted(exit)
  if (failed >= 0) return notifications === 1 && rejected(exit, offered[failed])
  if (!stepped.every(Boolean)) return notifications === 0 && !exit
  return notifications === 1 && exit?._tag === "Success" && exit.value.length === 2 && exit.value[0] === 1 &&
    exit.value[1] === 2
}
