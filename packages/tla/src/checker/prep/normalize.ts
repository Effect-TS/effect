import { TlaProofError } from "../errors.ts"
import { isEqualExpr } from "../obligations/equality.ts"
import {
  type Bound,
  createContextMap,
  type ExceptPoint,
  type Expr,
  getChildren,
  getHypExpression,
  type Hyp,
  mapChildren,
  mapExceptSpecs,
  mapHyp,
  mapScoped,
  placeAt,
  type Sequent
} from "../obligations/expression.ts"
import {
  bumpBy,
  consSubstitution,
  shift,
  shiftExpr,
  substituteExpr,
  substituteHyp,
  type Substitution
} from "../obligations/substitution.ts"

const createDefinitionExpander = (isPragmaExpanded: boolean) =>
  createContextMap(shift(0), (current, hyp) => {
    if (
      hyp.kind === "Defn" &&
      ((isPragmaExpanded && hyp.definition.kind === "Bpragma") ||
        (hyp.definition.kind === "Operator" && hyp.visibility === "Visible"))
    ) {
      return [consSubstitution(substituteExpr(current, hyp.definition.body), current), undefined]
    }
    return [bumpBy(1, current), substituteHyp(current, hyp)]
  })

const expandDefinitionsAndPragmas = createDefinitionExpander(true)

const expandDefinitions = createDefinitionExpander(false)

export const expandDefs = (sequent: Sequent, isPragmaExpanded = true): Sequent => {
  const expanded = (isPragmaExpanded ? expandDefinitionsAndPragmas : expandDefinitions)(
    sequent.context
  )
  return { context: expanded.context, active: substituteExpr(expanded.state, sequent.active) }
}

// The goal without the definitions and facts it does not use, directly or through
// others. A proof cites a few of the hundreds its module has. Of an operator that is
// not looked into, only its parameters matter.
export const withoutUnused = (sequent: Sequent): Sequent => {
  const hyps = sequent.context
  const used = new Set<number>()
  // Marks what an expression refers to. Bound names are the depth nearest ones.
  const mark = (expression: Expr, position: number, depth = 0) => {
    if (expression.kind === "Ix") {
      if (expression.index > depth) used.add(position - (expression.index - depth))
      return
    }
    mapScoped(
      depth,
      expression,
      (inner, child) => {
        mark(child, position, inner)
        return child
      },
      (inner) => inner + 1,
      "all"
    )
  }
  mark(sequent.active, hyps.length)
  const kept: Array<Hyp | undefined> = hyps.slice()
  for (let index = hyps.length - 1; index >= 0; index--) {
    const hyp = hyps[index]!
    const isCited = hyp.kind === "Fact" && hyp.visibility === "Visible"
    if (!isCited && !used.has(index)) {
      kept[index] = undefined
      continue
    }
    const opaque = hyp.kind === "Defn" && hyp.visibility === "Hidden" && hyp.definition.kind === "Operator" &&
        hyp.definition.body.kind === "Lambda"
      ? hyp.definition.body
      : undefined
    if (opaque && hyp.kind === "Defn") {
      kept[index] = mapHyp(hyp, () => ({ ...opaque, body: { kind: "Internal", builtin: "TRUE" } }), "all")
    }
    const expression = getHypExpression(kept[index]!)
    if (expression) mark(expression, index)
  }
  const context: Array<Hyp> = []
  let current: Substitution = shift(0)
  for (const hyp of kept) {
    if (hyp) {
      context.push(substituteHyp(current, hyp))
      current = bumpBy(1, current)
    } else current = consSubstitution({ kind: "Internal", builtin: "TRUE" }, current)
  }
  return { context, active: substituteExpr(current, sequent.active) }
}

type ExceptSpec = Extract<Expr, { kind: "Except" }>["specs"][number]

const TEMPORAL_BUILTINS = new Set(["BoxTrue", "BoxFalse", "Diamond", "Actplus", "Leadsto", "Cdot"])

const isNonTemporalHyp = (hyp: Hyp) => {
  if ((hyp.kind === "Fact" || hyp.kind === "Defn") && hyp.visibility === "Hidden") return true
  const expression = getHypExpression(hyp)
  return expression === undefined || isNonTemporal(expression)
}

const isNonTemporal = (expression: Expr): boolean => {
  if (expression.kind === "Tsub" || expression.kind === "Fair") return false
  if (
    expression.kind === "Apply" &&
    expression.operator.kind === "Internal" &&
    TEMPORAL_BUILTINS.has(expression.operator.builtin)
  ) {
    return false
  }
  if (expression.kind === "Sequent") {
    const sequent = expression.sequent
    return sequent.context.every(isNonTemporalHyp) && isNonTemporal(sequent.active)
  }
  return getChildren(expression).every(isNonTemporal)
}

const normalizeLet = (expression: Expr): Expr => {
  if (expression.kind !== "Let") return mapChildren(expression, normalizeLet)
  const definition = expression.definitions[0]
  if (!definition) return normalizeLet(expression.body)
  if (definition.kind !== "Operator" && definition.kind !== "Bpragma") {
    throw new TlaProofError(
      definition.kind === "Instance"
        ? "Found INSTANCE in Expr.Elab.let_normalize, all INSTANCE statements have been replaced with definitions in Module.Elab "
        : "Expr.Elab.let_normalize"
    )
  }
  const operator = normalizeLet(definition.body)
  const rest: Expr = { ...expression, definitions: expression.definitions.slice(1) }
  return normalizeLet(substituteExpr(consSubstitution(operator, shift(0)), rest))
}

const getAccess = (base: Expr, point: ExceptPoint): Expr =>
  point.kind === "Dot"
    ? placeAt({ kind: "Dot", expression: base, field: point.field }, base)
    : placeAt({ kind: "FcnApp", function: base, args: [point.expression] }, base)

const isSameHead = (left: ExceptPoint, right: ExceptPoint) =>
  left.kind === "Dot"
    ? right.kind === "Dot" && left.field === right.field
    : right.kind === "Apply" && isEqualExpr(left.expression, right.expression)

const getRecordField = (record: Expr, point: ExceptPoint) => {
  const name = point.kind === "Dot"
    ? point.field
    : point.expression.kind === "String"
    ? point.expression.value
    : undefined
  return record.kind === "Record" && name !== undefined
    ? record.fields.find((field) => field.name === name)
    : undefined
}

const normalizeExcept = (expression: Expr): Expr => {
  if (expression.kind !== "Except") return mapChildren(expression, normalizeExcept)
  const except = expression
  const select = (base: Expr, point: ExceptPoint) => getRecordField(base, point)?.value ?? getAccess(base, point)
  const update = (base: Expr, point: ExceptPoint, value: Expr): Expr => {
    const field = getRecordField(base, point)
    if (base.kind !== "Record" || !field) {
      return placeAt(
        { kind: "Except", function: base, specs: [{ trail: [point], value }] },
        except
      )
    }
    const fields = base.fields.map((entry) => entry.name === field.name ? { name: entry.name, value } : entry)
    return placeAt({ kind: "Record", fields }, base)
  }
  const apply = (base: Expr, specs: Array<ExceptSpec>): Expr => {
    const first = specs[0]
    if (!first) return base
    if (first.trail.length === 0) return apply(first.value, specs.slice(1))
    const head = first.trail[0]
    const end = specs.findIndex(
      (spec) => spec.trail.length === 0 || !isSameHead(spec.trail[0], head)
    )
    const count = end === -1 ? specs.length : end
    const tails = specs
      .slice(0, count)
      .map((spec) => ({ trail: spec.trail.slice(1), value: spec.value }))
    return apply(update(base, head, apply(select(base, head), tails)), specs.slice(count))
  }
  return apply(normalizeExcept(except.function), mapExceptSpecs(except.specs, normalizeExcept))
}

const normalizeLetContext = createContextMap(true, (isContextNonTemporal, hyp) => [
  isContextNonTemporal && isNonTemporalHyp(hyp),
  mapHyp(hyp, normalizeLet, "all")
])

const normalizeExceptContext = createContextMap(undefined, (_state, hyp) => [
  undefined,
  mapHyp(hyp, normalizeExcept, "all")
])

export const normalizeSequent = (sequent: Sequent): Sequent => {
  const inlined = normalizeLetContext(sequent.context)
  const active = normalizeLet(sequent.active)
  return inlined.state && isNonTemporal(sequent.active)
    ? {
      context: normalizeExceptContext(sequent.context, inlined.context).context,
      active: normalizeExcept(active)
    }
    : { context: inlined.context, active }
}

export const isTrivial = (sequent: Sequent) => {
  const active = sequent.active
  if (active.kind === "Internal" && active.builtin === "TRUE") return true
  const context = sequent.context
  const count = context.length
  const isMemActive = active.kind === "Apply" &&
    active.operator.kind === "Internal" &&
    active.operator.builtin === "Mem" &&
    active.args.length === 2 &&
    active.args[0].kind === "Ix"
  const memIx = isMemActive && active.args[0].kind === "Ix" ? active.args[0].index : -1
  for (let index = 0; index < count; index++) {
    const hyp = context[index]
    if (hyp.kind === "Fact") {
      if (
        hyp.expression.kind === active.kind &&
        isEqualExpr(hyp.expression, shiftExpr(index - count, active))
      ) {
        return true
      }
      continue
    }
    if (
      isMemActive &&
      hyp.kind === "Fresh" &&
      hyp.domain !== undefined &&
      memIx === count - index &&
      isEqualExpr(shiftExpr(1, hyp.domain), shiftExpr(index + 1 - count, active.args[1]))
    ) {
      return true
    }
  }
  return false
}

const isUnbounded = (bound: Bound) => bound.domain.kind === "NoDomain"

const extractEqualities = (expression: Expr): [Array<Expr>, Expr | undefined] => {
  if (expression.kind === "List" && (expression.bullet === "And" || expression.bullet === "Refs")) {
    const parts = expression.items.map(extractEqualities)
    const equalities = parts.flatMap((part) => part[0])
    const rest = parts.flatMap((part) => (part[1] ? [part[1]] : []))
    if (rest.length <= 1) return [equalities, rest[0]]
    return [equalities, { ...expression, bullet: "And", items: rest }]
  }
  if (expression.kind === "Apply" && expression.operator.kind === "Internal") {
    const builtin = expression.operator.builtin
    if (builtin === "Conj" && expression.args.length === 2) {
      const left = extractEqualities(expression.args[0])
      const right = extractEqualities(expression.args[1])
      const equalities = [...left[0], ...right[0]]
      if (left[1] && right[1]) return [equalities, { ...expression, args: [left[1], right[1]] }]
      return [equalities, left[1] ?? right[1]]
    }
    if (builtin === "Eq") return [[expression], undefined]
  }
  if (expression.kind === "Internal" && expression.builtin === "TRUE") return [[], undefined]
  if (
    expression.kind === "Quant" &&
    expression.quantifier === "Forall" &&
    expression.bounds.every(isUnbounded)
  ) {
    const extracted = extractEqualities(expression.body)
    const quantify = (inner: Expr, from: Expr) =>
      placeAt(
        { kind: "Quant", quantifier: "Forall", bounds: expression.bounds, body: inner },
        from
      )
    return [
      extracted[0].map((equality) => quantify(equality, equality)),
      extracted[1] && quantify(extracted[1], expression)
    ]
  }
  return [[], expression]
}

export const flatten = (sequent: Sequent): Sequent => {
  const context: Array<Hyp> = []
  let current: Substitution = shift(0)
  const hyps = sequent.context
  for (let hypIndex = 0; hypIndex < hyps.length; hypIndex++) {
    const hyp = hyps[hypIndex]
    if (hyp.kind !== "Fact" || hyp.visibility !== "Visible") {
      context.push(substituteHyp(current, hyp))
      current = bumpBy(1, current)
      continue
    }
    const extracted = extractEqualities(hyp.expression)
    const facts = [...(extracted[1] ? [extracted[1]] : []), ...extracted[0]]
    for (let index = 0; index < facts.length; index++) {
      const fact = facts[index]
      context.push({ ...hyp, expression: shiftExpr(index, substituteExpr(current, fact)) })
    }
    const delta = facts.length - 1
    const bumped = bumpBy(1, current)
    if (delta === 0) {
      current = bumped
    } else if (bumped.kind === "Shift") {
      current = shift(bumped.amount + delta)
    } else {
      current = { kind: "Compose", outer: shift(delta), inner: bumped }
    }
  }
  return { context, active: substituteExpr(current, sequent.active) }
}
