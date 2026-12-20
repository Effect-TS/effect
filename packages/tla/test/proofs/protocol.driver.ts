import type { Cause } from "effect/Cause"
import * as E from "effect/Effect"

// Isolate getCont from the built-in combinators. A synthetic primitive may
// install frames, but all popping and dispatch belong to the real run loop.
// Each handler forwards its input. The unconditional hook may override it.
const frames: Array<number> = []
let enabled = 6
let expected = 0
let trace = 0
let done = false
let valid = true

export const push = (kind: 0 | 1 | 2 | 3 | 4 | 5) => {
  // The lookup proof covers frame selection. Require a real hook so
  // every run also tests its interaction with the selected handler.
  if (frames.length === 2 || (frames.length === 1 && frames[0] < 4 && kind < 4)) return
  frames.push(kind)
  enabled = frames.length === 2 || kind < 4 ? 2 : 6
}

export const start = (bad: boolean) => {
  if (frames.length !== 2 || done) return
  done = true
  enabled = 0
  // 0 skips both, 1 handles success, 2 handles failure, 3 handles both.
  // 4 runs an unconditional hook then dispatches, 5 overrides dispatch.
  for (let i = 1; i >= 0; i--) {
    const kind = frames[i]
    if (kind >= 4) expected = expected * 10 + 5 + i
    if (kind === 5) expected = expected * 10 + 7 + i
    else if (kind >= 3 || kind === (bad ? 2 : 1)) expected = expected * 10 + (bad ? 3 : 1) + i
  }
  const op = E.withFiber((fiber) => {
    const stack = (fiber as unknown as { _stack: Array<unknown> })._stack
    for (let i = 0; i < frames.length; i++) {
      const kind = frames[i]
      const forward = (tag: number) => (input: unknown, current: unknown) => {
        if (current !== fiber) valid = false
        trace = trace * 10 + tag + i
        return bad ? E.failCause(input as Cause<number>) : E.succeed(input as number)
      }
      stack.push({
        [E.TypeId + "/successCont"]: kind === 1 || kind >= 3 ? forward(1) : undefined,
        [E.TypeId + "/failureCont"]: kind >= 2 ? forward(3) : undefined,
        [E.TypeId + "/ensureCont"]: kind >= 4 ?
          () => {
            trace = trace * 10 + 5 + i
            return kind === 5 ? forward(7) : undefined
          } :
          undefined
      })
    }
    return bad ? E.fail(42) : E.succeed(17)
  })
  const fiber = E.runFork(op)
  const exit = fiber.pollUnsafe()
  const reason = exit?._tag === "Failure" ? exit.cause.reasons[0] : undefined
  if (bad ? reason?._tag !== "Fail" || reason.error !== 42 : exit?._tag !== "Success" || exit.value !== 17) {
    valid = false
  }
  if ((fiber as unknown as { _stack: Array<unknown> })._stack.length) valid = false
}

export const unwind = (): boolean => trace === expected
export const settled = (): boolean => !done || (enabled === 0 && valid)
