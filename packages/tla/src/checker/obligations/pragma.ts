import type { AssumeProve, Definition, Expression, Proof, StepBody } from "../ast.ts"
import type { Token } from "../lexer.ts"
import type { Locus } from "./expression.ts"

type PragmaValue =
  | { kind: "Default" }
  | { kind: "String"; value: string }
  | { kind: "Float"; value: number }

export interface PragmaSetting {
  hint: string
  value: PragmaValue
  location: Locus
}

const OLD_METHODS = new Map([
  ["smt", "smt"],
  ["cvc3", "cvc3"],
  ["yices", "yices"],
  ["z3", "z3"],
  ["cooper", "cooper"],
  ["presburger", "cooper"],
  ["fail", "fail"],
  ["smt2lib", "smt"],
  ["smt2z3", "z3"],
  ["smt3", "smt"],
  ["z33", "z3"],
  ["cvc33", "cvc33"],
  ["yices3", "yices3"],
  ["verit", "verit"],
  ["zipper", "zipper"],
  ["spass", "spass"],
  ["tptp", "tptp"],
  ["ls4", "ls4"],
  ["expandenabled", "expandenabled"],
  ["expandcdot", "expandcdot"],
  ["autouse", "autouse"],
  ["lambdify", "lambdify"],
  ["enabledaxioms", "enabledaxioms"],
  ["levelcomparison", "levelcomparison"],
  ["trivial", "trivial"]
])

export interface OldMethod {
  name: string
  tactic?: string | undefined
  timeout?: number | undefined
}

export type MethodTarget = Expression | AssumeProve | Proof | StepBody

export const createPragmas = (file: string) => ({
  file,
  oldNames: OLD_METHODS,
  settings: new Map<Definition, Array<Array<PragmaSetting>>>(),
  methods: new Map<MethodTarget, OldMethod>(),
  suppressions: new Map<Proof | StepBody, Token>()
})
