// Proves the theorems of a TLA+ module.
//
// The module's proofs are turned into goals, each goal into an SMT problem,
// and each problem is given to the z3 program.
import { TlaError } from "./errors.ts"
import { library } from "./library.ts"
import type { Sequent } from "./obligations/expression.ts"
import { formatLocus, getObligations, type PrintedObligation } from "./obligations/goals.ts"
import { processObligation } from "./prep/action.ts"
import { expandDefs, flatten, isTrivial, normalizeSequent, withoutUnused } from "./prep/normalize.ts"
import { encodeSmt } from "./smt/encode.ts"
import { withSolver } from "./z3.ts"

export interface Unproved {
  // Line and column in the module.
  readonly location: string
  readonly reason: string
}

export interface Proof {
  readonly module: string
  readonly goals: number
  readonly unproved: ReadonlyArray<Unproved>
  // Every goal is proved, and no proof is missing or omitted.
  readonly proved: boolean
}

function encode(sequent: Sequent, id: number): string {
  const header = { version: "", id, location: "", logic: "UFNIA" }
  const options = { isArithmetic: true, rewriteLevel: 0, isSetExtensional: true, isTyped: false } as const
  return encodeSmt(flatten(processObligation(sequent)), { caseErrors: 0 }, header, options, true)
}

// Why the goal is not proved, or undefined when it is.
async function refute(goal: PrintedObligation): Promise<string | undefined> {
  if (goal.kind.kind === "Error") return goal.kind.message
  try {
    // That a cited fact is there. Most are, as they stand.
    if (goal.kind.kind === "Support" && isTrivial(goal.sequent)) return undefined
    const sequent = normalizeSequent(expandDefs(withoutUnused(goal.sequent)))
    const answer = await withSolver((solve) => solve(encode(sequent, goal.id)))
    return answer === "unsat" ? undefined : "z3 answered " + (answer || "nothing")
  } catch (error) {
    if (error instanceof TlaError) return error.message
    throw error
  }
}

export async function prove(source: string, load: (module: string) => string | undefined): Promise<Proof> {
  const module = /-{4,}\s*MODULE\s+(\w+)/.exec(source)?.[1] ?? "?"
  let results: ReturnType<typeof getObligations>
  try {
    results = getObligations([{ file: module + ".tla", source }], (name) => {
      const text = load(name) ?? library(name)
      return text === undefined ? undefined : { file: name + ".tla", source: text }
    })
  } catch (error) {
    // The module does not parse, or uses a name nothing defines.
    if (!(error instanceof TlaError)) throw error
    return { module, goals: 0, unproved: [{ location: "", reason: error.message }], proved: false }
  }
  const goals = results.flatMap((r) => r.obligations)
  const reasons = await Promise.all(goals.map((goal) => refute(goal)))
  const unproved = goals.flatMap((goal, i) =>
    reasons[i] === undefined ? [] : [{ location: formatLocus(goal.locus), reason: reasons[i]! }]
  )
  const complete = results.every((r) => r.summary.absent.length === 0 && r.summary.omitted.length === 0)
  return { module, goals: goals.length, unproved, proved: complete && goals.length > 0 && unproved.length === 0 }
}
