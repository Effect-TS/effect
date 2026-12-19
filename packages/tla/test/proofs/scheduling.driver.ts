import * as E from "effect/Effect"
import type { Scheduler } from "effect/Scheduler"

let enabled = 8
let queued = false
let valid = true
let executions = 0
let expected = 0
let notifications = 0

// The environment owns dispatch time. Yielding, resumption and cancellation
// are performed by FiberImpl, including automatic budget-based yields.
export const start = (automatic: boolean, masked: boolean, cancelFirst: boolean) => {
  if (!enabled) return
  enabled = 0
  const tasks: Array<() => void> = []
  let armed = false
  const scheduler: Scheduler = {
    executionMode: "async",
    shouldYield() {
      if (!armed) return false
      armed = false
      return true
    },
    makeDispatcher: () => ({
      scheduleTask(task, priority) {
        if (priority !== (automatic ? 0 : 3)) valid = false
        tasks.push(task)
      },
      flush() {
        while (tasks.length) tasks.shift()!()
      }
    })
  }
  const pause = automatic ?
    E.sync(() => {
      armed = true
    }) :
    E.yieldNowWith(3)
  const work = E.flatMap(pause, () =>
    E.sync(() => {
      executions++
      return 7
    }))
  const fiber = E.runFork(masked ? E.uninterruptible(work) : work, { scheduler })
  fiber.addObserver(() => {
    notifications++
  })
  queued = tasks.length === 1 && !fiber.pollUnsafe() && executions === 0 && notifications === 0
  if (cancelFirst) {
    fiber.interruptUnsafe(42)
    if (!!fiber.pollUnsafe() === masked) valid = false
  }
  expected = !cancelFirst || masked ? 1 : 0
  if (!queued) return
  tasks[0]()
  const exit = fiber.pollUnsafe()
  if (!cancelFirst) fiber.interruptUnsafe(42)
  tasks[0]()
  if (exit !== fiber.pollUnsafe() || tasks.length !== 1) valid = false
  if (cancelFirst) {
    const reason = exit?._tag === "Failure" ? exit.cause.reasons[0] : undefined
    if (
      reason?._tag !== "Interrupt" || reason.fiberId !== 42 || exit?._tag !== "Failure" ||
      exit.cause.reasons.length !== 1
    ) valid = false
  } else if (exit?._tag !== "Success" || exit.value !== 7) valid = false
}
export const progress = (): boolean => enabled > 0 || queued
export const delivery = (): boolean => valid
export const once = (): boolean => executions === expected && notifications === (enabled ? 0 : 1)
