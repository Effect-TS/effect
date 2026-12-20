import { TlaIsabelleError } from "../../../errors";
import { emptyTEnv, etaContract } from "./envir";
import { symmetricThm } from "./drule";
import { destEquals, isEquals, occs, stripImpConcl, stripImpPrems } from "./logic";
import { emptyNet, insertNet, keyOfTerm, type Net, type NetKey } from "./net";
import { isFirstOrder, isPattern, matches } from "./pattern";
import { emptyStringTable, type Table } from "./table";
import { emptyTyEnv } from "./type";
import { aconv, foldVars, eqTerm, eqTyp, headOf, type Term, type Typ, type Var } from "./term";
import { catchThm, rs, type Thm } from "./thm";
import { eqThmProp, noTac, type GoalTactic } from "./tactical";
import type { Limits } from "./interrupt";

export interface Rrule {
  readonly thm: Thm;
  readonly lhs: Term;
  readonly elhs: Term;
  readonly extra: boolean;
  readonly fo: boolean;
  readonly perm: boolean;
  readonly isSimple: boolean;
}

export interface Procedure {
  readonly name: string;
  readonly lhs: Term;
  readonly proc: (context: SimpContext, term: Term) => Thm | undefined;
}

export interface Solver {
  readonly name: string;
  readonly tactic: (context: SimpContext) => GoalTactic;
}

interface MkRews {
  readonly mk: (thm: Thm, context: SimpContext) => Thm[];
  readonly mkEqTrue: (thm: Thm) => Thm | undefined;
}

interface CongName {
  readonly isConst: boolean;
  readonly name: string;
}

export interface Simpset {
  readonly rules: Net<Rrule>;
  readonly prems: readonly Thm[];
  readonly depth: number;
  readonly congs: Table<string, Thm>;
  readonly weakCongs: readonly CongName[];
  readonly simprocs: Net<Procedure>;
  readonly mkRews: MkRews;
  readonly subgoalTac: (context: SimpContext) => GoalTactic;
  readonly loopTacs: readonly {
    readonly name: string;
    readonly tactic: (context: SimpContext) => GoalTactic;
  }[];
  readonly unsafeSolvers: readonly Solver[];
  readonly safeSolvers: readonly Solver[];
}

export interface SimpContext {
  readonly limits: Limits;
  readonly simpset: Simpset;
  readonly bounds: number;
}

export const SIMP_DEPTH_LIMIT = 40;

export const congKey = (name: CongName) => `${name.isConst ? "1" : "0"}${name.name}`;

export const congName = (term: Term): CongName | undefined =>
  term.kind === "Const"
    ? { isConst: true, name: term.name }
    : term.kind === "Free"
      ? { isConst: false, name: term.name }
      : undefined;

export const varsOf = (term: Term): Var[] => {
  const vars: Var[] = [];
  foldVars(
    (atom, result) => {
      result.push(atom);
      return result;
    },
    term,
    vars,
  );
  return vars;
};

export const hasVar = (vars: readonly Var[], variable: Var): boolean => {
  for (let index = 0; index < vars.length; index++) {
    const other = vars[index];
    if (
      other.index === variable.index &&
      other.name === variable.name &&
      eqTyp(other.type, variable.type)
    ) {
      return true;
    }
  }
  return false;
};

const addTVarKeys = (type: Typ, keys: Set<string>): void => {
  if (type.kind === "TVar") {
    keys.add(`${type.index}:${type.name}`);
    return;
  }
  if (type.kind === "Type" && type.maxidx >= 0) {
    const args = type.args;
    for (let index = 0; index < args.length; index++) addTVarKeys(args[index], keys);
  }
};

const collectTermTVarKeys = (term: Term, keys: Set<string>): void => {
  if (term.maxidx < 0) return;
  switch (term.kind) {
    case "App":
      collectTermTVarKeys(term.fun, keys);
      collectTermTVarKeys(term.arg, keys);
      return;
    case "Abs":
      addTVarKeys(term.type, keys);
      collectTermTVarKeys(term.body, keys);
      return;
    case "Const":
    case "Free":
    case "Var":
      addTVarKeys(term.type, keys);
      return;
    case "Bound":
      return;
  }
};

const hasNewTVar = (type: Typ, keys: ReadonlySet<string>): boolean => {
  if (type.kind === "TVar") return !keys.has(`${type.index}:${type.name}`);
  if (type.kind === "Type" && type.maxidx >= 0) {
    const args = type.args;
    for (let index = 0; index < args.length; index++) {
      if (hasNewTVar(args[index], keys)) return true;
    }
  }
  return false;
};

const hasExtraInTerm = (term: Term, vars: readonly Var[], tvars: ReadonlySet<string>): boolean => {
  if (term.maxidx < 0) return false;
  switch (term.kind) {
    case "App":
      return hasExtraInTerm(term.fun, vars, tvars) || hasExtraInTerm(term.arg, vars, tvars);
    case "Abs":
      return hasNewTVar(term.type, tvars) || hasExtraInTerm(term.body, vars, tvars);
    case "Var":
      return hasNewTVar(term.type, tvars) || !hasVar(vars, term);
    case "Const":
    case "Free":
      return hasNewTVar(term.type, tvars);
    case "Bound":
      return false;
  }
};

const rewriteRuleExtraVars = (prems: readonly Term[], elhs: Term, erhss: readonly Term[]) => {
  let hasAnyRightMaxidx = false;
  for (let index = 0; index < erhss.length; index++) {
    if (erhss[index].maxidx >= 0) {
      hasAnyRightMaxidx = true;
      break;
    }
  }
  if (!hasAnyRightMaxidx) return false;
  const vars: Var[] = varsOf(elhs);
  const tvars = new Set<string>();
  collectTermTVarKeys(elhs, tvars);
  for (let index = 0; index < prems.length; index++) {
    const prem = prems[index];
    if (prem.maxidx < 0) continue;
    const premVars = varsOf(prem);
    for (let v = 0; v < premVars.length; v++) vars.push(premVars[v]);
    collectTermTVarKeys(prem, tvars);
  }
  for (let index = 0; index < erhss.length; index++) {
    if (hasExtraInTerm(erhss[index], vars, tvars)) return true;
  }
  return false;
};

const mkRrule2 = (thm: Thm, lhs: Term, elhs: Term, isPermutation: boolean): Rrule => {
  const erhss =
    thm.tpairs.length === 0
      ? [thm.prop]
      : [...thm.tpairs.flatMap((pair) => [pair[0], pair[1]]), thm.prop];
  return {
    thm,
    lhs,
    elhs,
    extra: rewriteRuleExtraVars([], elhs, erhss),
    fo: isFirstOrder(elhs) || !isPattern(elhs),
    perm: isPermutation,
    isSimple: isEquals(thm.prop),
  };
};

const vperm = (left: Term, right: Term): boolean => {
  if (left.kind === "Var" && right.kind === "Var") return true;
  if (left.kind === "Abs" && right.kind === "Abs") return vperm(left.body, right.body);
  if (left.kind === "App" && right.kind === "App")
    return vperm(left.fun, right.fun) && vperm(left.arg, right.arg);
  return eqTerm(left, right);
};

const isVarPerm = (left: Term, right: Term) => {
  if (!vperm(left, right)) return false;
  const leftVars = varsOf(left);
  const rightVars = varsOf(right);
  return (
    leftVars.every((variable) => hasVar(rightVars, variable)) &&
    rightVars.every((variable) => hasVar(leftVars, variable))
  );
};

interface Decomposed {
  readonly prems: Term[];
  readonly lhs: Term;
  readonly elhs: Term;
  readonly rhs: Term;
  readonly perm: boolean;
}

const decompSimp = (thm: Thm): Decomposed => {
  const prems = stripImpPrems(thm.prop);
  const concl = stripImpConcl(thm.prop);
  if (!isEquals(concl)) throw new TlaIsabelleError("ERROR", "Rewrite rule not a meta-equality");
  const [lhs, rhs] = destEquals(concl);
  const elhs = etaContract(lhs);
  const erhs = etaContract(rhs);
  const perm = isVarPerm(elhs, erhs) && !aconv(elhs, erhs) && elhs.kind !== "Var";
  return { prems, lhs, elhs, rhs, perm };
};

export interface RawRrule {
  readonly thm: Thm;
  readonly lhs: Term;
  readonly elhs: Term;
  readonly perm: boolean;
}

const mkEqTrue = (context: SimpContext, thm: Thm): RawRrule[] => {
  const eqTrue = context.simpset.mkRews.mkEqTrue(thm);
  if (eqTrue === undefined) return [];
  const decomposed = decompSimp(eqTrue);
  return [{ thm: eqTrue, lhs: decomposed.lhs, elhs: decomposed.elhs, perm: false }];
};

const rruleEqTrue = (
  context: SimpContext,
  thm: Thm,
  lhs: Term,
  elhs: Term,
  rhs: Term,
  original: Thm,
): RawRrule[] => {
  const rrule = { thm, lhs, elhs, perm: false };
  return rewriteRuleExtraVars([], lhs, [rhs]) ? [...mkEqTrue(context, original), rrule] : [rrule];
};

const mkRrule = (context: SimpContext, thm: Thm): RawRrule[] => {
  const decomposed = decompSimp(thm);
  if (decomposed.perm) return [{ thm, lhs: decomposed.lhs, elhs: decomposed.elhs, perm: true }];
  if (
    rewriteRuleExtraVars(decomposed.prems, decomposed.lhs, [decomposed.rhs]) ||
    decomposed.elhs.kind === "Var"
  )
    return mkEqTrue(context, thm);
  return rruleEqTrue(context, thm, decomposed.lhs, decomposed.elhs, decomposed.rhs, thm);
};

const defaultReorient = (prems: readonly Term[], lhs: Term, rhs: Term) =>
  rewriteRuleExtraVars(prems, lhs, [rhs]) ||
  headOf(lhs).kind === "Var" ||
  [rhs, ...prems].some((term) => occs(lhs, term)) ||
  (prems.length === 0 && matches(lhs, rhs, emptyTyEnv, emptyTEnv)) ||
  (lhs.kind === "Const" && rhs.kind !== "Const");

const orientRrule = (context: SimpContext, thm: Thm): RawRrule[] => {
  const decomposed = decompSimp(thm);
  if (decomposed.perm) return [{ thm, lhs: decomposed.lhs, elhs: decomposed.elhs, perm: true }];
  if (!defaultReorient(decomposed.prems, decomposed.lhs, decomposed.rhs))
    return rruleEqTrue(context, thm, decomposed.lhs, decomposed.elhs, decomposed.rhs, thm);
  if (defaultReorient(decomposed.prems, decomposed.rhs, decomposed.lhs))
    return mkEqTrue(context, thm);
  const symmetric = catchThm(() => rs(thm, symmetricThm));
  if (symmetric === undefined) return [];
  const flipped = decompSimp(symmetric);
  return rruleEqTrue(context, symmetric, flipped.lhs, flipped.elhs, flipped.rhs, thm);
};

export const extractSafeRrules = (context: SimpContext, thm: Thm): RawRrule[] =>
  context.simpset.mkRews.mk(thm, context).flatMap((rew) => orientRrule(context, rew));

const eqRrule = (left: Rrule, right: Rrule) => eqThmProp(left.thm, right.thm);

export interface PreparedRrule {
  readonly rrule: Rrule;
  readonly keys: readonly NetKey[];
}

export const prepareRrule = (raw: RawRrule): PreparedRrule => {
  const rrule = mkRrule2(raw.thm, raw.lhs, raw.elhs, raw.perm);
  return { rrule, keys: keyOfTerm(rrule.elhs) };
};

export const insertPreparedRruleNet = (prepared: PreparedRrule, rules: Net<Rrule>): Net<Rrule> =>
  insertNet(eqRrule, prepared.keys, prepared.rrule, rules) ?? rules;

export const insertRrule = (raw: RawRrule, simpset: Simpset): Simpset => {
  const rrule = mkRrule2(raw.thm, raw.lhs, raw.elhs, raw.perm);
  const rules = insertNet(eqRrule, keyOfTerm(rrule.elhs), rrule, simpset.rules);
  return rules === undefined ? simpset : { ...simpset, rules };
};

export const addSimps = (context: SimpContext, thms: readonly Thm[]): Simpset =>
  thms
    .flatMap((thm) => context.simpset.mkRews.mk(thm, context))
    .flatMap((rew) => mkRrule(context, rew))
    .reduce((simpset, raw) => insertRrule(raw, simpset), context.simpset);

export const mkProcrule = (thm: Thm): Rrule[] => {
  const decomposed = decompSimp(thm);
  if (rewriteRuleExtraVars(decomposed.prems, decomposed.lhs, [decomposed.rhs])) return [];
  return [mkRrule2(thm, decomposed.lhs, decomposed.elhs, false)];
};

export const addPrems = (thms: readonly Thm[], simpset: Simpset): Simpset => ({
  ...simpset,
  prems: [...thms, ...simpset.prems],
});

export const rulesFromEntries = (thms: readonly Thm[]): Net<Rrule> =>
  thms.reduceRight<Net<Rrule>>((net, thm) => {
    const decomposed = decompSimp(thm);
    const rrule = mkRrule2(thm, decomposed.lhs, decomposed.elhs, decomposed.perm);
    return insertNet(() => false, keyOfTerm(rrule.elhs), rrule, net) ?? net;
  }, emptyNet);

export const emptyCongs: Table<string, Thm> = emptyStringTable();

export const emptySimpset: Simpset = {
  rules: emptyNet,
  prems: [],
  depth: 0,
  congs: emptyCongs,
  weakCongs: [],
  simprocs: emptyNet,
  mkRews: {
    mk: (thm) => (isEquals(stripImpConcl(thm.prop)) ? [thm] : []),
    mkEqTrue: () => undefined,
  },
  subgoalTac: () => () => noTac,
  loopTacs: [],
  unsafeSolvers: [],
  safeSolvers: [],
};

export const makeSimpContext = (limits: Limits, rules: readonly Thm[]): SimpContext => {
  const empty = { limits, simpset: emptySimpset, bounds: 0 };
  return { ...empty, simpset: addSimps(empty, rules) };
};
