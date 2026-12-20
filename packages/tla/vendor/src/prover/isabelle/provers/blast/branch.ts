import { orElseGoal, thenGoal, type GoalTactic } from "../../pure/tactical";
import { assumeTac, eqAssumeTac, ematchTac } from "../../pure/tactic";
import {
  unify,
  type BlastState,
  type Branch,
  type Choices,
  type Formula,
  type Level,
} from "./state";
import {
  GOAL_NAME,
  blastAconv,
  destConstApp,
  hasBlastSkolem,
  hasLooseBound0,
  incrBlastBoundvars,
  insTerm,
  isGoal,
  mkBlastAbs,
  mkBlastApp,
  mkBlastConst,
  mkBlastVar,
  varOccur,
  type BlastTerm,
} from "./term";

const negate = (state: BlastState, term: BlastTerm) =>
  mkBlastApp(mkBlastConst(state.context.data.notName), term);

export const negOfGoal = (state: BlastState, term: BlastTerm) => {
  const goal = destConstApp(term, GOAL_NAME);
  return goal === undefined ? term : negate(state, goal);
};

const negOfGoal2 = (state: BlastState, formula: Formula): Formula => ({
  term: negOfGoal(state, formula.term),
  md: formula.md,
});

export const negOfGoals = (state: BlastState, pairs: readonly Level[]): Level[] =>
  pairs.map((level) => ({
    safe: level.safe.map((formula) => negOfGoal2(state, formula)),
    unsafe: level.unsafe,
  }));

const substAtomic = (old: BlastTerm, replacement: BlastTerm, term: BlastTerm): BlastTerm => {
  if (term.kind === "Var" && term.ref.value !== undefined)
    return substAtomic(old, replacement, term.ref.value);
  if (term.kind === "Abs") {
    const body = substAtomic(old, replacement, term.body);
    return body === term.body ? term : mkBlastAbs(term.name, body);
  }
  if (term.kind === "App") {
    const fun = substAtomic(old, replacement, term.fun);
    const arg = substAtomic(old, replacement, term.arg);
    return fun === term.fun && arg === term.arg ? term : mkBlastApp(fun, arg);
  }
  return blastAconv(term, old) ? replacement : term;
};

const etaContractAtom = (term: BlastTerm): BlastTerm => {
  if (term.kind !== "Abs") return term;
  const body = etaContract2(term.body);
  return body.kind === "App" && body.arg.kind === "Bound" && body.arg.index === 0
    ? hasLooseBound0(body.fun)
      ? term
      : etaContractAtom(incrBlastBoundvars(-1, body.fun))
    : term;
};

const etaContract2 = (term: BlastTerm): BlastTerm =>
  term.kind === "App" ? mkBlastApp(term.fun, etaContractAtom(term.arg)) : etaContractAtom(term);

const substOccur = (term: BlastTerm, other: BlastTerm) => {
  const vars = term.kind === "Skolem" ? term.args : [];
  const occEq = (current: BlastTerm): boolean => blastAconv(term, current) || occ(current);
  const occ = (current: BlastTerm): boolean => {
    switch (current.kind) {
      case "Var":
        return current.ref.value === undefined
          ? !vars.includes(current.ref)
          : occEq(current.ref.value);
      case "Abs":
        return occEq(current.body);
      case "App":
        return occEq(current.arg) || occEq(current.fun);
      default:
        return false;
    }
  };
  return occEq(other);
};

const orientEquality = (state: BlastState, term: BlastTerm): [BlastTerm, BlastTerm] | undefined => {
  if (
    term.kind !== "App" ||
    term.fun.kind !== "App" ||
    term.fun.fun.kind !== "Const" ||
    term.fun.fun.name !== state.context.data.equalityName
  )
    return undefined;
  const left = etaContractAtom(term.fun.arg);
  const right = etaContractAtom(term.arg);
  const check = (old: BlastTerm, replacement: BlastTerm): [BlastTerm, BlastTerm] | undefined =>
    substOccur(old, replacement) ? undefined : [old, replacement];
  if (left.kind === "Skolem") return check(left, right);
  if (right.kind === "Skolem") return check(right, left);
  if (left.kind === "Free") return check(left, right);
  if (right.kind === "Free") return check(right, left);
  return undefined;
};

export const equalSubst = (
  state: BlastState,
  formula: BlastTerm,
  branch: Branch,
): Branch | undefined => {
  const oriented = orientEquality(state, formula);
  if (oriented === undefined) return undefined;
  const old = oriented[0];
  const replacement = oriented[1];
  const changedRev: Formula[] = [];
  const litsRev: BlastTerm[] = [];
  const branchLits = branch.lits;
  for (let index = branchLits.length - 1; index >= 0; index--) {
    const lit = branchLits[index];
    const substituted = substAtomic(old, replacement, lit);
    if (blastAconv(substituted, lit)) litsRev.push(substituted);
    else changedRev.push({ term: substituted, md: true });
  }
  litsRev.reverse();
  const subFormsInto = (forms: readonly Formula[]): Formula[] => {
    const keptRev: Formula[] = [];
    for (let index = forms.length - 1; index >= 0; index--) {
      const form = forms[index];
      const substituted = substAtomic(old, replacement, form.term);
      if (blastAconv(substituted, form.term)) keptRev.push(form);
      else changedRev.push({ term: substituted, md: form.md });
    }
    keptRev.reverse();
    return keptRev;
  };
  const pairs = branch.pairs;
  const framesRev: Level[] = [];
  for (let index = pairs.length - 1; index >= 0; index--) {
    const level = pairs[index];
    const safeKept = subFormsInto(level.safe);
    const unsafeKept = subFormsInto(level.unsafe);
    framesRev.push({ safe: safeKept, unsafe: unsafeKept });
  }
  changedRev.reverse();
  framesRev.push({ safe: changedRev, unsafe: [] });
  framesRev.reverse();
  return {
    pairs: framesRev,
    lits: litsRev,
    vars: branch.vars,
    lim: branch.lim,
  };
};

const eAssumeTac = (state: BlastState) => orElseGoal(eqAssumeTac, assumeTac(state.context.limits));

const eContrTac = (state: BlastState) =>
  thenGoal(ematchTac(state.context.limits, [state.context.data.notE]), eAssumeTac(state));

const close = (
  state: BlastState,
  left: BlastTerm,
  right: BlastTerm,
  tactic: (state: BlastState) => GoalTactic,
) => (unify(state, [], left, right) ? tactic(state) : undefined);

export const tryClose = (
  state: BlastState,
  formula: BlastTerm,
  literal: BlastTerm,
): GoalTactic | undefined => {
  const notName = state.context.data.notName;
  const formulaGoal = destConstApp(formula, GOAL_NAME);
  if (formulaGoal !== undefined) return close(state, formulaGoal, literal, eAssumeTac);
  const literalGoal = destConstApp(literal, GOAL_NAME);
  if (literalGoal !== undefined) return close(state, formula, literalGoal, eAssumeTac);
  const formulaNot = destConstApp(formula, notName);
  if (formulaNot !== undefined) return close(state, formulaNot, literal, eContrTac);
  const literalNot = destConstApp(literal, notName);
  if (literalNot !== undefined) return close(state, formula, literalNot, eContrTac);
  return undefined;
};

const hasSkolem = (term: BlastTerm): boolean => {
  if (!hasBlastSkolem(term)) return false;
  switch (term.kind) {
    case "Skolem":
      return true;
    case "Abs":
      return hasSkolem(term.body);
    case "App":
      return hasSkolem(term.fun) || hasSkolem(term.arg);
    default:
      return false;
  }
};

export const joinMd = (isDuplicable: boolean, terms: readonly BlastTerm[]): Formula[] =>
  terms.map((term) => ({ term, md: hasSkolem(term) || isDuplicable }));

const clashVar = (state: BlastState, vars: readonly BlastTerm[], count: number, top: number) => {
  if (vars.length === 0) return false;
  for (
    let remaining = count, position = top - 1;
    remaining !== 0 && position >= 0;
    remaining -= 1
  ) {
    const ref = state.trail[position];
    if (vars.some((term) => varOccur(ref, term))) return true;
    position -= 1;
  }
  return false;
};

export const prune = (
  state: BlastState,
  nbrs: number,
  nxtVars: readonly BlastTerm[],
  choices: Choices,
): Choices => {
  if (nbrs === 1) return choices;
  let last = choices;
  let ntrl = state.trail.length;
  for (let current = choices; current !== undefined; current = current.tail) {
    const choice = current.head;
    if (choice.nbrs < nbrs) return last;
    if (choice.nbrs > nbrs) continue;
    if (clashVar(state, nxtVars, ntrl - choice.ntrl, ntrl)) return last;
    last = current.tail;
    ntrl = choice.ntrl;
  }
  return last;
};

export const nextVars = (brs: readonly Branch[]) =>
  brs.length === 0 ? [] : brs[0].vars.map((ref) => mkBlastVar(ref));

export const addLit = (state: BlastState, term: BlastTerm, lits: readonly BlastTerm[]) => {
  const goal = destConstApp(term, GOAL_NAME);
  if (goal === undefined) return insTerm(term, lits);
  const notName = state.context.data.notName;
  const isBad = (lit: BlastTerm) => {
    if (isGoal(lit)) return true;
    const negated = destConstApp(lit, notName);
    return negated !== undefined && blastAconv(goal, negated);
  };
  const change = (lit: BlastTerm): BlastTerm[] => {
    const inner = destConstApp(lit, GOAL_NAME) ?? destConstApp(lit, notName);
    if (inner === undefined) return [lit];
    return blastAconv(goal, inner) ? [] : [negate(state, inner)];
  };
  return [
    mkBlastApp(mkBlastConst(GOAL_NAME), goal),
    ...(lits.some(isBad) ? lits.flatMap(change) : lits),
  ];
};

export const log4 = (count: number): number => (count < 4 ? 0 : 1 + log4(Math.floor(count / 4)));

export const match = (state: BlastState, pattern: BlastTerm, term: BlastTerm): boolean => {
  if (pattern.kind === "Var") return true;
  if (pattern.kind === "Const" && term.kind === "Const") {
    const notName = state.context.data.notName;
    return (
      (pattern.name === GOAL_NAME && term.name === notName) ||
      (pattern.name === notName && term.name === GOAL_NAME) ||
      (pattern.name === term.name &&
        pattern.typargs.length === term.typargs.length &&
        pattern.typargs.every((arg, index) => match(state, arg, term.typargs[index])))
    );
  }
  if (pattern.kind === "Free" && term.kind === "Free") return pattern.name === term.name;
  if (pattern.kind === "Bound" && term.kind === "Bound") return pattern.index === term.index;
  if (pattern.kind === "Abs" && term.kind === "Abs") return match(state, pattern.body, term.body);
  if (pattern.kind === "App" && term.kind === "App")
    return match(state, pattern.fun, term.fun) && match(state, pattern.arg, term.arg);
  return false;
};
