import type { GoalTactic } from "../../pure/tactical";
import type { Limits } from "../../pure/interrupt";
import type { List } from "../../pure/list";
import type { Net } from "../../pure/net";
import type { TaggedRule } from "../../pure/tactic";
import type { Thm } from "../../pure/thm";
import type { Claset } from "../classical";
import type { RuleTemplate } from "./rules";
import { blastAconv, varOccur, wkNorm, type BlastTerm, type ConstType, type VarRef } from "./term";

interface BlastData {
  readonly trueprop: string;
  readonly equalityName: string;
  readonly notName: string;
  readonly notE: Thm;
  readonly ccontr: Thm;
  readonly hypSubstTac: (limits: Limits) => GoalTactic;
  readonly classical: Thm;
  readonly atomize: readonly Thm[];
}

export interface BlastContext {
  readonly limits: Limits;
  readonly claset: Claset;
  readonly data: BlastData;
  readonly consts: ReadonlyMap<string, ConstType>;
  readonly elimTemplates: WeakMap<Thm, RuleTemplate>;
  readonly introTemplates: WeakMap<Thm, RuleTemplate>;
}

export interface Formula {
  readonly term: BlastTerm;
  readonly md: boolean;
}

export interface Level {
  readonly safe: readonly Formula[];
  readonly unsafe: readonly Formula[];
}

export interface Branch {
  readonly pairs: readonly Level[];
  readonly lits: readonly BlastTerm[];
  readonly vars: readonly VarRef[];
  readonly lim: number;
}

interface Choice {
  readonly ntrl: number;
  readonly nbrs: number;
  readonly token: object | undefined;
}

export interface BlastState {
  readonly context: BlastContext;
  nextSkolem: number;
  readonly trail: VarRef[];
  readonly netMatched: Net<TaggedRule>[];
  readonly netWork: Net<TaggedRule>[];
}

export type Choices = List<Choice> | undefined;

export interface BacktrackSignal {
  readonly kind: "backtrack";
  token: object | undefined;
}

export const BACKTRACK: BacktrackSignal = { kind: "backtrack", token: undefined };

export const backtrackTo = (choices: Choices): BacktrackSignal => {
  BACKTRACK.token = choices?.head.token;
  return BACKTRACK;
};

export const nextSkolemId = (state: BlastState) => {
  state.nextSkolem += 1;
  return state.nextSkolem;
};

export const clearTo = (state: BlastState, count: number) => {
  const trail = state.trail;
  for (let index = trail.length - 1; index >= count; index -= 1) {
    trail[index].value = undefined;
  }
  trail.length = count;
};

const updateVar = (
  state: BlastState,
  vars: readonly VarRef[],
  variable: Extract<BlastTerm, { kind: "Var" }>,
  term: BlastTerm,
): boolean => {
  if (variable === term || (term.kind === "Var" && variable.ref === term.ref)) return true;
  if (blastAconv(variable, term)) return true;
  if (varOccur(variable.ref, term)) return false;
  if (vars.length > 0 && vars.includes(variable.ref)) variable.ref.value = term;
  else if (term.kind === "Var" && vars.length > 0 && vars.includes(term.ref))
    term.ref.value = variable;
  else {
    variable.ref.value = term;
    state.trail.push(variable.ref);
  }
  return true;
};

const unifyAux = (
  state: BlastState,
  vars: readonly VarRef[],
  left: BlastTerm,
  right: BlastTerm,
): boolean => {
  if (left === right) return true;
  const normalLeft = wkNorm(left);
  const normalRight = wkNorm(right);
  if (normalLeft === normalRight) return true;
  if (normalLeft.kind === "Var") return updateVar(state, vars, normalLeft, normalRight);
  if (normalRight.kind === "Var") return updateVar(state, vars, normalRight, normalLeft);
  if (normalLeft.kind === "Const" && normalRight.kind === "Const") {
    if (normalLeft.name !== normalRight.name) return false;
    const leftArgs = normalLeft.typargs;
    const rightArgs = normalRight.typargs;
    if (leftArgs.length !== rightArgs.length) return false;
    for (let index = 0; index < leftArgs.length; index += 1) {
      if (!unifyAux(state, vars, leftArgs[index], rightArgs[index])) return false;
    }
    return true;
  }
  if (normalLeft.kind === "Abs" && normalRight.kind === "Abs")
    return unifyAux(state, vars, normalLeft.body, normalRight.body);
  if (normalLeft.kind === "App" && normalRight.kind === "App")
    return (
      unifyAux(state, vars, normalLeft.fun, normalRight.fun) &&
      unifyAux(state, vars, normalLeft.arg, normalRight.arg)
    );
  return blastAconv(normalLeft, normalRight);
};

export const unify = (
  state: BlastState,
  vars: readonly VarRef[],
  left: BlastTerm,
  right: BlastTerm,
): boolean => {
  const start = state.trail.length;
  if (unifyAux(state, vars, left, right)) return true;
  clearTo(state, start);
  return false;
};
