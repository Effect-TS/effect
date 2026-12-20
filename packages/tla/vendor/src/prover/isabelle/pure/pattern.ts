import { TlaIsabelleError } from "../../../errors";
import { aeconv, genvar, headNorm, lookup, lookup1, update, type Envir, type TEnv } from "./envir";
import type { Binder } from "./logic";
import { hasKey, indexnameOrd, updateTable } from "./table";
import {
  eqTyp,
  fastypeOf,
  funTs,
  flagsOf,
  HAS_VAR,
  isOpen,
  listComb,
  looseBnos,
  mkAbs,
  mkApp,
  mkBound,
  stripComb,
  aconv,
  type Term,
  type Typ,
  type Var,
} from "./term";
import { matchTypes, normType, substType, unifyTypes, type TyEnv } from "./type";

const NOT_PATTERN = Symbol("NotPattern");
const UNIF_CLASH = Symbol("Unif");

const EMPTY_BINDERS: readonly Binder[] = [];

const tryIntsOf = (terms: readonly Term[]): number[] | undefined => {
  const count = terms.length;
  if (count === 0) return [];
  const indexes: number[] = [];
  for (let position = count - 1; position >= 0; position -= 1) {
    const term = terms[position];
    if (term.kind !== "Bound" || indexes.includes(term.index)) return undefined;
    indexes.unshift(term.index);
  }
  return indexes;
};

const occurs = (variable: Var, term: Term, envir: Envir): boolean => {
  const visit = (current: Term): boolean => {
    if ((flagsOf(current) & HAS_VAR) === 0) return false;
    switch (current.kind) {
      case "Var": {
        const assigned = lookup(envir, current);
        return assigned === undefined
          ? current.name === variable.name && current.index === variable.index
          : visit(assigned);
      }
      case "App":
        return visit(current.fun) || visit(current.arg);
      case "Abs":
        return visit(current.body);
      default:
        return false;
    }
  };
  return visit(term);
};

const mapBound = (map: (index: number) => number, term: Term): Term => {
  const visit = (current: Term, depth: number): Term => {
    switch (current.kind) {
      case "Bound":
        return current.index < depth ? current : mkBound(map(current.index - depth) + depth);
      case "Abs":
        return mkAbs(current.name, current.type, visit(current.body, depth + 1));
      case "App":
        return mkApp(visit(current.fun, depth), visit(current.arg, depth));
      default:
        return current;
    }
  };
  return visit(term, 0);
};

const indexOf = (indexes: readonly number[], target: number) => {
  const position = indexes.indexOf(target);
  if (position === -1) return undefined;
  return indexes.length - 1 - position;
};

const mkAbsOver = (binders: readonly Binder[], indexes: readonly number[], body: Term): Term =>
  indexes.reduceRight((result, index) => {
    const binder = binders[index];
    return mkAbs(binder.name, binder.type, result);
  }, body);

const incr = (term: Term) => mapBound((index) => index + 1, term);

const tryIntsOfEnv = (envir: Envir, terms: readonly Term[]): number[] | undefined => {
  const count = terms.length;
  if (count === 0) return [];
  const indexes: number[] = [];
  for (let position = count - 1; position >= 0; position -= 1) {
    const term = headNorm(envir, terms[position]);
    if (term.kind !== "Bound" || indexes.includes(term.index)) return undefined;
    indexes.unshift(term.index);
  }
  return indexes;
};

const appBounds = (head: Term, indexes: readonly number[]) =>
  indexes.reduce((result, index) => mkApp(result, mkBound(index)), head);

const red = (term: Term, indexes: readonly number[], bound: readonly number[]): Term => {
  if (term.kind === "Abs" && indexes.length > 0)
    return red(term.body, indexes.slice(1), [indexes[0], ...bound]);
  if (indexes.length === 0 && bound.length === 0) return term;
  return appBounds(
    mapBound((index) => bound[index], term),
    indexes,
  );
};

const splitType = (type: Typ, count: number): [Typ[], Typ] => {
  const types: Typ[] = [];
  let current = type;
  for (let remaining = count; remaining > 0; remaining -= 1) {
    if (current.kind !== "Type" || current.name !== "fun")
      throw new TlaIsabelleError("TERM", "split_type");
    types.unshift(current.args[0]);
    current = current.args[1];
  }
  return [types, current];
};

const typeOfG = (envir: Envir, type: Typ, count: number, indexes: readonly number[]) => {
  const [types, range] = splitType(normType(envir.tyenv, type), count);
  return funTs(
    indexes.map((index) => types[index]),
    range,
  );
};

const mkHnf = (
  binders: readonly Binder[],
  indexes: readonly number[],
  head: Term,
  args: readonly number[],
) => mkAbsOver(binders, indexes, appBounds(head, args));

const mkNewHnf = (
  envir: Envir,
  binders: readonly Binder[],
  indexes: readonly number[],
  variable: Var,
  args: readonly number[],
) => {
  const [updated, fresh] = genvar(
    variable.name,
    envir,
    typeOfG(envir, variable.type, indexes.length, args),
  );
  return update(variable, mkHnf(binders, indexes, fresh, args), updated);
};

const isDownto0 = (indexes: readonly number[], count: number) =>
  indexes.length === count + 1 && indexes.every((index, position) => index === count - position);

const mkProjList = (indexes: readonly (number | undefined)[]) =>
  indexes.flatMap((index, position) =>
    index === undefined ? [] : [indexes.length - 1 - position],
  );

const project = (
  term: Term,
  envir: Envir,
  binders: readonly Binder[],
  indexes: readonly number[],
): [Term, Envir] | typeof UNIF_CLASH | typeof NOT_PATTERN => {
  const translate = (depth: number, index: number) => {
    if (index < depth) return index;
    const mapped = indexOf(indexes, index - depth);
    return mapped === undefined ? undefined : mapped + depth;
  };
  const tryTranslate = (depth: number, index: number) => {
    if (index < depth) return index;
    const position = indexes.indexOf(index - depth);
    return position === -1 ? undefined : indexes.length - 1 - position + depth;
  };
  const projectList = (
    terms: readonly Term[],
    state: Envir,
    depth: number,
    innerBinders: readonly Binder[],
  ): [Term[], Envir] | typeof UNIF_CLASH | typeof NOT_PATTERN => {
    const results: Term[] = [];
    let current = state;
    for (let position = 0; position < terms.length; position++) {
      const outcome = projectTerm(terms[position], current, depth, innerBinders);
      if (outcome === UNIF_CLASH || outcome === NOT_PATTERN) return outcome;
      results.push(outcome[0]);
      current = outcome[1];
    }
    return [results, current];
  };
  const projectTerm = (
    current: Term,
    state: Envir,
    depth: number,
    innerBinders: readonly Binder[],
  ): [Term, Envir] | typeof UNIF_CLASH | typeof NOT_PATTERN => {
    const normal = headNorm(state, current);
    if (normal.kind === "Abs") {
      const outcome = projectTerm(normal.body, state, depth + 1, [
        { name: normal.name, type: normal.type },
        ...innerBinders,
      ]);
      if (outcome === UNIF_CLASH || outcome === NOT_PATTERN) return outcome;
      return [mkAbs(normal.name, normal.type, outcome[0]), outcome[1]];
    }
    const [head, args] = stripComb(normal);
    if (head.kind === "Const" || head.kind === "Free") {
      const outcome = projectList(args, state, depth, innerBinders);
      if (outcome === UNIF_CLASH || outcome === NOT_PATTERN) return outcome;
      return [listComb(head, outcome[0]), outcome[1]];
    }
    if (head.kind === "Bound") {
      const index = translate(depth, head.index);
      if (index === undefined) return UNIF_CLASH;
      const outcome = projectList(args, state, depth, innerBinders);
      if (outcome === UNIF_CLASH || outcome === NOT_PATTERN) return outcome;
      return [listComb(mkBound(index), outcome[0]), outcome[1]];
    }
    if (head.kind === "Var") {
      const argIndexes = tryIntsOfEnv(state, args);
      if (argIndexes === undefined) return NOT_PATTERN;
      const translated = argIndexes.map((index) => tryTranslate(depth, index));
      const kept = mkProjList(translated);
      const projectedBounds = translated.flatMap((index) => (index === undefined ? [] : [index]));
      const [updated, fresh] = genvar(
        head.name,
        state,
        typeOfG(state, head.type, argIndexes.length, kept),
      );
      const next = update(head, mkHnf(innerBinders, argIndexes, fresh, kept), updated);
      return [appBounds(fresh, projectedBounds), next];
    }
    return NOT_PATTERN;
  };
  if (isDownto0(indexes, binders.length - 1)) return [term, envir];
  return projectTerm(term, envir, 0, binders);
};

const mkFfList = (left: readonly number[], right: readonly number[]) => {
  if (left.length !== right.length) throw new TlaIsabelleError("TERM", "mk_ff_list");
  return left.flatMap((index, position) =>
    index === right[position] ? [left.length - 1 - position] : [],
  );
};

const flexflex1 = (
  envir: Envir,
  binders: readonly Binder[],
  variable: Var,
  left: readonly number[],
  right: readonly number[],
) =>
  left.length === right.length && left.every((index, position) => index === right[position])
    ? envir
    : mkNewHnf(envir, binders, left, variable, mkFfList(left, right));

const indexOfChecked = (indexes: readonly number[], target: number) => {
  const position = indexes.indexOf(target);
  return indexes.length - 1 - position;
};

const flexflex2 = (
  envir: Envir,
  binders: readonly Binder[],
  leftVar: Var,
  leftIndexes: readonly number[],
  rightVar: Var,
  rightIndexes: readonly number[],
) => {
  const assign = (
    first: Var,
    firstIndexes: readonly number[],
    second: Var,
    secondIndexes: readonly number[],
  ) => {
    if (secondIndexes.every((index) => firstIndexes.includes(index))) {
      const term = mkAbsOver(
        binders,
        firstIndexes,
        appBounds(
          second,
          secondIndexes.map((index) => indexOfChecked(firstIndexes, index)),
        ),
      );
      return update(first, term, envir);
    }
    const common = firstIndexes.filter((index) => secondIndexes.includes(index));
    const [updated, fresh] = genvar(
      second.name,
      envir,
      typeOfG(
        envir,
        first.type,
        firstIndexes.length,
        common.map((index) => indexOfChecked(firstIndexes, index)),
      ),
    );
    const lam = (indexes: readonly number[]) =>
      mkAbsOver(
        binders,
        indexes,
        appBounds(
          fresh,
          common.map((index) => indexOfChecked(indexes, index)),
        ),
      );
    return update(second, lam(secondIndexes), update(first, lam(firstIndexes), updated));
  };
  return indexnameOrd(rightVar, leftVar) < 0
    ? assign(leftVar, leftIndexes, rightVar, rightIndexes)
    : assign(rightVar, rightIndexes, leftVar, leftIndexes);
};

export const unifyTypesEnvir = (left: Typ, right: Typ, envir: Envir): Envir | undefined => {
  if (eqTyp(left, right)) return envir;
  const tyenv = unifyTypes(right, left, envir.tyenv);
  return tyenv === undefined ? undefined : { ...envir, tyenv };
};

type UnifOutcome = Envir | typeof UNIF_CLASH | typeof NOT_PATTERN;

const unif = (binders: readonly Binder[], left: Term, right: Term, envir: Envir): UnifOutcome => {
  const leftNorm = headNorm(envir, left);
  const rightNorm = headNorm(envir, right);
  if (leftNorm.kind === "Abs" && rightNorm.kind === "Abs") {
    const nextEnv = unifyTypesEnvir(leftNorm.type, rightNorm.type, envir);
    if (nextEnv === undefined) return UNIF_CLASH;
    const name = leftNorm.name === "" ? rightNorm.name : leftNorm.name;
    return unif(
      [{ name, type: leftNorm.type }, ...binders],
      leftNorm.body,
      rightNorm.body,
      nextEnv,
    );
  }
  if (leftNorm.kind === "Abs")
    return unif(
      [{ name: leftNorm.name, type: leftNorm.type }, ...binders],
      leftNorm.body,
      mkApp(incr(rightNorm), mkBound(0)),
      envir,
    );
  if (rightNorm.kind === "Abs")
    return unif(
      [{ name: rightNorm.name, type: rightNorm.type }, ...binders],
      mkApp(incr(leftNorm), mkBound(0)),
      rightNorm.body,
      envir,
    );
  return cases(binders, envir, leftNorm, rightNorm);
};

const unifArgs = (
  binders: readonly Binder[],
  left: readonly Term[],
  right: readonly Term[],
  envir: Envir,
): UnifOutcome => {
  if (left.length !== right.length) return UNIF_CLASH;
  let state: UnifOutcome = envir;
  for (let position = 0; position < left.length; position++) {
    state = unif(binders, left[position], right[position], state);
    if (state === UNIF_CLASH || state === NOT_PATTERN) return state;
  }
  return state;
};

const cases = (binders: readonly Binder[], envir: Envir, left: Term, right: Term): UnifOutcome => {
  const [leftHead, leftArgs] = stripComb(left);
  const [rightHead, rightArgs] = stripComb(right);
  if (leftHead.kind === "Var" && rightHead.kind === "Var") {
    const leftIndexes = tryIntsOfEnv(envir, leftArgs);
    if (leftIndexes === undefined) return NOT_PATTERN;
    const rightIndexes = tryIntsOfEnv(envir, rightArgs);
    if (rightIndexes === undefined) return NOT_PATTERN;
    if (leftHead.name === rightHead.name && leftHead.index === rightHead.index)
      return flexflex1(envir, binders, leftHead, leftIndexes, rightIndexes);
    return flexflex2(envir, binders, leftHead, leftIndexes, rightHead, rightIndexes);
  }
  if (leftHead.kind === "Var") {
    const leftIndexes = tryIntsOfEnv(envir, leftArgs);
    if (leftIndexes === undefined) return NOT_PATTERN;
    return flexRigid(envir, binders, leftHead, leftIndexes, right);
  }
  if (rightHead.kind === "Var") {
    const rightIndexes = tryIntsOfEnv(envir, rightArgs);
    if (rightIndexes === undefined) return NOT_PATTERN;
    return flexRigid(envir, binders, rightHead, rightIndexes, left);
  }
  if (
    (leftHead.kind === "Const" && rightHead.kind === "Const") ||
    (leftHead.kind === "Free" && rightHead.kind === "Free")
  ) {
    if (leftHead.name !== rightHead.name) return UNIF_CLASH;
    if (leftArgs.length !== rightArgs.length) return UNIF_CLASH;
    const nextEnv = unifyTypesEnvir(leftHead.type, rightHead.type, envir);
    if (nextEnv === undefined) return UNIF_CLASH;
    return unifArgs(binders, leftArgs, rightArgs, nextEnv);
  }
  if (leftHead.kind === "Bound" && rightHead.kind === "Bound") {
    if (leftHead.index !== rightHead.index) return UNIF_CLASH;
    return unifArgs(binders, leftArgs, rightArgs, envir);
  }
  if (leftHead.kind === "Abs" || rightHead.kind === "Abs") return NOT_PATTERN;
  return UNIF_CLASH;
};

const flexRigid = (
  envir: Envir,
  binders: readonly Binder[],
  variable: Var,
  indexes: readonly number[],
  term: Term,
): UnifOutcome => {
  if (occurs(variable, term, envir)) return UNIF_CLASH;
  const outcome = project(term, envir, binders, indexes);
  if (outcome === UNIF_CLASH || outcome === NOT_PATTERN) return outcome;
  return update(variable, mkAbsOver(binders, indexes, outcome[0]), outcome[1]);
};

type PatternUnifyResult =
  | { kind: "unified"; envir: Envir }
  | { kind: "clash" }
  | { kind: "not a pattern" };

export const unifyPattern = (left: Term, right: Term, envir: Envir): PatternUnifyResult => {
  const outcome = unif(EMPTY_BINDERS, left, right, envir);
  if (outcome === UNIF_CLASH) return { kind: "clash" };
  if (outcome === NOT_PATTERN) return { kind: "not a pattern" };
  return { kind: "unified", envir: outcome };
};

export interface MatchEnv {
  readonly tyenv: TyEnv;
  readonly tenv: TEnv;
}

const updateNewTEnv = (tenv: TEnv, variable: Var, term: Term): TEnv => {
  if (hasKey(tenv, variable)) throw new TlaIsabelleError("TERM", "Vartab.update_new: duplicate");
  return updateTable(
    tenv,
    { name: variable.name, index: variable.index },
    { type: variable.type, term },
  );
};

const firstOrderMatchAt = (
  isInAbs: boolean,
  state: MatchEnv,
  pat: Term,
  obj: Term,
): MatchEnv | undefined => {
  if (pat.kind === "Var") {
    if (isInAbs && isOpen(obj)) return undefined;
    const assigned = lookup1(state.tenv, pat);
    if (assigned === undefined) {
      const tyenv = matchTypes(pat.type, fastypeOf(obj), state.tyenv);
      if (tyenv === undefined) return undefined;
      return { tyenv, tenv: updateNewTEnv(state.tenv, pat, obj) };
    }
    return aeconv(obj, assigned) ? state : undefined;
  }
  if (
    (pat.kind === "Free" && obj.kind === "Free") ||
    (pat.kind === "Const" && obj.kind === "Const")
  ) {
    if (pat.name !== obj.name) return undefined;
    const tyenv = matchTypes(pat.type, obj.type, state.tyenv);
    if (tyenv === undefined) return undefined;
    return tyenv === state.tyenv ? state : { tyenv, tenv: state.tenv };
  }
  if (pat.kind === "Bound" && obj.kind === "Bound") {
    return pat.index === obj.index ? state : undefined;
  }
  if (pat.kind === "Abs" && obj.kind === "Abs") {
    const tyenv = matchTypes(pat.type, obj.type, state.tyenv);
    if (tyenv === undefined) return undefined;
    return firstOrderMatchAt(
      true,
      tyenv === state.tyenv ? state : { tyenv, tenv: state.tenv },
      pat.body,
      obj.body,
    );
  }
  if (pat.kind === "App" && obj.kind === "App") {
    const funState = firstOrderMatchAt(isInAbs, state, pat.fun, obj.fun);
    if (funState === undefined) return undefined;
    return firstOrderMatchAt(isInAbs, funState, pat.arg, obj.arg);
  }
  if (obj.kind === "Abs")
    return firstOrderMatchAt(true, state, mkApp(incr(pat), mkBound(0)), obj.body);
  return undefined;
};

export const firstOrderMatchPattern = (
  pattern: Term,
  object: Term,
  env: MatchEnv,
): MatchEnv | undefined => firstOrderMatchAt(false, env, pattern, object);

const matchBind = (
  tenv: TEnv,
  binders: readonly Binder[],
  variable: Var,
  indexes: readonly number[],
  term: Term,
): TEnv | undefined => {
  const loose = looseBnos(term);
  if (indexes.length === 0) {
    if (loose.length === 0) return updateNewTEnv(tenv, variable, term);
    return undefined;
  }
  for (let position = 0; position < loose.length; position++) {
    if (!indexes.includes(loose[position])) return undefined;
  }
  const body = isDownto0(indexes, binders.length - 1)
    ? term
    : mapBound((index) => indexOfChecked(indexes, index), term);
  return updateNewTEnv(tenv, variable, mkAbsOver(binders, indexes, body));
};

type HigherOrderOutcome = MatchEnv | undefined | typeof NOT_PATTERN;

export const matchPattern = (pattern: Term, object: Term, env: MatchEnv): MatchEnv | undefined => {
  if (pattern.kind !== "Abs" && object.kind !== "Abs") {
    let patHead: Term = pattern;
    let patDepth = 0;
    while (patHead.kind === "App") {
      patHead = patHead.fun;
      patDepth++;
    }
    if (patHead.kind === "Const" || patHead.kind === "Free") {
      let objHead: Term = object;
      let objDepth = 0;
      while (objHead.kind === "App") {
        objHead = objHead.fun;
        objDepth++;
      }
      if (objHead.kind === "Const" || objHead.kind === "Free") {
        if (patHead.kind !== objHead.kind || patHead.name !== objHead.name || patDepth !== objDepth)
          return undefined;
      } else if (objHead.kind !== "Abs") {
        return undefined;
      }
    }
  }
  const visit = (
    binders: readonly Binder[],
    pat: Term,
    obj: Term,
    state: MatchEnv,
  ): HigherOrderOutcome => {
    if (pat.kind === "Abs") {
      if (obj.kind === "Abs")
        return visit([{ name: obj.name, type: obj.type }, ...binders], pat.body, obj.body, state);
      const type = substType(state.tyenv, pat.type);
      return visit(
        [{ name: pat.name, type }, ...binders],
        pat.body,
        mkApp(incr(obj), mkBound(0)),
        state,
      );
    }
    if (obj.kind === "Abs")
      return visit(
        [{ name: obj.name, type: obj.type }, ...binders],
        mkApp(incr(pat), mkBound(0)),
        obj.body,
        state,
      );
    return matchCases(binders, state, pat, obj);
  };
  const matchCases = (
    binders: readonly Binder[],
    state: MatchEnv,
    pat: Term,
    obj: Term,
  ): HigherOrderOutcome => {
    const [patHead, patArgs] = stripComb(pat);
    if (patHead.kind === "Var") {
      const indexes = tryIntsOf(patArgs);
      if (indexes === undefined) return NOT_PATTERN;
      const assigned = lookup1(state.tenv, patHead);
      if (assigned === undefined) {
        const nextTEnv = matchBind(state.tenv, binders, patHead, indexes, obj);
        return nextTEnv === undefined ? undefined : { tyenv: state.tyenv, tenv: nextTEnv };
      }
      return aeconv(obj, red(assigned, indexes, [])) ? state : undefined;
    }
    const [objHead, objArgs] = stripComb(obj);
    let nextTyEnv = state.tyenv;
    if (
      (patHead.kind === "Const" && objHead.kind === "Const") ||
      (patHead.kind === "Free" && objHead.kind === "Free")
    ) {
      if (patHead.name !== objHead.name || patArgs.length !== objArgs.length) return undefined;
      const matched = matchTypes(patHead.type, objHead.type, state.tyenv);
      if (matched === undefined) return undefined;
      nextTyEnv = matched;
    } else if (patHead.kind === "Bound" && objHead.kind === "Bound") {
      if (patHead.index !== objHead.index || patArgs.length !== objArgs.length) return undefined;
    } else if (patHead.kind === "Abs" || objHead.kind === "Abs") {
      return NOT_PATTERN;
    } else {
      return undefined;
    }
    let current: HigherOrderOutcome =
      nextTyEnv === state.tyenv ? state : { tyenv: nextTyEnv, tenv: state.tenv };
    for (let position = 0; position < patArgs.length; position++) {
      current = visit(binders, patArgs[position], objArgs[position], current);
      if (current === undefined || current === NOT_PATTERN) return current;
    }
    return current;
  };
  const matchedTyEnv = matchTypes(fastypeOf(pattern), fastypeOf(object), env.tyenv);
  if (matchedTyEnv === undefined) return undefined;
  const initial = matchedTyEnv === env.tyenv ? env : { tyenv: matchedTyEnv, tenv: env.tenv };
  const outcome = visit(EMPTY_BINDERS, pattern, object, initial);
  return outcome === NOT_PATTERN ? firstOrderMatchPattern(pattern, object, initial) : outcome;
};

export const matches = (pattern: Term, object: Term, tyenv: TyEnv, tenv: TEnv) =>
  matchPattern(pattern, object, { tyenv, tenv }) !== undefined;

export const isPattern = (term: Term): boolean => {
  if (term.kind === "Abs") return isPattern(term.body);
  const [head, args] = stripComb(term);
  if (head.kind === "Var")
    return (
      args.every((arg) => arg.kind === "Bound") &&
      !args.some((arg, index) => args.findIndex((other) => aconv(other, arg)) !== index)
    );
  return args.every(isPattern);
};

export const isFirstOrder = (term: Term): boolean => {
  if (term.kind === "Abs") return isFirstOrder(term.body);
  if (term.kind === "App")
    return term.fun.kind !== "Var" && isFirstOrder(term.fun) && isFirstOrder(term.arg);
  return true;
};
