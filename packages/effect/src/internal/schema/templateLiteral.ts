import { memoize } from "../../Function.ts"
import type { TemplateLiteral } from "../../SchemaAST.ts"

/** @internal */
export const isFlat = memoize((ast: TemplateLiteral) =>
  ast.encodedParts.every((part) =>
    !part.checks && (part._tag === "String" || part._tag === "Number" || part._tag === "Literal")
  )
)

interface Boundary {
  readonly end: number
  readonly next?: Boundary | undefined
}
type Match = Boundary | undefined
type Step = (char: string, suffix: Match, pos: number) => Match

function numberStep(): Step {
  // Each value is the furthest boundary that can still match the rest of the
  // template. The digit runs follow FINITE_PATTERN in SchemaAST.
  let exponentDigits: Match
  let signedExponentDigits: Match
  let exponent: Match
  let fraction: Match
  let unsigned: Match
  let finish: Match
  return (char, suffix) => {
    let match: Match
    if (char >= "0" && char <= "9") {
      // Extending a run leaves a longer capture than finishing on this digit.
      exponentDigits = signedExponentDigits = exponentDigits || finish
      fraction = fraction || exponent || finish
      match = unsigned = unsigned || exponent || finish
      exponent = undefined
    } else {
      const sign = char === "+" || char === "-"
      const decimal = char === "." ? fraction : undefined
      match = sign ? unsigned : decimal
      unsigned = decimal
      exponent = char === "e" || char === "E" ? signedExponentDigits : undefined
      signedExponentDigits = sign ? exponentDigits : undefined
      exponentDigits = fraction = undefined
    }
    finish = suffix
    return match
  }
}

/** Builds fresh state for one right-to-left scan. @internal */
export function makeSteps(ast: TemplateLiteral, first: number): ReadonlyArray<Step> {
  const steps: Array<Step> = []
  for (let i = ast.encodedParts.length - 1; i >= first; i--) {
    steps.push((_, next, pos) => next && { end: pos, next })
    const literal = ast.literals[i]
    if (literal !== undefined) {
      for (let j = literal.length - 1; j >= 0; j--) {
        const expected = literal[j]
        let previous: Match
        steps.push((char, suffix) => {
          const match = char === expected ? previous : undefined
          previous = suffix
          return match
        })
      }
    } else if (ast.encodedParts[i]._tag === "Number") {
      steps.push(numberStep())
    } else {
      let longest: Match
      steps.push((_, suffix) => longest ??= suffix)
    }
  }
  return steps
}

/** @internal */
export function segment(steps: ReadonlyArray<Step>, input: string, out: Array<string>): Array<string> | undefined {
  // Read backwards so each step already knows which suffix it can leave.
  // Steps retain only the boundaries needed by the next input position.
  const end = input.length
  let start = out.join("").length
  let match: Match
  for (let pos = end; pos >= start; pos--) {
    match = pos === end ? { end } : undefined
    const char = input.charAt(pos)
    for (const step of steps) match = step(char, match, pos)
  }
  if (!match) return undefined
  while (match.next) {
    out.push(input.slice(start, match.end))
    start = match.end
    match = match.next
  }
  return out
}
