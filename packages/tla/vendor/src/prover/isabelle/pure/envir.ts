import { TlaIsabelleError } from "../../../errors";
import {
  emptyIndexTable,
  hasKey,
  isEmptyTable,
  lookupTable,
  minTable,
  indexnameOrd,
  updateTable,
  type IndexKey,
  type Table,
} from "./table";
import {
  flagsOf,
  funT,
  HAS_ETA_REDEX,
  HAS_REDEX,
  HAS_VAR,
  isDependent,
  maxidxOfTerm,
  mkAbs,
  mkApp,
  mkBound,
  mkConst,
  mkFree,
  mkVar,
  substBound,
  updateAbs,
  updateApp,
  aconv,
  type Term,
  type Typ,
  type Var,
} from "./term";
import { devar, emptyTyEnv, normType, unifiedTypes, type TyEnv } from "./type";

interface Binding {
  readonly type: Typ;
  readonly term: Term;
}

export type TEnv = Table<IndexKey, Binding>;

export interface Envir {
  readonly maxidx: number;
  readonly tenv: TEnv;
  readonly tyenv: TyEnv;
}

export const emptyTEnv: TEnv = emptyIndexTable();

export const emptyEnvir = (maxidx: number): Envir => ({
  maxidx,
  tenv: emptyTEnv,
  tyenv: emptyTyEnv,
});

export const isEmptyEnvir = (envir: Envir) => isEmptyTable(envir.tenv) && isEmptyTable(envir.tyenv);

const radixString = (value: number): string => {
  const digits: number[] = [];
  let remaining = value;
  do {
    digits.unshift(remaining % 26);
    remaining = Math.floor(remaining / 26);
  } while (remaining > 0);
  return digits.map((digit) => String.fromCharCode(97 + digit)).join("");
};

export const genvars = (name: string, envir: Envir, types: readonly Typ[]): [Envir, Var[]] => {
  const index = envir.maxidx + 1;
  const vars = types.map((type, position) =>
    mkVar(types.length === 1 ? name : name + radixString(position), index, type),
  );
  return [{ ...envir, maxidx: index }, vars];
};

export const genvar = (name: string, envir: Envir, type: Typ): [Envir, Var] => {
  const [updated, vars] = genvars(name, envir, [type]);
  return [updated, vars[0]];
};

export const lookup1 = (tenv: TEnv, variable: Var): Term | undefined => {
  const binding = lookupTable(tenv, variable);
  if (binding === undefined) return undefined;
  if (!unifiedTypes(emptyTyEnv, variable.type, binding.type))
    throw new TlaIsabelleError("TYPE", "Variable has two distinct types");
  return binding.term;
};

export const lookup = (envir: Envir, variable: Var): Term | undefined => {
  const binding = lookupTable(envir.tenv, variable);
  if (binding === undefined) return undefined;
  if (!unifiedTypes(envir.tyenv, variable.type, binding.type))
    throw new TlaIsabelleError("TYPE", "Variable has two distinct types");
  return binding.term;
};

export const update = (variable: Var, term: Term, envir: Envir): Envir => {
  if (hasKey(envir.tenv, variable))
    throw new TlaIsabelleError("TERM", "Envir.update: duplicate assignment");
  return {
    ...envir,
    tenv: updateTable(envir.tenv, variable, { type: variable.type, term }),
  };
};

export const above = (envir: Envir, limit: number) => {
  const term = minTable(envir.tenv);
  const type = minTable(envir.tyenv);
  return (
    (term === undefined || term[0].index > limit) && (type === undefined || type[0].index > limit)
  );
};

export const vupdate = (variable: Var, term: Term, envir: Envir): Envir => {
  if (term.kind !== "Var") return update(variable, term, envir);
  if (variable.name === term.name && variable.index === term.index) return envir;
  if (indexnameOrd(variable, term) < 0) {
    const assigned = lookup(envir, term);
    return assigned === undefined
      ? update(term, mkVar(variable.name, variable.index, term.type), envir)
      : vupdate(variable, assigned, envir);
  }
  return update(variable, term, envir);
};

const normTerm1 = (tenv: TEnv, term: Term): Term => {
  if ((flagsOf(term) & (HAS_VAR | HAS_REDEX)) === 0) return term;
  switch (term.kind) {
    case "Var": {
      const assigned = lookup1(tenv, term);
      return assigned === undefined ? term : normTerm1(tenv, assigned);
    }
    case "Abs":
      return updateAbs(term, normTerm1(tenv, term.body));
    case "App": {
      if (term.fun.kind === "Abs") return normTerm1(tenv, substBound(term.arg, term.fun.body));
      const fun = normTerm1(tenv, term.fun);
      if (fun.kind === "Abs") return normTerm1(tenv, substBound(term.arg, fun.body));
      return updateApp(term, fun, normTerm1(tenv, term.arg));
    }
    default:
      return term;
  }
};

const normTerm2 = (envir: Envir, term: Term): Term => {
  if (maxidxOfTerm(term) < 0 && (flagsOf(term) & HAS_REDEX) === 0) return term;
  switch (term.kind) {
    case "Const": {
      const type = normType(envir.tyenv, term.type);
      return type === term.type ? term : mkConst(term.name, type);
    }
    case "Free": {
      const type = normType(envir.tyenv, term.type);
      return type === term.type ? term : mkFree(term.name, type);
    }
    case "Var": {
      const assigned = lookup(envir, term);
      if (assigned !== undefined) return normTerm2(envir, assigned);
      const type = normType(envir.tyenv, term.type);
      return type === term.type ? term : mkVar(term.name, term.index, type);
    }
    case "Abs":
      return updateAbs(term, normTerm2(envir, term.body), normType(envir.tyenv, term.type));
    case "App": {
      if (term.fun.kind === "Abs") return normTerm2(envir, substBound(term.arg, term.fun.body));
      const fun = normTerm2(envir, term.fun);
      if (fun.kind === "Abs") return normTerm2(envir, substBound(term.arg, fun.body));
      return updateApp(term, fun, normTerm2(envir, term.arg));
    }
    default:
      return term;
  }
};

export const betaNorm = (term: Term): Term => {
  if ((flagsOf(term) & HAS_REDEX) === 0) return term;
  switch (term.kind) {
    case "Abs":
      return updateAbs(term, betaNorm(term.body));
    case "App": {
      if (term.fun.kind === "Abs") return betaNorm(substBound(term.arg, term.fun.body));
      const fun = betaNorm(term.fun);
      if (fun.kind === "Abs") return betaNorm(substBound(term.arg, fun.body));
      return updateApp(term, fun, betaNorm(term.arg));
    }
    default:
      return term;
  }
};

export const normTerm = (envir: Envir, term: Term): Term => {
  if (isEmptyTable(envir.tyenv)) {
    if (isEmptyTable(envir.tenv)) return betaNorm(term);
    return normTerm1(envir.tenv, term);
  }
  return normTerm2(envir, term);
};

export const headNorm = (envir: Envir, term: Term): Term => {
  if ((flagsOf(term) & (HAS_VAR | HAS_REDEX)) === 0) return term;
  switch (term.kind) {
    case "Var": {
      const assigned = lookup(envir, term);
      return assigned === undefined ? term : headNorm(envir, assigned);
    }
    case "Abs":
      return updateAbs(term, headNorm(envir, term.body));
    case "App": {
      if (term.fun.kind === "Abs") return headNorm(envir, substBound(term.arg, term.fun.body));
      const fun = headNorm(envir, term.fun);
      if (fun.kind === "Abs") return headNorm(envir, substBound(term.arg, fun.body));
      return fun === term.fun ? term : mkApp(fun, term.arg);
    }
    default:
      return term;
  }
};

const decrementLoose = (term: Term, level: number): Term => {
  switch (term.kind) {
    case "Bound":
      return term.index >= level ? mkBound(term.index - 1) : term;
    case "Abs":
      return updateAbs(term, decrementLoose(term.body, level + 1));
    case "App":
      return updateApp(term, decrementLoose(term.fun, level), decrementLoose(term.arg, level));
    default:
      return term;
  }
};

const couldEtaContract = (term: Term) => (flagsOf(term) & HAS_ETA_REDEX) !== 0;

const etaSame = (term: Term): Term => {
  if (!couldEtaContract(term)) return term;
  if (term.kind === "Abs") {
    const body = etaSame(term.body);
    if (body.kind === "App" && body.arg.kind === "Bound" && body.arg.index === 0) {
      if (isDependent(body.fun))
        return body === term.body ? term : mkAbs(term.name, term.type, body);
      return decrementLoose(body.fun, 0);
    }
    return body === term.body ? term : mkAbs(term.name, term.type, body);
  }
  if (term.kind === "App") return updateApp(term, etaSame(term.fun), etaSame(term.arg));
  return term;
};

export const etaContract = (term: Term) => (couldEtaContract(term) ? etaSame(term) : term);

export const aeconv = (left: Term, right: Term) =>
  aconv(left, right) || aconv(etaContract(left), etaContract(right));

export const envBodyType = (envir: Envir, type: Typ): Typ => {
  if (type.kind === "Type" && type.name === "fun") return envBodyType(envir, type.args[1]);
  if (type.kind === "TVar") {
    const assigned = lookupTable(envir.tyenv, type);
    return assigned === undefined ? type : envBodyType(envir, assigned);
  }
  return type;
};

export const envBinderTypes = (envir: Envir, type: Typ): Typ[] => {
  if (type.kind === "Type" && type.name === "fun")
    return [type.args[0], ...envBinderTypes(envir, type.args[1])];
  if (type.kind === "TVar") {
    const assigned = lookupTable(envir.tyenv, type);
    return assigned === undefined ? [] : envBinderTypes(envir, assigned);
  }
  return [];
};

export const fastype = (envir: Envir, types: readonly Typ[], term: Term): Typ => {
  switch (term.kind) {
    case "App": {
      const type = devar(envir.tyenv, fastype(envir, types, term.fun));
      if (type.kind === "Type" && type.name === "fun") return type.args[1];
      throw new TlaIsabelleError("TYPE", "fastype: expected function type");
    }
    case "Bound": {
      const type = types[term.index];
      if (type === undefined) throw new TlaIsabelleError("TYPE", "fastype: Bound");
      return type;
    }
    case "Abs":
      return funT(term.type, fastype(envir, [term.type, ...types], term.body));
    default:
      return term.type;
  }
};
