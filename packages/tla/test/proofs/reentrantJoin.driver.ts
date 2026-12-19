import { all, callback, type Effect, fail, runFork, succeed } from "effect/Effect"
import { type Fiber, getCurrent } from "effect/Fiber"

let ran = false
let cleaning = false
let released = false
let premature = false
const handles: {
  parent?: Fiber<unknown, string>
  child?: Fiber<unknown, unknown>
  release?: (exit: Effect<void>) => void
} = {}

export const start = (refill: boolean, discard: boolean) => {
  if (ran) return
  ran = true
  let finish!: (exit: Effect<void, string>) => void
  let advance!: (exit: Effect<void>) => void
  const a = callback<void, string>((done) => {
    finish = done
  })
  const b = callback<void>(() => {
    handles.child = getCurrent()!
    finish(fail("A"))
    return callback<void>((done) => {
      cleaning = true
      handles.release = done
    })
  })
  const first = callback<void>((done) => {
    advance = done
  })
  handles.parent = runFork(all(refill ? [first, a, b] : [a, b], { concurrency: 2, discard }))
  handles.parent.addObserver(() => {
    if (!released || !handles.child?.pollUnsafe()) premature = true
  })
  if (refill) advance(succeed(undefined))
}

export const release = () => {
  if (!cleaning || released) return
  released = true
  handles.release!(succeed(undefined))
}

export const joins = (): boolean => {
  if (!ran) return true
  if (premature || !cleaning) return false
  const parent = handles.parent!.pollUnsafe()
  const child = handles.child!.pollUnsafe()
  if (!released) return !parent && !child
  return child?._tag === "Failure" && child.cause.reasons.length === 1 && child.cause.reasons[0]._tag === "Interrupt" &&
    parent?._tag === "Failure" && parent.cause.reasons.length === 1 &&
    parent.cause.reasons[0]._tag === "Fail" && parent.cause.reasons[0].error === "A"
}
