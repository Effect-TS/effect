import * as Effect from "effect/Effect"
import type { Child, Input, Options } from "./proofs/all.contract.ts"

// A second implementation of the public combinator. This module has no
// dependency on the production combinator or the verification engine.
export function all(input: Input, options: Options = {}): Child {
  return Effect.suspend((): Child => {
    const collect = (effects: Iterable<Child>) =>
      Effect.forEach(
        effects,
        (effect) => options.mode === "result" ? Effect.result(effect) : effect,
        { concurrency: options.concurrency, discard: options.discard }
      )
    if (typeof (input as Iterable<Child>)[Symbol.iterator] === "function") return collect(input as Iterable<Child>)
    const entries = Reflect.ownKeys(input).filter((k) => Object.prototype.propertyIsEnumerable.call(input, k))
    const run = collect(entries.map((k) => (input as Record<PropertyKey, Child>)[k]))
    if (options.discard) return run
    return Effect.map(
      run,
      (values) => Object.fromEntries(entries.map((key, i) => [key, (values as Array<unknown>)[i]]))
    )
  })
}

export const reverse = (input: Input, options?: Options) =>
  Effect.map(all(input, options), (values) => (values as Array<unknown>).reverse())
