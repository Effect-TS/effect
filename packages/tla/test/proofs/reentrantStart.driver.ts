import { all, callback, type Effect, fail, runFork, succeed, sync } from "effect/Effect"

let ran = false
let late = false
let failed = false

// B completes A while B is still inside forkUnsafe. On refill, a fourth
// input is pending behind B and the first child has already succeeded.
export const start = (refill: boolean, discard: boolean) => {
  if (ran) return
  ran = true
  let finish!: (exit: Effect<void, string>) => void
  let advance!: (exit: Effect<void>) => void
  const a = callback<void, string>((done) => {
    finish = done
  })
  const b = sync(() => finish(fail("A")))
  const c = sync(() => {
    late = true
  })
  const first = callback<void>((done) => {
    advance = done
  })
  const parent = runFork(all(refill ? [first, a, b, c] : [a, b, c], { concurrency: 2, discard }))
  if (refill) advance(succeed(undefined))
  const exit = parent.pollUnsafe()
  failed = exit?._tag === "Failure" && exit.cause.reasons.length === 1 &&
    exit.cause.reasons[0]._tag === "Fail" && exit.cause.reasons[0].error === "A"
}

export const stopsStarting = (): boolean => !late
export const preservesFailure = (): boolean => !ran || failed
