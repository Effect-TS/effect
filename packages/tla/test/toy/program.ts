// A program that has nothing to do with Effect.

// Pops until the predicate accepts an element.
export function drain(stack: Array<unknown>, keep: (x: unknown) => boolean) {
  while (true) {
    const top = stack.pop()
    if (top === undefined) return undefined
    if (keep(top)) return top
  }
}

const pair = (a: unknown, b: unknown) => ({ a, b })
export const twice = (x: unknown) => pair(x, x)
export { pair }
