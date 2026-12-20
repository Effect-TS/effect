import { TlaIsabelleError } from "../../../errors";
import { variantList } from "./name";
import {
  aconv,
  fastypeOf,
  funT,
  funTs,
  incrBoundvars,
  mapAtyps,
  maxidxOfTyp,
  mkAbs,
  mkApp,
  mkBound,
  mkConst,
  mkFree,
  mkTVar,
  mkVar,
  mayOccur,
  propT,
  type App,
  type Term,
  type Typ,
} from "./term";

export const occs = (term: Term, other: Term): boolean =>
  mayOccur(term, other) &&
  (aconv(term, other) ||
    (other.kind === "App"
      ? occs(term, other.fun) || occs(term, other.arg)
      : other.kind === "Abs" && occs(term, other.body)));

export interface Binder {
  readonly name: string;
  readonly type: Typ;
}

export const allConst = (type: Typ) => mkConst("Pure.all", funT(funT(type, propT), propT));

export const listAll = (vars: readonly Binder[], body: Term): Term => {
  let result = body;
  for (let index = vars.length - 1; index >= 0; index--) {
    const variable = vars[index];
    result = mkApp(allConst(variable.type), mkAbs(variable.name, variable.type, result));
  }
  return result;
};

export const mkEquals = (left: Term, right: Term) => {
  const type = fastypeOf(left);
  return mkApp(mkApp(mkConst("Pure.eq", funT(type, funT(type, propT))), left), right);
};

interface ConstApp2 extends App {
  readonly fun: App;
}

const isConstApp2 = (term: Term, name: string): term is ConstApp2 =>
  term.kind === "App" &&
  term.fun.kind === "App" &&
  term.fun.fun.kind === "Const" &&
  term.fun.fun.name === name;

export const isEquals = (term: Term): term is ConstApp2 => isConstApp2(term, "Pure.eq");

export const destEquals = (term: Term): [Term, Term] => {
  if (!isConstApp2(term, "Pure.eq")) throw new TlaIsabelleError("TERM", "dest_equals");
  return [term.fun.arg, term.arg];
};

export const implies = mkConst("Pure.imp", funTs([propT, propT], propT));

export const mkImplies = (premise: Term, conclusion: Term) =>
  mkApp(mkApp(implies, premise), conclusion);

export const isImplies = (term: Term): term is ConstApp2 => isConstApp2(term, "Pure.imp");

export const destImplies = (term: Term): [Term, Term] => {
  if (!isConstApp2(term, "Pure.imp")) throw new TlaIsabelleError("TERM", "dest_implies");
  return [term.fun.arg, term.arg];
};

export const listImplies = (premises: readonly Term[], conclusion: Term): Term => {
  let result = conclusion;
  for (let index = premises.length - 1; index >= 0; index--) {
    result = mkImplies(premises[index], result);
  }
  return result;
};

export const stripImpPrems = (term: Term): Term[] => {
  const premises: Term[] = [];
  let current = term;
  while (
    current.kind === "App" &&
    current.fun.kind === "App" &&
    current.fun.fun.kind === "Const" &&
    current.fun.fun.name === "Pure.imp"
  ) {
    premises.push(current.fun.arg);
    current = current.arg;
  }
  return premises;
};

export const stripImpConcl = (term: Term): Term => {
  let current = term;
  while (
    current.kind === "App" &&
    current.fun.kind === "App" &&
    current.fun.fun.kind === "Const" &&
    current.fun.fun.name === "Pure.imp"
  ) {
    current = current.arg;
  }
  return current;
};

export const stripPrems = (
  count: number,
  premises: readonly Term[],
  term: Term,
): [Term[], Term] => {
  if (count === 0) return [[...premises], term];
  const collected: Term[] = [];
  let current = term;
  for (let remaining = count; remaining > 0; remaining--) {
    if (!isConstApp2(current, "Pure.imp")) throw new TlaIsabelleError("TERM", "strip_prems");
    collected.push(current.fun.arg);
    current = current.arg;
  }
  collected.reverse();
  for (let index = 0; index < premises.length; index++) collected.push(premises[index]);
  return [collected, current];
};

export const countPrems = (term: Term) => {
  let count = 0;
  let current = term;
  while (
    current.kind === "App" &&
    current.fun.kind === "App" &&
    current.fun.fun.kind === "Const" &&
    current.fun.fun.name === "Pure.imp"
  ) {
    count++;
    current = current.arg;
  }
  return count;
};

const protectConst = mkConst("Pure.prop", funT(propT, propT));

export const protect = (term: Term) => mkApp(protectConst, term);

export const isProtected = (term: Term) =>
  term.kind === "App" && term.fun.kind === "Const" && term.fun.name === "Pure.prop";

export const mkTerm = (term: Term) =>
  mkApp(mkConst("Pure.term", funT(fastypeOf(term), propT)), term);

export const combound = (term: Term, start: number, count: number): Term =>
  count > 0 ? mkApp(combound(term, start + 1, count - 1), mkBound(start)) : term;

export const rlistAbs = (binders: readonly Binder[], body: Term) =>
  binders.reduce((result, binder) => mkAbs(binder.name, binder.type, result), body);

const incrTVar = (increment: number, type: Typ) =>
  increment === 0 || maxidxOfTyp(type) < 0
    ? type
    : mapAtyps(
        (atom) =>
          atom.kind === "TVar" ? mkTVar(atom.name, atom.index + increment, atom.sort) : atom,
        type,
      );

const incrIndexesFixed = (
  fixed: readonly string[],
  types: readonly Typ[],
  increment: number,
  level: number,
  term: Term,
): Term => {
  const hasFixed = fixed.length > 0;
  if (!hasFixed && ((types.length === 0 && increment === 0) || term.maxidx < 0)) return term;
  const count = types.length;
  const incr = (depth: number, current: Term): Term => {
    if (!hasFixed && current.maxidx < 0) return current;
    switch (current.kind) {
      case "Var":
        return combound(
          mkVar(
            current.name,
            current.index + increment,
            funTs(types, incrTVar(increment, current.type)),
          ),
          depth,
          count,
        );
      case "Free": {
        if (hasFixed && fixed.includes(current.name)) {
          return combound(
            mkFree(current.name, funTs(types, incrTVar(increment, current.type))),
            depth,
            count,
          );
        }
        const nextType = incrTVar(increment, current.type);
        return nextType === current.type ? current : mkFree(current.name, nextType);
      }
      case "Abs": {
        const nextType = incrTVar(increment, current.type);
        const nextBody = incr(depth + 1, current.body);
        return nextType === current.type && nextBody === current.body
          ? current
          : mkAbs(current.name, nextType, nextBody);
      }
      case "App": {
        const nextFun = incr(depth, current.fun);
        const nextArg = incr(depth, current.arg);
        return nextFun === current.fun && nextArg === current.arg
          ? current
          : mkApp(nextFun, nextArg);
      }
      case "Const": {
        const nextType = incrTVar(increment, current.type);
        return nextType === current.type ? current : mkConst(current.name, nextType);
      }
      case "Bound":
        return current;
    }
  };
  return incr(level, term);
};

export const incrIndexes = (types: readonly Typ[], increment: number, term: Term) =>
  incrIndexesFixed([], types, increment, 0, term);

export const isAllAbs = (
  term: Term,
): term is Extract<Term, { kind: "App" }> & {
  arg: Extract<Term, { kind: "Abs" }>;
} =>
  term.kind === "App" &&
  term.fun.kind === "Const" &&
  term.fun.name === "Pure.all" &&
  term.arg.kind === "Abs";

const EMPTY_TYPS: readonly Typ[] = [];

export const liftAbs = (increment: number, goal: Term, term: Term): Term => {
  if (!isConstApp2(goal, "Pure.imp") && !isAllAbs(goal)) {
    return incrIndexes(EMPTY_TYPS, increment, term);
  }
  const types: Typ[] = [];
  const lift = (current: Term): Term => {
    if (isConstApp2(current, "Pure.imp")) return lift(current.arg);
    if (isAllAbs(current)) {
      types.push(current.arg.type);
      const body = lift(current.arg.body);
      types.pop();
      return mkAbs(current.arg.name, current.arg.type, body);
    }
    return incrIndexes(types, increment, term);
  };
  return lift(goal);
};

export const liftAll = (increment: number, goal: Term, term: Term): Term => {
  if (!isConstApp2(goal, "Pure.imp") && !isAllAbs(goal)) {
    return incrIndexes(EMPTY_TYPS, increment, term);
  }
  const types: Typ[] = [];
  const lift = (current: Term): Term => {
    if (isConstApp2(current, "Pure.imp")) {
      const nextArg = lift(current.arg);
      return nextArg === current.arg ? current : mkApp(current.fun, nextArg);
    }
    if (isAllAbs(current)) {
      types.push(current.arg.type);
      const body = lift(current.arg.body);
      types.pop();
      return body === current.arg.body
        ? current
        : mkApp(current.fun, mkAbs(current.arg.name, current.arg.type, body));
    }
    return incrIndexes(types, increment, term);
  };
  return lift(goal);
};

export const stripAssums = (term: Term): [Term[], Term] => {
  const hyps: Term[] = [];
  let current = term;
  for (;;) {
    if (isConstApp2(current, "Pure.imp")) {
      hyps.push(current.fun.arg);
      current = current.arg;
    } else if (isAllAbs(current)) {
      for (let index = 0; index < hyps.length; index++) hyps[index] = incrBoundvars(1, hyps[index]);
      current = current.arg.body;
    } else return [hyps, current];
  }
};

export const stripAssumsHyp = (term: Term): Term[] => {
  const hyps: Term[] = [];
  let current = term;
  for (;;) {
    if (isConstApp2(current, "Pure.imp")) {
      hyps.push(current.fun.arg);
      current = current.arg;
    } else if (isAllAbs(current)) {
      for (let index = 0; index < hyps.length; index++) hyps[index] = incrBoundvars(1, hyps[index]);
      current = current.arg.body;
    } else return hyps;
  }
};

export const stripAssumsConcl = (term: Term): Term => {
  let current = term;
  for (;;) {
    if (isConstApp2(current, "Pure.imp")) current = current.arg;
    else if (isAllAbs(current)) current = current.arg.body;
    else return current;
  }
};

export const stripParams = (term: Term): Binder[] => {
  const params: Binder[] = [];
  let current = term;
  for (;;) {
    if (isConstApp2(current, "Pure.imp")) current = current.arg;
    else if (isAllAbs(current)) {
      params.push({ name: current.arg.name, type: current.arg.type });
      current = current.arg.body;
    } else return params;
  }
};

const isMeta = (term: Term) =>
  isConstApp2(term, "Pure.eq") ||
  isConstApp2(term, "Pure.imp") ||
  (term.kind === "App" && term.fun.kind === "Const" && term.fun.name === "Pure.all");

export const hasMetaPrems = (term: Term): boolean => {
  if (isConstApp2(term, "Pure.imp")) return isMeta(term.fun.arg) || hasMetaPrems(term.arg);
  if (isAllAbs(term)) return hasMetaPrems(term.arg.body);
  return false;
};

const removeParams = (count: number, index: number, term: Term): Term => {
  if (count === 0 && index <= 0) return term;
  if (isConstApp2(term, "Pure.imp")) {
    if (index === 1) return removeParams(count, 0, term.arg);
    const nextPrem = incrBoundvars(count, term.fun.arg);
    const nextArg = removeParams(count, index - 1, term.arg);
    if (nextPrem === term.fun.arg && nextArg === term.arg) return term;
    return nextPrem === term.fun.arg ? mkApp(term.fun, nextArg) : mkImplies(nextPrem, nextArg);
  }
  if (isAllAbs(term)) return removeParams(count - 1, index, term.arg.body);
  if (index > 0) throw new TlaIsabelleError("TERM", "remove_params");
  return term;
};

export const flattenParams = (index: number, term: Term): Term => {
  let params: Binder[] | undefined;
  let current = term;
  for (;;) {
    if (isConstApp2(current, "Pure.imp")) {
      current = current.arg;
    } else if (isAllAbs(current)) {
      if (params === undefined) params = [];
      params.push({ name: current.arg.name, type: current.arg.type });
      current = current.arg.body;
    } else {
      break;
    }
  }
  if (params === undefined) {
    return index <= 0 ? term : removeParams(0, index, term);
  }
  const count = params.length;
  const body = removeParams(count, index, term);
  if (count === 1) {
    const param = params[0];
    return mkApp(allConst(param.type), mkAbs(param.name, param.type, body));
  }
  const rawNames: string[] = [];
  for (let pos = 0; pos < count; pos++) rawNames.push(params[pos].name);
  const names = variantList([], rawNames);
  let result = body;
  for (let pos = count - 1; pos >= 0; pos--) {
    const type = params[pos].type;
    result = mkApp(allConst(type), mkAbs(names[pos], type, result));
  }
  return result;
};

interface AssumProblems {
  readonly abstract: (term: Term) => Term;
  readonly hyps: Term[];
  readonly conclusion: Term;
}

export const assumProblems = (count: number, term: Term): AssumProblems => {
  const params: Binder[] = [];
  let body = term;
  while (isAllAbs(body)) {
    params.push({ name: body.arg.name, type: body.arg.type });
    body = body.arg.body;
  }
  params.reverse();
  const hyps: Term[] = [];
  let conclusion = body;
  for (let remaining = count; remaining !== 0 && isConstApp2(conclusion, "Pure.imp"); remaining--) {
    hyps.push(conclusion.fun.arg);
    conclusion = conclusion.arg;
  }
  return { abstract: (inner) => rlistAbs(params, inner), hyps, conclusion };
};
