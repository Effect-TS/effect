import { TlapmBugError, TlaProofError } from "../errors.ts"
import { lambdify } from "./action.ts"
import type { Anonymizer } from "./anonymize.ts"
import { checkEnabledAxioms } from "./enabled-axioms.ts"
import { isEqualHypShifted } from "./equality.ts"
import {
  adjoinAll,
  type Defn,
  type Expr,
  type ExprCore,
  exprifySequent,
  findNamed,
  getAtPrefix,
  getFact,
  getFresh,
  getLocationText,
  getLocusPrefix,
  getScopeHyps,
  getTrue,
  type InstanceDefinition,
  type Locus,
  mapAccumulate,
  placeAt,
  type Scope,
  type Sequent,
  stripProps,
  type Warn
} from "./expression.ts"
import { hideModule } from "./generate.ts"
import {
  bindTheoremName,
  compareNames,
  getHypSize,
  getUnitHyps,
  type ModuleUnit,
  type Mule,
  substituteUnit,
  substituteUnitsInPlace
} from "./module.ts"
import { type Counter, getUnique, type Proof } from "./proof.ts"
import type { createSimplifier } from "./simplify.ts"
import {
  bumpBy,
  consSubstitution,
  normalizeApply,
  shift,
  shiftExpr,
  substituteExpr,
  substituteHyp,
  substituteSequent,
  type Substitution,
  type TableSubstitution
} from "./substitution.ts"
import { getScopeTime } from "./temporal.ts"

export interface Pipeline {
  anonymizer: Anonymizer
  simplify: ReturnType<typeof createSimplifier>
  salts: Counter
  latestModules: ReadonlyMap<string, Mule>
  onWarning: Warn
}

const lambdifyTheorem = (
  pipeline: Pipeline,
  scope: Scope | undefined,
  name: string | undefined,
  sequent: Sequent
) => {
  try {
    const lambdified = lambdify(pipeline.anonymizer, pipeline.onWarning, scope, {
      kind: "Sequent",
      sequent
    })
    if (lambdified.kind !== "Sequent") throw new TlapmBugError()
    return lambdified.sequent
  } catch (error) {
    if (!(error instanceof TlaProofError) || error.failure === undefined) throw error
    const location = sequent.active.location
    const message = `${error.failure}\nCould not instantiate the theorem ${
      name === undefined ? "" : `named: ${name}, `
    }at: ${getLocationText(location)}`
    pipeline.onWarning({ text: `${getAtPrefix(location)}[ERROR]${message}`, channel: "stdout" })
    pipeline.onWarning({ text: message, channel: "toolboxOnly" })
    return { context: [], active: getTrue(sequent.active) }
  }
}

const lambdifyUnit = (pipeline: Pipeline, scope: Scope | undefined, unit: ModuleUnit) => {
  if (unit.kind === "Theorem") {
    return { ...unit, sequent: lambdifyTheorem(pipeline, scope, unit.name, unit.sequent) }
  }
  if (unit.kind !== "Definition") return unit
  const definition = unit.definition
  if (definition.kind !== "Operator" && definition.kind !== "Bpragma") return unit
  const body = lambdify(pipeline.anonymizer, pipeline.onWarning, scope, definition.body)
  return { ...unit, definition: { ...definition, body } }
}

const lambdifyUnits = (
  pipeline: Pipeline,
  scope: Scope | undefined,
  units: Array<ModuleUnit>
): [Scope | undefined, Array<ModuleUnit>] =>
  mapAccumulate(scope, units, (current, unit): [Scope | undefined, ModuleUnit] => {
    if (unit.kind === "Submod") {
      const [inner, body] = lambdifyUnits(pipeline, current, unit.module.body)
      return [inner, { ...unit, module: { ...unit.module, body } }]
    }
    const lambdified = lambdifyUnit(pipeline, current, unit)
    return [adjoinAll(current, getUnitHyps(lambdified)), lambdified]
  })

const applyParameters = (units: Array<ModuleUnit>, substitutes: Map<string, Expr>) => {
  const body: Array<ModuleUnit> = []
  const outPos: Array<number> = []
  const exprs: Array<ExprCore | undefined> = []
  let inLen = 0
  let outLen = 0
  let isIdentity = true
  const sub: TableSubstitution = {
    kind: "Table",
    inLen: 0,
    outLen: 0,
    outPos,
    exprs,
    tailDelta: 0,
    isIdentity: true
  }
  for (let index = 0; index < units.length; index++) {
    const unit = units[index]
    if (unit.kind !== "Constants" && unit.kind !== "Variables") {
      sub.inLen = inLen
      sub.outLen = outLen
      sub.tailDelta = outLen - inLen
      sub.isIdentity = isIdentity
      const mapped = isIdentity ? unit : substituteUnit(sub, unit)
      body.push(mapped)
      const count = getHypSize(mapped)
      for (let k = 0; k < count; k++) {
        outPos[inLen + k] = outLen + k
        exprs[inLen + k] = undefined
      }
      inLen += count
      outLen += count
      continue
    }
    const count = getHypSize(unit)
    for (let offset = 0; offset < count; offset++) {
      const name = unit.kind === "Variables" ? unit.names[offset] : unit.declarations[offset].name
      const substitute = substitutes.get(name)
      if (!substitute) throw new TlaProofError(`Parameter ${name} has no substitute`)
      outPos[inLen] = ~0
      exprs[inLen] = stripProps(substitute)
      inLen++
      isIdentity = false
    }
  }
  return body
}

const getLocalSubstitution = (
  count: number,
  argumentCount: number,
  location: Locus | undefined
): Substitution => {
  if (count === 0 && argumentCount === 0) return shift(0)
  const args = Array.from(
    { length: argumentCount },
    (_item, index) => placeAt({ kind: "Ix", index: argumentCount - index }, { location })
  )
  return { kind: "Local", count, args, location }
}

const addParameters = (expression: Expr, args: Array<string>): Expr => {
  const params = args.map((name) => ({ name, shape: 0 }))
  if (expression.kind === "Lambda") {
    return { ...expression, params: [...params, ...expression.params] }
  }
  return args.length === 0
    ? expression
    : placeAt({ kind: "Lambda", params, body: expression }, expression)
}

const localize = (
  pipeline: Pipeline,
  units: Array<ModuleUnit>,
  prefix: string,
  instance: InstanceDefinition,
  isLocal: boolean,
  location: Locus | undefined
) => {
  const getLocalizedName = (name: string) => (prefix === "" ? name : `${prefix}!${name}`)
  const argumentCount = instance.args.length
  const body: Array<ModuleUnit> = []
  let size = 0
  for (let index = 0; index < units.length; index++) {
    const unit = units[index]
    const localizeExpr = (expression: Expr) =>
      addParameters(
        substituteExpr(getLocalSubstitution(size, argumentCount, location), expression),
        instance.args
      )
    switch (unit.kind) {
      case "Definition": {
        const definition = unit.definition
        if (definition.kind !== "Operator" && definition.kind !== "Bpragma") {
          throw new TlaProofError("Module.Elab.localize")
        }
        const name = unit.isLocal
          ? `${definition.name}$${getUnique(pipeline.salts)}`
          : definition.name
        body.push({
          ...unit,
          definition: {
            ...definition,
            name: getLocalizedName(name),
            body: localizeExpr(definition.body)
          },
          whereDefined: unit.isLocal ? "Builtin" : unit.whereDefined,
          isLocal: unit.isLocal || isLocal
        })
        size += 1
        continue
      }
      case "Axiom": {
        const axiom: ModuleUnit = {
          ...unit,
          name: unit.name === undefined ? undefined : getLocalizedName(unit.name),
          expression: localizeExpr(unit.expression)
        }
        body.push(axiom)
        size += getHypSize(axiom)
        continue
      }
      case "Theorem": {
        // It holds for all parameters: they are what it starts with.
        const expression = substituteExpr(
          getLocalSubstitution(size, argumentCount, location),
          placeAt(exprifySequent(unit.sequent), unit)
        )
        const sequent = expression.kind === "Sequent" ? expression.sequent : { context: [], active: expression }
        body.push({
          ...unit,
          name: unit.name === undefined ? undefined : getLocalizedName(unit.name),
          sequent: {
            ...sequent,
            context: [...instance.args.map((name) => getFresh(name, "Constant")), ...sequent.context]
          },
          proof: { kind: "Omitted", omission: "Elsewhere", location: unit.location }
        })
        size += getHypSize(unit)
        continue
      }
      case "Mutate":
        if (unit.mode === "Use") {
          substituteUnitsInPlace(shift(-unit.usable.facts.length), units, index + 1)
        }
        continue
      case "Submod":
        continue
      default:
        throw new TlaProofError("Module.Elab.localize")
    }
  }
  return body
}

// The theorems of an instance suppose its axioms, for the same parameters.
const localizeAxioms = (units: Array<ModuleUnit>, count: number) => {
  const body: Array<ModuleUnit> = []
  for (let index = 0; index < units.length; index++) {
    const unit = units[index]
    if (unit.kind !== "Axiom") {
      body.push(unit)
      continue
    }
    const location = unit.location
    if (unit.name !== undefined) {
      body.push({
        kind: "Definition",
        definition: { kind: "Operator", name: unit.name, body: unit.expression, location },
        whereDefined: { kind: "Proof", time: "Always" },
        visibility: "Visible",
        isLocal: false,
        location
      })
    }
    const params = Array.from({ length: count }, (_, index) => placeAt({ kind: "Ix", index: count - index }, unit))
    const axiom = unit.name === undefined
      ? shiftExpr(1 + count, unit.expression)
      : placeAt({ kind: "Ix", index: 2 + count }, unit)
    const hyp = getFact(
      count === 0 ? axiom : placeAt(normalizeApply(axiom, params), unit),
      "Visible",
      "Always",
      location
    )
    let distance = 0
    for (let offset = index + 1; offset < units.length; offset++) {
      const next = units[offset]
      const size = distance
      distance += getHypSize(next)
      if (next.kind !== "Theorem") continue
      const [first, rest] = [next.sequent.context.slice(0, count), next.sequent.context.slice(count)]
      const sequent = substituteSequent(shift(1), { ...next.sequent, context: rest })
      units[offset] = {
        ...next,
        sequent: {
          ...sequent,
          context: [...first, substituteHyp(bumpBy(count, shift(size)), hyp), ...sequent.context]
        },
        axiomCount: next.axiomCount + 1
      }
    }
    substituteUnitsInPlace(shift(-1), units, index + 1)
  }
  return body
}

const getParameters = (module: Mule) =>
  new Set(
    module.body.flatMap((unit) =>
      unit.kind === "Constants"
        ? unit.declarations.map((declaration) => declaration.name)
        : unit.kind === "Variables"
        ? unit.names
        : []
    )
  )

const instantiate = (
  pipeline: Pipeline,
  modules: ReadonlyMap<string, Mule>,
  scope: Scope | undefined,
  instance: InstanceDefinition,
  isLocal: boolean,
  prefix: string,
  location: Locus | undefined
) => {
  const module = modules.get(instance.module)
  if (!module) throw new TlaProofError(`Module "${instance.module}" unknown`)
  const parameters = getParameters(module)
  for (const substitution of instance.substitutions) {
    if (!parameters.has(substitution.name)) {
      pipeline.onWarning({
        text: `${
          getLocusPrefix(substitution.location)
        }Parameter ${substitution.name} occurs in the statement \`INSTANCE ${instance.module} WITH\`, and is not declared in the module ${instance.module}\n`,
        channel: "toolbox"
      })
      throw new TlaProofError("Module.Elab.instance_substitutes_declared_identifiers", {
        failure: "Module.Elab.instance_substitutes_declared_identifiers"
      })
    }
  }
  const instanceScope = adjoinAll(
    scope,
    instance.args.map((name) => getFresh(name, "Unknown"))
  )
  const substitutes = new Map(
    instance.substitutions.map((entry) => [entry.name, entry.expression])
  )
  for (const name of [...parameters].sort(compareNames)) {
    if (substitutes.has(name)) continue
    if (!findNamed(instanceScope, name)) {
      const message = `Required parameter ${name} for module ${instance.module} could not be inferred.`
      pipeline.onWarning({
        text: `${getLocusPrefix(instance.instanceLocation)}${message}\n`,
        channel: "toolbox"
      })
      throw new TlaProofError(message, { failure: "Module.Elab.complete_with_statement_params" })
    }
    substitutes.set(name, placeAt({ kind: "Opaque", name }, { location }))
  }
  const anonymized = new Map(
    [...substitutes].map((entry) => [entry[0], pipeline.anonymizer.expr(instanceScope, entry[1])])
  )
  const depthShift = shift((instanceScope?.size ?? 0) - (module.depth ?? 0))
  const body = module.body.map((unit): ModuleUnit =>
    unit.kind === "Theorem"
      ? {
        ...unit,
        proof: { kind: "Omitted", omission: "Implicit", location: unit.proof.location }
      }
      : unit
  )
  substituteUnitsInPlace(depthShift, body)
  const [, lambdified] = lambdifyUnits(pipeline, instanceScope, body)
  return localizeAxioms(
    localize(
      pipeline,
      applyParameters(lambdified, anonymized),
      prefix,
      instance,
      isLocal,
      location
    ),
    instance.args.length
  )
}

export const expandInstance = (
  pipeline: Pipeline,
  scope: Scope | undefined,
  definition: Extract<Defn, { kind: "Instance" }>
): Array<Defn> => {
  const name = definition.instance.module
  if (!pipeline.latestModules.has(name)) {
    pipeline.onWarning({
      text: `${getLocusPrefix(definition.instance.location)}Module ${JSON.stringify(name)} unknown\n`,
      channel: "toolbox"
    })
    throw new TlaProofError(`Module ${JSON.stringify(name)} unknown`, {
      failure: "Module.Elab.anon#defns"
    })
  }
  const units = instantiate(
    pipeline,
    pipeline.latestModules,
    scope,
    definition.instance,
    true,
    definition.name,
    definition.location
  )
  const definitions: Array<Defn> = []
  for (let index = 0; index < units.length; index++) {
    const unit = units[index]
    if (unit.kind !== "Definition") {
      substituteUnitsInPlace(shift(-getHypSize(unit)), units, index + 1)
      continue
    }
    definitions.push(unit.definition)
  }
  return definitions
}

export const normalize = (
  pipeline: Pipeline,
  modules: Map<string, Mule>,
  scope: Scope | undefined,
  module: Mule
): Mule => {
  const body: Array<ModuleUnit> = []
  let current = scope
  const emit = (unit: ModuleUnit) => {
    body.push(unit)
    current = adjoinAll(current, getUnitHyps(unit))
  }
  const isRedundant = (name: string | undefined) => name !== undefined && findNamed(current, name) !== undefined
  const queue = module.body.map((unit) => ({ unit, isAnonymized: false }))
  for (let index = 0; index < queue.length; index++) {
    const unit = queue[index].unit
    const expand = (instance: InstanceDefinition, isLocal: boolean, prefix: string) => {
      const units = instantiate(
        pipeline,
        modules,
        current,
        instance,
        isLocal,
        prefix,
        unit.location
      )
      queue.splice(index + 1, 0, ...units.map((inner) => ({ unit: inner, isAnonymized: true })))
    }
    switch (unit.kind) {
      case "Anoninst":
        expand(unit.instance, unit.isLocal, "")
        continue
      case "Definition": {
        const definition = unit.definition
        if (definition.kind === "Instance") {
          expand(definition.instance, unit.isLocal, definition.name)
          continue
        }
        const anonymized = definition.kind === "Recursive" || queue[index].isAnonymized
          ? definition
          : pipeline.anonymizer.defn(current, definition)
        const normalized: ModuleUnit = { ...unit, definition: anonymized }
        if (definition.kind === "Recursive") {
          emit(normalized)
          continue
        }
        const hyp = getUnitHyps(normalized)[0]
        const found = findNamed(current, definition.name)
        if (found?.hyp.kind === "Defn") {
          const isMerged = found.hyp.definition.kind === "Recursive" ||
            isEqualHypShifted(hyp, found.hyp, found.depth + 1)
          if (isMerged) {
            if (index + 1 < queue.length && queue[index + 1].isAnonymized) {
              let sub: Substitution = consSubstitution(
                placeAt({ kind: "Ix", index: found.depth + 1 }, unit),
                shift(0)
              )
              for (let k = index + 1; k < queue.length && queue[k].isAnonymized; k++) {
                const entry = queue[k]
                const next = bumpBy(getHypSize(entry.unit), sub)
                entry.unit = substituteUnit(sub, entry.unit)
                sub = next
              }
            }
            continue
          }
        }
        emit(normalized)
        continue
      }
      case "Recursives":
      case "Constants":
      case "Variables":
        emit(unit)
        continue
      case "Axiom":
        if (isRedundant(unit.name)) continue
        pipeline.latestModules = modules
        emit({ ...unit, expression: pipeline.anonymizer.expr(current, unit.expression) })
        continue
      case "Theorem": {
        const isDuplicate = isRedundant(unit.name)
        const name = isDuplicate ? `(redundant)${unit.name}` : unit.name
        const proof: Proof = isDuplicate
          ? { kind: "Obvious", location: unit.proof.location }
          : unit.proof
        pipeline.latestModules = modules
        const sequent = pipeline.anonymizer.sequent(current, unit.sequent)
        const binding = bindTheoremName(name, sequent, unit.location)
        const proofScope = adjoinAll(
          adjoinAll(
            current,
            binding.hyps.map((hyp) => ({ ...hyp, isConstnessUnset: true }))
          ),
          binding.sequent.context
        )
        const anonymized = pipeline.anonymizer.proof(proofScope, proof)
        const proofContext = module.isImportant && anonymized.kind !== "Omitted" && anonymized.kind !== "Error"
          ? getScopeHyps(proofScope)
          : undefined
        const simplified = proofContext
          ? checkEnabledAxioms(
            proofContext,
            pipeline.simplify(
              proofContext,
              binding.sequent.active,
              anonymized,
              getScopeTime(binding.sequent.context, "Always")
            ),
            pipeline.onWarning
          )
          : anonymized
        emit({ ...unit, name, sequent, proof: simplified })
        continue
      }
      case "Mutate": {
        pipeline.latestModules = modules
        const usable = pipeline.anonymizer.usable(current, unit.usable)
        emit({ ...unit, usable })
        if (unit.mode === "Hide" && module.isImportant) {
          const context = getScopeHyps(current)
          const hidden = hideModule(context, usable, pipeline.onWarning)
          if (hidden !== context) current = adjoinAll(undefined, hidden)
        }
        continue
      }
      case "Submod":
        emit({ ...unit, module: normalize(pipeline, modules, current, unit.module) })
        continue
    }
  }
  const normalized = { ...module, body, depth: scope?.size ?? 0 }
  if (pipeline.latestModules === modules) pipeline.latestModules = new Map(modules)
  modules.set(module.name, normalized)
  return normalized
}
