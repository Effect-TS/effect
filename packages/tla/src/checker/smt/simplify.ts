import {
  applyBuiltin,
  type Bound,
  type BoundDomain,
  type Builtin,
  type Expr,
  type Hyp,
  mapChildren,
  mapHyp,
  placeAt,
  type Sequent
} from "../obligations/expression.ts"
import {
  consSubstitution,
  shift,
  shiftExpr,
  substituteExpr,
  substituteHyp,
  type TableSubstitution
} from "../obligations/substitution.ts"
import type { Polarity } from "./extensionality.ts"
import { getBuiltin } from "./types.ts"

const builtin = (name: Builtin, args: Array<Expr>): Expr => applyBuiltin(name, args, {})

const variable = (index: number): Expr => ({ kind: "Ix", index })

const NO_DOMAIN: BoundDomain = { kind: "NoDomain" }

const getUnbounded = (name: string): Bound => ({ name, level: "Constant", domain: NO_DOMAIN })

const mapHypExpressions = (hyp: Hyp, map: (expression: Expr) => Expr) => mapHyp(hyp, map, "all")

const elimNotmem = (expression: Expr): Expr => {
  const inner = mapChildren(expression, elimNotmem)
  if (inner.kind !== "Apply" || getBuiltin(inner) !== "Notmem") return inner
  return placeAt(builtin("Neg", [builtin("Mem", inner.args)]), inner)
}

const elimBoundsQuantifier = (expression: Extract<Expr, { kind: "Quant" }>): Expr => {
  const count = expression.bounds.length
  const domains: Array<Expr | undefined> = []
  for (const { domain } of expression.bounds) {
    domains.push(
      domain.kind === "Domain"
        ? shiftExpr(count, elimBounds(domain.expression))
        : domain.kind === "Ditto"
        ? domains.at(-1)
        : undefined
    )
  }
  const memberships = domains.flatMap((domain, index) =>
    domain === undefined ? [] : [builtin("Mem", [variable(count - index), domain])]
  )
  const body = elimBounds(expression.body)
  const bounds = expression.bounds.map((bound) => ({ ...bound, domain: NO_DOMAIN }))
  if (memberships.length === 0) return { ...expression, bounds, body }
  const guarded = expression.quantifier === "Exists"
    ? ({ kind: "List", bullet: "And", items: [...memberships, body] } satisfies Expr)
    : builtin("Implies", [
      memberships.length === 1
        ? memberships[0]
        : { kind: "List", bullet: "And", items: memberships },
      body
    ])
  return { ...expression, bounds, body: guarded }
}

const EMPTY_TABLE_EXPRS: Array<undefined> = []

const elimBoundsSequent = (sequent: Sequent): Sequent => {
  const hyps = sequent.context
  const count = hyps.length
  const context: Array<Hyp> = []
  const outPos: Array<number> = []
  outPos.length = count
  let outLen = 0
  let isIdentity = true
  const sub: TableSubstitution = {
    kind: "Table",
    inLen: 0,
    outLen: 0,
    outPos,
    exprs: EMPTY_TABLE_EXPRS,
    tailDelta: 0,
    isIdentity: true
  }
  for (let index = 0; index < count; index++) {
    const hyp = hyps[index]
    sub.inLen = index
    sub.outLen = outLen
    sub.tailDelta = outLen - index
    sub.isIdentity = isIdentity
    outPos[index] = outLen
    if (hyp.kind !== "Fresh" || hyp.domain === undefined) {
      const mapped = isIdentity ? hyp : substituteHyp(sub, hyp)
      context.push(mapHypExpressions(mapped, elimBounds))
      outLen++
      continue
    }
    const domain = elimBounds(isIdentity ? hyp.domain : substituteExpr(sub, hyp.domain))
    const fact: Hyp = {
      kind: "Fact",
      expression: builtin("Mem", [variable(1), shiftExpr(1, domain)]),
      visibility: hyp.domainVisibility,
      time: "Now"
    }
    context.push({ ...hyp, domain: undefined }, fact)
    outLen += 2
    isIdentity = false
  }
  sub.inLen = count
  sub.outLen = outLen
  sub.tailDelta = outLen - count
  sub.isIdentity = isIdentity
  return {
    context,
    active: elimBounds(isIdentity ? sequent.active : substituteExpr(sub, sequent.active))
  }
}

const elimBounds = (expression: Expr): Expr => {
  if (expression.kind === "Quant") return elimBoundsQuantifier(expression)
  if (expression.kind === "Sequent") {
    return { ...expression, sequent: elimBoundsSequent(expression.sequent) }
  }
  if (expression.kind === "Choose" && expression.domain !== undefined) {
    const membership = builtin("Mem", [variable(1), shiftExpr(1, elimBounds(expression.domain))])
    return {
      ...expression,
      domain: undefined,
      body: builtin("Conj", [membership, elimBounds(expression.body)])
    }
  }
  return mapChildren(expression, elimBounds)
}

const isSet = (expression: Expr) => {
  switch (expression.kind) {
    case "SetEnum":
    case "SetSt":
    case "SetOf":
    case "Product":
    case "Arrow":
    case "Rect":
      return true
    case "Internal":
      return ["STRING", "BOOLEAN", "Nat", "Int"].includes(expression.builtin)
    case "Apply":
      return (
        expression.args.length === 2 &&
        ["Cap", "Cup", "Setminus", "Range"].includes(getBuiltin(expression) ?? "")
      )
    default:
      return false
  }
}

const invert = (polarity: Polarity): Polarity =>
  polarity === "Positive" ? "Negative" : polarity === "Negative" ? "Positive" : "Neither"

const getExtensional = (connective: Builtin, left: Expr, right: Expr): Expr => ({
  kind: "Quant",
  quantifier: "Forall",
  bounds: [getUnbounded("x")],
  body: builtin(connective, [
    builtin("Mem", [variable(1), shiftExpr(1, left)]),
    builtin("Mem", [variable(1), shiftExpr(1, right)])
  ])
})

type Visit = (polarity: Polarity, expression: Expr) => Expr

const visitLogic = (visit: Visit, polarity: Polarity, expression: Expr): Expr => {
  if (expression.kind === "Sequent") {
    const sequent = expression.sequent
    const context = sequent.context.map((hyp) => mapHypExpressions(hyp, (inner) => visit(invert(polarity), inner)))
    return { ...expression, sequent: { context, active: visit(polarity, sequent.active) } }
  }
  if (expression.kind !== "Apply") {
    return mapChildren(expression, (inner) => visit(polarity, inner))
  }
  const args = expression.args
  switch (getBuiltin(expression)) {
    case "Implies":
      return { ...expression, args: [visit(invert(polarity), args[0]), visit(polarity, args[1])] }
    case "Equiv":
      return placeAt(
        builtin("Conj", [
          builtin("Implies", [visit(invert(polarity), args[0]), visit(polarity, args[1])]),
          builtin("Implies", [visit(invert(polarity), args[1]), visit(polarity, args[0])])
        ]),
        expression
      )
    case "Neg":
      return { ...expression, args: [visit(invert(polarity), args[0])] }
    default:
      return { ...expression, args: args.map((arg) => visit("Neither", arg)) }
  }
}

// Deviation from tlapm: apply_ext raises an internal error on \subseteq.
const applyExt: Visit = (polarity, expression) => {
  if (expression.kind === "Apply" && expression.args.length === 2) {
    const left = expression.args[0]
    const right = expression.args[1]
    const isSetEquality = isSet(left) || isSet(right)
    const kind = getBuiltin(expression)
    if (kind === "Eq" && polarity === "Positive" && isSetEquality) {
      return placeAt(
        getExtensional("Equiv", applyExt(polarity, left), applyExt(polarity, right)),
        expression
      )
    }
    if (kind === "Neq" && polarity === "Negative" && isSetEquality) {
      return placeAt(
        builtin("Neg", [
          getExtensional("Equiv", applyExt(polarity, left), applyExt(polarity, right))
        ]),
        expression
      )
    }
    if (kind === "Subseteq" && polarity === "Positive") {
      return placeAt(
        getExtensional("Implies", applyExt(polarity, left), applyExt(polarity, right)),
        expression
      )
    }
    if (kind === "Conj" || kind === "Disj") {
      return { ...expression, args: [applyExt(polarity, left), applyExt(polarity, right)] }
    }
  }
  return visitLogic(applyExt, polarity, expression)
}

const SET_LIMIT = 10

const getMembership = (polarity: Polarity, element: Expr, set: Expr): Expr | undefined => {
  const visit = (inner: Expr) => simplifySet(polarity, inner)
  const mem = (left: Expr, right: Expr) => builtin("Mem", [left, right])
  switch (set.kind) {
    case "SetEnum": {
      if (set.elements.length === 0) return { kind: "Internal", builtin: "FALSE" }
      const left = visit(element)
      const equalities = set.elements.map((inner) => builtin("Eq", [left, visit(inner)]))
      return equalities.length === 1
        ? equalities[0]
        : { kind: "List", bullet: "Or", items: equalities }
    }
    case "SetSt": {
      const left = visit(element)
      const domain = visit(set.domain)
      const body = visit(set.body)
      return builtin("Conj", [
        mem(left, domain),
        substituteExpr(consSubstitution(left, shift(0)), body)
      ])
    }
    case "SetOf": {
      const left = visit(element)
      const domains: Array<Expr> = []
      for (const { domain } of set.bounds) {
        domains.push(domain.kind === "Domain" ? visit(domain.expression) : domains[domains.length - 1]!)
      }
      const count = set.bounds.length
      return {
        kind: "Quant",
        quantifier: "Exists",
        bounds: set.bounds.map((bound) => getUnbounded(bound.name)),
        body: {
          kind: "List",
          bullet: "And",
          items: [
            builtin("Eq", [shiftExpr(count, left), visit(set.element)]),
            // tlapm pairs the first domain with Ix 1, the last bound, so this pairs each with its own.
            ...domains.map((domain, index) => mem(variable(count - index), shiftExpr(count, domain)))
          ]
        }
      }
    }
    case "Arrow": {
      const left = visit(element)
      const domain = visit(set.domain)
      const range = visit(set.range)
      return {
        kind: "List",
        bullet: "And",
        items: [
          { kind: "Apply", operator: { kind: "Opaque", name: "IsAFcn" }, args: [left] },
          builtin("Eq", [builtin("DOMAIN", [left]), domain]),
          {
            kind: "Quant",
            quantifier: "Forall",
            bounds: [getUnbounded("x")],
            body: builtin("Implies", [
              mem(variable(1), shiftExpr(1, domain)),
              mem(
                { kind: "FcnApp", function: shiftExpr(1, left), args: [variable(1)] },
                shiftExpr(1, range)
              )
            ])
          }
        ]
      }
    }
    case "Product": {
      const left = visit(element)
      const factors = set.factors.map(visit)
      const component = (index: number): Expr => ({
        kind: "FcnApp",
        function: left,
        args: [{ kind: "Num", integer: String(index + 1), fraction: "" }]
      })
      return {
        kind: "List",
        bullet: "And",
        items: [
          builtin("Eq", [
            left,
            { kind: "Tuple", elements: factors.map((_value, index) => component(index)) }
          ]),
          ...factors.map((factor, index) => mem(component(index), factor))
        ]
      }
    }
    case "Rect": {
      const left = visit(element)
      const fields = set.fields.map((field) => ({ name: field.name, value: visit(field.value) }))
      const dot = (field: string): Expr => ({ kind: "Dot", expression: left, field })
      return {
        kind: "List",
        bullet: "And",
        items: [
          builtin("Eq", [
            left,
            {
              kind: "Record",
              fields: fields.map((field) => ({ name: field.name, value: dot(field.name) }))
            }
          ]),
          ...fields.map((field) => mem(dot(field.name), field.value))
        ]
      }
    }
    case "Internal":
      if (set.builtin !== "Nat") return undefined
      return builtin("Conj", [
        mem(visit(element), { kind: "Internal", builtin: "Int" }),
        builtin("Lteq", [{ kind: "Num", integer: "0", fraction: "" }, visit(element)])
      ])
    case "Apply": {
      const args = set.args
      const kind = getBuiltin(set)
      if (kind === "SUBSET" && args.length === 1) {
        return {
          kind: "Quant",
          quantifier: "Forall",
          bounds: [getUnbounded("v")],
          body: builtin("Implies", [
            mem(variable(1), shiftExpr(1, visit(element))),
            mem(variable(1), shiftExpr(1, visit(args[0])))
          ])
        }
      }
      if (kind === "UNION" && args.length === 1) {
        return {
          kind: "Quant",
          quantifier: "Exists",
          bounds: [getUnbounded("v")],
          body: builtin("Conj", [
            mem(variable(1), shiftExpr(1, visit(args[0]))),
            mem(shiftExpr(1, visit(element)), variable(1))
          ])
        }
      }
      if (args.length !== 2) return undefined
      const left = visit(element)
      if (kind === "Cup") {
        return builtin("Disj", [mem(left, visit(args[0])), mem(left, visit(args[1]))])
      }
      if (kind === "Cap") {
        return builtin("Conj", [mem(left, visit(args[0])), mem(left, visit(args[1]))])
      }
      if (kind === "Setminus") {
        return builtin("Conj", [
          mem(left, visit(args[0])),
          builtin("Neg", [mem(left, visit(args[1]))])
        ])
      }
      if (kind === "Range") {
        return {
          kind: "List",
          bullet: "And",
          items: [
            mem(left, { kind: "Internal", builtin: "Int" }),
            builtin("Lteq", [visit(args[0]), left]),
            builtin("Lteq", [left, visit(args[1])])
          ]
        }
      }
      return undefined
    }
    default:
      return undefined
  }
}

// Deviation from tlapm: it writes only the first inclusion, which proves false equalities.
const simplifySet: Visit = (polarity, expression) => {
  if (expression.kind === "Apply" && expression.args.length === 2) {
    const left = expression.args[0]
    const right = expression.args[1]
    const kind = getBuiltin(expression)
    const membership = kind === "Mem" ? getMembership(polarity, left, right) : undefined
    if (membership !== undefined) return placeAt(membership, expression)
    const isSetEquality = isSet(left) || isSet(right)
    if (kind === "Eq" && polarity === "Positive" && isSetEquality) {
      return placeAt(
        getExtensional("Equiv", simplifySet(polarity, left), simplifySet(polarity, right)),
        expression
      )
    }
    if (kind === "Neq" && polarity === "Negative" && isSetEquality) {
      return placeAt(
        builtin("Neg", [
          getExtensional("Equiv", simplifySet(polarity, left), simplifySet(polarity, right))
        ]),
        expression
      )
    }
    if (kind === "Subseteq" && polarity === "Positive") {
      return placeAt(
        getExtensional("Implies", simplifySet(polarity, left), simplifySet(polarity, right)),
        expression
      )
    }
  }
  return visitLogic(simplifySet, polarity, expression)
}

export const simplifySets = (sequent: Sequent, rewriteLevel: number): Sequent => {
  if (rewriteLevel === 0) return sequent
  const bounded = elimBoundsSequent({
    context: sequent.context.map((hyp) => mapHypExpressions(hyp, elimNotmem)),
    active: elimNotmem(sequent.active)
  })
  const root: Expr = { kind: "Sequent", sequent: bounded }
  const simplified = rewriteLevel === 1
    ? applyExt("Positive", root)
    : Array.from({ length: SET_LIMIT }).reduce<Expr>(
      (current) => simplifySet("Positive", current),
      root
    )
  return simplified.kind === "Sequent" ? simplified.sequent : bounded
}
