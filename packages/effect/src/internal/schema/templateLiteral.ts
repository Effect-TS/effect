import { memoize } from "../../Function.ts"
import type { TemplateLiteral } from "../../SchemaAST.ts"

interface State {
  readonly consume: (char: string) => number
  // Finishing records a part boundary without consuming a character.
  readonly finish?: number | undefined
}

const noTransition = () => -1
const isDigit = (c: string) => c >= "0" && c <= "9"
const isSign = (c: string) => c === "+" || c === "-"

/** @internal */
export const compile = memoize((ast: TemplateLiteral): ReadonlyArray<State> | null => {
  const parts = ast.encodedParts
  if (
    !parts.every((part) =>
      !part.checks && (part._tag === "Literal" || part._tag === "String" || part._tag === "Number")
    )
  ) {
    return null
  }
  // State 0 accepts the whole input. Build backwards so each part's finish
  // points to the already compiled start of the following part.
  const states: Array<State> = [{ consume: noTransition }]
  const add = (consume: State["consume"], finish?: number) => states.push({ consume, finish }) - 1
  let next = 0
  for (let i = parts.length - 1; i >= 0; i--) {
    const literal = ast.literals[i]
    if (literal !== undefined) {
      next = add(noTransition, next)
      for (let j = literal.length - 1; j >= 0; j--) {
        const char = literal[j]
        const after = next
        next = add((c) => c === char ? after : -1)
      }
    } else if (parts[i]._tag === "String") {
      const self = states.length
      next = add(() => self, next)
    } else {
      // FINITE_PATTERN: optional sign, integer or fraction, optional exponent.
      // Only a digit in the integer, fraction or exponent can finish the part.
      const exponentDigits: number = add((c) => isDigit(c) ? exponentDigits : -1, next)
      const afterExponentSign = add((c) => isDigit(c) ? exponentDigits : -1)
      const afterE = add((c) => isSign(c) ? afterExponentSign : isDigit(c) ? exponentDigits : -1)
      const exponent = (c: string) => c === "E" || c === "e" ? afterE : -1
      const fraction: number = add((c) => isDigit(c) ? fraction : exponent(c), next)
      const afterDot = add((c) => isDigit(c) ? fraction : -1)
      const integer: number = add((c) => isDigit(c) ? integer : c === "." ? afterDot : exponent(c), next)
      const mantissa = (c: string) => isDigit(c) ? integer : c === "." ? afterDot : -1
      const unsigned = add(mantissa)
      next = add((c) => isSign(c) ? unsigned : mantissa(c))
    }
  }
  return states
})

interface Boundary {
  readonly end: number
  readonly previous: Boundary | undefined
}

interface Path {
  readonly state: number
  readonly bounds: Boundary | undefined
}

/** @internal */
export function segment(states: ReadonlyArray<State>, input: string): Array<string> | undefined {
  const seen = new Int32Array(states.length)
  let current: Array<Path> = []
  let next: Array<Path> = []
  // Continuing the current part takes priority over finishing it. The first
  // arrival at a state therefore has the greediest boundaries. All arrivals
  // at that state have the same possible continuations, so processing it once
  // per input position bounds the work by input length times program size.
  function add(state: number, pos: number, bounds: Boundary | undefined) {
    while (seen[state] !== pos + 1) {
      seen[state] = pos + 1
      next.push({ state, bounds })
      const finish = states[state].finish
      if (finish === undefined) break
      bounds = { end: pos, previous: bounds }
      state = finish
    }
  }
  add(states.length - 1, 0, undefined)
  for (let pos = 0; pos < input.length; pos++) {
    const previous = current
    current = next
    next = previous
    next.length = 0
    const c = input[pos]
    for (const path of current) {
      const state = states[path.state].consume(c)
      if (state !== -1) add(state, pos + 1, path.bounds)
    }
    if (next.length === 0) return undefined
  }
  for (const path of next) {
    if (path.state !== 0) continue
    const out: Array<string> = []
    for (let boundary = path.bounds; boundary; boundary = boundary.previous) {
      out.push(input.slice(boundary.previous?.end ?? 0, boundary.end))
    }
    return out.reverse()
  }
  return undefined
}
