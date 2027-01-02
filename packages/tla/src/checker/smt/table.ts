import { preResolveStaticFormula } from "./context.ts"
import { formatLabel } from "./format.ts"
import { compareValues } from "./ocaml.ts"

const CONSTANT_AXIOMS = [
  "ChooseDef",
  "ChooseExt",
  "SetExt",
  "SubsetEqDef",
  "SubsetEqIntro",
  "SubsetEqElim",
  "UnionDef",
  "UnionIntro",
  "UnionElim",
  "SubsetDef",
  "SubsetDefAlt",
  "SubsetIntro",
  "SubsetElim",
  "CupDef",
  "CapDef",
  "SetMinusDef",
  "SetStDef",
  "NatSetDef",
  "IntPlusTyping",
  "IntUminusTyping",
  "IntMinusTyping",
  "IntTimesTyping",
  "IntQuotientTyping",
  "IntRemainderTyping",
  "IntExpTyping",
  "NatPlusTyping",
  "NatTimesTyping",
  "IntRangeDef",
  "NonNegIsPos",
  "LteqReflexive",
  "LteqTransitive",
  "LteqAntisym",
  "FunExt",
  "FunConstrIsafcn",
  "FunSetDef",
  "FunSetIntro",
  "FunSetElim1",
  "FunSetElim2",
  "FunSetImIntro",
  "FunSetSubs",
  "FunDomDef",
  "FunAppDef",
  "FunTyping",
  "FunExceptIsafcn",
  "FunExceptDomDef",
  "FunExceptAppDef1",
  "FunExceptAppDef2",
  "FunExceptTyping",
  "FunImDef",
  "FunImIntro",
  "FunImElim",
  "SeqSetIntro",
  "SeqSetElim1",
  "SeqSetElim2",
  "SeqLenDef",
  "SeqCatTyping",
  "SeqCatLen",
  "SeqCatApp1",
  "SeqCatApp2",
  "SeqAppendTyping",
  "SeqAppendLen",
  "SeqAppendApp1",
  "SeqAppendApp2",
  "SeqHeadDef",
  "SeqTailTyping",
  "SeqTailLen",
  "SeqTailApp",
  "SeqSubseqTyping",
  "SeqSubseqLen",
  "SeqSubseqApp",
  "SeqSelectseqTyping",
  "SeqSelectseqLen",
  "SeqSelectseqNil",
  "SeqSelectseqApp",
  "SeqSelectseqAppend",
  "DisjointTrigger",
  "EmptyComprehensionTrigger",
  "CompareSetOfTrigger"
]

const BLOCK_AXIOMS = [
  "EnumDef",
  "EnumDefIntro",
  "EnumDefElim",
  "SetOfDef",
  "SetOfIntro",
  "SetOfElim",
  "StrLitIsstr",
  "StrLitDistinct",
  "IntLitIsint",
  "IntLitDistinct",
  "IntLitZeroCmp",
  "TupIsafcn",
  "TupDomDef",
  "TupAppDef",
  "TupExcept",
  "ProductDef",
  "ProductIntro",
  "ProductElim",
  "RecIsafcn",
  "RecDomDef",
  "RecAppDef",
  "RecExcept",
  "RecSetDef",
  "RecSetIntro",
  "RecSetElim",
  "SeqTupTyping",
  "SeqTupLen",
  "CastInj",
  "CastInjAlt",
  "TypeGuard",
  "TypeGuardIntro",
  "TypeGuardElim",
  "Typing",
  "ExtTrigEqDef",
  "ExtTrigEqTrigger",
  "AssertIsSetOf"
]

export const TYPED_SYMBOLS = [
  "TIntPlus",
  "TIntUminus",
  "TIntMinus",
  "TIntTimes",
  "TIntQuotient",
  "TIntRemainder",
  "TIntLteq"
]

const AXIOM_RANKS = new Map<string, number>()
for (let i = 0; i < CONSTANT_AXIOMS.length; i++) AXIOM_RANKS.set(CONSTANT_AXIOMS[i], i)
for (let i = 0; i < BLOCK_AXIOMS.length; i++) {
  AXIOM_RANKS.set(BLOCK_AXIOMS[i], CONSTANT_AXIOMS.length + i)
}
const MISSING_AXIOM_RANK = CONSTANT_AXIOMS.length - 1

export type AxiomArgument = number | bigint | string | Array<AxiomArgument>

export interface Axiom {
  name: string
  args: Array<AxiomArgument>
  label: string
  formula: string | undefined
  resolvedFormula?: string
  boundNames?: ReadonlyArray<string>
  key: string
  rank: number
}

const EMPTY_BOUND_NAMES: ReadonlyArray<string> = []

const serializeArg = (arg: AxiomArgument): string => {
  if (typeof arg === "number") return String(arg)
  if (typeof arg === "bigint") return `"${arg}n"`
  if (typeof arg === "string") return JSON.stringify(arg)
  return JSON.stringify(arg, (_key, value: unknown) => typeof value === "bigint" ? `${value}n` : value)
}

const serializeArgs = (args: Array<AxiomArgument>): string => {
  const len = args.length
  if (len === 1) return `[${serializeArg(args[0])}]`
  if (len === 2) return `[${serializeArg(args[0])},${serializeArg(args[1])}]`
  return JSON.stringify(args, (_key, value: unknown) => typeof value === "bigint" ? `${value}n` : value)
}

const formatAxiomLabel = (name: string, args: Array<AxiomArgument>): string => {
  const len = args.length
  if (len === 0) return formatLabel(name)
  if (len === 1 && !Array.isArray(args[0])) return formatLabel(`${name} ${args[0]}`)
  if (len === 2 && !Array.isArray(args[0]) && !Array.isArray(args[1])) {
    return formatLabel(`${name} ${args[0]} ${args[1]}`)
  }
  return formatLabel([name, ...args.flat()].join(" "))
}

export const axiom = (
  name: string,
  args: Array<AxiomArgument>,
  formula: string | undefined,
  label?: string,
  preResolve = args.length === 0
): Axiom => {
  const entry: Axiom = {
    name,
    args,
    label: label !== undefined ? formatLabel(label) : formatAxiomLabel(name, args),
    formula,
    key: args.length === 0 ? `${name} []` : `${name} ${serializeArgs(args)}`,
    rank: AXIOM_RANKS.get(name) ?? MISSING_AXIOM_RANK
  }
  if (preResolve && formula !== undefined && !formula.includes("(let")) {
    const pre = preResolveStaticFormula(formula)
    entry.resolvedFormula = pre.resolved
    entry.boundNames = pre.boundNames
  }
  return entry
}

export const groundAxiom = (
  name: string,
  args: Array<AxiomArgument>,
  formula: string,
  label?: string
): Axiom => ({
  name,
  args,
  label: label !== undefined ? formatLabel(label) : formatAxiomLabel(name, args),
  formula,
  resolvedFormula: formula,
  boundNames: EMPTY_BOUND_NAMES,
  key: args.length === 0 ? `${name} []` : `${name} ${serializeArgs(args)}`,
  rank: AXIOM_RANKS.get(name) ?? MISSING_AXIOM_RANK
})

export const getAxiomKey = (entry: Axiom) => entry.key

export const compareAxioms = (left: Axiom, right: Axiom) =>
  left.rank - right.rank || compareValues(left.args, right.args)
