import { TlapmBugError, TlaProofError } from "../errors.ts"
import {
  type Builtin,
  type Defn,
  type Expr,
  exprifySequent,
  getDefinitionHyp,
  getFact,
  getFresh,
  type Hyp,
  type InstanceDefinition,
  type Locus,
  placeAt,
  type Sequent,
  type Visibility,
  type WhereDefined
} from "./expression.ts"
import type { Proof, Usable } from "./proof.ts"
import {
  bumpBy,
  isIdentitySubstitution,
  shift,
  shiftExpr,
  substituteDefn,
  substituteExpr,
  substituteExprs,
  substituteSequent,
  type Substitution
} from "./substitution.ts"

export type ModuleUnit = ModuleUnitCore & { location?: Locus | undefined }

type ModuleUnitCore =
  | { kind: "Constants" | "Recursives"; declarations: Array<{ name: string; shape: number }> }
  | { kind: "Variables"; names: Array<string> }
  | {
    kind: "Definition"
    definition: Defn
    whereDefined: WhereDefined
    visibility: Visibility
    isLocal: boolean
  }
  | { kind: "Axiom"; name: string | undefined; expression: Expr }
  | {
    kind: "Theorem"
    name: string | undefined
    sequent: Sequent
    axiomCount: number
    proof: Proof
  }
  | { kind: "Submod"; module: Mule }
  | { kind: "Mutate"; mode: "Use" | "Hide"; usable: Usable }
  | { kind: "Anoninst"; instance: InstanceDefinition; isLocal: boolean }

export interface Mule {
  name: string
  extendees: Array<string>
  extendeeLocations?: Array<Locus> | undefined
  body: Array<ModuleUnit>
  isImportant: boolean
  isStandard?: boolean | undefined
  depth?: number | undefined
  location?: Locus | undefined
}

const defineBuiltin = (arity: number, name: string, builtin: Builtin): ModuleUnit => ({
  kind: "Definition",
  definition: {
    kind: "Operator",
    name,
    body: arity === 0
      ? { kind: "Internal", builtin }
      : {
        kind: "Lambda",
        params: Array.from({ length: arity }, (_item, index) => ({
          name: `x${index + 1}`,
          shape: 0
        })),
        body: {
          kind: "Apply",
          operator: { kind: "Internal", builtin },
          args: Array.from({ length: arity }, (_item, index) => ({
            kind: "Ix",
            index: arity - index
          }))
        }
      }
  },
  whereDefined: "Builtin",
  visibility: "Visible",
  isLocal: false
})

const NATURALS: Array<ModuleUnit> = [
  defineBuiltin(0, "Nat", "Nat"),
  defineBuiltin(2, "+", "Plus"),
  defineBuiltin(2, "-", "Minus"),
  defineBuiltin(2, "*", "Times"),
  defineBuiltin(2, "^", "Exp"),
  defineBuiltin(2, "<", "Lt"),
  defineBuiltin(2, ">", "Gt"),
  defineBuiltin(2, "=<", "Lteq"),
  defineBuiltin(2, ">=", "Gteq"),
  defineBuiltin(2, "%", "Remainder"),
  defineBuiltin(2, "\\div", "Quotient"),
  defineBuiltin(2, "..", "Range")
]

const INTEGERS = [...NATURALS, defineBuiltin(0, "Int", "Int"), defineBuiltin(1, "-.", "Uminus")]

const REALS = [
  ...INTEGERS,
  defineBuiltin(0, "Real", "Real"),
  defineBuiltin(2, "/", "Ratio"),
  defineBuiltin(0, "Infinity", "Infinity")
]

const SEQUENCES = [
  defineBuiltin(1, "Seq", "Seq"),
  defineBuiltin(1, "Len", "Len"),
  defineBuiltin(2, "BSeq", "BSeq"),
  defineBuiltin(2, "\\o", "Cat"),
  defineBuiltin(2, "Append", "Append"),
  defineBuiltin(1, "Head", "Head"),
  defineBuiltin(1, "Tail", "Tail"),
  defineBuiltin(3, "SubSeq", "SubSeq"),
  defineBuiltin(2, "SelectSeq", "SelectSeq")
]

const getStandardModule = (name: string, body: Array<ModuleUnit>): Mule => ({
  name,
  extendees: [],
  body,
  isImportant: false,
  isStandard: true
})

export const STANDARD_MODULES = new Map(
  [
    getStandardModule("Naturals", NATURALS),
    getStandardModule("Integers", INTEGERS),
    getStandardModule("Reals", REALS),
    getStandardModule("Sequences", SEQUENCES)
  ].map((module) => [module.name, module])
)

export const getUnitHyps = (unit: ModuleUnit): Array<Hyp> => {
  const location = unit.location
  switch (unit.kind) {
    case "Constants":
      return unit.declarations.map((declaration) => ({
        ...getFresh(declaration.name, "Constant", declaration.shape),
        location
      }))
    case "Recursives":
      return unit.declarations.map((declaration) =>
        getDefinitionHyp(
          { kind: "Recursive", name: declaration.name, shape: declaration.shape, location },
          "User",
          "Hidden",
          false,
          location
        )
      )
    case "Variables":
      return unit.names.map((name) => ({ kind: "Flex", name, location }))
    case "Definition":
      return [
        getDefinitionHyp(
          unit.definition,
          unit.whereDefined,
          unit.visibility,
          unit.isLocal,
          location
        )
      ]
    case "Axiom":
    case "Theorem": {
      const expression = unit.kind === "Axiom"
        ? unit.expression
        : placeAt(
          exprifySequent(
            substituteSequent(shift(-unit.axiomCount), {
              ...unit.sequent,
              context: unit.sequent.context.slice(unit.axiomCount)
            })
          ),
          unit
        )
      return unit.name === undefined
        ? [getFact(expression, "Hidden", "Always", location)]
        : getNamedFact(unit.name, expression, location)
    }
    case "Mutate":
      return unit.mode === "Use"
        ? unit.usable.facts.map((fact, index) => getFact(shiftExpr(index, fact), "Visible", "Always", location))
        : []
    case "Submod":
    case "Anoninst":
      return []
  }
}

export const getHypSize = (unit: ModuleUnit) => {
  switch (unit.kind) {
    case "Constants":
    case "Recursives":
      return unit.declarations.length
    case "Variables":
      return unit.names.length
    case "Definition":
      return 1
    case "Axiom":
    case "Theorem":
      return unit.name === undefined ? 1 : 2
    case "Mutate":
      return unit.mode === "Use" ? unit.usable.facts.length : 0
    case "Submod":
    case "Anoninst":
      return 0
  }
}

const getNamedFact = (name: string, expression: Expr, location: Locus | undefined): Array<Hyp> => [
  getDefinitionHyp(
    { kind: "Operator", name, body: expression, location },
    "User",
    "Visible",
    false,
    location
  ),
  getFact({ kind: "Ix", index: 1, location }, "Hidden", "Always", location)
]

const getExports = (module: Mule): Array<ModuleUnit> =>
  module.body.flatMap((unit): Array<ModuleUnit> => {
    switch (unit.kind) {
      case "Definition":
        return [{ ...unit, whereDefined: unit.isLocal ? "Builtin" : unit.whereDefined }]
      case "Mutate":
        return []
      case "Theorem":
        return [
          { ...unit, proof: { kind: "Omitted", omission: "Elsewhere", location: unit.location } }
        ]
      case "Submod":
        return [{ ...unit, module: { ...unit.module, body: getExports(unit.module) } }]
      default:
        return [unit]
    }
  })

export const flatten = (
  modules: Map<string, Mule>,
  module: Mule,
  seen: Set<string>,
  extending = new Set([module.name])
): Mule => {
  const extension: Array<ModuleUnit> = []
  for (const name of module.extendees) {
    if (seen.has(name)) continue
    if (extending.has(name)) throw new TlapmBugError("Stack overflow")
    const extended = modules.get(name)
    if (!extended) throw new TlaProofError(`Module "${name}" unknown`)
    extension.push(...getExports(flatten(modules, extended, seen, new Set([...extending, name]))))
    seen.add(name)
  }
  return {
    ...module,
    body: [...extension, ...module.body].map((unit) =>
      unit.kind === "Submod" ? { ...unit, module: flatten(modules, unit.module, new Set()) } : unit
    )
  }
}

export const getDependencies = (module: Mule) => {
  const dependencies = new Map<string, Locus | undefined>()
  const addDependency = (name: string, location: Locus | undefined) => {
    if (!dependencies.has(name)) dependencies.set(name, location)
  }
  const addExtendees = (extending: Mule) => {
    for (const [index, name] of extending.extendees.entries()) {
      addDependency(name, extending.extendeeLocations?.[index])
    }
  }
  const submodules = new Map<string, Mule>()
  const pending: Array<object> = []
  const addInstances = (unit: ModuleUnit) => {
    pending.push(unit.kind === "Theorem" ? unit.sequent : unit)
    while (pending.length > 0) {
      const value = pending.pop()!
      if (Array.isArray(value)) {
        for (let index = value.length - 1; index >= 0; index--) {
          const child = value[index]
          if (typeof child === "object" && child !== null) pending.push(child)
        }
        continue
      }
      const record = value as Record<string, unknown>
      const kind = record.kind
      if (
        kind === "Ix" ||
        kind === "Internal" ||
        kind === "Opaque" ||
        kind === "String" ||
        kind === "Num" ||
        kind === "At" ||
        kind === "Flex" ||
        kind === "NoDomain" ||
        kind === "Ditto" ||
        (kind === "Dot" && "field" in record && !("expression" in record))
      ) {
        continue
      }
      const inst = record.instance
      if (inst !== undefined && isInstanceDefinition(inst)) {
        addDependency(inst.module, inst.location)
        pending.push(inst.substitutions)
        continue
      }
      // tlapm visits the bounds of a set comprehension before its element.
      if (kind === "SetOf" && "bounds" in record && "element" in record) {
        const element = record.element
        const bounds = record.bounds
        if (typeof element === "object" && element !== null) pending.push(element)
        if (typeof bounds === "object" && bounds !== null) pending.push(bounds)
        continue
      }
      const keys = Object.keys(record)
      for (let index = keys.length - 1; index >= 0; index--) {
        const key = keys[index]
        if (key === "location" || key === "useLocation") continue
        const child = record[key]
        if (typeof child === "object" && child !== null) pending.push(child)
      }
    }
  }
  const visit = (unit: ModuleUnit) => {
    if (unit.kind === "Mutate" && unit.mode === "Hide") return
    if (unit.kind !== "Submod") {
      addInstances(unit)
      return
    }
    submodules.set(unit.module.name, unit.module)
    addExtendees(unit.module)
    for (const item of unit.module.body) visit(item)
  }
  for (const item of module.body) visit(item)
  for (const name of submodules.keys()) dependencies.delete(name)
  addExtendees(module)
  return {
    dependencies: [...dependencies.keys()].sort(compareNames),
    locations: dependencies,
    submodules
  }
}

const isInstanceDefinition = (value: unknown): value is InstanceDefinition =>
  typeof value === "object" &&
  value !== null &&
  "module" in value &&
  typeof value.module === "string" &&
  "substitutions" in value

export const compareNames = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0

const substituteUsable = (substitution: Substitution, usable: Usable): Usable => ({
  facts: substituteExprs(substitution, usable.facts),
  defs: usable.defs.map((def) => {
    if (def.kind === "Dvar") return def
    const substituted = substituteExpr(substitution, { kind: "Ix", index: def.index })
    if (substituted.kind !== "Ix") throw new TlaProofError("substitution produced bad definition")
    return { ...def, index: substituted.index }
  })
})

export const substituteUnit = (substitution: Substitution, unit: ModuleUnit): ModuleUnit => {
  if (isIdentitySubstitution(substitution)) return unit
  switch (unit.kind) {
    case "Constants":
    case "Recursives":
    case "Variables":
      return unit
    case "Definition": {
      const definition = substituteDefn(substitution, unit.definition)
      return definition === unit.definition ? unit : { ...unit, definition }
    }
    case "Axiom": {
      const expression = substituteExpr(substitution, unit.expression)
      return expression === unit.expression ? unit : { ...unit, expression }
    }
    case "Theorem": {
      const sequent = substituteSequent(substitution, unit.sequent)
      return sequent === unit.sequent ? unit : { ...unit, sequent }
    }
    case "Submod": {
      const body = unit.module.body.slice()
      substituteUnitsInPlace(substitution, body)
      return { ...unit, module: { ...unit.module, body } }
    }
    case "Mutate":
      return { ...unit, usable: substituteUsable(substitution, unit.usable) }
    case "Anoninst":
      return {
        ...unit,
        instance: {
          ...unit.instance,
          substitutions: unit.instance.substitutions.map((entry) => ({
            ...entry,
            expression: substituteExpr(substitution, entry.expression)
          }))
        }
      }
  }
}

export const substituteUnitsInPlace = (
  substitution: Substitution,
  units: Array<ModuleUnit>,
  start = 0
) => {
  if (isIdentitySubstitution(substitution)) return
  let current = substitution
  for (let index = start; index < units.length; index++) {
    const unit = units[index]
    const next = bumpBy(getHypSize(unit), current)
    units[index] = substituteUnit(current, unit)
    current = next
  }
}

interface NamedSequent {
  hyps: Array<Hyp>
  sequent: Sequent
}

export const bindTheoremName = (
  name: string | undefined,
  sequent: Sequent,
  location: Locus | undefined
): NamedSequent =>
  name === undefined
    ? { hyps: [], sequent }
    : {
      hyps: [
        getDefinitionHyp(
          {
            kind: "Operator",
            name,
            body: placeAt(exprifySequent(sequent), { location }),
            location
          },
          { kind: "Proof", time: "Always" },
          "Visible",
          false,
          location
        )
      ],
      sequent: substituteSequent(shift(1), sequent)
    }
