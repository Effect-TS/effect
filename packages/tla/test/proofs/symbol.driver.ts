import { all, runFork, succeed } from "effect/Effect"

let ran = false
let valid = true
export const start = (concurrency: 1 | 2) => {
  if (ran) return
  ran = true
  // A symbol-valued record key need not be an iterator method.
  const fields = { a: succeed(1), [Symbol.iterator]: succeed(2) }
  const exit = runFork(all(fields, { concurrency })).pollUnsafe()
  valid = exit?._tag === "Success" && exit.value.a === 1 && exit.value[Symbol.iterator] === 2
}
export const ownSymbolFields = (): boolean => valid
