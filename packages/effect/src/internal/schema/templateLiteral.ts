import type { TemplateLiteral } from "../../SchemaAST.ts"

// The end of a part, followed by the match of the remaining parts.
interface Boundary {
  readonly end: number
  readonly next: Boundary | undefined
}
type Match = Boundary | undefined
// Advances a right-to-left scan to `pos`, given the match of the empty suffix
// there. Returns the match of the parts it covers, starting at `pos`.
type Step = (code: number, suffix: Match, pos: number, input: string) => Match

const STRING = 0
const NUMBER = 1
const LITERAL = 2

// The scan state of one part. Each match is the boundary sequence for this
// part and the following ones, starting at the current position.
class PartState {
  readonly kind: number
  readonly literal: string
  // Literal: the code of a single character literal, otherwise -1.
  readonly code: number
  // Literal: the match of the following parts at the last `literal.length`
  // positions, indexed by position modulo that length.
  readonly pending: Array<Match> | undefined
  // Literal: the slot of the current position in `pending`, -1 before the
  // first position.
  slot = -1
  // String: the furthest boundary that can still match the rest.
  longest: Match = undefined
  // Number: each value is the furthest boundary that can still match the rest
  // of the template. The digit runs follow FINITE_PATTERN in SchemaAST.
  exponentDigits: Match = undefined
  signedExponentDigits: Match = undefined
  exponent: Match = undefined
  fraction: Match = undefined
  unsigned: Match = undefined
  // Number: the match of the following parts one position to the right, where
  // a number that ends before the current position ends.
  finish: Match = undefined

  constructor(kind: number, literal: string) {
    this.kind = kind
    this.literal = literal
    this.code = literal.length === 1 ? literal.charCodeAt(0) : -1
    this.pending = kind === LITERAL && literal.length > 0
      ? new Array<Match>(literal.length).fill(undefined)
      : undefined
  }
}

/**
 * Builds fresh state for one right-to-left scan of a template whose parts are
 * strings, numbers and literals: a single step that advances every part by one
 * character, so the scan is linear in the input length. Each part takes the
 * longest segment that lets the remaining parts match.
 *
 * @internal
 */
export function makeSteps(ast: TemplateLiteral): ReadonlyArray<Step> {
  const parts = ast.encodedParts
  const literals = ast.literals
  // The last part comes first: it continues with the empty suffix.
  const states: Array<PartState> = []
  for (let i = parts.length - 1; i >= 0; i--) {
    const literal = literals[i]
    states.push(
      literal !== undefined
        ? new PartState(LITERAL, literal)
        : new PartState(parts[i]._tag === "Number" ? NUMBER : STRING, "")
    )
  }
  const step: Step = (code, suffix, pos, input) => {
    let match = suffix
    for (let i = 0; i < states.length; i++) {
      // `match` is the match of the following parts at `pos`. A part ending
      // at `pos` continues with it.
      const state = states[i]
      switch (state.kind) {
        case STRING: {
          if (state.longest === undefined && match !== undefined) {
            state.longest = { end: pos, next: match }
          }
          match = state.longest
          break
        }
        case LITERAL: {
          const pending = state.pending
          if (pending === undefined) {
            if (match !== undefined) match = { end: pos, next: match }
            break
          }
          const length = pending.length
          // Positions decrease by one per step.
          const slot = state.slot = state.slot > 0 ? state.slot - 1 : state.slot === 0 ? length - 1 : pos % length
          const after = pending[slot]
          pending[slot] = match
          match = after !== undefined &&
              (state.code === -1 ? input.startsWith(state.literal, pos) : code === state.code)
            ? { end: pos + length, next: after }
            : undefined
          break
        }
        default: {
          const next = match
          const finish = state.finish
          if (code >= 48 && code <= 57) {
            // Extending a run leaves a longer capture than finishing on this
            // digit. The boundary is allocated only when a run starts here.
            const boundary = finish !== undefined &&
                (state.exponentDigits === undefined ||
                  (state.exponent === undefined && (state.fraction === undefined || state.unsigned === undefined)))
              ? { end: pos + 1, next: finish }
              : undefined
            state.exponentDigits = state.signedExponentDigits = state.exponentDigits || boundary
            state.fraction = state.fraction || state.exponent || boundary
            match = state.unsigned = state.unsigned || state.exponent || boundary
            state.exponent = undefined
          } else if (
            state.unsigned === undefined && state.fraction === undefined && state.exponent === undefined &&
            state.exponentDigits === undefined && state.signedExponentDigits === undefined
          ) {
            // No number continues to the right of a non-digit here.
            match = undefined
          } else {
            const sign = code === 43 || code === 45
            const decimal = code === 46 ? state.fraction : undefined
            match = sign ? state.unsigned : decimal
            state.unsigned = decimal
            state.exponent = code === 101 || code === 69 ? state.signedExponentDigits : undefined
            state.signedExponentDigits = sign ? state.exponentDigits : undefined
            state.exponentDigits = state.fraction = undefined
          }
          state.finish = next
        }
      }
    }
    return match
  }
  return [step]
}

/** @internal */
export function segment(steps: ReadonlyArray<Step>, input: string): Array<string> | undefined {
  // Read backwards so each step already knows which suffix it can leave.
  // Steps retain only the boundaries needed by the next input position.
  const end = input.length
  // The match of the empty suffix, at the end of the input.
  const last: Boundary = { end, next: undefined }
  let match: Match
  for (let pos = end; pos >= 0; pos--) {
    match = pos === end ? last : undefined
    const code = input.charCodeAt(pos)
    for (let i = 0; i < steps.length; i++) match = steps[i](code, match, pos, input)
  }
  if (match === undefined) return undefined
  const out: Array<string> = []
  let start = 0
  while (match.next !== undefined) {
    out.push(input.slice(start, match.end))
    start = match.end
    match = match.next
  }
  return out
}
