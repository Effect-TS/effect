import { all, type Effect, runFork, sync } from "effect/Effect"
import * as Exit from "effect/Exit"
import type { Fiber } from "effect/Fiber"
import { type Child, child, children, runtime } from "./fiber.ts"

// Opaque, distinct inputs force the concurrent fork path. Their bodies must
// never be interpreted. The parent runs the checkout's Effect implementation.
const inputs: Array<Effect<number, number>> = [0, 1, 2].map((i) =>
  sync(() => {
    invalid = true
    return i
  })
)
const plan: Array<{ self: number; sibling: number }> = []
const handle: { parent?: Fiber<void | ReadonlyArray<number>, number> } = Object.create(null)
let invalid = false
let late = false
let repeated = false
let overflow = false
let early = false
let notified = 0
let skip = false
let enabled = 3

const pending = () => children.filter((c) => !c._exit)
const failed = () => children.some((c) => c._exit?._tag === "Failure")
const complete = (c: Child, bad: boolean) => c.complete(bad ? Exit.fail(-c.index - 1) : Exit.succeed(c.index + 1))

// The graph checker compares this count to the actual outgoing transitions.
// A live child offers success or failure, a closing child only acknowledgement.
const observe = () => {
  enabled = 0
  for (const index of [0, 1, 2]) {
    const current = pending().find((c) => c.index === index)
    if (current) enabled += current.interruptor === undefined ? 2 : 1
  }
}

// 0 leaves a fiber pending, 1 succeeds, 2 fails. Choices are made in
// advance because an immediate fork and its callbacks share one JS stack.
export const choose = (self: 0 | 1 | 2, sibling: 0 | 1 | 2) => {
  if (plan.length === 3 || (plan.length === 0 && sibling !== 0)) return
  plan.push({ self, sibling })
  enabled = plan.length === 3 ? 4 : 9
}

export const start = (discard: boolean, immediateCleanup: boolean) => {
  if (plan.length !== 3 || handle.parent) return
  skip = discard
  runtime.start = (_, input) => {
    const index = inputs.indexOf(input as Effect<number, number>)
    const active = pending()
    if (failed()) late = true
    if (children.some((c) => c.index === index)) repeated = true
    if (active.length >= 2) overflow = true
    const current = child(index, (id) => immediateCleanup ? Exit.interrupt(id) : undefined)
    children.push(current)
    // With two slots at most one sibling can be live on entry. It can
    // complete before the newly forked child is returned to the caller.
    const behavior = plan[index]
    if (behavior.sibling && active.length) complete(active[0], behavior.sibling === 2)
    if (behavior.self) complete(current, behavior.self === 2)
    return current
  }
  handle.parent = runFork(all(inputs, { concurrency: 2, discard }))
  handle.parent.addObserver(() => {
    notified++
    if (pending().length) early = true
  })
  observe()
}

export const finish = (index: 0 | 1 | 2, bad: boolean) => {
  const current = pending().find((c) => c.index === index)
  if (!current || current.interruptor !== undefined) return
  complete(current, bad)
  observe()
}
export const acknowledge = (index: 0 | 1 | 2) => {
  const current = pending().find((c) => c.index === index)
  if (!current || current.interruptor === undefined) return
  current.complete(Exit.interrupt(current.interruptor))
  observe()
}

export const supported = (): boolean =>
  !invalid && (!handle.parent || children.length > 0 && children.every((c) => c.index >= 0))
export const startsOnce = (): boolean => !repeated
export const capacity = (): boolean =>
  !overflow && (!handle.parent || failed() ||
    pending().length === Math.min(2, 3 - children.filter((c) => c._exit).length))
export const stopsStarting = (): boolean => !late
export const interrupts = (): boolean =>
  children.every((c) =>
    c.interruptor === undefined
      ? !!c._exit || !failed()
      : failed() && c.interruptor === handle.parent!.id
  )
export const joins = (): boolean =>
  !early && (!handle.parent || (pending().length
    ? !handle.parent.pollUnsafe() && notified === 0
    : !!handle.parent.pollUnsafe() && notified === 1))
export const result = (): boolean => {
  const exit = handle.parent?.pollUnsafe()
  if (!exit) return true
  if (!failed()) {
    if (exit._tag !== "Success" || children.length !== inputs.length) return false
    const out = exit.value
    return skip ? out === undefined : !!out && out.length === inputs.length && inputs.every((_, i) => out[i] === i + 1)
  }
  if (exit._tag !== "Failure") return false
  const failures = children.filter((c) => c._exit?._tag === "Failure" && c._exit.cause.reasons[0]._tag === "Fail")
  return failures.length > 0 && failures.length === exit.cause.reasons.length &&
    failures.every((c) => exit.cause.reasons.some((r) => r._tag === "Fail" && r.error === -c.index - 1))
}
