import { callback, type Effect, runFork } from "effect/Effect"
import * as Exit from "effect/Exit"
import type { Fiber } from "effect/Fiber"

// Expected outcomes depend only on the order of external signals.
const interruptor = 42
let first: "pending" | "success" | "failure" | "interrupt" = "pending"
const state: {
  actual?: Fiber<number, number>
  remove?: () => void
  resume?: (effect: Effect<number, number>) => void
  release?: () => void
  observed?: Exit.Exit<number, number>
} = Object.create(null)
let removed = false
let removedBeforeExit = false
let delayed = false
let registrations = 0
let cancellations = 0
let notifications = 0
let lateNotifications = 0
let invalid = false
let succeeded = false
let failed = false
let interrupted = false
let acknowledged = false
let subscribed = false
let enabled = 6

const closing = () => first === "interrupt" && delayed && !acknowledged
const update = () => {
  enabled = subscribed && !removed ? 1 : 0
  enabled += Number(!succeeded) + Number(!failed) + Number(!interrupted) + Number(!subscribed) + Number(closing())
}

export const start = (inline: 0 | 1 | 2, wait: boolean) => {
  if (state.actual) return
  delayed = wait
  if (inline) first = inline === 1 ? "success" : "failure"
  const operation = callback<number, number>((resume) => {
    registrations++
    state.resume = resume
    if (inline) resume(inline === 1 ? Exit.succeed(1) : Exit.fail(2))
    return callback<void>((release) => {
      cancellations++
      state.release = () => release(Exit.succeed(undefined))
      if (!wait) state.release()
    })
  })
  const actual = runFork(operation)
  state.actual = actual
  actual.addObserver((exit) => {
    notifications++
    state.observed = exit
    if (actual.pollUnsafe() !== exit) invalid = true
  })
  update()
}

// Offer each competing signal once, even after cancellation or completion.
export const resume = (bad: boolean) => {
  if (!state.actual || (bad ? failed : succeeded)) return
  if (bad) failed = true
  else succeeded = true
  const result = bad ? Exit.fail(2) : Exit.succeed(1)
  if (first === "pending") first = bad ? "failure" : "success"
  state.resume!(result)
  update()
}

export const interrupt = () => {
  if (!state.actual || interrupted) return
  interrupted = true
  if (first === "pending") first = "interrupt"
  state.actual.interruptUnsafe(interruptor)
  update()
}

export const acknowledge = () => {
  if (!closing()) return
  acknowledged = true
  state.release!()
  update()
}

export const subscribe = () => {
  if (!state.actual || subscribed) return
  subscribed = true
  state.remove = state.actual.addObserver((exit) => {
    lateNotifications++
    if (state.actual!.pollUnsafe() !== exit) invalid = true
  })
  update()
}

export const unsubscribe = () => {
  if (!subscribed || removed) return
  removed = true
  removedBeforeExit = first === "pending" || closing()
  state.remove!()
  update()
}

export const registered = (): boolean => registrations === (state.actual ? 1 : 0)
export const completion = (): boolean => {
  const actual = state.actual?.pollUnsafe()
  if (first === "pending" || closing()) return !actual
  if (first === "success") return actual?._tag === "Success" && actual.value === 1
  if (actual?._tag !== "Failure" || actual.cause.reasons.length !== 1) return false
  const reason = actual.cause.reasons[0]
  return first === "failure"
    ? reason._tag === "Fail" && reason.error === 2
    : reason._tag === "Interrupt" && reason.fiberId === interruptor
}
export const observers = (): boolean =>
  !invalid && notifications === (first === "pending" || closing() ? 0 : 1) &&
  lateNotifications === (subscribed && !removedBeforeExit ? notifications : 0) &&
  state.observed === state.actual?.pollUnsafe()
export const cleanup = (): boolean => cancellations === (first === "interrupt" ? 1 : 0)
