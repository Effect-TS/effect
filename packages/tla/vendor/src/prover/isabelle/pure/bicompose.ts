import { TlaIsabelleError } from "../../../errors";
import { normTerm, type Envir } from "./envir";
import { allConst, isAllAbs, isImplies } from "./logic";
import { unifyTypesEnvir } from "./pattern";
import type { Thm } from "./thm";
import { normType } from "./type";
import {
  eqTyp,
  flagsOf,
  foldVars,
  HAS_VAR,
  matchBvars,
  mkAbs,
  mkApp,
  mkVar,
  type Term,
  type Typ,
} from "./term";
import type { Tpair } from "./unify";

export const stripApply = (apply: (term: Term) => Term, lifted: Term, term: Term): Term => {
  if (isImplies(lifted) && isImplies(term))
    return mkApp(mkApp(lifted.fun.fun, term.fun.arg), stripApply(apply, lifted.arg, term.arg));
  if (isAllAbs(lifted) && isAllAbs(term))
    return mkApp(
      lifted.fun,
      mkAbs(term.arg.name, term.arg.type, stripApply(apply, lifted.arg.body, term.arg.body)),
    );
  return apply(term);
};

const stripLifted = (lifted: Term, term: Term): Term => {
  if (isImplies(lifted) && isImplies(term)) return stripLifted(lifted.arg, term.arg);
  if (isAllAbs(lifted) && isAllAbs(term)) return stripLifted(lifted.arg.body, term.arg.body);
  return term;
};

const addVarNames = (term: Term, names: Set<string>) =>
  foldVars((atom, result: Set<string>) => result.add(atom.name), term, names);

const makeDistinct = (pairs: readonly [string, string][]) => {
  const table = new Map<string, string>();
  for (const pair of pairs) if (!table.has(pair[0])) table.set(pair[0], pair[1]);
  return table;
};

export const renameBvars = (
  dpairs: readonly Tpair[],
  tpairs: readonly Tpair[],
  lifted: Term,
  premises: readonly Term[],
): ((term: Term) => Term) | undefined => {
  if (premises.length === 0) return undefined;
  const pairs = dpairs.reduceRight<[string, string][]>(
    (result, pair) => matchBvars(pair[0], pair[1], result),
    [],
  );
  if (pairs.length === 0) return undefined;
  const unknowns = new Set<string>();
  for (const pair of dpairs) addVarNames(pair[0], unknowns);
  for (const pair of tpairs) {
    addVarNames(pair[0], unknowns);
    addVarNames(pair[1], unknowns);
  }
  const premiseUnknowns = new Set<string>();
  for (const premise of premises) addVarNames(stripLifted(lifted, premise), premiseUnknowns);
  const filtered = pairs.filter(
    (pair) => premiseUnknowns.has(pair[0]) && !unknowns.has(pair[0]) && !unknowns.has(pair[1]),
  );
  const distinct = filtered.filter(
    (pair, position) => filtered.findIndex((other) => other[0] === pair[0]) === position,
  );
  const unchanged = new Set(
    [...premiseUnknowns].filter((name) => !distinct.some((pair) => pair[0] === name)),
  );
  const delClashing = (
    isClash: boolean,
    clashed: Set<string>,
    taken: Set<string>,
    rest: readonly [string, string][],
    kept: [string, string][],
  ): [string, string][] => {
    if (rest.length === 0)
      return isClash ? delClashing(false, clashed, new Set(clashed), kept, []) : kept;
    const pair = rest[0];
    const others = rest.slice(1);
    if (taken.has(pair[1]))
      return delClashing(
        true,
        new Set(clashed).add(pair[0]),
        new Set(taken).add(pair[0]),
        others,
        kept,
      );
    return delClashing(isClash, clashed, new Set(taken).add(pair[1]), others, [pair, ...kept]);
  };
  const vars = makeDistinct(delClashing(false, unchanged, new Set(unchanged), distinct, []));
  const bounds = makeDistinct(pairs);
  if (
    [...vars].every((pair) => pair[0] === pair[1]) &&
    [...bounds].every((pair) => pair[0] === pair[1])
  )
    return undefined;
  const rename = (term: Term): Term => {
    switch (term.kind) {
      case "Var": {
        const name = vars.get(term.name) ?? term.name;
        return name === term.name ? term : mkVar(name, term.index, term.type);
      }
      case "Abs":
        return mkAbs(bounds.get(term.name) ?? term.name, term.type, rename(term.body));
      case "App":
        return mkApp(rename(term.fun), rename(term.arg));
      default:
        return term;
    }
  };
  return rename;
};

export const stripAssums2 = (lifted: Term, goal: Term): Tpair => {
  if (isImplies(lifted) && isImplies(goal)) return stripAssums2(lifted.arg, goal.arg);
  if (isAllAbs(lifted) && isAllAbs(goal)) {
    const [left, right] = stripAssums2(lifted.arg.body, goal.arg.body);
    return [
      mkAbs(lifted.arg.name, lifted.arg.type, left),
      mkAbs(lifted.arg.name, lifted.arg.type, right),
    ];
  }
  return [lifted, goal];
};

export const normTermSkip = (envir: Envir, count: number, term: Term): Term => {
  if (count === 0) return normTerm(envir, term);
  if (isAllAbs(term)) {
    const type = normType(envir.tyenv, term.arg.type);
    const body = normTermSkip(envir, count, term.arg.body);
    if (type === term.arg.type && body === term.arg.body) return term;
    return mkApp(
      type === term.arg.type ? term.fun : allConst(type),
      mkAbs(term.arg.name, type, body),
    );
  }
  if (isImplies(term)) {
    const nextArg = normTermSkip(envir, count - 1, term.arg);
    return nextArg === term.arg ? term : mkApp(term.fun, nextArg);
  }
  throw new TlaIsabelleError("ERROR", "norm_term_skip: too few assumptions??");
};

export const unifyVarTypes = (first: Thm, second: Thm, envir: Envir): Envir | undefined => {
  if (
    (flagsOf(first.prop) & HAS_VAR) === 0 &&
    (flagsOf(second.prop) & HAS_VAR) === 0 &&
    first.tpairs.length === 0 &&
    second.tpairs.length === 0
  ) {
    return envir;
  }
  const vars = new Map<string, Typ[]>();
  const add = (term: Term) => {
    if ((flagsOf(term) & HAS_VAR) === 0) return;
    foldVars(
      (atom, result: Map<string, Typ[]>) => {
        const key = `${atom.index}:${atom.name}`;
        const types = result.get(key);
        if (types === undefined) {
          result.set(key, [atom.type]);
        } else {
          let found = false;
          for (let index = 0; index < types.length; index += 1) {
            if (eqTyp(types[index], atom.type)) {
              found = true;
              break;
            }
          }
          if (!found) types.push(atom.type);
        }
        return result;
      },
      term,
      vars,
    );
  };
  for (let index = 0; index < first.tpairs.length; index += 1) {
    add(first.tpairs[index][0]);
    add(first.tpairs[index][1]);
  }
  add(first.prop);
  for (let index = 0; index < second.tpairs.length; index += 1) {
    add(second.tpairs[index][0]);
    add(second.tpairs[index][1]);
  }
  add(second.prop);
  let current: Envir | undefined = envir;
  for (const types of vars.values()) {
    for (let index = 1; index < types.length; index += 1) {
      current = current && unifyTypesEnvir(types[0], types[index], current);
      if (current === undefined) return undefined;
    }
  }
  return current;
};
