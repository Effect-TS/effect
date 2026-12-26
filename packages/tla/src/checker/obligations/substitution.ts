import { TlaProofError } from "../errors.ts"
import {
  type Bound,
  type Defn,
  type Expr,
  type ExprCore,
  type Hyp,
  type Locus,
  mapExceptSpecs,
  mapSelectorArgs,
  placeAt,
  type Sequent,
  stripProps
} from "./expression.ts"

export interface TableSubstitution {
  kind: "Table"
  inLen: number
  outLen: number
  outPos: ReadonlyArray<number>
  exprs: Array<ExprCore | undefined>
  tailDelta: number
  isIdentity: boolean
}

export type Substitution =
  | { kind: "Shift"; amount: number }
  | { kind: "Local"; count: number; args: Array<Expr>; location: Locus | undefined }
  | { kind: "Cons"; expression: Expr; rest: Substitution }
  | { kind: "Compose"; outer: Substitution; inner: Substitution }
  | { kind: "Bump"; amount: number; rest: Substitution }
  | TableSubstitution

export const isIdentitySubstitution = (substitution: Substitution): boolean =>
  (substitution.kind === "Shift" && substitution.amount === 0) ||
  (substitution.kind === "Table" && substitution.isIdentity) ||
  (substitution.kind === "Bump" &&
    substitution.rest.kind === "Shift" &&
    substitution.rest.amount === 0)

export const shift = (amount: number): Substitution => ({ kind: "Shift", amount })

export const consSubstitution = (expression: Expr, rest: Substitution): Substitution => ({
  kind: "Cons",
  expression,
  rest
})

export const consAll = (expressions: Array<Expr>, rest: Substitution) =>
  expressions.reduce((inner, expression) => consSubstitution(expression, inner), rest)

export const bumpBy = (amount: number, substitution: Substitution): Substitution =>
  amount === 0 || (substitution.kind === "Shift" && substitution.amount === 0)
    ? substitution
    : substitution.kind === "Bump"
    ? { kind: "Bump", amount: substitution.amount + amount, rest: substitution.rest }
    : { kind: "Bump", amount, rest: substitution }

const makeShiftedIx = (shifted: number, from: Expr): Expr => {
  if (from.kind === "Ix" && from.index === shifted) return from
  return from.location === undefined
    ? from.isAtomic
      ? { kind: "Ix", index: shifted, isAtomic: true }
      : { kind: "Ix", index: shifted }
    : from.isAtomic
    ? { kind: "Ix", index: shifted, location: from.location, isAtomic: true }
    : { kind: "Ix", index: shifted, location: from.location }
}

const applyIndexAt = (
  substitution: Substitution,
  cutoff: number,
  index: number,
  from: Expr
): Expr => {
  if (index <= cutoff) return from
  let current = substitution
  let idx = index - cutoff
  let outerShift = cutoff
  for (;;) {
    switch (current.kind) {
      case "Shift":
        return makeShiftedIx(idx + current.amount + outerShift, from)
      case "Local": {
        const args = current.args
        const parameter = idx - current.count
        if (idx < 1 || parameter > args.length) return makeShiftedIx(idx + outerShift, from)
        if (parameter > 0) return placeAt({ kind: "Ix", index: parameter + outerShift }, from)
        if (args.length === 0) return placeAt({ kind: "Ix", index: idx + outerShift }, from)
        const operator = placeAt({ kind: "Ix", index: idx + args.length }, current)
        const applied = placeAt({ kind: "Apply", operator, args }, from)
        return outerShift === 0 ? applied : shiftAt(outerShift, 0, applied)
      }
      case "Cons":
        if (idx === 1) {
          const expr = stripProps(current.expression)
          return placeAt(outerShift === 0 ? expr : shiftAt(outerShift, 0, expr), from)
        }
        idx -= 1
        current = current.rest
        break
      case "Bump":
        if (idx <= current.amount) return makeShiftedIx(idx + outerShift, from)
        idx -= current.amount
        outerShift += current.amount
        current = current.rest
        break
      case "Table": {
        if (idx > current.inLen) {
          return makeShiftedIx(idx + current.tailDelta + outerShift, from)
        }
        const slot = current.inLen - idx
        const pos = current.outPos[slot]
        if (pos >= 0) {
          return makeShiftedIx(current.outLen - pos + outerShift, from)
        }
        const expr = current.exprs[slot]!
        const totalShift = current.outLen - ~pos + outerShift
        return placeAt(totalShift === 0 ? expr : shiftAt(totalShift, 0, expr), from)
      }
      case "Compose": {
        if (current.outer.kind === "Shift") {
          outerShift += current.outer.amount
          current = current.inner
          break
        }
        const inner = applyIndexAt(current.inner, 0, idx, from)
        const applied = substituteExprAt(current.outer, 0, inner)
        return outerShift === 0 ? applied : shiftAt(outerShift, 0, applied)
      }
    }
  }
}

const shiftExprsAt = (amount: number, cutoff: number, expressions: Array<Expr>): Array<Expr> => {
  let result: Array<Expr> | undefined
  for (let index = 0; index < expressions.length; index++) {
    const mapped = shiftAt(amount, cutoff, expressions[index])
    if (mapped !== expressions[index]) {
      if (result === undefined) result = expressions.slice()
      result[index] = mapped
    }
  }
  return result ?? expressions
}

const shiftBoundDomains = (amount: number, cutoff: number, bounds: Array<Bound>): Array<Bound> => {
  let result: Array<Bound> | undefined
  for (let index = 0; index < bounds.length; index++) {
    const bound = bounds[index]
    if (bound.domain.kind !== "Domain") continue
    const expression = shiftAt(amount, cutoff, bound.domain.expression)
    if (expression !== bound.domain.expression) {
      if (result === undefined) result = bounds.slice()
      result[index] = { ...bound, domain: { kind: "Domain", expression } }
    }
  }
  return result ?? bounds
}

const substituteBoundDomains = (
  substitution: Substitution,
  cutoff: number,
  bounds: Array<Bound>
): Array<Bound> => {
  let result: Array<Bound> | undefined
  for (let index = 0; index < bounds.length; index++) {
    const bound = bounds[index]
    if (bound.domain.kind !== "Domain") continue
    const expression = substituteExprAt(substitution, cutoff, bound.domain.expression)
    if (expression !== bound.domain.expression) {
      if (result === undefined) result = bounds.slice()
      result[index] = { ...bound, domain: { kind: "Domain", expression } }
    }
  }
  return result ?? bounds
}

const shiftDefnAt = (amount: number, cutoff: number, definition: Defn): Defn => {
  switch (definition.kind) {
    case "Recursive":
      return definition
    case "Operator":
    case "Bpragma": {
      const body = shiftAt(amount, cutoff, definition.body)
      return body === definition.body ? definition : { ...definition, body }
    }
    case "Instance": {
      const innerCutoff = cutoff + definition.instance.args.length
      const subs = definition.instance.substitutions
      let mappedSubs: typeof subs | undefined
      for (let index = 0; index < subs.length; index++) {
        const entry = subs[index]
        const expression = shiftAt(amount, innerCutoff, entry.expression)
        if (expression !== entry.expression) {
          if (mappedSubs === undefined) mappedSubs = subs.slice()
          mappedSubs[index] = { ...entry, expression }
        }
      }
      return mappedSubs === undefined
        ? definition
        : { ...definition, instance: { ...definition.instance, substitutions: mappedSubs } }
    }
  }
}

const shiftHypAt = (amount: number, cutoff: number, hyp: Hyp): Hyp => {
  switch (hyp.kind) {
    case "Fresh": {
      if (hyp.domain === undefined) return hyp
      const domain = shiftAt(amount, cutoff, hyp.domain)
      return domain === hyp.domain ? hyp : { ...hyp, domain }
    }
    case "Flex":
      return hyp
    case "Defn": {
      const definition = shiftDefnAt(amount, cutoff, hyp.definition)
      return definition === hyp.definition ? hyp : { ...hyp, definition }
    }
    case "Fact": {
      const expression = shiftAt(amount, cutoff, hyp.expression)
      return expression === hyp.expression ? hyp : { ...hyp, expression }
    }
  }
}

const shiftSequentAt = (amount: number, cutoff: number, sequent: Sequent): Sequent => {
  const context = sequent.context
  let mappedContext: Array<Hyp> | undefined
  for (let index = 0; index < context.length; index++) {
    const mapped = shiftHypAt(amount, cutoff + index, context[index])
    if (mapped !== context[index]) {
      if (mappedContext === undefined) mappedContext = context.slice()
      mappedContext[index] = mapped
    }
  }
  const active = shiftAt(amount, cutoff + context.length, sequent.active)
  return mappedContext === undefined && active === sequent.active
    ? sequent
    : { context: mappedContext ?? context, active }
}

const shiftAt = (amount: number, cutoff: number, expression: Expr): Expr => {
  switch (expression.kind) {
    case "Internal":
    case "Opaque":
    case "String":
    case "Num":
    case "At":
      return expression
    case "Ix": {
      if (expression.index <= cutoff || amount === 0) return expression
      const shifted = expression.index + amount
      return expression.location === undefined
        ? expression.isAtomic
          ? { kind: "Ix", index: shifted, isAtomic: true }
          : { kind: "Ix", index: shifted }
        : expression.isAtomic
        ? { kind: "Ix", index: shifted, location: expression.location, isAtomic: true }
        : { kind: "Ix", index: shifted, location: expression.location }
    }
    case "Apply": {
      const operator = shiftAt(amount, cutoff, expression.operator)
      const args = shiftExprsAt(amount, cutoff, expression.args)
      if (operator.kind !== "Lambda" && operator.kind !== "Apply" && args.length > 0) {
        return operator === expression.operator && args === expression.args
          ? expression
          : { ...expression, operator, args }
      }
      return placeAt(normalizeApply(operator, args), expression)
    }
    case "Bang": {
      const inner = shiftAt(amount, cutoff, expression.expression)
      const selectors = expression.selectors
      let mappedSelectors: typeof selectors | undefined
      for (let index = 0; index < selectors.length; index++) {
        const mapped = mapSelectorArgs(selectors[index], (argument) => shiftAt(amount, cutoff, argument))
        if (mapped !== selectors[index]) {
          if (mappedSelectors === undefined) mappedSelectors = selectors.slice()
          mappedSelectors[index] = mapped
        }
      }
      return inner === expression.expression && mappedSelectors === undefined
        ? expression
        : { ...expression, expression: inner, selectors: mappedSelectors ?? selectors }
    }
    case "Lambda": {
      const body = shiftAt(amount, cutoff + expression.params.length, expression.body)
      return body === expression.body ? expression : { ...expression, body }
    }
    case "Let": {
      const definitions = expression.definitions
      let mappedDefs: Array<Defn> | undefined
      for (let index = 0; index < definitions.length; index++) {
        const mapped = shiftDefnAt(amount, cutoff + index, definitions[index])
        if (mapped !== definitions[index]) {
          if (mappedDefs === undefined) mappedDefs = definitions.slice()
          mappedDefs[index] = mapped
        }
      }
      const body = shiftAt(amount, cutoff + definitions.length, expression.body)
      return mappedDefs === undefined && body === expression.body
        ? expression
        : { ...expression, definitions: mappedDefs ?? definitions, body }
    }
    case "Sequent": {
      const sequent = shiftSequentAt(amount, cutoff, expression.sequent)
      return sequent === expression.sequent ? expression : { ...expression, sequent }
    }
    case "With":
    case "Dot":
    case "Parens": {
      const inner = shiftAt(amount, cutoff, expression.expression)
      return inner === expression.expression ? expression : { ...expression, expression: inner }
    }
    case "If": {
      const condition = shiftAt(amount, cutoff, expression.condition)
      const consequent = shiftAt(amount, cutoff, expression.consequent)
      const alternative = shiftAt(amount, cutoff, expression.alternative)
      return condition === expression.condition &&
          consequent === expression.consequent &&
          alternative === expression.alternative
        ? expression
        : { ...expression, condition, consequent, alternative }
    }
    case "List": {
      const items = shiftExprsAt(amount, cutoff, expression.items)
      return items === expression.items ? expression : { ...expression, items }
    }
    case "Quant":
    case "Fcn": {
      const bounds = shiftBoundDomains(amount, cutoff, expression.bounds)
      const body = shiftAt(amount, cutoff + expression.bounds.length, expression.body)
      return bounds === expression.bounds && body === expression.body
        ? expression
        : { ...expression, bounds, body }
    }
    case "Tquant": {
      const body = shiftAt(amount, cutoff + expression.names.length, expression.body)
      return body === expression.body ? expression : { ...expression, body }
    }
    case "Choose": {
      const domain = expression.domain && shiftAt(amount, cutoff, expression.domain)
      const body = shiftAt(amount, cutoff + 1, expression.body)
      return domain === expression.domain && body === expression.body
        ? expression
        : { ...expression, domain, body }
    }
    case "SetSt": {
      const domain = shiftAt(amount, cutoff, expression.domain)
      const body = shiftAt(amount, cutoff + 1, expression.body)
      return domain === expression.domain && body === expression.body
        ? expression
        : { ...expression, domain, body }
    }
    case "SetOf": {
      const bounds = shiftBoundDomains(amount, cutoff, expression.bounds)
      const element = shiftAt(amount, cutoff + expression.bounds.length, expression.element)
      return bounds === expression.bounds && element === expression.element
        ? expression
        : { ...expression, bounds, element }
    }
    case "SetEnum":
    case "Tuple": {
      const elements = shiftExprsAt(amount, cutoff, expression.elements)
      return elements === expression.elements ? expression : { ...expression, elements }
    }
    case "Arrow": {
      const domain = shiftAt(amount, cutoff, expression.domain)
      const range = shiftAt(amount, cutoff, expression.range)
      return domain === expression.domain && range === expression.range
        ? expression
        : { ...expression, domain, range }
    }
    case "FcnApp": {
      const target = shiftAt(amount, cutoff, expression.function)
      const args = shiftExprsAt(amount, cutoff, expression.args)
      return target === expression.function && args === expression.args
        ? expression
        : { ...expression, function: target, args }
    }
    case "Product": {
      const factors = shiftExprsAt(amount, cutoff, expression.factors)
      return factors === expression.factors ? expression : { ...expression, factors }
    }
    case "Rect":
    case "Record": {
      const fields = expression.fields
      let mappedFields: typeof fields | undefined
      for (let index = 0; index < fields.length; index++) {
        const field = fields[index]
        const value = shiftAt(amount, cutoff, field.value)
        if (value !== field.value) {
          if (mappedFields === undefined) mappedFields = fields.slice()
          mappedFields[index] = { name: field.name, value }
        }
      }
      return mappedFields === undefined ? expression : { ...expression, fields: mappedFields }
    }
    case "Except": {
      const target = shiftAt(amount, cutoff, expression.function)
      const specs = mapExceptSpecs(expression.specs, (inner) => shiftAt(amount, cutoff, inner))
      return target === expression.function && specs === expression.specs
        ? expression
        : { ...expression, function: target, specs }
    }
    case "Sub":
    case "Tsub":
    case "Fair": {
      const action = shiftAt(amount, cutoff, expression.action)
      const subscript = shiftAt(amount, cutoff, expression.subscript)
      return action === expression.action && subscript === expression.subscript
        ? expression
        : { ...expression, action, subscript }
    }
    case "Case": {
      const arms = expression.arms
      let mappedArms: typeof arms | undefined
      for (let index = 0; index < arms.length; index++) {
        const arm = arms[index]
        const condition = shiftAt(amount, cutoff, arm.condition)
        const body = shiftAt(amount, cutoff, arm.body)
        if (condition !== arm.condition || body !== arm.body) {
          if (mappedArms === undefined) mappedArms = arms.slice()
          mappedArms[index] = { condition, body }
        }
      }
      const other = expression.other && shiftAt(amount, cutoff, expression.other)
      return mappedArms === undefined && other === expression.other
        ? expression
        : { ...expression, arms: mappedArms ?? arms, other }
    }
  }
}

const substituteExprsAt = (
  substitution: Substitution,
  cutoff: number,
  expressions: Array<Expr>
): Array<Expr> => {
  let result: Array<Expr> | undefined
  for (let index = 0; index < expressions.length; index++) {
    const mapped = substituteExprAt(substitution, cutoff, expressions[index])
    if (mapped !== expressions[index]) {
      if (result === undefined) result = expressions.slice()
      result[index] = mapped
    }
  }
  return result ?? expressions
}

export const substituteExprs = (substitution: Substitution, expressions: Array<Expr>) => {
  if (substitution.kind === "Table" && substitution.isIdentity) return expressions
  if (substitution.kind === "Shift") {
    return substitution.amount === 0
      ? expressions
      : shiftExprsAt(substitution.amount, 0, expressions)
  }
  if (substitution.kind === "Bump" && substitution.rest.kind === "Shift") {
    return substitution.rest.amount === 0
      ? expressions
      : shiftExprsAt(substitution.rest.amount, substitution.amount, expressions)
  }
  return substituteExprsAt(substitution, 0, expressions)
}

export const normalizeApply = (operator: Expr, args: Array<Expr>): ExprCore => {
  if (operator.kind === "Lambda") {
    if (operator.params.length !== args.length) throw new TlaProofError("Arity mismatch")
    return stripProps(substituteExpr(consAll(args, shift(0)), operator.body))
  }
  if (operator.kind === "Apply") {
    return { kind: "Apply", operator: operator.operator, args: [...operator.args, ...args] }
  }
  return args.length === 0 ? stripProps(operator) : { kind: "Apply", operator, args }
}

export const substituteBounds = (
  substitution: Substitution,
  bounds: Array<Bound>
): [Substitution, Array<Bound>] => [
  bumpBy(bounds.length, substitution),
  substitution.kind === "Shift"
    ? substitution.amount === 0
      ? bounds
      : shiftBoundDomains(substitution.amount, 0, bounds)
    : substitution.kind === "Bump" && substitution.rest.kind === "Shift"
    ? substitution.rest.amount === 0
      ? bounds
      : shiftBoundDomains(substitution.rest.amount, substitution.amount, bounds)
    : substituteBoundDomains(substitution, 0, bounds)
]

const substituteDefnAt = (substitution: Substitution, cutoff: number, definition: Defn): Defn => {
  switch (definition.kind) {
    case "Recursive":
      return definition
    case "Operator":
    case "Bpragma": {
      const body = substituteExprAt(substitution, cutoff, definition.body)
      return body === definition.body ? definition : { ...definition, body }
    }
    case "Instance": {
      const innerCutoff = cutoff + definition.instance.args.length
      const subs = definition.instance.substitutions
      let mappedSubs: typeof subs | undefined
      for (let index = 0; index < subs.length; index++) {
        const entry = subs[index]
        const expression = substituteExprAt(substitution, innerCutoff, entry.expression)
        if (expression !== entry.expression) {
          if (mappedSubs === undefined) mappedSubs = subs.slice()
          mappedSubs[index] = { ...entry, expression }
        }
      }
      return mappedSubs === undefined
        ? definition
        : { ...definition, instance: { ...definition.instance, substitutions: mappedSubs } }
    }
  }
}

export const substituteDefn = (substitution: Substitution, definition: Defn): Defn =>
  isIdentitySubstitution(substitution) ? definition : substituteDefnAt(substitution, 0, definition)

const substituteHypAt = (substitution: Substitution, cutoff: number, hyp: Hyp): Hyp => {
  switch (hyp.kind) {
    case "Fresh": {
      if (hyp.domain === undefined) return hyp
      const domain = substituteExprAt(substitution, cutoff, hyp.domain)
      return domain === hyp.domain ? hyp : { ...hyp, domain }
    }
    case "Flex":
      return hyp
    case "Defn": {
      const definition = substituteDefnAt(substitution, cutoff, hyp.definition)
      return definition === hyp.definition ? hyp : { ...hyp, definition }
    }
    case "Fact": {
      const expression = substituteExprAt(substitution, cutoff, hyp.expression)
      return expression === hyp.expression ? hyp : { ...hyp, expression }
    }
  }
}

export const substituteHyp = (substitution: Substitution, hyp: Hyp): Hyp => {
  if (substitution.kind === "Table" && substitution.isIdentity) return hyp
  if (substitution.kind === "Shift") {
    return substitution.amount === 0 ? hyp : shiftHypAt(substitution.amount, 0, hyp)
  }
  if (substitution.kind === "Bump" && substitution.rest.kind === "Shift") {
    return substitution.rest.amount === 0
      ? hyp
      : shiftHypAt(substitution.rest.amount, substitution.amount, hyp)
  }
  return substituteHypAt(substitution, 0, hyp)
}

const substituteSequentAt = (
  substitution: Substitution,
  cutoff: number,
  sequent: Sequent
): Sequent => {
  const context = sequent.context
  let mappedContext: Array<Hyp> | undefined
  for (let index = 0; index < context.length; index++) {
    const mapped = substituteHypAt(substitution, cutoff + index, context[index])
    if (mapped !== context[index]) {
      if (mappedContext === undefined) mappedContext = context.slice()
      mappedContext[index] = mapped
    }
  }
  const active = substituteExprAt(substitution, cutoff + context.length, sequent.active)
  return mappedContext === undefined && active === sequent.active
    ? sequent
    : { context: mappedContext ?? context, active }
}

export const substituteSequent = (substitution: Substitution, sequent: Sequent): Sequent => {
  if (substitution.kind === "Table" && substitution.isIdentity) return sequent
  if (substitution.kind === "Shift") {
    return substitution.amount === 0 ? sequent : shiftSequentAt(substitution.amount, 0, sequent)
  }
  if (substitution.kind === "Bump" && substitution.rest.kind === "Shift") {
    return substitution.rest.amount === 0
      ? sequent
      : shiftSequentAt(substitution.rest.amount, substitution.amount, sequent)
  }
  return substituteSequentAt(substitution, 0, sequent)
}

const substituteExprAt = (substitution: Substitution, cutoff: number, expression: Expr): Expr => {
  switch (expression.kind) {
    case "Internal":
    case "Opaque":
    case "String":
    case "Num":
    case "At":
      return expression
    case "Ix":
      return applyIndexAt(substitution, cutoff, expression.index, expression)
    case "Apply": {
      const operator = substituteExprAt(substitution, cutoff, expression.operator)
      const args = substituteExprsAt(substitution, cutoff, expression.args)
      if (operator.kind !== "Lambda" && operator.kind !== "Apply" && args.length > 0) {
        return operator === expression.operator && args === expression.args
          ? expression
          : { ...expression, operator, args }
      }
      return placeAt(normalizeApply(operator, args), expression)
    }
    case "Bang": {
      const inner = substituteExprAt(substitution, cutoff, expression.expression)
      const selectors = expression.selectors
      let mappedSelectors: typeof selectors | undefined
      for (let index = 0; index < selectors.length; index++) {
        const mapped = mapSelectorArgs(selectors[index], (argument) => substituteExprAt(substitution, cutoff, argument))
        if (mapped !== selectors[index]) {
          if (mappedSelectors === undefined) mappedSelectors = selectors.slice()
          mappedSelectors[index] = mapped
        }
      }
      return inner === expression.expression && mappedSelectors === undefined
        ? expression
        : { ...expression, expression: inner, selectors: mappedSelectors ?? selectors }
    }
    case "Lambda": {
      const body = substituteExprAt(
        substitution,
        cutoff + expression.params.length,
        expression.body
      )
      return body === expression.body ? expression : { ...expression, body }
    }
    case "Let": {
      const definitions = expression.definitions
      let mappedDefs: Array<Defn> | undefined
      for (let index = 0; index < definitions.length; index++) {
        const mapped = substituteDefnAt(substitution, cutoff + index, definitions[index])
        if (mapped !== definitions[index]) {
          if (mappedDefs === undefined) mappedDefs = definitions.slice()
          mappedDefs[index] = mapped
        }
      }
      const body = substituteExprAt(substitution, cutoff + definitions.length, expression.body)
      return mappedDefs === undefined && body === expression.body
        ? expression
        : { ...expression, definitions: mappedDefs ?? definitions, body }
    }
    case "Sequent": {
      const sequent = substituteSequentAt(substitution, cutoff, expression.sequent)
      return sequent === expression.sequent ? expression : { ...expression, sequent }
    }
    case "With":
    case "Dot":
    case "Parens": {
      const inner = substituteExprAt(substitution, cutoff, expression.expression)
      return inner === expression.expression ? expression : { ...expression, expression: inner }
    }
    case "If": {
      const condition = substituteExprAt(substitution, cutoff, expression.condition)
      const consequent = substituteExprAt(substitution, cutoff, expression.consequent)
      const alternative = substituteExprAt(substitution, cutoff, expression.alternative)
      return condition === expression.condition &&
          consequent === expression.consequent &&
          alternative === expression.alternative
        ? expression
        : { ...expression, condition, consequent, alternative }
    }
    case "List": {
      const items = substituteExprsAt(substitution, cutoff, expression.items)
      return items === expression.items ? expression : { ...expression, items }
    }
    case "Quant":
    case "Fcn": {
      const bounds = substituteBoundDomains(substitution, cutoff, expression.bounds)
      const body = substituteExprAt(
        substitution,
        cutoff + expression.bounds.length,
        expression.body
      )
      return bounds === expression.bounds && body === expression.body
        ? expression
        : { ...expression, bounds, body }
    }
    case "Tquant": {
      const body = substituteExprAt(
        substitution,
        cutoff + expression.names.length,
        expression.body
      )
      return body === expression.body ? expression : { ...expression, body }
    }
    case "Choose": {
      const domain = expression.domain && substituteExprAt(substitution, cutoff, expression.domain)
      const body = substituteExprAt(substitution, cutoff + 1, expression.body)
      return domain === expression.domain && body === expression.body
        ? expression
        : { ...expression, domain, body }
    }
    case "SetSt": {
      const domain = substituteExprAt(substitution, cutoff, expression.domain)
      const body = substituteExprAt(substitution, cutoff + 1, expression.body)
      return domain === expression.domain && body === expression.body
        ? expression
        : { ...expression, domain, body }
    }
    case "SetOf": {
      const bounds = substituteBoundDomains(substitution, cutoff, expression.bounds)
      const element = substituteExprAt(
        substitution,
        cutoff + expression.bounds.length,
        expression.element
      )
      return bounds === expression.bounds && element === expression.element
        ? expression
        : { ...expression, bounds, element }
    }
    case "SetEnum":
    case "Tuple": {
      const elements = substituteExprsAt(substitution, cutoff, expression.elements)
      return elements === expression.elements ? expression : { ...expression, elements }
    }
    case "Arrow": {
      const domain = substituteExprAt(substitution, cutoff, expression.domain)
      const range = substituteExprAt(substitution, cutoff, expression.range)
      return domain === expression.domain && range === expression.range
        ? expression
        : { ...expression, domain, range }
    }
    case "FcnApp": {
      const target = substituteExprAt(substitution, cutoff, expression.function)
      const args = substituteExprsAt(substitution, cutoff, expression.args)
      return target === expression.function && args === expression.args
        ? expression
        : { ...expression, function: target, args }
    }
    case "Product": {
      const factors = substituteExprsAt(substitution, cutoff, expression.factors)
      return factors === expression.factors ? expression : { ...expression, factors }
    }
    case "Rect":
    case "Record": {
      const fields = expression.fields
      let mappedFields: typeof fields | undefined
      for (let index = 0; index < fields.length; index++) {
        const field = fields[index]
        const value = substituteExprAt(substitution, cutoff, field.value)
        if (value !== field.value) {
          if (mappedFields === undefined) mappedFields = fields.slice()
          mappedFields[index] = { name: field.name, value }
        }
      }
      return mappedFields === undefined ? expression : { ...expression, fields: mappedFields }
    }
    case "Except": {
      const target = substituteExprAt(substitution, cutoff, expression.function)
      const specs = mapExceptSpecs(expression.specs, (inner) => substituteExprAt(substitution, cutoff, inner))
      return target === expression.function && specs === expression.specs
        ? expression
        : { ...expression, function: target, specs }
    }
    case "Sub":
    case "Tsub":
    case "Fair": {
      const action = substituteExprAt(substitution, cutoff, expression.action)
      const subscript = substituteExprAt(substitution, cutoff, expression.subscript)
      return action === expression.action && subscript === expression.subscript
        ? expression
        : { ...expression, action, subscript }
    }
    case "Case": {
      const arms = expression.arms
      let mappedArms: typeof arms | undefined
      for (let index = 0; index < arms.length; index++) {
        const arm = arms[index]
        const condition = substituteExprAt(substitution, cutoff, arm.condition)
        const body = substituteExprAt(substitution, cutoff, arm.body)
        if (condition !== arm.condition || body !== arm.body) {
          if (mappedArms === undefined) mappedArms = arms.slice()
          mappedArms[index] = { condition, body }
        }
      }
      const other = expression.other && substituteExprAt(substitution, cutoff, expression.other)
      return mappedArms === undefined && other === expression.other
        ? expression
        : { ...expression, arms: mappedArms ?? arms, other }
    }
  }
}

export const substituteExpr = (substitution: Substitution, expression: Expr): Expr => {
  if (substitution.kind === "Table" && substitution.isIdentity) return expression
  if (substitution.kind === "Shift") {
    return substitution.amount === 0 ? expression : shiftAt(substitution.amount, 0, expression)
  }
  if (substitution.kind === "Bump" && substitution.rest.kind === "Shift") {
    return substitution.rest.amount === 0
      ? expression
      : shiftAt(substitution.rest.amount, substitution.amount, expression)
  }
  return substituteExprAt(substitution, 0, expression)
}

export const shiftExpr = (amount: number, expression: Expr) =>
  amount === 0 ? expression : shiftAt(amount, 0, expression)
