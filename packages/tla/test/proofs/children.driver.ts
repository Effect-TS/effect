import * as E from "effect/Effect"
import type { Fiber } from "effect/Fiber"

let enabled = 8
let valid = true
let canceled = 0
let attached = false
let correct = true

// A child is suspended at its parent's exit. Cleanup may itself suspend.
// A detached fiber must remain usable independently of the parent's exit.
export const start = (detach: boolean, fail: boolean, wait: boolean) => {
  if (!enabled) return
  enabled = 0
  attached = !detach
  const handles: {
    child?: Fiber<number>
    finish?: () => void
    release?: () => void
  } = {}
  const op = E.callback<number>((resume) => {
    handles.finish = () => resume(E.succeed(9))
    return E.callback<void>((release) => {
      canceled++
      handles.release = () => release(E.succeed(undefined))
      if (!wait) handles.release()
    })
  })
  const fork = detach ? E.forkDetach(op, { startImmediately: true }) : E.forkChild(op, { startImmediately: true })
  const parent = E.runFork(E.flatMap(fork, (fiber) => {
    handles.child = fiber
    return fail ? E.fail(1) : E.succeed(2)
  }))
  const child = handles.child!
  if (Boolean(parent.pollUnsafe()) !== (detach || !wait)) valid = false
  if (Boolean(child.pollUnsafe()) !== (!detach && !wait)) valid = false
  handles.finish!()
  if (!detach && wait) {
    if (parent.pollUnsafe() || child.pollUnsafe()) valid = false
    handles.release!()
  }
  const exit = child.pollUnsafe()
  if (detach) {
    if (exit?._tag !== "Success" || exit.value !== 9) valid = false
  } else {
    const reason = exit?._tag === "Failure" ? exit.cause.reasons[0] : undefined
    if (reason?._tag !== "Interrupt" || reason.fiberId !== parent.id) valid = false
  }
  const result = parent.pollUnsafe()
  const reason = result?._tag === "Failure" ? result.cause.reasons[0] : undefined
  correct = fail ? reason?._tag === "Fail" && reason.error === 1 : result?._tag === "Success" && result.value === 2
}
export const lifetime = (): boolean => valid
export const cleanup = (): boolean => canceled === Number(attached)
export const parentExit = (): boolean => correct
