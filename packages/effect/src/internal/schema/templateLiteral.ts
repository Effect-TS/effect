import { memoize } from "../../Function.ts"
import type { TemplateLiteral } from "../../SchemaAST.ts"

interface State {
  readonly consume: (char: string) => number
  // Finishing records a part boundary without consuming a character.
  readonly finish?: number | undefined
}

const noTransition: State["consume"] = () => -1
const isDigit = (c: string) => c >= "0" && c <= "9"
const isSign = (c: string) => c === "+" || c === "-"

/** @internal */
export const finitePattern = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[Ee][+-]?\\d+)?"

/** @internal */
export const compile = memoize((ast: TemplateLiteral): ReadonlyArray<State> | null => {
  const parts = ast.encodedParts
  if (
    parts.some((part) => part.checks || (part._tag !== "Literal" && part._tag !== "String" && part._tag !== "Number"))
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
      // Each digit run in finitePattern can finish the number or continue
      // into the next component. A sign alone can never finish it.
      const digits = (after = noTransition): State["consume"] => {
        const run: number = add((c) => isDigit(c) ? run : after(c), next)
        return (c) => isDigit(c) ? run : -1
      }
      const signed = (start: State["consume"]) => {
        const unsigned = add(start)
        return add((c) => isSign(c) ? unsigned : start(c))
      }
      const afterE = signed(digits())
      const exponent = (c: string) => c === "e" || c === "E" ? afterE : -1
      const afterDot = add(digits(exponent))
      const integer = digits((c) => c === "." ? afterDot : exponent(c))
      next = signed((c) => c === "." ? afterDot : integer(c))
    }
  }
  return states
})

interface Visit {
  readonly state: number
  readonly pos: number
  // The visit at which the preceding part finished.
  readonly previousPart: Visit | undefined
}

/** @internal */
export function segment(states: ReadonlyArray<State>, input: string): Array<string> | undefined {
  const latest = new Array<Visit | undefined>(states.length)
  let pending: Array<Visit> = []
  // Consuming before finishing gives the first visit to a state the greediest
  // boundaries. Later visits at the same position have the same possible suffixes.
  function add(state: number, pos: number, previousPart: Visit | undefined) {
    while (state !== -1 && latest[state]?.pos !== pos) {
      const visit: Visit = { state, pos, previousPart }
      pending.push(visit)
      latest[state] = visit
      previousPart = visit
      state = states[state].finish ?? -1
    }
  }
  add(states.length - 1, 0, undefined)
  for (let pos = 0; pos < input.length; pos++) {
    const current = pending
    pending = []
    const char = input[pos]
    for (const visit of current) {
      add(states[visit.state].consume(char), pos + 1, visit.previousPart)
    }
    if (pending.length === 0) return undefined
  }
  const match = latest[0]
  if (match?.pos !== input.length) return undefined
  const out: Array<string> = []
  for (let part = match.previousPart; part; part = part.previousPart) {
    out.push(input.slice(part.previousPart?.pos ?? 0, part.pos))
  }
  return out.reverse()
}
