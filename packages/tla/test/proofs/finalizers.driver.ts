import * as E from "effect/Effect"
import type { Exit } from "effect/Exit"

let enabled = 27
let trace = 0
let correct = true
let masked = true

// Each position succeeds, fails with a typed error, or dies. Distinct
// payloads expose missing, reordered or duplicated reasons.
export const start = (body: 0 | 1 | 2, inner: 0 | 1 | 2, outer: 0 | 1 | 2) => {
  if (!enabled) return
  enabled = 0
  const kinds = [body, inner, outer]
  const check = (exit: Exit<number, number>, length: number) => {
    // A defect promotes accompanying ordinary typed errors to defects.
    const hasDefect = kinds.slice(0, length).includes(2)
    let index = 0
    for (let i = 0; i < length; i++) {
      if (kinds[i] === 0) continue
      if (exit._tag !== "Failure") return false
      const reason = exit.cause.reasons[index++]
      if (
        !hasDefect ?
          reason?._tag !== "Fail" || reason.error !== i :
          reason?._tag !== "Die" || reason.defect !== i
      ) return false
    }
    return index === 0 ?
      exit._tag === "Success" && exit.value === 7 :
      exit._tag === "Failure" && exit.cause.reasons.length === index
  }
  const run = (i: number) =>
    E.withFiber((fiber) => {
      trace = trace * 10 + i + 1
      if ((fiber as unknown as { interruptible: boolean }).interruptible !== (i === 0)) masked = false
      return kinds[i] === 1 ? E.fail(i) : kinds[i] === 2 ? E.die(i) : E.succeed(7)
    })
  const cleanup = (i: number) => (exit: Exit<number, number>) => {
    if (!check(exit, i)) correct = false
    return E.asVoid(run(i))
  }
  const fiber = E.runFork(E.onExit(E.onExit(run(0), cleanup(1)), cleanup(2)))
  const result = fiber.pollUnsafe()
  if (!result || !check(result, 3)) correct = false
  if (!(fiber as unknown as { interruptible: boolean }).interruptible) masked = false
}
export const order = (): boolean => enabled > 0 || trace === 123
export const causes = (): boolean => correct
export const mask = (): boolean => masked
