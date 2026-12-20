import { isIsabelleError, TlaIsabelleError } from "../../../errors";
import {
  betaNorm,
  emptyEnvir,
  etaContract,
  isEmptyEnvir,
  above,
  normTerm,
  type Envir,
  type TEnv,
} from "./envir";
import {
  allConst,
  assumProblems,
  countPrems,
  flattenParams,
  incrIndexes,
  liftAbs,
  liftAll,
  listAll,
  listImplies,
  isAllAbs,
  isImplies,
  mkEquals,
  mkImplies,
  occs,
  stripAssums,
  stripImpConcl,
  stripImpPrems,
  stripPrems,
  stripAssumsConcl,
} from "./logic";
import {
  emptySeq,
  flatSeq,
  itRightSeq,
  deferSeq,
  makeSeq,
  mappSeq,
  chopSeq,
  consSeq,
  mapSeq,
  type Seq,
} from "./seq";
import { everyTableValue, isEmptyTable, lookupTable } from "./table";
import { substType, type TyEnv } from "./type";
import {
  HAS_VAR,
  abstractOver,
  aconv,
  betapply,
  couldUnify,
  eqTyp,
  existsSubterm,
  fastypeOf,
  maxidxOfTerm,
  mkAbs,
  mkApp,
  mkConst,
  mkFree,
  mkVar,
  propT,
  stripAllBody,
  stripAllVars,
  substBound,
  type Term,
  type Var,
} from "./term";
import type { Limits } from "./interrupt";
import { smashUnifiers, unifiers, type Tpair, type Unifier } from "./unify";
import { normTermSkip, renameBvars, stripApply, stripAssums2, unifyVarTypes } from "./bicompose";

const kernel: unique symbol = Symbol("kernel");

export interface Thm {
  readonly maxidx: number;
  readonly hyps: readonly Term[];
  readonly tpairs: readonly Tpair[];
  readonly prop: Term;
  readonly [kernel]: true;
}

const EMPTY_TERMS: readonly Term[] = [];
const EMPTY_TPAIRS: readonly Tpair[] = [];

class ThmImpl implements Thm {
  readonly maxidx: number;
  readonly hyps: readonly Term[];
  readonly tpairs: readonly Tpair[];
  readonly prop: Term;
  readonly [kernel] = true as const;

  constructor(maxidx: number, hyps: readonly Term[], tpairs: readonly Tpair[], prop: Term) {
    this.maxidx = maxidx;
    this.hyps = hyps;
    this.tpairs = tpairs;
    this.prop = prop;
  }
}

const makeThm = (
  maxidx: number,
  hyps: readonly Term[],
  tpairs: readonly Tpair[],
  prop: Term,
): Thm => new ThmImpl(maxidx, hyps, tpairs, prop);

const unionHyps = (left: readonly Term[], right: readonly Term[]): readonly Term[] => {
  if (right.length === 0) return left;
  if (left.length === 0) return right;
  let result: Term[] | undefined;
  for (let rightIndex = 0; rightIndex < right.length; rightIndex++) {
    const hyp = right[rightIndex];
    let found = false;
    for (let leftIndex = 0; leftIndex < left.length; leftIndex++) {
      if (aconv(hyp, left[leftIndex])) {
        found = true;
        break;
      }
    }
    if (!found) {
      if (result === undefined) result = left.slice();
      result.push(hyp);
    }
  }
  return result ?? left;
};

const unionTpairs = (left: readonly Tpair[], right: readonly Tpair[]): readonly Tpair[] => {
  if (right.length === 0) return left;
  if (left.length === 0) return right;
  let result: Tpair[] | undefined;
  for (let rightIndex = 0; rightIndex < right.length; rightIndex++) {
    const pair = right[rightIndex];
    let found = false;
    for (let leftIndex = 0; leftIndex < left.length; leftIndex++) {
      const other = left[leftIndex];
      if (aconv(pair[0], other[0]) && aconv(pair[1], other[1])) {
        found = true;
        break;
      }
    }
    if (!found) {
      if (result === undefined) result = left.slice();
      result.push(pair);
    }
  }
  return result ?? left;
};

const maxidxTpairs = (tpairs: readonly Tpair[], maxidx: number) =>
  tpairs.reduce((result, pair) => maxidxOfTerm(pair[1], maxidxOfTerm(pair[0], result)), maxidx);

export const axiomThm = (prop: Term): Thm =>
  makeThm(maxidxOfTerm(prop), EMPTY_TERMS, EMPTY_TPAIRS, prop);

export const nprems = (thm: Thm) => countPrems(thm.prop);
export const premsOf = (thm: Thm) => stripImpPrems(thm.prop);
export const conclOf = (thm: Thm) => stripImpConcl(thm.prop);

export const majorPremOf = (thm: Thm) => {
  const premise = premsOf(thm)[0];
  if (premise === undefined)
    throw new TlaIsabelleError("THM", "major_prem_of: rule with no premises");
  return stripAssumsConcl(premise);
};

export const tryPremOf = (thm: Thm, index: number): Term | undefined => {
  if (index < 1) return undefined;
  let current = thm.prop;
  for (let pos = 1; pos < index; pos++) {
    if (!isImplies(current)) return undefined;
    current = current.arg;
  }
  return isImplies(current) ? current.fun.arg : undefined;
};

export const premOf = (thm: Thm, index: number) => {
  const premise = tryPremOf(thm, index);
  if (premise === undefined) throw new TlaIsabelleError("THM", `No subgoal ${index}`);
  return premise;
};

export const assume = (prop: Term): Thm => {
  if (!eqTyp(fastypeOf(prop), propT)) throw new TlaIsabelleError("THM", "assume: prop");
  if (maxidxOfTerm(prop) !== -1) throw new TlaIsabelleError("THM", "assume: variables");
  return makeThm(-1, [prop], EMPTY_TPAIRS, prop);
};

export const impliesIntr = (premise: Term, thm: Thm): Thm => {
  if (!eqTyp(fastypeOf(premise), propT))
    throw new TlaIsabelleError("THM", "implies_intr: assumptions must have type prop");
  return makeThm(
    Math.max(maxidxOfTerm(premise), thm.maxidx),
    thm.hyps.filter((hyp) => !aconv(hyp, premise)),
    thm.tpairs,
    mkImplies(premise, thm.prop),
  );
};

export const impliesElim = (major: Thm, minor: Thm): Thm => {
  const prop = major.prop;
  if (!isImplies(prop) || !aconv(prop.fun.arg, minor.prop))
    throw new TlaIsabelleError("THM", "implies_elim: major premise");
  return makeThm(
    Math.max(major.maxidx, minor.maxidx),
    unionHyps(minor.hyps, major.hyps),
    unionTpairs(minor.tpairs, major.tpairs),
    prop.arg,
  );
};

const occursIn = (variable: Term, terms: readonly Term[], tpairs: readonly Tpair[]) => {
  const occurs = (term: Term) => occs(variable, term);
  return terms.some(occurs) || tpairs.some((pair) => occurs(pair[0]) || occurs(pair[1]));
};

export const forallIntr = (variable: Term, thm: Thm): Thm => {
  if (variable.kind !== "Free" && variable.kind !== "Var")
    throw new TlaIsabelleError("THM", "forall_intr: not a variable");
  if (occursIn(variable, variable.kind === "Free" ? thm.hyps : [], thm.tpairs))
    throw new TlaIsabelleError(
      "THM",
      `forall_intr: variable "${variable.name}" free in assumptions`,
    );
  return makeThm(
    Math.max(maxidxOfTerm(variable), thm.maxidx),
    thm.hyps,
    thm.tpairs,
    mkApp(
      allConst(variable.type),
      mkAbs(variable.name, variable.type, abstractOver(variable, thm.prop)),
    ),
  );
};

export const forallElim = (term: Term, thm: Thm): Thm => {
  const prop = thm.prop;
  if (
    prop.kind !== "App" ||
    prop.fun.kind !== "Const" ||
    prop.fun.name !== "Pure.all" ||
    prop.fun.type.kind !== "Type" ||
    prop.fun.type.args[0].kind !== "Type"
  )
    throw new TlaIsabelleError("THM", "forall_elim: not quantified");
  if (!eqTyp(fastypeOf(term), prop.fun.type.args[0].args[0]))
    throw new TlaIsabelleError("THM", "forall_elim: type mismatch");
  return makeThm(
    Math.max(maxidxOfTerm(term), thm.maxidx),
    thm.hyps,
    thm.tpairs,
    betapply(prop.arg, term),
  );
};

export const reflexive = (term: Term) =>
  makeThm(maxidxOfTerm(term), EMPTY_TERMS, EMPTY_TPAIRS, mkEquals(term, term));

export const symmetric = (thm: Thm): Thm => {
  const prop = thm.prop;
  if (
    prop.kind !== "App" ||
    prop.fun.kind !== "App" ||
    prop.fun.fun.kind !== "Const" ||
    prop.fun.fun.name !== "Pure.eq"
  )
    throw new TlaIsabelleError("THM", "symmetric");
  return makeThm(
    thm.maxidx,
    thm.hyps,
    thm.tpairs,
    mkApp(mkApp(prop.fun.fun, prop.arg), prop.fun.arg),
  );
};

export const transitive = (first: Thm, second: Thm): Thm => {
  const leftProp = first.prop;
  const rightProp = second.prop;
  if (
    leftProp.kind !== "App" ||
    leftProp.fun.kind !== "App" ||
    leftProp.fun.fun.kind !== "Const" ||
    leftProp.fun.fun.name !== "Pure.eq" ||
    rightProp.kind !== "App" ||
    rightProp.fun.kind !== "App" ||
    rightProp.fun.fun.kind !== "Const" ||
    rightProp.fun.fun.name !== "Pure.eq"
  )
    throw new TlaIsabelleError("THM", "transitive: premises");
  if (!aconv(leftProp.arg, rightProp.fun.arg))
    throw new TlaIsabelleError("THM", "transitive: middle term");
  return makeThm(
    Math.max(first.maxidx, second.maxidx),
    unionHyps(first.hyps, second.hyps),
    unionTpairs(first.tpairs, second.tpairs),
    mkApp(mkApp(leftProp.fun.fun, leftProp.fun.arg), rightProp.arg),
  );
};

export const betaConversion = (isFull: boolean, term: Term): Thm => {
  if (!isFull && (term.kind !== "App" || term.fun.kind !== "Abs"))
    throw new TlaIsabelleError("THM", "beta_conversion: not a redex");
  const reduced =
    isFull || term.kind !== "App" || term.fun.kind !== "Abs"
      ? betaNorm(term)
      : substBound(term.arg, term.fun.body);
  return makeThm(maxidxOfTerm(term), EMPTY_TERMS, EMPTY_TPAIRS, mkEquals(term, reduced));
};

export const etaConversion = (term: Term) =>
  makeThm(maxidxOfTerm(term), EMPTY_TERMS, EMPTY_TPAIRS, mkEquals(term, etaContract(term)));

export const abstractRule = (name: string, variable: Term, thm: Thm): Thm => {
  const prop = thm.prop;
  if (
    prop.kind !== "App" ||
    prop.fun.kind !== "App" ||
    prop.fun.fun.kind !== "Const" ||
    prop.fun.fun.name !== "Pure.eq"
  )
    throw new TlaIsabelleError("THM", "abstract_rule: premise not an equality");
  if (variable.kind !== "Free" && variable.kind !== "Var")
    throw new TlaIsabelleError("THM", "abstract_rule: not a variable");
  if (occursIn(variable, variable.kind === "Free" ? thm.hyps : EMPTY_TERMS, thm.tpairs))
    throw new TlaIsabelleError(
      "THM",
      `abstract_rule: variable "${variable.name}" free in assumptions`,
    );
  return makeThm(
    thm.maxidx,
    thm.hyps,
    thm.tpairs,
    mkEquals(
      mkAbs(name, variable.type, abstractOver(variable, prop.fun.arg)),
      mkAbs(name, variable.type, abstractOver(variable, prop.arg)),
    ),
  );
};

export const combination = (first: Thm, second: Thm): Thm => {
  const leftProp = first.prop;
  const rightProp = second.prop;
  if (
    leftProp.kind !== "App" ||
    leftProp.fun.kind !== "App" ||
    leftProp.fun.fun.kind !== "Const" ||
    leftProp.fun.fun.name !== "Pure.eq" ||
    rightProp.kind !== "App" ||
    rightProp.fun.kind !== "App" ||
    rightProp.fun.fun.kind !== "Const" ||
    rightProp.fun.fun.name !== "Pure.eq"
  )
    throw new TlaIsabelleError("THM", "combination: premises");
  const funType = fastypeOf(leftProp.fun.arg);
  if (funType.kind !== "Type" || funType.name !== "fun")
    throw new TlaIsabelleError("THM", "combination: not function type");
  if (!eqTyp(funType.args[0], fastypeOf(rightProp.fun.arg)))
    throw new TlaIsabelleError("THM", "combination: types");
  return makeThm(
    Math.max(first.maxidx, second.maxidx),
    unionHyps(first.hyps, second.hyps),
    unionTpairs(first.tpairs, second.tpairs),
    mkEquals(mkApp(leftProp.fun.arg, rightProp.fun.arg), mkApp(leftProp.arg, rightProp.arg)),
  );
};

export const equalElim = (first: Thm, second: Thm): Thm => {
  const prop = first.prop;
  if (
    prop.kind !== "App" ||
    prop.fun.kind !== "App" ||
    prop.fun.fun.kind !== "Const" ||
    prop.fun.fun.name !== "Pure.eq"
  )
    throw new TlaIsabelleError("THM", "equal_elim: major premise");
  if (!aconv(second.prop, prop.fun.arg)) throw new TlaIsabelleError("THM", "equal_elim: not equal");
  return makeThm(
    Math.max(first.maxidx, second.maxidx),
    unionHyps(first.hyps, second.hyps),
    unionTpairs(first.tpairs, second.tpairs),
    prop.arg,
  );
};

export const flexflexRule = (limits: Limits | undefined, thm: Thm): Seq<Thm> =>
  mapSeq(
    (envir: Envir) => {
      if (isEmptyEnvir(envir)) return thm;
      const tpairs = thm.tpairs
        .map((pair): Tpair => [normTerm(envir, pair[0]), normTerm(envir, pair[1])])
        .filter((pair) => !aconv(pair[0], pair[1]));
      const prop = normTerm(envir, thm.prop);
      return makeThm(maxidxTpairs(tpairs, maxidxOfTerm(prop)), thm.hyps, tpairs, prop);
    },
    smashUnifiers(limits, thm.tpairs, emptyEnvir(thm.maxidx)),
  );

export const generalize = (frees: readonly string[], index: number, thm: Thm): Thm => {
  if (frees.length === 0) return thm;
  if (index <= thm.maxidx) throw new TlaIsabelleError("THM", "generalize: bad index");
  if (
    thm.hyps.some((hyp) =>
      existsSubterm((sub) => sub.kind === "Free" && frees.includes(sub.name), hyp),
    )
  )
    throw new TlaIsabelleError("THM", "generalize: variable free in assumptions");
  const generalizeTerm = (term: Term): Term => {
    switch (term.kind) {
      case "Free":
        return frees.includes(term.name) ? mkVar(term.name, index, term.type) : term;
      case "Abs":
        return mkAbs(term.name, term.type, generalizeTerm(term.body));
      case "App":
        return mkApp(generalizeTerm(term.fun), generalizeTerm(term.arg));
      default:
        return term;
    }
  };
  const prop = generalizeTerm(thm.prop);
  const tpairs = thm.tpairs.map((pair): Tpair => [
    generalizeTerm(pair[0]),
    generalizeTerm(pair[1]),
  ]);
  return makeThm(maxidxTpairs(tpairs, maxidxOfTerm(prop)), thm.hyps, tpairs, prop);
};

export interface Instantiation {
  readonly variable: Var;
  readonly term: Term;
}

const substOneVar = (firstVar: Var, firstTerm: Term, current: Term): Term => {
  if ((current.flags & HAS_VAR) === 0) return current;
  switch (current.kind) {
    case "Var":
      return current.index === firstVar.index &&
        current.name === firstVar.name &&
        eqTyp(firstVar.type, current.type)
        ? firstTerm
        : current;
    case "Abs": {
      const body = substOneVar(firstVar, firstTerm, current.body);
      return body === current.body ? current : mkAbs(current.name, current.type, body);
    }
    case "App": {
      const fun = substOneVar(firstVar, firstTerm, current.fun);
      const arg = substOneVar(firstVar, firstTerm, current.arg);
      return fun === current.fun && arg === current.arg ? current : mkApp(fun, arg);
    }
    default:
      return current;
  }
};

const substManyVars = (insts: readonly Instantiation[], current: Term): Term => {
  if ((current.flags & HAS_VAR) === 0) return current;
  switch (current.kind) {
    case "Var": {
      for (let index = 0; index < insts.length; index++) {
        const inst = insts[index];
        const variable = inst.variable;
        if (
          variable.index === current.index &&
          variable.name === current.name &&
          eqTyp(variable.type, current.type)
        ) {
          return inst.term;
        }
      }
      return current;
    }
    case "Abs": {
      const body = substManyVars(insts, current.body);
      return body === current.body ? current : mkAbs(current.name, current.type, body);
    }
    case "App": {
      const fun = substManyVars(insts, current.fun);
      const arg = substManyVars(insts, current.arg);
      return fun === current.fun && arg === current.arg ? current : mkApp(fun, arg);
    }
    default:
      return current;
  }
};

const instantiateTerm = (insts: readonly Instantiation[], term: Term): Term => {
  if ((term.flags & HAS_VAR) === 0 || insts.length === 0) return term;
  if (insts.length === 1) return substOneVar(insts[0].variable, insts[0].term, term);
  return substManyVars(insts, term);
};

export const instantiate = (insts: readonly Instantiation[], thm: Thm): Thm => {
  if (insts.length === 0) return thm;
  for (let index = 0; index < insts.length; index++) {
    const inst = insts[index];
    if (!eqTyp(inst.variable.type, fastypeOf(inst.term)))
      throw new TlaIsabelleError("THM", "instantiate: type conflict");
  }
  const prop = instantiateTerm(insts, thm.prop);
  const tpairs =
    thm.tpairs.length === 0
      ? EMPTY_TPAIRS
      : thm.tpairs.map((pair): Tpair => [
          instantiateTerm(insts, pair[0]),
          instantiateTerm(insts, pair[1]),
        ]);
  return makeThm(maxidxTpairs(tpairs, maxidxOfTerm(prop)), thm.hyps, tpairs, prop);
};

const instantiateTEnvTerm = (tyenv: TyEnv, hasTyEnv: boolean, tenv: TEnv, current: Term): Term => {
  if ((current.flags & HAS_VAR) === 0) return current;
  switch (current.kind) {
    case "Var": {
      const entry = lookupTable(tenv, current);
      if (entry === undefined) return current;
      const expectedType = hasTyEnv ? substType(tyenv, entry.type) : entry.type;
      return eqTyp(expectedType, current.type) ? entry.term : current;
    }
    case "Abs": {
      const body = instantiateTEnvTerm(tyenv, hasTyEnv, tenv, current.body);
      return body === current.body ? current : mkAbs(current.name, current.type, body);
    }
    case "App": {
      const fun = instantiateTEnvTerm(tyenv, hasTyEnv, tenv, current.fun);
      const arg = instantiateTEnvTerm(tyenv, hasTyEnv, tenv, current.arg);
      return fun === current.fun && arg === current.arg ? current : mkApp(fun, arg);
    }
    default:
      return current;
  }
};

export const instantiateMatchThm = (tyenv: TyEnv, tenv: TEnv, thm: Thm): Thm => {
  const hasTyEnv = !isEmptyTable(tyenv);
  const typed = hasTyEnv ? instantiateTypes(tyenv, thm) : thm;
  if (isEmptyTable(tenv)) return typed;
  if (
    !everyTableValue(tenv, (entry) =>
      eqTyp(hasTyEnv ? substType(tyenv, entry.type) : entry.type, fastypeOf(entry.term)),
    )
  )
    throw new TlaIsabelleError("THM", "instantiate: type conflict");
  const prop = instantiateTEnvTerm(tyenv, hasTyEnv, tenv, typed.prop);
  const tpairs =
    typed.tpairs.length === 0
      ? EMPTY_TPAIRS
      : typed.tpairs.map((pair): Tpair => [
          instantiateTEnvTerm(tyenv, hasTyEnv, tenv, pair[0]),
          instantiateTEnvTerm(tyenv, hasTyEnv, tenv, pair[1]),
        ]);
  return makeThm(maxidxTpairs(tpairs, maxidxOfTerm(prop)), typed.hyps, tpairs, prop);
};

const instantiateTypesTerm = (tyenv: TyEnv, term: Term): Term => {
  if (maxidxOfTerm(term) < 0) return term;
  switch (term.kind) {
    case "Const": {
      const type = substType(tyenv, term.type);
      return type === term.type ? term : mkConst(term.name, type);
    }
    case "Free": {
      const type = substType(tyenv, term.type);
      return type === term.type ? term : mkFree(term.name, type);
    }
    case "Var": {
      const type = substType(tyenv, term.type);
      return type === term.type ? term : mkVar(term.name, term.index, type);
    }
    case "Bound":
      return term;
    case "Abs": {
      const type = substType(tyenv, term.type);
      const body = instantiateTypesTerm(tyenv, term.body);
      return type === term.type && body === term.body ? term : mkAbs(term.name, type, body);
    }
    case "App": {
      const fun = instantiateTypesTerm(tyenv, term.fun);
      const arg = instantiateTypesTerm(tyenv, term.arg);
      return fun === term.fun && arg === term.arg ? term : mkApp(fun, arg);
    }
  }
};

export const instantiateTypes = (tyenv: TyEnv, thm: Thm): Thm => {
  if (isEmptyTable(tyenv)) return thm;
  const prop = instantiateTypesTerm(tyenv, thm.prop);
  const tpairs =
    thm.tpairs.length === 0
      ? EMPTY_TPAIRS
      : thm.tpairs.map((pair): Tpair => [
          instantiateTypesTerm(tyenv, pair[0]),
          instantiateTypesTerm(tyenv, pair[1]),
        ]);
  return makeThm(maxidxTpairs(tpairs, maxidxOfTerm(prop)), thm.hyps, tpairs, prop);
};

export const renamedProp = (prop: Term, thm: Thm): Thm => {
  if (!aconv(prop, thm.prop)) throw new TlaIsabelleError("TERM", "renamed_prop: props disagree");
  return makeThm(thm.maxidx, thm.hyps, thm.tpairs, prop);
};

export const trivial = (prop: Term): Thm => {
  if (!eqTyp(fastypeOf(prop), propT))
    throw new TlaIsabelleError("THM", "trivial: the term must have type prop");
  return makeThm(maxidxOfTerm(prop), [], [], mkImplies(prop, prop));
};

interface State {
  readonly tpairs: readonly Tpair[];
  readonly before: readonly Term[];
  readonly goal: Term;
  readonly conclusion: Term;
}

const tryDestState = (state: Thm, index: number): State | undefined => {
  if (index < 1) return undefined;
  let current = state.prop;
  if (index === 1) {
    if (!isImplies(current)) return undefined;
    return {
      tpairs: state.tpairs,
      before: EMPTY_TERMS,
      goal: current.fun.arg,
      conclusion: current.arg,
    };
  }
  const before: Term[] = [];
  for (let pos = 1; pos < index; pos++) {
    if (!isImplies(current)) return undefined;
    before.push(current.fun.arg);
    current = current.arg;
  }
  if (!isImplies(current)) return undefined;
  return {
    tpairs: state.tpairs,
    before,
    goal: current.fun.arg,
    conclusion: current.arg,
  };
};

const destState = (state: Thm, index: number): State => {
  const parts = tryDestState(state, index);
  if (parts === undefined) throw new TlaIsabelleError("THM", `dest_state ${index}`);
  return parts;
};

const liftProp = (increment: number, goal: Term, prop: Term): Term =>
  isImplies(prop)
    ? mkImplies(liftAll(increment, goal, prop.fun.arg), liftProp(increment, goal, prop.arg))
    : liftAll(increment, goal, prop);

export const liftRule = (goal: Term, goalMaxidx: number, rule: Thm): Thm => {
  const increment = goalMaxidx + 1;
  const tpairs =
    rule.tpairs.length === 0
      ? EMPTY_TPAIRS
      : rule.tpairs.map((pair): Tpair => [
          liftAbs(increment, goal, pair[0]),
          liftAbs(increment, goal, pair[1]),
        ]);
  return makeThm(rule.maxidx + increment, rule.hyps, tpairs, liftProp(increment, goal, rule.prop));
};

export const incrIndexesThm = (increment: number, thm: Thm): Thm => {
  if (increment < 0) throw new TlaIsabelleError("THM", "negative increment");
  if (increment === 0) return thm;
  return makeThm(
    thm.maxidx + increment,
    thm.hyps,
    thm.tpairs.map((pair): Tpair => [
      incrIndexes([], increment, pair[0]),
      incrIndexes([], increment, pair[1]),
    ]),
    incrIndexes([], increment, thm.prop),
  );
};

export const assumption = (limits: Limits | undefined, index: number, state: Thm): Seq<Thm> => {
  const parts = destState(state, index);
  const newThm = (unifier: Unifier): Thm => {
    const envir = unifier.envir;
    const isEmpty = isEmptyEnvir(envir);
    const prop = listImplies(parts.before, parts.conclusion);
    return makeThm(
      envir.maxidx,
      state.hyps,
      isEmpty || unifier.tpairs.length === 0
        ? unifier.tpairs
        : unifier.tpairs.map((pair): Tpair => [normTerm(envir, pair[0]), normTerm(envir, pair[1])]),
      isEmpty ? prop : normTerm(envir, prop),
    );
  };
  const problems = assumProblems(-1, parts.goal);
  const hyps = problems.hyps;
  const rawConcl = problems.conclusion;
  let conclusion: Term | undefined;
  const addprfs = (position: number): Seq<Thm> => {
    for (let pos = position; pos < hyps.length; pos++) {
      const hyp = hyps[pos];
      if (!couldUnify(hyp, rawConcl)) continue;
      if (conclusion === undefined) conclusion = problems.abstract(rawConcl);
      const target = conclusion;
      return makeSeq(() =>
        mappSeq(
          newThm,
          unifiers(
            limits,
            emptyEnvir(state.maxidx),
            parts.tpairs.length === 0
              ? [[problems.abstract(hyp), target]]
              : [[problems.abstract(hyp), target], ...parts.tpairs],
          ),
          addprfs(pos + 1),
        ).pull(),
      );
    }
    return emptySeq;
  };
  return addprfs(0);
};

export const tryEqAssumption = (index: number, state: Thm): Thm | undefined => {
  const parts = tryDestState(state, index);
  if (parts === undefined) return undefined;
  let body = parts.goal;
  while (isAllAbs(body)) body = body.arg.body;
  if (!isImplies(body)) return undefined;
  let cursor: Term = body;
  while (isImplies(cursor)) cursor = cursor.arg;
  const rawConclusion = cursor;
  let etaConclusion: Term | undefined;
  let isFound = false;
  cursor = body;
  while (isImplies(cursor)) {
    const hyp = cursor.fun.arg;
    if (aconv(hyp, rawConclusion)) {
      isFound = true;
      break;
    }
    if (etaConclusion === undefined) etaConclusion = etaContract(rawConclusion);
    if (aconv(etaContract(hyp), etaConclusion)) {
      isFound = true;
      break;
    }
    cursor = cursor.arg;
  }
  if (!isFound) return undefined;
  return makeThm(
    state.maxidx,
    state.hyps,
    state.tpairs,
    parts.before.length === 0 ? parts.conclusion : listImplies(parts.before, parts.conclusion),
  );
};

export const eqAssumption = (index: number, state: Thm): Thm => {
  const result = tryEqAssumption(index, state);
  if (result === undefined) throw new TlaIsabelleError("THM", "eq_assumption");
  return result;
};

export const rotateRule = (count: number, index: number, state: Thm): Thm => {
  const parts = destState(state, index);
  const params = stripAllVars(parts.goal);
  const rest = stripAllBody(parts.goal);
  const asms = stripImpPrems(rest);
  const concl = stripImpConcl(rest);
  const total = asms.length;
  const shift = count < 0 ? total + count : count;
  if (shift < 0 || shift > total) throw new TlaIsabelleError("THM", `rotate_rule ${count}`);
  const goal =
    shift === 0 || shift === total
      ? parts.goal
      : listAll(params, listImplies([...asms.slice(shift), ...asms.slice(0, shift)], concl));
  const premises = stripImpPrems(state.prop);
  return makeThm(
    state.maxidx,
    state.hyps,
    state.tpairs,
    listImplies([...parts.before, goal, ...premises.slice(index)], stripImpConcl(state.prop)),
  );
};

export const permutePrems = (fixed: number, count: number, rule: Thm): Thm => {
  const premises = stripImpPrems(rule.prop);
  const concl = stripImpConcl(rule.prop);
  if (fixed > premises.length) throw new TlaIsabelleError("THM", `permute_prems: j ${fixed}`);
  const moved = premises.slice(fixed);
  const shift = count < 0 ? moved.length + count : count;
  if (shift === 0 || shift === moved.length) return rule;
  if (shift < 0 || shift > moved.length)
    throw new TlaIsabelleError("THM", `permute_prems: k ${count}`);
  return makeThm(
    rule.maxidx,
    rule.hyps,
    rule.tpairs,
    listImplies(
      [...premises.slice(0, fixed), ...moved.slice(shift), ...moved.slice(0, shift)],
      concl,
    ),
  );
};

interface ComposeFlags {
  readonly flatten: boolean;
  readonly match: boolean;
  readonly incremented: boolean;
}

interface ComposeRule {
  readonly isElim: boolean;
  readonly rule: Thm;
  readonly subgoals: number;
}

const bicomposeAux = (
  limits: Limits | undefined,
  flags: ComposeFlags,
  state: Thm,
  parts: State,
  isLifted: boolean,
  compose: ComposeRule,
): Seq<Thm> => {
  const orule = compose.rule;
  const lift = countPrems(stripAllBody(parts.goal)) + (compose.isElim ? -1 : 0);
  const addth = (newPremises: readonly Term[], unifier: Unifier, rest: Seq<Thm>): Seq<Thm> => {
    const envir = unifier.envir;
    let tpairs: readonly Tpair[];
    let prop: Term;
    if (isEmptyEnvir(envir)) {
      tpairs = unifier.tpairs;
      prop = listImplies(parts.before, listImplies(newPremises, parts.conclusion));
    } else {
      tpairs =
        unifier.tpairs.length === 0
          ? EMPTY_TPAIRS
          : unifier.tpairs.map((pair): Tpair => [
              normTerm(envir, pair[0]),
              normTerm(envir, pair[1]),
            ]);
      if (above(envir, state.maxidx)) {
        let nextConclusion = parts.conclusion;
        if (isLifted) {
          for (let pos = newPremises.length - 1; pos >= 0; pos--) {
            nextConclusion = mkImplies(normTermSkip(envir, lift, newPremises[pos]), nextConclusion);
          }
        } else {
          for (let pos = newPremises.length - 1; pos >= 0; pos--) {
            nextConclusion = mkImplies(normTerm(envir, newPremises[pos]), nextConclusion);
          }
        }
        prop =
          parts.before.length === 0 ? nextConclusion : listImplies(parts.before, nextConclusion);
      } else {
        if (flags.match) return rest;
        let nextConclusion = normTerm(envir, parts.conclusion);
        for (let pos = newPremises.length - 1; pos >= 0; pos--) {
          nextConclusion = mkImplies(normTerm(envir, newPremises[pos]), nextConclusion);
        }
        for (let pos = parts.before.length - 1; pos >= 0; pos--) {
          nextConclusion = mkImplies(normTerm(envir, parts.before[pos]), nextConclusion);
        }
        prop = nextConclusion;
      }
    }
    return consSeq(makeThm(envir.maxidx, unionHyps(orule.hyps, state.hyps), tpairs, prop), rest);
  };
  let reversedAs: Term[];
  let conclusion: Term;
  try {
    const stripped = stripPrems(compose.subgoals, EMPTY_TERMS, orule.prop);
    reversedAs = stripped[0];
    conclusion = stripped[1];
  } catch (error) {
    if (isIsabelleError(error, "TERM")) throw new TlaIsabelleError("THM", "bicompose: rule");
    throw error;
  }
  const newAs = (
    premises: readonly Term[],
    index: number,
    dpairs: readonly Tpair[],
    tpairs: readonly Tpair[],
  ): readonly Term[] => {
    const count = premises.length;
    if (count === 0) return EMPTY_TERMS;
    const rename = isLifted ? renameBvars(dpairs, tpairs, conclusion, premises) : undefined;
    if (rename === undefined && !flags.flatten) return premises;
    const result: Term[] = [];
    try {
      for (let pos = 0; pos < count; pos++) {
        let premise = premises[pos];
        if (rename !== undefined) premise = stripApply(rename, conclusion, premise);
        if (flags.flatten) premise = flattenParams(index, premise);
        result.push(premise);
      }
      return result;
    } catch (error) {
      if (isIsabelleError(error, "TERM"))
        throw new TlaIsabelleError("THM", "bicompose: 1st premise");
      throw error;
    }
  };
  const bbi: Tpair = isLifted ? stripAssums2(conclusion, parts.goal) : [conclusion, parts.goal];
  const dpairs: Tpair[] =
    orule.tpairs.length === 0 && parts.tpairs.length === 0
      ? [bbi]
      : [bbi, ...orule.tpairs, ...parts.tpairs];
  const eres = (envir: Envir, premises: readonly Term[]): Seq<Thm> => {
    if (premises.length === 0) throw new TlaIsabelleError("THM", "bicompose: no premises");
    const first = premises[0];
    const rest = premises.length === 1 ? EMPTY_TERMS : premises.slice(1);
    const problems = assumProblems(lift + 1, first);
    const concl = problems.abstract(problems.conclusion);
    const tryasms = (position: number): Seq<Thm> => {
      for (let index = position; index < problems.hyps.length; index += 1) {
        const asm = problems.hyps[index];
        if (!couldUnify(asm, problems.conclusion)) continue;
        const closed = problems.abstract(asm);
        const cell = unifiers(limits, envir, [[closed, concl], ...dpairs]).pull();
        if (cell === undefined) continue;
        const prepared = newAs(rest, index + 1, [bbi, [concl, closed]], cell[0].tpairs);
        return itRightSeq(
          (unifier, tail: Seq<Thm>) => addth(prepared, unifier, tail),
          makeSeq(() => cell),
          deferSeq(() => tryasms(index + 1)),
        );
      }
      return emptySeq;
    };
    return tryasms(0);
  };
  const res = (envir: Envir): Seq<Thm> => {
    const cell = unifiers(limits, envir, dpairs).pull();
    if (cell === undefined) return emptySeq;
    reversedAs.reverse();
    const prepared = newAs(reversedAs, 0, [bbi], cell[0].tpairs);
    return itRightSeq(
      (unifier, tail: Seq<Thm>) => addth(prepared, unifier, tail),
      makeSeq(() => cell),
      emptySeq,
    );
  };
  const initial = emptyEnvir(Math.max(orule.maxidx, state.maxidx));
  const envir = flags.incremented ? initial : unifyVarTypes(state, orule, initial);
  if (envir === undefined) return emptySeq;
  if (compose.isElim) {
    reversedAs.reverse();
    return eres(envir, reversedAs);
  }
  return res(envir);
};

export const bicompose = (
  limits: Limits | undefined,
  flags: ComposeFlags,
  compose: ComposeRule,
  index: number,
  state: Thm,
) => bicomposeAux(limits, flags, state, destState(state, index), false, compose);

const couldBires = (hyps: readonly Term[], goal: Term, isElim: boolean, rule: Thm) => {
  if (!couldUnify(conclOf(rule), goal)) return false;
  if (!isElim) return true;
  if (!isImplies(rule.prop)) return false;
  const first = rule.prop.fun.arg;
  for (let index = 0; index < hyps.length; index++) {
    if (couldUnify(first, hyps[index])) return true;
  }
  return false;
};

export interface BiresRule {
  readonly isElim: boolean;
  readonly rule: Thm;
}

export const biresolution = (
  limits: Limits | undefined,
  isMatch: boolean,
  rules: readonly BiresRule[],
  index: number,
  state: Thm,
): Seq<Thm> => {
  const parts = destState(state, index);
  const [hyps, goal] = stripAssums(parts.goal);
  const res = (position: number): Seq<Seq<Thm>> => {
    for (let current = position; current < rules.length; current += 1) {
      const brule = rules[current];
      if (!couldBires(hyps, goal, brule.isElim, brule.rule)) continue;
      return makeSeq(() => [
        bicomposeAux(
          limits,
          { flatten: true, match: isMatch, incremented: true },
          state,
          parts,
          true,
          {
            isElim: brule.isElim,
            rule: liftRule(parts.goal, state.maxidx, brule.rule),
            subgoals: nprems(brule.rule),
          },
        ),
        res(current + 1),
      ]);
    }
    return emptySeq;
  };
  return flatSeq(res(0));
};

export const rsn = (rule: Thm, index: number, state: Thm): Thm => {
  const [results] = chopSeq(
    2,
    biresolution(undefined, false, [{ isElim: false, rule }], index, state),
  );
  if (results.length === 0) throw new TlaIsabelleError("THM", `RSN: no unifiers ${index}`);
  if (results.length > 1) throw new TlaIsabelleError("THM", `RSN: multiple unifiers ${index}`);
  return results[0];
};

export const rs = (rule: Thm, state: Thm) => rsn(rule, 1, state);

export const catchThm = <Result>(derive: () => Result): Result | undefined => {
  try {
    return derive();
  } catch (error) {
    if (isIsabelleError(error, "THM")) return undefined;
    throw error;
  }
};
