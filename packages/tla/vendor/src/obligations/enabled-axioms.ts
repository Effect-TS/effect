import { TlapmBugError } from "../errors";
import {
  adjoin,
  adjoinAll,
  AT_NOWHERE,
  getCitedDefinition,
  getErrorNote,
  getFact,
  type Defn,
  type Expr,
  type Hyp,
  type Scope,
  type Warn,
} from "./expression";
import { getAssertionFact, getDefineHyp, getStepDefinition, hideStep } from "./generate";
import { getContextLevel, getExprLevel, getLevelInfo } from "./levels";
import type { Proof, Step } from "./proof";

interface CheckState {
  context: Hyp[];
  level: number;
}

const DUMMY_FACT = getFact(AT_NOWHERE, "Visible", "Always", undefined);

const getTarget = (context: Hyp[], index: number, expression: Expr) =>
  expression.kind === "Ix" ? context[index - expression.index] : undefined;

// Deviation from tlapm: Aliases can select ENABLEDaxioms regardless of their declaration name.
const isDirective = (context: Hyp[], index: number, expression: Expr) => {
  if (expression.kind === "With") return expression.method.name === "enabledaxioms";
  const cited = getCitedDefinition(context, index, expression);
  if (!cited) return false;
  const definition = cited.definition;
  if (definition.kind === "Operator")
    return (
      cited.visibility === "Visible" &&
      definition.body.kind === "With" &&
      definition.body.method.name === "enabledaxioms"
    );
  if (definition.kind !== "Bpragma") return false;
  const args = expression.kind === "Apply" ? expression.args : undefined;
  for (let group = 0; group < definition.methods.length; group++) {
    const settings = definition.methods[group];
    let argumentIndex = 0;
    let isEnabled = false;
    for (let position = 0; position < settings.length; position++) {
      const setting = settings[position];
      if (setting.hint === "prover") {
        const value = setting.value.kind === "Default" ? args?.[argumentIndex] : setting.value;
        isEnabled = value?.kind === "String" && value.value === "enabledaxioms";
      }
      if (setting.value.kind === "Default") argumentIndex++;
    }
    if (isEnabled && argumentIndex === (args?.length ?? 0)) return true;
  }
  return false;
};

// Deviation from tlapm: a bare reference to an action is an action-level assumption too.
export const getAssumptionLevel = (context: Hyp[], stepLevels?: ReadonlyMap<Defn, number>) => {
  let scope: Scope | undefined;
  let level = 0;
  for (let index = 0; index < context.length; index++) {
    const hyp = context[index];
    const previous = scope;
    scope = adjoin(scope, hyp);
    if (hyp.kind !== "Fact" || hyp.visibility !== "Visible" || hyp.expression.kind === "At")
      continue;
    const target = getTarget(context, index, hyp.expression);
    const proved = target?.kind === "Defn" ? stepLevels?.get(target.definition) : undefined;
    level = Math.max(level, proved ?? getExprLevel(previous, hyp.expression));
  }
  return level;
};

const visitTheorem = (context: Hyp[], proof: Proof, onWarning: Warn, isChecking: boolean) => {
  let isUsed = false;
  const stepLevels = new Map<Defn, number>();

  const getLevels = (innerContext: Hyp[], step: Extract<Step, { kind: "Assert" | "Suffices" }>) => {
    if (!isChecking) return { hyps: 0, sequent: 0 };
    const hyps = getContextLevel(adjoinAll(undefined, innerContext), step.sequent.context);
    return {
      hyps: hyps.level,
      sequent: Math.max(hyps.level, getLevelInfo(hyps.scope, step.sequent.active).level),
    };
  };

  const checkLeaf = (state: CheckState, innerProof: Proof, isOnly: boolean): Proof => {
    const innerContext = state.context;
    if (!isChecking && isUsed) return innerProof;
    const isFound =
      innerProof.method?.name === "enabledaxioms" ||
      innerContext.some(
        (hyp, index) =>
          hyp.kind === "Fact" &&
          (!isChecking || hyp.visibility === "Visible") &&
          isDirective(innerContext, index, hyp.expression),
      );
    if (!isChecking) {
      isUsed = isFound;
      return innerProof;
    }
    if (isOnly && !isFound) return { ...innerProof, isEnabledAxiomsSound: true };
    const level = getAssumptionLevel(innerContext, stepLevels);
    if (!isOnly) state.level = Math.max(state.level, level);
    if (!isFound || level <= 1) return { ...innerProof, isEnabledAxiomsSound: true };
    onWarning(
      getErrorNote(
        innerProof.location,
        "ENABLEDaxioms depends on assumption of expression level > 1",
      ),
    );
    return { ...innerProof, isEnabledAxiomsSound: false };
  };

  const visitStep = (state: CheckState, step: Step): Step => {
    switch (step.kind) {
      case "Forget": {
        const count = state.context.length;
        for (let index = 0; index + step.count < count; index++) {
          const hyp = state.context[index];
          if (hyp.kind === "Fact" && hyp.visibility === "Visible")
            state.context[index] = { ...hyp, visibility: "Hidden" };
        }
        return step;
      }
      case "Hide":
        state.context = hideStep(state.context, step.usable, onWarning);
        return step;
      case "Assert": {
        const levels = getLevels(state.context, step);
        const definition = getStepDefinition(step, AT_NOWHERE, "Always");
        const inner = {
          context: [...state.context, ...step.sequent.context, DUMMY_FACT, definition, DUMMY_FACT],
          level: 0,
        };
        stepLevels.set(definition.definition, levels.hyps);
        const innerProof = visitProof(inner, step.proof);
        state.level = inner.level < 2 ? inner.level : Math.min(levels.sequent, inner.level);
        stepLevels.set(definition.definition, state.level);
        // Deviation from tlapm: hiding a literal leaves the anonymous assertion of that literal visible.
        state.context.push(definition, getAssertionFact(step, "Always"));
        return { ...step, proof: innerProof };
      }
      case "Suffices": {
        const levels = getLevels(state.context, step);
        const definition = getStepDefinition(step, AT_NOWHERE, "Always");
        const inner = {
          context: [...state.context, definition, getAssertionFact(step, "Always")],
          level: 0,
        };
        stepLevels.set(definition.definition, levels.sequent);
        const innerProof = visitProof(inner, step.proof);
        // Deviation from tlapm: a nested SUFFICES must retain the enclosing proof's dependence on its QED.
        state.level = Math.max(levels.sequent, inner.level);
        stepLevels.set(definition.definition, levels.hyps);
        for (const hyp of step.sequent.context) state.context.push(hyp);
        state.context.push(DUMMY_FACT, definition, DUMMY_FACT);
        return { ...step, proof: innerProof };
      }
      case "Use": {
        const facts = step.usable.facts;
        if (step.usable.defs.length === 0 && facts.length === 1) {
          state.context.push(getFact(facts[0], "Visible", "Always", facts[0].location));
        } else {
          for (let index = 0; index < facts.length; index++) state.context.push(DUMMY_FACT);
        }
        return step;
      }
      case "Define":
        for (const definition of step.definitions) state.context.push(getDefineHyp(definition));
        return step;
      default:
        throw new TlapmBugError();
    }
  };

  const visitProof = (state: CheckState, innerProof: Proof): Proof => {
    switch (innerProof.kind) {
      case "Omitted":
      case "Error":
        return innerProof;
      case "Obvious":
        return checkLeaf(state, innerProof, false);
      case "By":
        return checkLeaf(state, innerProof, innerProof.isOnly);
      case "Steps": {
        const steps = innerProof.steps.map((step) => visitStep(state, step));
        const qed = { ...innerProof.qed, proof: visitProof(state, innerProof.qed.proof) };
        return { ...innerProof, steps, qed };
      }
    }
  };

  const visited = visitProof(
    { context: proof.kind === "Steps" ? context.slice() : context, level: 0 },
    proof,
  );
  return { isUsed, proof: visited };
};

export const checkEnabledAxioms = (context: Hyp[], proof: Proof, onWarning: Warn) =>
  visitTheorem(context, proof, onWarning, false).isUsed
    ? visitTheorem(context, proof, onWarning, true).proof
    : proof;
