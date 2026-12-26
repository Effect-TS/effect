import { TlapmBugError } from "../errors.ts"
import type { OldMethod, PragmaSetting } from "./pragma.ts"

export interface Locus {
  file: string
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export interface ObligationWarning {
  text: string
  channel: "toolbox" | "toolboxOnly" | "stderr" | "stdout" | "error"
  locus?: Locus | undefined
}

export type Warn = (warning: ObligationWarning) => void

export const getLocusStart = (locus: Locus) => `line ${locus.startLine}, character ${locus.startColumn}`

export const getLocusPosition = (locus: Locus) => {
  const end = locus.endColumn - 1
  if (locus.startLine !== locus.endLine) {
    return `line ${locus.startLine}, character ${locus.startColumn} to line ${locus.endLine}, character ${end}`
  }
  return locus.startColumn >= end
    ? getLocusStart(locus)
    : `line ${locus.startLine}, characters ${locus.startColumn}-${end}`
}

export const getLocusText = (locus: Locus) => `File ${JSON.stringify(locus.file)}, ${getLocusPosition(locus)}`

export const getLocationText = (locus: Locus | undefined) => locus ? getLocusText(locus) : "<unknown location>"

export const getAtPrefix = (locus: Locus | undefined) => `${getLocationText(locus)}:\n`

export const getErrorNote = (locus: Locus | undefined, message: string): ObligationWarning => ({
  text: `${getAtPrefix(locus)}Error: ${message}`,
  channel: "stderr"
})

export const getErrorSetting = (locus: Locus | undefined, message: string): ObligationWarning => ({
  text: message,
  channel: "error",
  locus
})

export const warnError = (onWarning: Warn, locus: Locus | undefined, message: string) => {
  onWarning(getErrorNote(locus, message))
  onWarning(getErrorSetting(locus, message))
}

export const getLocusPrefix = (locus: Locus | undefined) => locus ? `${getLocusText(locus)} :\n` : ""

export type Builtin =
  | "TRUE"
  | "FALSE"
  | "Implies"
  | "Equiv"
  | "Conj"
  | "Disj"
  | "Neg"
  | "Eq"
  | "Neq"
  | "STRING"
  | "BOOLEAN"
  | "SUBSET"
  | "UNION"
  | "DOMAIN"
  | "Subseteq"
  | "Mem"
  | "Notmem"
  | "Setminus"
  | "Cap"
  | "Cup"
  | "Prime"
  | "StrongPrime"
  | "Leadsto"
  | "ENABLED"
  | "UNCHANGED"
  | "Cdot"
  | "Actplus"
  | "BoxTrue"
  | "BoxFalse"
  | "Diamond"
  | "Nat"
  | "Int"
  | "Real"
  | "Plus"
  | "Minus"
  | "Uminus"
  | "Times"
  | "Ratio"
  | "Quotient"
  | "Remainder"
  | "Exp"
  | "Infinity"
  | "Lteq"
  | "Lt"
  | "Gteq"
  | "Gt"
  | "Divides"
  | "Range"
  | "Seq"
  | "Len"
  | "BSeq"
  | "Cat"
  | "Append"
  | "Head"
  | "Tail"
  | "SubSeq"
  | "SelectSeq"
  | "OneArg"
  | "Extend"
  | "Print"
  | "PrintT"
  | "Assert"
  | "JavaTime"
  | "TLCGet"
  | "TLCSet"
  | "Permutations"
  | "SortSeq"
  | "RandomElement"
  | "Any"
  | "ToString"
  | "Unprimable"
  | "Irregular"

export type Shape = number

export type Level = "Constant" | "State" | "Action" | "Temporal" | "Unknown"

export type BoundDomain =
  | { kind: "NoDomain" }
  | { kind: "Domain"; expression: Expr }
  | { kind: "Ditto" }

export interface Bound {
  name: string
  level: Level
  domain: BoundDomain
  location?: Locus | undefined
}

export type Selector =
  | { kind: "Down" }
  | { kind: "Number"; value: number }
  | { kind: "Left" }
  | { kind: "Right" }
  | { kind: "At" }
  | { kind: "Instance"; args: Array<Expr> }
  | { kind: "Label"; label: string; args: Array<Expr> }

export type ExceptPoint = { kind: "Dot"; field: string } | { kind: "Apply"; expression: Expr }

interface ExceptSpec {
  trail: Array<ExceptPoint>
  value: Expr
}

export type ParenForm =
  | { kind: "Syntax" }
  | { kind: "Nlabel"; label: string; names: Array<string>; location?: Locus | undefined }
  | { kind: "Xlabel"; label: string; indices: Array<{ name: string; index: number }> }

export interface Param {
  name: string
  shape: Shape
  location?: Locus | undefined
}

interface ExprProps {
  location?: Locus | undefined
  isAtomic?: boolean | undefined
}

export type Expr = ExprCore & ExprProps

export type ExprCore =
  | { kind: "Ix"; index: number }
  | { kind: "Opaque"; name: string }
  | { kind: "Internal"; builtin: Builtin }
  | { kind: "Lambda"; params: Array<Param>; body: Expr }
  | { kind: "Sequent"; sequent: Sequent }
  | { kind: "Bang"; expression: Expr; selectors: Array<Selector> }
  | { kind: "Apply"; operator: Expr; args: Array<Expr> }
  | { kind: "With"; expression: Expr; method: OldMethod }
  | { kind: "If"; condition: Expr; consequent: Expr; alternative: Expr }
  | { kind: "List"; bullet: "And" | "Or" | "Refs"; items: Array<Expr> }
  | { kind: "Let"; definitions: Array<Defn>; body: Expr }
  | { kind: "Quant"; quantifier: "Forall" | "Exists"; bounds: Array<Bound>; body: Expr }
  | { kind: "Tquant"; quantifier: "Forall" | "Exists"; names: Array<string>; body: Expr }
  | { kind: "Choose"; name: string; domain: Expr | undefined; body: Expr }
  | { kind: "SetSt"; name: string; domain: Expr; body: Expr }
  | { kind: "SetOf"; element: Expr; bounds: Array<Bound> }
  | { kind: "SetEnum"; elements: Array<Expr> }
  | { kind: "Product"; factors: Array<Expr> }
  | { kind: "Tuple"; elements: Array<Expr> }
  | { kind: "Fcn"; bounds: Array<Bound>; body: Expr }
  | { kind: "FcnApp"; function: Expr; args: Array<Expr> }
  | { kind: "Arrow"; domain: Expr; range: Expr }
  | { kind: "Rect"; fields: Array<Field> }
  | { kind: "Record"; fields: Array<Field> }
  | { kind: "Except"; function: Expr; specs: Array<ExceptSpec> }
  | { kind: "Dot"; expression: Expr; field: string }
  | { kind: "Sub"; modal: "Box" | "Dia"; action: Expr; subscript: Expr }
  | { kind: "Tsub"; modal: "Box" | "Dia"; action: Expr; subscript: Expr }
  | { kind: "Fair"; fairness: "Weak" | "Strong"; subscript: Expr; action: Expr }
  | { kind: "Case"; arms: Array<{ condition: Expr; body: Expr }>; other: Expr | undefined }
  | { kind: "String"; value: string }
  | { kind: "Num"; integer: string; fraction: string }
  | { kind: "At"; isExcept: boolean }
  | { kind: "Parens"; expression: Expr; form: ParenForm }

export interface Field {
  name: string
  value: Expr
}

export interface InstanceDefinition {
  args: Array<string>
  module: string
  substitutions: Array<{ name: string; expression: Expr; location?: Locus | undefined }>
  location?: Locus | undefined
  instanceLocation?: Locus | undefined
}

export type Defn = DefnCore & { location?: Locus | undefined }

type DefnCore =
  | { kind: "Recursive"; name: string; shape: Shape }
  | { kind: "Operator"; name: string; body: Expr; shouldBindSelf?: true | undefined }
  | { kind: "Instance"; name: string; instance: InstanceDefinition }
  | { kind: "Bpragma"; name: string; body: Expr; methods: Array<Array<PragmaSetting>> }

export type Visibility = "Visible" | "Hidden"

export type Time = "Now" | "Always"

export type WhereDefined = "Builtin" | "User" | { kind: "Proof"; time: Time }

export type Hyp = HypCore & { location?: Locus | undefined }

type HypCore =
  | {
    kind: "Fresh"
    name: string
    shape: Shape
    level: Level
    domain: Expr | undefined
    domainVisibility: Visibility
  }
  | { kind: "Flex"; name: string }
  | {
    kind: "Defn"
    definition: Defn
    whereDefined: WhereDefined
    visibility: Visibility
    isLocal: boolean
    isConstnessUnset?: boolean | undefined
  }
  | { kind: "Fact"; expression: Expr; visibility: Visibility; time: Time; useLocation?: Locus | undefined }

export interface Sequent {
  context: Array<Hyp>
  active: Expr
}

export const placeAt = (core: ExprCore, from: ExprProps): Expr => {
  if (core === from) return core
  if (from.location !== undefined) {
    return from.isAtomic
      ? { ...core, location: from.location, isAtomic: true }
      : { ...core, location: from.location }
  }
  return from.isAtomic ? { ...core, isAtomic: true } : core
}

export const AT_NOWHERE: Expr = { kind: "At", isExcept: false }

export const getTrue = (from: ExprProps) => placeAt({ kind: "Internal", builtin: "TRUE" }, from)

export const getCitedDefinition = (context: Array<Hyp>, index: number, expression: Expr) => {
  const operator = expression.kind === "Apply" ? expression.operator : expression
  if (operator.kind !== "Ix" || operator.index < 1) return undefined
  const target = context[index - operator.index]
  return target?.kind === "Defn" ? target : undefined
}

export const getHypName = (hyp: Hyp) => {
  switch (hyp.kind) {
    case "Fresh":
    case "Flex":
      return hyp.name
    case "Defn":
      return hyp.definition.name
    case "Fact":
      return undefined
  }
}

export const isBuiltinApply = (
  expression: Expr,
  builtin: Builtin
): expression is Extract<Expr, { kind: "Apply" }> =>
  expression.kind === "Apply" &&
  expression.operator.kind === "Internal" &&
  expression.operator.builtin === builtin

export const applyBuiltin = (builtin: Builtin, args: Array<Expr>, from: ExprProps): Expr =>
  placeAt({ kind: "Apply", operator: placeAt({ kind: "Internal", builtin }, from), args }, from)

export const exprifySequent = (sequent: Sequent): ExprCore =>
  sequent.context.length === 0 ? sequent.active : { kind: "Sequent", sequent }

export interface LevelInfo {
  level: number
  weights: Array<boolean>
  params: Set<string>
}

export interface Scope {
  hyp: Hyp
  rest: Scope | undefined
  skip: Scope | undefined
  skipStep: number
  size: number
  name: string | undefined
  nextNamed: Scope | undefined
  namedCount: number
  nameMap: Map<string, Scope> | undefined
  hypLevel: LevelInfo | undefined
}

export const adjoin = (scope: Scope | undefined, hyp: Hyp): Scope => {
  const name = getHypName(hyp)
  if (scope === undefined) {
    return {
      hyp,
      rest: undefined,
      skip: undefined,
      skipStep: 0,
      size: 1,
      name,
      nextNamed: undefined,
      namedCount: name !== undefined ? 1 : 0,
      nameMap: undefined,
      hypLevel: undefined
    }
  }
  const mid = scope.skip
  const isJumpable = mid !== undefined && mid.skip !== undefined && scope.skipStep === mid.skipStep
  return {
    hyp,
    rest: scope,
    skip: isJumpable ? mid.skip : scope,
    skipStep: isJumpable ? 1 + 2 * scope.skipStep : 1,
    size: scope.size + 1,
    name,
    nextNamed: scope.name !== undefined ? scope : scope.nextNamed,
    namedCount: scope.namedCount + (name !== undefined ? 1 : 0),
    nameMap: undefined,
    hypLevel: undefined
  }
}

export const adjoinAll = (scope: Scope | undefined, hyps: Array<Hyp>) => hyps.reduce<Scope | undefined>(adjoin, scope)

export const getScopeHyps = (scope: Scope | undefined): Array<Hyp> => {
  const hyps: Array<Hyp> = []
  hyps.length = scope?.size ?? 0
  for (let current = scope; current; current = current.rest) hyps[current.size - 1] = current.hyp
  return hyps
}

const getNameMap = (checkpoint: Scope): Map<string, Scope> => {
  if (checkpoint.nameMap !== undefined) return checkpoint.nameMap
  const chain: Array<Scope> = []
  let cur: Scope | undefined = checkpoint
  while (cur !== undefined && (cur === checkpoint || (cur.namedCount & 31) !== 0)) {
    chain.push(cur)
    cur = cur.nextNamed
  }
  const map = cur !== undefined ? new Map(getNameMap(cur)) : new Map<string, Scope>()
  for (let i = chain.length - 1; i >= 0; i--) {
    const node = chain[i]
    if (node.name !== undefined) map.set(node.name, node)
  }
  checkpoint.nameMap = map
  return map
}

export const findNamed = (scope: Scope | undefined, name: string) => {
  if (scope === undefined) return undefined
  const size = scope.size
  let current: Scope | undefined = scope.name !== undefined ? scope : scope.nextNamed
  while (current !== undefined) {
    if (current.name === name) return { depth: size - current.size, hyp: current.hyp }
    if ((current.namedCount & 31) === 0) {
      const hit = getNameMap(current).get(name)
      return hit === undefined ? undefined : { depth: size - hit.size, hyp: hit.hyp }
    }
    current = current.nextNamed
  }
  return undefined
}

export const getScopeAt = (scope: Scope | undefined, depth: number) => {
  let current = scope
  let remaining = depth
  while (remaining > 0 && current !== undefined) {
    if (current.skip !== undefined && remaining >= current.skipStep) {
      remaining -= current.skipStep
      current = current.skip
    } else {
      remaining--
      current = current.rest
    }
  }
  return current
}

export const getHyp = (scope: Scope | undefined, index: number) => {
  const hyp = getScopeAt(scope, index - 1)?.hyp
  if (!hyp) throw new TlapmBugError()
  return hyp
}

export const mapAccumulate = <State, Item, Result>(
  state: State,
  items: Array<Item>,
  step: (state: State, item: Item) => [State, Result]
): [State, Array<Result>] => {
  const results: Array<Result> = []
  const final = items.reduce((current, item) => {
    const [next, result] = step(current, item)
    results.push(result)
    return next
  }, state)
  return [final, results]
}

export const createContextMap = <State>(
  initial: State,
  step: (state: State, input: Hyp, key: Hyp) => [State, Hyp | undefined]
) => {
  let lastKeys: ReadonlyArray<Hyp> = []
  let lastStates: Array<State> = []
  let lastHyps: Array<Hyp | undefined> = []
  return (keys: Array<Hyp>, inputs = keys) => {
    const count = keys.length
    const shared = Math.min(count, lastKeys.length)
    let kept = 0
    while (kept < shared && keys[kept] === lastKeys[kept]) kept++
    const states: Array<State> = []
    const hyps: Array<Hyp | undefined> = []
    states.length = count
    hyps.length = count
    const context: Array<Hyp> = []
    let state = initial
    for (let index = 0; index < count; index++) {
      let hyp: Hyp | undefined
      if (index < kept) {
        state = lastStates[index]
        hyp = lastHyps[index]
      } else {
        const mapped = step(state, inputs[index], keys[index])
        state = mapped[0]
        hyp = mapped[1]
      }
      states[index] = state
      hyps[index] = hyp
      if (hyp !== undefined) context.push(hyp)
    }
    lastKeys = keys
    lastStates = states
    lastHyps = hyps
    return { state, context }
  }
}

export const getFresh = (name: string, level: Level, shape = 0): Hyp => ({
  kind: "Fresh",
  name,
  shape,
  level,
  domain: undefined,
  domainVisibility: "Visible"
})

export const getBoundedFresh = (name: string, domain: Expr): Hyp => ({
  kind: "Fresh",
  name,
  shape: 0,
  level: "Constant",
  domain,
  domainVisibility: "Visible"
})

export const getFact = (
  expression: Expr,
  visibility: Visibility,
  time: Time,
  location: Locus | undefined
) => ({ kind: "Fact", expression, visibility, time, location }) satisfies Hyp

export const getDefinitionHyp = (
  definition: Defn,
  whereDefined: WhereDefined,
  visibility: Visibility,
  isLocal: boolean,
  location: Locus | undefined
) => ({ kind: "Defn", definition, whereDefined, visibility, isLocal, location }) satisfies Hyp

export const getBoundFresh = (bound: Bound) => getFresh(bound.name, bound.level)

export const getParamFresh = (param: Param) => getFresh(param.name, "Unknown", param.shape)

export const getLocalDefn = (definition: Defn) =>
  ({
    kind: "Defn",
    definition,
    whereDefined: "User",
    visibility: "Visible",
    isLocal: true
  }) satisfies Hyp

export const stripProps = (expression: Expr): ExprCore => {
  if (!expression.location && !expression.isAtomic) return expression
  const { location: _location, isAtomic: _isAtomic, ...core } = expression
  return core
}

export const mapBoundDomains = (bounds: Array<Bound>, map: (domain: Expr) => Expr): Array<Bound> => {
  let result: Array<Bound> | undefined
  for (let index = 0; index < bounds.length; index++) {
    const bound = bounds[index]
    if (bound.domain.kind === "Domain") {
      const mapped = map(bound.domain.expression)
      if (mapped !== bound.domain.expression) {
        if (result === undefined) result = bounds.slice()
        result[index] = { ...bound, domain: { kind: "Domain", expression: mapped } }
      }
    }
  }
  return result ?? bounds
}

export const mapSelectorArgs = (selector: Selector, map: (arg: Expr) => Expr): Selector => {
  if (selector.kind !== "Instance" && selector.kind !== "Label") return selector
  const args = selector.args
  let result: Array<Expr> | undefined
  for (let index = 0; index < args.length; index++) {
    const mapped = map(args[index])
    if (mapped !== args[index]) {
      if (result === undefined) result = args.slice()
      result[index] = mapped
    }
  }
  return result === undefined ? selector : { ...selector, args: result }
}

export const mapExceptSpecs = (specs: Array<ExceptSpec>, map: (inner: Expr) => Expr): Array<ExceptSpec> => {
  let result: Array<ExceptSpec> | undefined
  for (let index = 0; index < specs.length; index++) {
    const spec = specs[index]
    const value = map(spec.value)
    const trail = spec.trail
    let mappedTrail: Array<ExceptPoint> | undefined
    for (let pointIndex = 0; pointIndex < trail.length; pointIndex++) {
      const point = trail[pointIndex]
      if (point.kind === "Apply") {
        const mapped = map(point.expression)
        if (mapped !== point.expression) {
          if (mappedTrail === undefined) mappedTrail = trail.slice()
          mappedTrail[pointIndex] = { kind: "Apply", expression: mapped }
        }
      }
    }
    if (value !== spec.value || mappedTrail !== undefined) {
      if (result === undefined) result = specs.slice()
      result[index] = { trail: mappedTrail ?? trail, value }
    }
  }
  return result ?? specs
}

export const mapDefnBody = (definition: Defn, map: (body: Expr) => Expr): Defn => {
  if (definition.kind !== "Operator" && definition.kind !== "Bpragma") return definition
  const body = map(definition.body)
  return body === definition.body ? definition : { ...definition, body }
}

export const mapHyp = (hyp: Hyp, map: (inner: Expr) => Expr, hyps: "visible" | "all"): Hyp => {
  if (hyp.kind === "Fresh") {
    if (!hyp.domain) return hyp
    const domain = map(hyp.domain)
    return domain === hyp.domain ? hyp : { ...hyp, domain }
  }
  if (hyp.kind === "Flex" || (hyps === "visible" && hyp.visibility === "Hidden")) return hyp
  if (hyp.kind === "Defn") {
    const definition = mapDefnBody(hyp.definition, map)
    return definition === hyp.definition ? hyp : { ...hyp, definition }
  }
  const expression = map(hyp.expression)
  return expression === hyp.expression ? hyp : { ...hyp, expression }
}

const mapBoundDomainsScoped = <State>(
  state: State,
  bounds: Array<Bound>,
  map: (state: State, domain: Expr) => Expr
): Array<Bound> => {
  let result: Array<Bound> | undefined
  for (let index = 0; index < bounds.length; index++) {
    const bound = bounds[index]
    if (bound.domain.kind === "Domain") {
      const mapped = map(state, bound.domain.expression)
      if (mapped !== bound.domain.expression) {
        if (result === undefined) result = bounds.slice()
        result[index] = { ...bound, domain: { kind: "Domain", expression: mapped } }
      }
    }
  }
  return result ?? bounds
}

const mapSelectorArgsScoped = <State>(
  state: State,
  selector: Selector,
  map: (state: State, arg: Expr) => Expr
): Selector => {
  if (selector.kind !== "Instance" && selector.kind !== "Label") return selector
  const args = selector.args
  let result: Array<Expr> | undefined
  for (let index = 0; index < args.length; index++) {
    const mapped = map(state, args[index])
    if (mapped !== args[index]) {
      if (result === undefined) result = args.slice()
      result[index] = mapped
    }
  }
  return result === undefined ? selector : { ...selector, args: result }
}

const mapExceptSpecsScoped = <State>(
  state: State,
  specs: Array<ExceptSpec>,
  map: (state: State, inner: Expr) => Expr
): Array<ExceptSpec> => {
  let result: Array<ExceptSpec> | undefined
  for (let index = 0; index < specs.length; index++) {
    const spec = specs[index]
    const value = map(state, spec.value)
    const trail = spec.trail
    let mappedTrail: Array<ExceptPoint> | undefined
    for (let pointIndex = 0; pointIndex < trail.length; pointIndex++) {
      const point = trail[pointIndex]
      if (point.kind === "Apply") {
        const mapped = map(state, point.expression)
        if (mapped !== point.expression) {
          if (mappedTrail === undefined) mappedTrail = trail.slice()
          mappedTrail[pointIndex] = { kind: "Apply", expression: mapped }
        }
      }
    }
    if (value !== spec.value || mappedTrail !== undefined) {
      if (result === undefined) result = specs.slice()
      result[index] = { trail: mappedTrail ?? trail, value }
    }
  }
  return result ?? specs
}

const mapDefnBodyScoped = <State>(
  state: State,
  definition: Defn,
  map: (state: State, body: Expr) => Expr
): Defn => {
  if (definition.kind !== "Operator" && definition.kind !== "Bpragma") return definition
  const body = map(state, definition.body)
  return body === definition.body ? definition : { ...definition, body }
}

const mapHypScoped = <State>(
  state: State,
  hyp: Hyp,
  map: (state: State, inner: Expr) => Expr,
  hyps: "visible" | "all"
): Hyp => {
  if (hyp.kind === "Fresh") {
    if (!hyp.domain) return hyp
    const domain = map(state, hyp.domain)
    return domain === hyp.domain ? hyp : { ...hyp, domain }
  }
  if (hyp.kind === "Flex" || (hyps === "visible" && hyp.visibility === "Hidden")) return hyp
  if (hyp.kind === "Defn") {
    const definition = mapDefnBodyScoped(state, hyp.definition, map)
    return definition === hyp.definition ? hyp : { ...hyp, definition }
  }
  const expression = map(state, hyp.expression)
  return expression === hyp.expression ? hyp : { ...hyp, expression }
}

const mapExprList = <State>(
  state: State,
  items: Array<Expr>,
  map: (state: State, inner: Expr) => Expr
): Array<Expr> => {
  let result: Array<Expr> | undefined
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const mapped = map(state, item)
    if (mapped !== item) {
      if (result === undefined) result = items.slice()
      result[index] = mapped
    }
  }
  return result ?? items
}

// Children map in OCaml's order, last argument first, which decides the error tlapm reports.
export const mapScoped = <State>(
  state: State,
  expression: Expr,
  map: (state: State, inner: Expr) => Expr,
  bind: (state: State, hyp: Hyp) => State,
  hyps: "visible" | "all" = "visible"
): Expr => {
  switch (expression.kind) {
    case "Ix":
    case "Internal":
    case "Opaque":
    case "String":
    case "Num":
    case "At":
      return expression
    case "Lambda": {
      let inner = state
      const params = expression.params
      for (let index = 0; index < params.length; index++) {
        const param = params[index]
        const fresh = getParamFresh(param)
        inner = bind(inner, param.location ? { ...fresh, location: param.location } : fresh)
      }
      const body = map(inner, expression.body)
      return body === expression.body ? expression : { ...expression, body }
    }
    case "Sequent": {
      const oldContext = expression.sequent.context
      let inner = state
      let context: Array<Hyp> | undefined
      for (let index = 0; index < oldContext.length; index++) {
        const hyp = oldContext[index]
        const current = inner
        const mapped = mapHypScoped(current, hyp, map, hyps)
        inner = bind(current, mapped)
        if (mapped !== hyp) {
          if (context === undefined) context = oldContext.slice()
          context[index] = mapped
        }
      }
      const active = map(inner, expression.sequent.active)
      return context === undefined && active === expression.sequent.active
        ? expression
        : { ...expression, sequent: { context: context ?? oldContext, active } }
    }
    case "Let": {
      const oldDefinitions = expression.definitions
      let inner = state
      let definitions: Array<Defn> | undefined
      for (let index = 0; index < oldDefinitions.length; index++) {
        const definition = oldDefinitions[index]
        const current = inner
        const mapped = mapDefnBodyScoped(current, definition, map)
        inner = bind(current, getLocalDefn(mapped))
        if (mapped !== definition) {
          if (definitions === undefined) definitions = oldDefinitions.slice()
          definitions[index] = mapped
        }
      }
      const body = map(inner, expression.body)
      return definitions === undefined && body === expression.body
        ? expression
        : { ...expression, definitions: definitions ?? oldDefinitions, body }
    }
    case "Quant":
    case "Fcn": {
      const bounds = mapBoundDomainsScoped(state, expression.bounds, map)
      let inner = state
      for (let index = 0; index < bounds.length; index++) {
        inner = bind(inner, getBoundFresh(bounds[index]))
      }
      const body = map(inner, expression.body)
      return bounds === expression.bounds && body === expression.body
        ? expression
        : { ...expression, bounds, body }
    }
    case "SetOf": {
      const bounds = mapBoundDomainsScoped(state, expression.bounds, map)
      let inner = state
      for (let index = 0; index < bounds.length; index++) {
        inner = bind(inner, getBoundFresh(bounds[index]))
      }
      const element = map(inner, expression.element)
      return bounds === expression.bounds && element === expression.element
        ? expression
        : { ...expression, bounds, element }
    }
    case "Tquant": {
      let inner = state
      for (let index = 0; index < expression.names.length; index++) {
        inner = bind(inner, { kind: "Flex", name: expression.names[index] })
      }
      const body = map(inner, expression.body)
      return body === expression.body ? expression : { ...expression, body }
    }
    case "Choose": {
      const domain = expression.domain && map(state, expression.domain)
      const hyp = domain
        ? getBoundedFresh(expression.name, domain)
        : getFresh(expression.name, "Constant")
      const body = map(bind(state, hyp), expression.body)
      return domain === expression.domain && body === expression.body
        ? expression
        : { ...expression, domain, body }
    }
    case "SetSt": {
      const domain = map(state, expression.domain)
      const hyp = getBoundedFresh(expression.name, domain)
      const body = map(bind(state, hyp), expression.body)
      return domain === expression.domain && body === expression.body
        ? expression
        : { ...expression, domain, body }
    }
    case "Bang": {
      const oldSelectors = expression.selectors
      let selectors: Array<Selector> | undefined
      for (let index = 0; index < oldSelectors.length; index++) {
        const selector = oldSelectors[index]
        const mapped = mapSelectorArgsScoped(state, selector, map)
        if (mapped !== selector) {
          if (selectors === undefined) selectors = oldSelectors.slice()
          selectors[index] = mapped
        }
      }
      const innerExpr = map(state, expression.expression)
      return selectors === undefined && innerExpr === expression.expression
        ? expression
        : { ...expression, expression: innerExpr, selectors: selectors ?? oldSelectors }
    }
    case "Apply": {
      const args = mapExprList(state, expression.args, map)
      const operator = map(state, expression.operator)
      return args === expression.args && operator === expression.operator
        ? expression
        : { ...expression, operator, args }
    }
    case "With":
    case "Dot":
    case "Parens": {
      const innerExpr = map(state, expression.expression)
      return innerExpr === expression.expression
        ? expression
        : { ...expression, expression: innerExpr }
    }
    case "If": {
      const alternative = map(state, expression.alternative)
      const consequent = map(state, expression.consequent)
      const condition = map(state, expression.condition)
      return condition === expression.condition &&
          consequent === expression.consequent &&
          alternative === expression.alternative
        ? expression
        : { ...expression, condition, consequent, alternative }
    }
    case "List": {
      const items = mapExprList(state, expression.items, map)
      return items === expression.items ? expression : { ...expression, items }
    }
    case "SetEnum":
    case "Tuple": {
      const elements = mapExprList(state, expression.elements, map)
      return elements === expression.elements ? expression : { ...expression, elements }
    }
    case "Product": {
      const factors = mapExprList(state, expression.factors, map)
      return factors === expression.factors ? expression : { ...expression, factors }
    }
    case "FcnApp": {
      const args = mapExprList(state, expression.args, map)
      const target = map(state, expression.function)
      return args === expression.args && target === expression.function
        ? expression
        : { ...expression, function: target, args }
    }
    case "Arrow": {
      const range = map(state, expression.range)
      const domain = map(state, expression.domain)
      return domain === expression.domain && range === expression.range
        ? expression
        : { ...expression, domain, range }
    }
    case "Rect":
    case "Record": {
      const oldFields = expression.fields
      let fields: Array<{ name: string; value: Expr }> | undefined
      for (let index = 0; index < oldFields.length; index++) {
        const field = oldFields[index]
        const value = map(state, field.value)
        if (value !== field.value) {
          if (fields === undefined) fields = oldFields.slice()
          fields[index] = { name: field.name, value }
        }
      }
      return fields === undefined ? expression : { ...expression, fields }
    }
    case "Except": {
      const specs = mapExceptSpecsScoped(state, expression.specs, map)
      const target = map(state, expression.function)
      return specs === expression.specs && target === expression.function
        ? expression
        : { ...expression, function: target, specs }
    }
    case "Sub":
    case "Tsub":
    case "Fair": {
      const subscript = map(state, expression.subscript)
      const action = map(state, expression.action)
      return subscript === expression.subscript && action === expression.action
        ? expression
        : { ...expression, subscript, action }
    }
    case "Case": {
      const other = expression.other && map(state, expression.other)
      const oldArms = expression.arms
      let arms: Array<{ condition: Expr; body: Expr }> | undefined
      for (let index = 0; index < oldArms.length; index++) {
        const arm = oldArms[index]
        const body = map(state, arm.body)
        const condition = map(state, arm.condition)
        if (condition !== arm.condition || body !== arm.body) {
          if (arms === undefined) arms = oldArms.slice()
          arms[index] = { condition, body }
        }
      }
      return other === expression.other && arms === undefined
        ? expression
        : { ...expression, arms: arms ?? oldArms, other }
    }
  }
}

const mapExprListDirect = (items: Array<Expr>, map: (inner: Expr) => Expr): Array<Expr> => {
  let result: Array<Expr> | undefined
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const mapped = map(item)
    if (mapped !== item) {
      if (result === undefined) result = items.slice()
      result[index] = mapped
    }
  }
  return result ?? items
}

export const mapChildren = (
  expression: Expr,
  map: (inner: Expr) => Expr,
  hyps: "visible" | "all" = "all"
): Expr => {
  switch (expression.kind) {
    case "Ix":
    case "Internal":
    case "Opaque":
    case "String":
    case "Num":
    case "At":
      return expression
    case "Apply": {
      const args = mapExprListDirect(expression.args, map)
      const operator = map(expression.operator)
      return args === expression.args && operator === expression.operator
        ? expression
        : { ...expression, operator, args }
    }
    case "With":
    case "Dot":
    case "Parens": {
      const innerExpr = map(expression.expression)
      return innerExpr === expression.expression
        ? expression
        : { ...expression, expression: innerExpr }
    }
    case "List": {
      const items = mapExprListDirect(expression.items, map)
      return items === expression.items ? expression : { ...expression, items }
    }
    case "Quant":
    case "Fcn": {
      const bounds = mapBoundDomains(expression.bounds, map)
      const body = map(expression.body)
      return bounds === expression.bounds && body === expression.body
        ? expression
        : { ...expression, bounds, body }
    }
    case "FcnApp": {
      const args = mapExprListDirect(expression.args, map)
      const target = map(expression.function)
      return args === expression.args && target === expression.function
        ? expression
        : { ...expression, function: target, args }
    }
    case "SetEnum":
    case "Tuple": {
      const elements = mapExprListDirect(expression.elements, map)
      return elements === expression.elements ? expression : { ...expression, elements }
    }
    case "If": {
      const alternative = map(expression.alternative)
      const consequent = map(expression.consequent)
      const condition = map(expression.condition)
      return condition === expression.condition &&
          consequent === expression.consequent &&
          alternative === expression.alternative
        ? expression
        : { ...expression, condition, consequent, alternative }
    }
    case "Lambda": {
      const body = map(expression.body)
      return body === expression.body ? expression : { ...expression, body }
    }
    case "Sequent": {
      const oldContext = expression.sequent.context
      let context: Array<Hyp> | undefined
      for (let index = 0; index < oldContext.length; index++) {
        const hyp = oldContext[index]
        const mapped = mapHyp(hyp, map, hyps)
        if (mapped !== hyp) {
          if (context === undefined) context = oldContext.slice()
          context[index] = mapped
        }
      }
      const active = map(expression.sequent.active)
      return context === undefined && active === expression.sequent.active
        ? expression
        : { ...expression, sequent: { context: context ?? oldContext, active } }
    }
    case "Let": {
      const oldDefinitions = expression.definitions
      let definitions: Array<Defn> | undefined
      for (let index = 0; index < oldDefinitions.length; index++) {
        const definition = oldDefinitions[index]
        const mapped = mapDefnBody(definition, map)
        if (mapped !== definition) {
          if (definitions === undefined) definitions = oldDefinitions.slice()
          definitions[index] = mapped
        }
      }
      const body = map(expression.body)
      return definitions === undefined && body === expression.body
        ? expression
        : { ...expression, definitions: definitions ?? oldDefinitions, body }
    }
    case "SetOf": {
      const bounds = mapBoundDomains(expression.bounds, map)
      const element = map(expression.element)
      return bounds === expression.bounds && element === expression.element
        ? expression
        : { ...expression, bounds, element }
    }
    case "Tquant": {
      const body = map(expression.body)
      return body === expression.body ? expression : { ...expression, body }
    }
    case "Choose": {
      const domain = expression.domain && map(expression.domain)
      const body = map(expression.body)
      return domain === expression.domain && body === expression.body
        ? expression
        : { ...expression, domain, body }
    }
    case "SetSt": {
      const domain = map(expression.domain)
      const body = map(expression.body)
      return domain === expression.domain && body === expression.body
        ? expression
        : { ...expression, domain, body }
    }
    case "Bang": {
      const oldSelectors = expression.selectors
      let selectors: Array<Selector> | undefined
      for (let index = 0; index < oldSelectors.length; index++) {
        const selector = oldSelectors[index]
        const mapped = mapSelectorArgs(selector, map)
        if (mapped !== selector) {
          if (selectors === undefined) selectors = oldSelectors.slice()
          selectors[index] = mapped
        }
      }
      const innerExpr = map(expression.expression)
      return selectors === undefined && innerExpr === expression.expression
        ? expression
        : { ...expression, expression: innerExpr, selectors: selectors ?? oldSelectors }
    }
    case "Product": {
      const factors = mapExprListDirect(expression.factors, map)
      return factors === expression.factors ? expression : { ...expression, factors }
    }
    case "Arrow": {
      const range = map(expression.range)
      const domain = map(expression.domain)
      return domain === expression.domain && range === expression.range
        ? expression
        : { ...expression, domain, range }
    }
    case "Rect":
    case "Record": {
      const oldFields = expression.fields
      let fields: Array<{ name: string; value: Expr }> | undefined
      for (let index = 0; index < oldFields.length; index++) {
        const field = oldFields[index]
        const value = map(field.value)
        if (value !== field.value) {
          if (fields === undefined) fields = oldFields.slice()
          fields[index] = { name: field.name, value }
        }
      }
      return fields === undefined ? expression : { ...expression, fields }
    }
    case "Except": {
      const specs = mapExceptSpecs(expression.specs, map)
      const target = map(expression.function)
      return specs === expression.specs && target === expression.function
        ? expression
        : { ...expression, function: target, specs }
    }
    case "Sub":
    case "Tsub":
    case "Fair": {
      const subscript = map(expression.subscript)
      const action = map(expression.action)
      return subscript === expression.subscript && action === expression.action
        ? expression
        : { ...expression, subscript, action }
    }
    case "Case": {
      const other = expression.other && map(expression.other)
      const oldArms = expression.arms
      let arms: Array<{ condition: Expr; body: Expr }> | undefined
      for (let index = 0; index < oldArms.length; index++) {
        const arm = oldArms[index]
        const body = map(arm.body)
        const condition = map(arm.condition)
        if (condition !== arm.condition || body !== arm.body) {
          if (arms === undefined) arms = oldArms.slice()
          arms[index] = { condition, body }
        }
      }
      return other === expression.other && arms === undefined
        ? expression
        : { ...expression, arms: arms ?? oldArms, other }
    }
  }
}

export const getHypExpression = (hyp: Hyp) => {
  if (hyp.kind === "Fresh") return hyp.domain
  if (hyp.kind === "Fact") return hyp.expression
  if (
    hyp.kind === "Defn" &&
    (hyp.definition.kind === "Operator" || hyp.definition.kind === "Bpragma")
  ) {
    return hyp.definition.body
  }
  return undefined
}

export const getChildren = (expression: Expr) => {
  const children: Array<Expr> = []
  switch (expression.kind) {
    case "Ix":
    case "Internal":
    case "Opaque":
    case "String":
    case "Num":
    case "At":
      return children
    case "Lambda":
    case "Tquant":
      children.push(expression.body)
      return children
    case "Sequent": {
      const context = expression.sequent.context
      for (let index = 0; index < context.length; index++) {
        const child = getHypExpression(context[index])
        if (child) children.push(child)
      }
      children.push(expression.sequent.active)
      return children
    }
    case "Let":
      for (let index = 0; index < expression.definitions.length; index++) {
        const definition = expression.definitions[index]
        if (definition.kind === "Operator" || definition.kind === "Bpragma") {
          children.push(definition.body)
        }
      }
      children.push(expression.body)
      return children
    case "Quant":
    case "Fcn":
      for (let index = 0; index < expression.bounds.length; index++) {
        const domain = expression.bounds[index].domain
        if (domain.kind === "Domain") children.push(domain.expression)
      }
      children.push(expression.body)
      return children
    case "SetOf":
      for (let index = 0; index < expression.bounds.length; index++) {
        const domain = expression.bounds[index].domain
        if (domain.kind === "Domain") children.push(domain.expression)
      }
      children.push(expression.element)
      return children
    case "Choose":
      if (expression.domain) children.push(expression.domain)
      children.push(expression.body)
      return children
    case "SetSt":
      children.push(expression.domain, expression.body)
      return children
    case "Bang":
      for (let index = 0; index < expression.selectors.length; index++) {
        const selector = expression.selectors[index]
        if (selector.kind === "Instance" || selector.kind === "Label") {
          for (let argIndex = 0; argIndex < selector.args.length; argIndex++) {
            children.push(selector.args[argIndex])
          }
        }
      }
      children.push(expression.expression)
      return children
    case "Apply":
      for (let index = 0; index < expression.args.length; index++) {
        children.push(expression.args[index])
      }
      children.push(expression.operator)
      return children
    case "With":
    case "Dot":
    case "Parens":
      children.push(expression.expression)
      return children
    case "If":
      children.push(expression.alternative, expression.consequent, expression.condition)
      return children
    case "List":
      for (let index = 0; index < expression.items.length; index++) {
        children.push(expression.items[index])
      }
      return children
    case "SetEnum":
    case "Tuple":
      for (let index = 0; index < expression.elements.length; index++) {
        children.push(expression.elements[index])
      }
      return children
    case "Product":
      for (let index = 0; index < expression.factors.length; index++) {
        children.push(expression.factors[index])
      }
      return children
    case "FcnApp":
      for (let index = 0; index < expression.args.length; index++) {
        children.push(expression.args[index])
      }
      children.push(expression.function)
      return children
    case "Arrow":
      children.push(expression.range, expression.domain)
      return children
    case "Rect":
    case "Record":
      for (let index = 0; index < expression.fields.length; index++) {
        children.push(expression.fields[index].value)
      }
      return children
    case "Except":
      for (let index = 0; index < expression.specs.length; index++) {
        const spec = expression.specs[index]
        children.push(spec.value)
        for (let pointIndex = 0; pointIndex < spec.trail.length; pointIndex++) {
          const point = spec.trail[pointIndex]
          if (point.kind === "Apply") children.push(point.expression)
        }
      }
      children.push(expression.function)
      return children
    case "Sub":
    case "Tsub":
    case "Fair":
      children.push(expression.subscript, expression.action)
      return children
    case "Case":
      if (expression.other) children.push(expression.other)
      for (let index = 0; index < expression.arms.length; index++) {
        const arm = expression.arms[index]
        children.push(arm.body, arm.condition)
      }
      return children
  }
}
