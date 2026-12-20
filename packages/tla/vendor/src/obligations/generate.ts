import { TlapmBugError, TlaProofError } from "../errors";
import { isEqualExpr } from "./equality";
import {
  AT_NOWHERE,
  placeAt,
  exprifySequent,
  getDefinitionHyp,
  getErrorNote,
  getFact,
  getLocalDefn,
  getTrue,
  isBuiltinApply,
  mapAccumulate,
  type Defn,
  type Expr,
  type Hyp,
  type Locus,
  type Sequent,
  type Time,
  type Visibility,
  type Warn,
} from "./expression";
import { bindTheoremName, getUnitHyps, type Mule } from "./module";
import type { OldMethod } from "./pragma";
import {
  getStepName,
  type Obligation,
  type ObligationKind,
  type Proof,
  type Step,
  type StepNumber,
  type UseDef,
  type Usable,
} from "./proof";
import { shiftExpr } from "./substitution";
import { getScopeTime } from "./temporal";

const isAnonymous = (step: StepNumber | undefined) => step?.kind === "Named" && step.isAnonymous;

const getAssumedFacts = (offset: number, sequent: Sequent) =>
  sequent.context.flatMap((hyp, index) =>
    hyp.kind === "Fact" && hyp.visibility === "Visible"
      ? [shiftExpr(offset + sequent.context.length - 1 - index, hyp.expression)]
      : [],
  );

export const getStepDefinition = (step: Step, body: Expr, time: Time) => {
  if (!step.step) throw new TlapmBugError();
  return getDefinitionHyp(
    { kind: "Operator", name: getStepName(step.step), body, location: step.location },
    { kind: "Proof", time },
    "Visible",
    true,
    step.location,
  );
};

export const getDefineHyp = (definition: Defn): Hyp => ({
  ...getLocalDefn(definition),
  location: definition.location,
});

type Assertion = Extract<Step, { kind: "Assert" | "Suffices" }>;

export const proveAssertion = (context: Hyp[], step: Assertion, time: Time) => {
  const sequent = step.sequent;
  const visibility: Visibility = isAnonymous(step.step) ? "Visible" : "Hidden";
  const hyps = sequent.context.map((hyp): Hyp =>
    hyp.kind === "Fact" ? { ...hyp, visibility } : hyp,
  );
  const body = placeAt({ kind: "List", bullet: "Refs", items: getAssumedFacts(2, sequent) }, step);
  const scopeTime = getScopeTime(sequent.context, time);
  return {
    context: [
      ...context,
      ...hyps,
      getFact(getTrue(step), "Hidden", time, step.location),
      getStepDefinition(step, body, scopeTime),
      getFact(placeAt({ kind: "Ix", index: 1 }, step), "Hidden", scopeTime, step.location),
    ],
    active: shiftExpr(3, sequent.active),
    time: scopeTime,
  };
};

export const getAssertionFact = (step: Assertion, time: Time) =>
  getFact(
    placeAt({ kind: "Ix", index: 1 }, step),
    step.kind === "Suffices" || isAnonymous(step.step) ? "Visible" : "Hidden",
    time,
    step.location,
  );

export const useAssertion = (context: Hyp[], goal: Expr, step: Assertion, time: Time) => {
  return {
    context: [
      ...context,
      getStepDefinition(step, placeAt(exprifySequent(step.sequent), step), time),
      getAssertionFact(step, time),
    ],
    active: shiftExpr(2, goal),
  };
};

const getFactTime = (context: Hyp[], fact: Expr, time: Time): Time => {
  if (fact.kind !== "Ix") return time;
  const hyp = context[context.length - fact.index];
  if (hyp?.kind === "Fact") return hyp.time;
  return hyp?.kind === "Defn" && typeof hyp.whereDefined === "object"
    ? hyp.whereDefined.time
    : time;
};

const setDefinitions = (context: Hyp[], defs: UseDef[], visibility: Visibility) => {
  let result = context;
  for (const def of defs) {
    if (def.kind !== "Dx") throw new TlaProofError(`Unknown definition ${def.name}`);
    const index = result.length - def.index;
    const hyp = result[index];
    if (!hyp) continue;
    if (hyp.kind !== "Defn") throw new TlaProofError("Indicated point is not a definition");
    if (hyp.visibility === visibility) continue;
    if (result === context) result = context.slice();
    result[index] = { ...hyp, visibility };
  }
  return result;
};

const isDomainMatch = (fact: Expr, domain: Expr) =>
  isBuiltinApply(fact, "Mem") &&
  fact.args[0]?.kind === "Ix" &&
  fact.args[0].index === 0 &&
  isEqualExpr(domain, fact.args[1]);

const hideExpression = (context: Hyp[], fact: Expr, onWarning: Warn): Hyp[] => {
  let isFound = false;
  let current = fact;
  let result = context;
  for (let index = context.length - 1; index >= 0; index--) {
    current = shiftExpr(-1, current);
    const hyp = context[index];
    if (hyp.kind === "Fact" && isEqualExpr(hyp.expression, current)) {
      isFound = true;
      if (hyp.visibility === "Hidden") continue;
      if (result === context) result = context.slice();
      result[index] = { ...hyp, visibility: "Hidden" };
      continue;
    }
    if (hyp.kind === "Fresh" && hyp.domain && isDomainMatch(current, hyp.domain)) {
      isFound = true;
      if (hyp.domainVisibility === "Hidden") continue;
      if (result === context) result = context.slice();
      result[index] = { ...hyp, domainVisibility: "Hidden" };
    }
  }
  if (!isFound) {
    const message = "This expression does not appear in the context and cannot be hidden.";
    onWarning(getErrorNote(fact.location, `${message}\n`));
    throw new TlaProofError(message, { failure: "proof.Gen.set_expr" });
  }
  return result;
};

export const hideStep = (context: Hyp[], usable: Usable, onWarning: Warn) =>
  usable.facts.reduceRight(
    (current, fact) => hideExpression(current, fact, onWarning),
    setDefinitions(context, usable.defs, "Hidden"),
  );

export const hideModule = (context: Hyp[], usable: Usable, onWarning: Warn) => {
  let current = setDefinitions(context, usable.defs, "Hidden");
  // Deviation from tlapm: HIDE adds no hypotheses, so shifting later facts can hide the wrong ones.
  for (const fact of usable.facts) current = hideExpression(current, fact, onWarning);
  return current;
};

export interface LineRange {
  start: number;
  end: number;
}

interface ProofSummary {
  total: number;
  absent: Locus[];
  omitted: Locus[];
}

const addSummary = (summary: ProofSummary, next: ProofSummary) => {
  summary.total += next.total;
  for (let index = 0; index < next.absent.length; index++) summary.absent.push(next.absent[index]);
  for (let index = 0; index < next.omitted.length; index++)
    summary.omitted.push(next.omitted[index]);
};

export interface TheoremSummary extends ProofSummary {
  location: Locus | undefined;
}

export interface ModuleSummary extends ProofSummary {
  theorems: TheoremSummary[];
}

interface GeneratedStep {
  sequent: Sequent;
  step: Step;
  time: Time;
}

export const createGenerator = (inputFiles: Set<string>, lines: LineRange, onWarning: Warn) => {
  const obligate = (
    sequent: Sequent,
    from: { location?: Locus; method?: OldMethod; isEnabledAxiomsSound?: boolean },
    kind: ObligationKind,
    summary: ProofSummary | undefined,
  ): Obligation => {
    if (summary) {
      summary.total++;
      if (kind.kind === "Omitted" && from.location) {
        if (kind.omission === "Implicit") summary.absent.push(from.location);
        if (kind.omission === "Explicit") summary.omitted.push(from.location);
      }
    }
    const location = from.location;
    if (
      kind.kind === "Omitted" ||
      (location && (location.startLine < lines.start || location.endLine > lines.end))
    )
      return "Skipped";
    return {
      sequent,
      location,
      kind,
      method: from.method,
      isEnabledAxiomsSound: from.isEnabledAxiomsSound,
    };
  };

  const generate = (
    sequent: Sequent,
    proof: Proof,
    time: Time,
    summary: ProofSummary | undefined,
  ): Proof => {
    const location = proof.location;
    if (
      !location ||
      !inputFiles.has(location.file) ||
      location.endLine < lines.start ||
      location.startLine > lines.end
    )
      return proof;
    switch (proof.kind) {
      case "Obvious":
        return { ...proof, obligation: obligate(sequent, proof, { kind: "Main" }, summary) };
      case "Omitted":
        return {
          ...proof,
          obligation: obligate(
            sequent,
            proof,
            { kind: "Omitted", omission: proof.omission },
            summary,
          ),
        };
      case "Error":
        return {
          ...proof,
          obligation: obligate(sequent, proof, { kind: "Error", message: proof.message }, summary),
        };
      case "By":
        throw new TlaProofError("Proof.Gen.generate");
      case "Steps": {
        const [inner, steps] = mapAccumulate({ sequent, time }, proof.steps, (state, step) => {
          const next = generateStep(state.sequent, step, state.time, summary);
          return [next, next.step];
        });
        const qedProof = generate(inner.sequent, proof.qed.proof, inner.time, summary);
        return { ...proof, steps, qed: { ...proof.qed, proof: qedProof } };
      }
    }
  };

  const generateStep = (
    sequent: Sequent,
    step: Step,
    time: Time,
    summary: ProofSummary | undefined,
  ): GeneratedStep => {
    switch (step.kind) {
      case "Forget": {
        const count = sequent.context.length;
        const context = sequent.context.map((hyp, index): Hyp =>
          hyp.kind === "Fact" && hyp.visibility === "Visible" && step.count + index < count
            ? { ...hyp, visibility: "Hidden" }
            : hyp,
        );
        return { sequent: { ...sequent, context }, step, time };
      }
      case "Use": {
        const usable = step.usable;
        if (usable.defs.length === 0 && usable.facts.length === 1) {
          const fact = usable.facts[0];
          const obligation = obligate(
            { ...sequent, active: fact },
            step,
            { kind: "Support" },
            summary,
          );
          return {
            sequent: {
              context: [
                ...sequent.context,
                {
                  ...getFact(
                    fact,
                    "Visible",
                    getFactTime(sequent.context, fact, time),
                    fact.location,
                  ),
                  useLocation: step.useLocation,
                },
              ],
              active: shiftExpr(1, sequent.active),
            },
            step: { ...step, obligation },
            time,
          };
        }
        if (usable.facts.length > 0)
          throw new TlaProofError("Proof.Gen.gen_step: USE with facts and definitions");
        const context = setDefinitions(sequent.context, usable.defs, "Visible");
        return { sequent: { ...sequent, context }, step, time };
      }
      case "Hide": {
        const context = hideStep(sequent.context, step.usable, onWarning);
        return { sequent: { ...sequent, context }, step, time };
      }
      case "Define":
        return {
          sequent: {
            context: [...sequent.context, ...step.definitions.map(getDefineHyp)],
            active: shiftExpr(step.definitions.length, sequent.active),
          },
          step,
          time,
        };
      case "Assert": {
        const inner = proveAssertion(sequent.context, step, time);
        const proof = generate(inner, step.proof, inner.time, summary);
        const generated: Step = { ...step, proof };
        return {
          sequent: useAssertion(sequent.context, sequent.active, generated, time),
          step: generated,
          time,
        };
      }
      case "Suffices": {
        const proof = generate(
          useAssertion(sequent.context, sequent.active, step, time),
          step.proof,
          time,
          summary,
        );
        const generated: Step = { ...step, proof };
        const next = proveAssertion(sequent.context, generated, time);
        return { sequent: next, step: generated, time: next.time };
      }
      default:
        throw new TlaProofError("Proof.Gen.gen_step");
    }
  };

  const mutateOne = (
    context: Hyp[],
    usable: Usable,
    location: Locus | undefined,
    obligations: Obligation[],
  ): Hyp[] => {
    const step: StepNumber = { kind: "Unnamed", level: 0, id: 0 };
    const generated = generateStep(
      { context, active: { ...AT_NOWHERE, location } },
      { kind: "Use", usable, isOnly: false, location, step, useLocation: location },
      "Always",
      undefined,
    );
    if (generated.step.obligation) obligations.push(generated.step.obligation);
    return generated.sequent.context;
  };

  const mutate = (
    context: Hyp[],
    mode: "Use" | "Hide",
    usable: Usable,
    location: Locus | undefined,
    obligations: Obligation[],
  ): Hyp[] => {
    if (mode === "Hide") return hideModule(context, usable, onWarning);
    let current =
      usable.defs.length === 0
        ? context
        : mutateOne(context, { defs: usable.defs, facts: [] }, location, obligations);
    for (let index = 0; index < usable.facts.length; index++) {
      const facts = [shiftExpr(index, usable.facts[index])];
      current = mutateOne(current, { defs: [], facts }, location, obligations);
    }
    return current;
  };

  const collect = (proof: Proof, obligations: Obligation[]) => {
    if (proof.kind !== "Steps") {
      if (proof.obligation && !proof.isSuppressed) obligations.push(proof.obligation);
      return;
    }
    collect(proof.qed.proof, obligations);
    for (let index = 0; index < proof.steps.length; index++) {
      const step = proof.steps[index];
      if (step.kind === "Use" && step.obligation && !step.isSuppressed)
        obligations.push(step.obligation);
      if ("proof" in step) collect(step.proof, obligations);
    }
  };

  const generateModule = (
    context: Hyp[],
    module: Mule,
    obligations: Obligation[],
  ): ModuleSummary => {
    const summary: ModuleSummary = { total: 0, absent: [], omitted: [], theorems: [] };
    let current = context;
    for (const unit of module.body) {
      switch (unit.kind) {
        case "Theorem": {
          const binding = bindTheoremName(unit.name, unit.sequent, unit.location);
          for (const hyp of binding.hyps) current.push(hyp);
          const innerContext =
            unit.proof.kind === "Omitted"
              ? binding.sequent.context
              : current.concat(binding.sequent.context);
          const theorem: TheoremSummary = {
            total: 0,
            absent: [],
            omitted: [],
            location: unit.location,
          };
          const proof = generate(
            { context: innerContext, active: binding.sequent.active },
            unit.proof,
            getScopeTime(innerContext, "Always"),
            theorem,
          );
          collect(proof, obligations);
          summary.theorems.push(theorem);
          addSummary(summary, theorem);
          const fact: Expr =
            unit.name === undefined
              ? placeAt(exprifySequent(unit.sequent), unit)
              : { kind: "Ix", index: 1, location: unit.location };
          current.push(getFact(fact, "Hidden", "Always", unit.location));
          continue;
        }
        case "Submod":
          addSummary(summary, generateModule(current.slice(), unit.module, obligations));
          continue;
        case "Mutate":
          current = mutate(current, unit.mode, unit.usable, unit.location, obligations);
          continue;
        default:
          for (const hyp of getUnitHyps(unit)) current.push(hyp);
      }
    }
    return summary;
  };

  return generateModule;
};
