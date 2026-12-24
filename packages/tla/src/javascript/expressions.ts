import type { Bound, BoundPattern, Definition, Expression } from "../checker/ast.ts"
export const getPatternNames = (pattern: BoundPattern) => pattern.kind === "Name" ? [pattern.name] : pattern.names

export const getBoundNames = (bounds: ReadonlyArray<Bound>) => bounds.flatMap((bound) => getPatternNames(bound.pattern))

export const addNames = (bound: ReadonlySet<string>, names: ReadonlyArray<string>) =>
  names.length === 0 ? bound : new Set([...bound, ...names])

const collectReferences = (
  expression: Expression,
  bound: ReadonlySet<string>,
  found: Set<string>
): void => {
  const visit = (inner: Expression) => collectReferences(inner, bound, found)
  const visitBounds = (bounds: ReadonlyArray<Bound>) => {
    for (const item of bounds) visit(item.set)
  }
  switch (expression.kind) {
    case "Number":
    case "Decimal":
    case "String":
    case "ExceptAt":
      return
    case "Identifier":
      if (!bound.has(expression.name)) found.add(expression.name)
      return
    case "Apply":
      if (!bound.has(expression.operator)) found.add(expression.operator)
      for (const argument of expression.args) visit(argument)
      return
    case "OperatorReference":
      if (!bound.has(expression.operator)) found.add(expression.operator)
      return
    case "Lambda":
      collectReferences(expression.body, addNames(bound, expression.params), found)
      return
    case "And":
    case "Or":
      for (const operand of expression.operands) visit(operand)
      return
    case "Prime":
    case "Unchanged":
    case "Enabled":
    case "Always":
    case "Eventually":
    case "Selection":
      visit(expression.expression)
      return
    case "If":
      visit(expression.condition)
      visit(expression.consequent)
      visit(expression.alternative)
      return
    case "Case":
      for (const arm of expression.arms) {
        visit(arm.condition)
        visit(arm.body)
      }
      if (expression.other !== undefined) visit(expression.other)
      return
    case "Let": {
      const inner = addNames(
        bound,
        expression.definitions.map((definition) => definition.name)
      )
      for (const definition of expression.definitions) {
        collectDefinitionReferences(definition, inner, found)
      }
      collectReferences(expression.body, inner, found)
      return
    }
    case "Forall":
    case "Exists":
      visitBounds(expression.bounds)
      collectReferences(expression.body, addNames(bound, getBoundNames(expression.bounds)), found)
      return
    case "UnboundedQuantifier":
      collectReferences(expression.body, addNames(bound, expression.names), found)
      return
    case "Choose":
      if (expression.set !== undefined) visit(expression.set)
      collectReferences(
        expression.body,
        addNames(bound, getPatternNames(expression.pattern)),
        found
      )
      return
    case "SetEnumeration":
    case "Tuple":
      for (const element of expression.elements) visit(element)
      return
    case "SetFilter":
      visit(expression.bound.set)
      collectReferences(
        expression.predicate,
        addNames(bound, getPatternNames(expression.bound.pattern)),
        found
      )
      return
    case "SetMap":
      visitBounds(expression.bounds)
      collectReferences(
        expression.expression,
        addNames(bound, getBoundNames(expression.bounds)),
        found
      )
      return
    case "FunctionConstruction":
      visitBounds(expression.bounds)
      collectReferences(expression.body, addNames(bound, getBoundNames(expression.bounds)), found)
      return
    case "FunctionSet":
      visit(expression.domain)
      visit(expression.range)
      return
    case "Record":
    case "RecordSet":
      for (const field of expression.fields) visit(field.value)
      return
    case "Except":
      visit(expression.function)
      for (const update of expression.updates) {
        for (const step of update.path) {
          if (step.kind === "Index") { for (const argument of step.args) visit(argument) }
        }
        visit(update.value)
      }
      return
    case "EnabledVariable":
      visit(expression.substitution)
      return
    case "FunctionApplication":
      visit(expression.function)
      for (const argument of expression.args) visit(argument)
      return
    case "Bracket":
      for (const argument of expression.args) visit(argument)
      return
    case "FieldAccess":
      visit(expression.record)
      return
    case "Product":
      for (const factor of expression.factors) visit(factor)
      return
    case "BoxAction":
    case "AngleAction":
      visit(expression.action)
      visit(expression.subscript)
      return
    case "WeakFairness":
    case "StrongFairness":
      visit(expression.subscript)
      visit(expression.action)
      return
    case "Label":
      collectReferences(expression.body, addNames(bound, expression.params), found)
      return
    case "Subexpression":
      for (const selector of expression.selectors) {
        if (selector.kind === "Name") found.add(selector.name)
        if (selector.kind === "Name" || selector.kind === "Bound") {
          for (const argument of selector.args) visit(argument)
        }
      }
      return
  }
}

export const collectDefinitionReferences = (
  definition: Definition,
  bound: ReadonlySet<string>,
  found: Set<string>
) => {
  if (definition.kind === "Function") {
    for (const item of definition.bounds) collectReferences(item.set, bound, found)
    collectReferences(definition.body, addNames(bound, getBoundNames(definition.bounds)), found)
    return
  }
  collectReferences(
    definition.body,
    addNames(
      bound,
      definition.params.map((param) => param.name)
    ),
    found
  )
}

export const mapBounds = (bounds: ReadonlyArray<Bound>, map: (expression: Expression) => Expression) =>
  bounds.map((item) => ({ ...item, set: map(item.set) }))

export const mapChildren = (
  expression: Expression,
  map: (expression: Expression) => Expression
): Expression => {
  switch (expression.kind) {
    case "Number":
    case "Decimal":
    case "String":
    case "ExceptAt":
    case "Identifier":
    case "OperatorReference":
      return expression
    case "Apply":
      return { ...expression, args: expression.args.map(map) }
    case "Lambda":
      return { ...expression, body: map(expression.body) }
    case "And":
    case "Or":
      return { ...expression, operands: expression.operands.map(map) }
    case "Prime":
    case "Unchanged":
    case "Enabled":
    case "Always":
    case "Eventually":
    case "Selection":
      return { ...expression, expression: map(expression.expression) }
    case "If":
      return {
        ...expression,
        condition: map(expression.condition),
        consequent: map(expression.consequent),
        alternative: map(expression.alternative)
      }
    case "Case":
      return {
        ...expression,
        arms: expression.arms.map((arm) => ({
          ...arm,
          condition: map(arm.condition),
          body: map(arm.body)
        })),
        other: expression.other === undefined ? undefined : map(expression.other)
      }
    case "Let":
      return {
        ...expression,
        definitions: expression.definitions.map((definition) =>
          definition.kind === "Function"
            ? {
              ...definition,
              bounds: mapBounds(definition.bounds, map),
              body: map(definition.body)
            }
            : { ...definition, body: map(definition.body) }
        ),
        body: map(expression.body)
      }
    case "Forall":
    case "Exists":
      return {
        ...expression,
        bounds: mapBounds(expression.bounds, map),
        body: map(expression.body)
      }
    case "UnboundedQuantifier":
    case "Label":
      return { ...expression, body: map(expression.body) }
    case "Choose":
      return {
        ...expression,
        set: expression.set === undefined ? undefined : map(expression.set),
        body: map(expression.body)
      }
    case "SetEnumeration":
    case "Tuple":
      return { ...expression, elements: expression.elements.map(map) }
    case "SetFilter":
      return {
        ...expression,
        bound: { ...expression.bound, set: map(expression.bound.set) },
        predicate: map(expression.predicate)
      }
    case "SetMap":
      return {
        ...expression,
        bounds: mapBounds(expression.bounds, map),
        expression: map(expression.expression)
      }
    case "FunctionConstruction":
      return {
        ...expression,
        bounds: mapBounds(expression.bounds, map),
        body: map(expression.body)
      }
    case "FunctionSet":
      return { ...expression, domain: map(expression.domain), range: map(expression.range) }
    case "Record":
    case "RecordSet":
      return {
        ...expression,
        fields: expression.fields.map((field) => ({ ...field, value: map(field.value) }))
      }
    case "Except":
      return {
        ...expression,
        function: map(expression.function),
        updates: expression.updates.map((update) => ({
          ...update,
          path: update.path.map((step) => step.kind === "Index" ? { ...step, args: step.args.map(map) } : step),
          value: map(update.value)
        }))
      }
    case "EnabledVariable":
      return { ...expression, substitution: map(expression.substitution) }
    case "FunctionApplication":
      return { ...expression, function: map(expression.function), args: expression.args.map(map) }
    case "Bracket":
      return { ...expression, args: expression.args.map(map) }
    case "FieldAccess":
      return { ...expression, record: map(expression.record) }
    case "Product":
      return { ...expression, factors: expression.factors.map(map) }
    case "BoxAction":
    case "AngleAction":
      return {
        ...expression,
        action: map(expression.action),
        subscript: map(expression.subscript)
      }
    case "WeakFairness":
    case "StrongFairness":
      return {
        ...expression,
        subscript: map(expression.subscript),
        action: map(expression.action)
      }
    case "Subexpression":
      return expression
  }
}

export const mapExpression = (
  expression: Expression,
  rewrite: (expression: Expression) => Expression
): Expression => rewrite(mapChildren(expression, (inner) => mapExpression(inner, rewrite)))

export const substituteIdentifiers = (
  expression: Expression,
  substitution: ReadonlyMap<string, Expression>
) => mapExpression(expression, (inner) => inner.kind === "Identifier" ? (substitution.get(inner.name) ?? inner) : inner)

export const getExpressionReferences = (expression: Expression) => {
  const found = new Set<string>()
  collectReferences(expression, new Set(), found)
  return found
}
