import { isIsabelleError, TlaIsabelleError } from "../../../errors";
import { fconvRule, gconvRule, impCongRule } from "./conv";
import { betaEtaConversion, impCong, swapPremsEq } from "./drule";
import { emptyTEnv } from "./envir";
import {
  destEquals,
  destImplies,
  incrIndexes,
  isEquals,
  isImplies,
  listImplies,
  mkImplies,
  stripImpConcl,
  stripImpPrems,
} from "./logic";
import { boundName } from "./name";
import { collectMatchedTermNetNodes, type Net } from "./net";
import { firstOrderMatchPattern, matchPattern, matches, type MatchEnv } from "./pattern";
import {
  addPrems,
  extractSafeRrules,
  hasVar,
  insertPreparedRruleNet,
  makeSimpContext,
  mkProcrule,
  prepareRrule,
  SIMP_DEPTH_LIMIT,
  varsOf,
  type PreparedRrule,
  type Procedure,
  type Rrule,
  type SimpContext,
} from "./raw-simplifier";
import { isEmptyTable, lookupTable } from "./table";
import { emptyTyEnv } from "./type";
import {
  aconv,
  existsSubterm,
  HAS_ETA_REDEX,
  listComb,
  maxidxOfTerm,
  mkBound,
  mkFree,
  mkVar,
  propT,
  renameAbs,
  stripComb,
  substBound,
  dummyT,
  type App,
  type Term,
} from "./term";
import { termOrd } from "./term-ord";
import {
  abstractRule,
  assume,
  betaConversion,
  combination,
  etaConversion,
  flexflexRule,
  impliesElim,
  impliesIntr,
  incrIndexesThm,
  instantiate,
  instantiateMatchThm,
  nprems,
  reflexive,
  renamedProp,
  symmetric,
  transitive,
  type Thm,
} from "./thm";
import { checkInterrupt, type Limits } from "./interrupt";
import { resolveTac } from "./tactic";
import { listOfSeq, seqHead, singleSeq, emptySeq, type Seq } from "./seq";
import { allGoals, distinctThms } from "./tactical";

export type Prover = (context: SimpContext, thm: Thm) => Thm | undefined;

export const simpleProver: Prover = (context, thm) =>
  seqHead(allGoals(resolveTac(context.limits, context.simpset.prems))(thm));

const lhsOf = (thm: Thm): Term => {
  const prop = thm.prop;
  if (!isEquals(prop)) throw new TlaIsabelleError("TERM", "dest_equals");
  return prop.fun.arg;
};

const rhsOf = (thm: Thm): Term => {
  const prop = thm.prop;
  if (!isEquals(prop)) throw new TlaIsabelleError("TERM", "dest_equals");
  return prop.arg;
};

const instantiateMatch = (env: MatchEnv, rule: Thm): Thm =>
  instantiateMatchThm(env.tyenv, env.tenv, rule);

const renameBoundvars = (pattern: Term, object: Term, thm: Thm) => {
  const renamed = renameAbs(pattern, object, thm.prop);
  return renamed === undefined ? thm : renamedProp(renamed, thm);
};

const checkConv = (thm: Thm, next: Thm): Thm | undefined => {
  try {
    return transitive(thm, next);
  } catch (error) {
    if (!isIsabelleError(error, "THM")) throw error;
  }
  try {
    const normalized = transitive(symmetric(betaEtaConversion(lhsOf(next))), next);
    try {
      return transitive(thm, normalized);
    } catch (error) {
      if (!isIsabelleError(error, "THM")) throw error;
      return transitive(transitive(thm, betaEtaConversion(rhsOf(thm))), normalized);
    }
  } catch (error) {
    if (isIsabelleError(error, "THM")) return undefined;
    throw error;
  }
};

const SKEL0 = mkBound(0);
const skelFun = (skel: Term) => (skel.kind === "App" ? skel.fun : SKEL0);
const skelArg = (skel: Term) => (skel.kind === "App" ? skel.arg : SKEL0);
const skelBody = (skel: Term) => (skel.kind === "Abs" ? skel.body : SKEL0);

const isWeakCong = (context: SimpContext, lhs: Term) => {
  const weak = context.simpset.weakCongs;
  if (weak.length === 0) return false;
  return existsSubterm(
    (sub) =>
      (sub.kind === "Const" && weak.some((name) => name.isConst && name.name === sub.name)) ||
      (sub.kind === "Free" && weak.some((name) => !name.isConst && name.name === sub.name)),
    lhs,
  );
};

const uncondSkel = (context: SimpContext, lhs: Term, rhs: Term) =>
  isWeakCong(context, lhs) ? SKEL0 : rhs;

const condSkel = (context: SimpContext, lhs: Term, rhs: Term) => {
  const lhsVars = varsOf(lhs);
  return varsOf(rhs).every((variable) => hasVar(lhsVars, variable))
    ? uncondSkel(context, lhs, rhs)
    : SKEL0;
};

interface Rewritten {
  readonly thm: Thm;
  readonly skel: Term;
}

const EMPTY_MATCH_ENV: MatchEnv = { tyenv: emptyTyEnv, tenv: emptyTEnv };

interface RewriteScratch {
  readonly ruleMatched: Net<Rrule>[];
  readonly ruleWork: Net<Rrule>[];
  readonly procMatched: Net<Procedure>[];
  readonly procWork: Net<Procedure>[];
}

const rew = (
  prover: Prover,
  maxt: number,
  context: SimpContext,
  term: Term,
  etaTerm: Term,
  etaThm: Thm | undefined,
  rrule: Rrule,
): Rewritten | undefined => {
  let rthm = rrule.thm;
  let elhs = rrule.elhs;
  if (maxt !== -1 && rrule.extra) {
    rthm = incrIndexesThm(maxt + 1, rthm);
    elhs = incrIndexes([], maxt + 1, elhs);
  }
  const env = rrule.fo
    ? firstOrderMatchPattern(elhs, etaTerm, EMPTY_MATCH_ENV)
    : matchPattern(elhs, etaTerm, EMPTY_MATCH_ENV);
  if (env === undefined) return undefined;
  const instantiated = instantiateMatch(env, renameBoundvars(rrule.lhs, etaTerm, rthm));
  const prop = instantiated.prop;
  const isUnconditional = !isImplies(prop);
  const concl = isUnconditional ? prop : stripImpConcl(prop);
  if (!isEquals(concl)) throw new TlaIsabelleError("TERM", "dest_equals");
  if (rrule.perm && termOrd(concl.arg, concl.fun.arg) >= 0) return undefined;
  if (isUnconditional) {
    const joined = checkConv(etaThm ?? reflexive(term), instantiated);
    if (joined === undefined) throw new TlaIsabelleError("ERROR", "check_conv");
    const ruleProp = rrule.thm.prop;
    if (!isEquals(ruleProp)) throw new TlaIsabelleError("TERM", "dest_equals");
    return { thm: joined, skel: uncondSkel(context, ruleProp.fun.arg, ruleProp.arg) };
  }
  if (context.simpset.depth > SIMP_DEPTH_LIMIT) return undefined;
  const proved = prover(context, instantiated);
  if (proved === undefined) return undefined;
  const joined = checkConv(etaThm ?? reflexive(term), proved);
  if (joined === undefined) return undefined;
  const ruleConcl = stripImpConcl(rrule.thm.prop);
  if (!isEquals(ruleConcl)) throw new TlaIsabelleError("TERM", "dest_equals");
  return { thm: joined, skel: condSkel(context, ruleConcl.fun.arg, ruleConcl.arg) };
};

const rews = (
  prover: Prover,
  maxt: number,
  context: SimpContext,
  term: Term,
  etaTerm: Term,
  etaThm: Thm | undefined,
  rrules: readonly Rrule[],
): Rewritten | undefined => {
  for (let index = 0; index < rrules.length; index += 1) {
    const result = rew(prover, maxt, context, term, etaTerm, etaThm, rrules[index]);
    if (result !== undefined) return result;
  }
  return undefined;
};

const rewritec = (
  prover: Prover,
  maxt: number,
  context: SimpContext,
  term: Term,
  scratch: RewriteScratch,
): Rewritten | undefined => {
  checkInterrupt(context.limits);
  let etaThm: Thm | undefined;
  let etaTerm: Term;
  if ((term.flags & HAS_ETA_REDEX) === 0) {
    etaTerm = term;
  } else {
    etaThm = etaConversion(term);
    etaTerm = rhsOf(etaThm);
  }
  if (etaTerm.kind === "App" && etaTerm.fun.kind === "Abs") {
    const beta = betaConversion(false, etaTerm);
    return { thm: etaThm === undefined ? beta : transitive(etaThm, beta), skel: SKEL0 };
  }
  const rulesNet = context.simpset.rules;
  if (rulesNet.kind !== "Leaf") {
    const matched = scratch.ruleMatched;
    const work = scratch.ruleWork;
    const matchedBase = matched.length;
    const workBase = work.length;
    collectMatchedTermNetNodes(false, rulesNet, etaTerm, matched, work);
    const matchedEnd = matched.length;
    if (matchedEnd > matchedBase) {
      try {
        let hasConditional = false;
        for (let index = matchedEnd - 1; index >= matchedBase; index -= 1) {
          const leaf = matched[index];
          if (leaf.kind !== "Leaf") continue;
          const leafItems = leaf.items;
          for (let itemIndex = leafItems.length - 1; itemIndex >= 0; itemIndex -= 1) {
            const rrule = leafItems[itemIndex];
            if (rrule.isSimple) {
              const result = rew(prover, maxt, context, term, etaTerm, etaThm, rrule);
              if (result !== undefined) return result;
            } else {
              hasConditional = true;
            }
          }
        }
        if (hasConditional) {
          for (let index = matchedEnd - 1; index >= matchedBase; index -= 1) {
            const leaf = matched[index];
            if (leaf.kind !== "Leaf") continue;
            const leafItems = leaf.items;
            for (let itemIndex = leafItems.length - 1; itemIndex >= 0; itemIndex -= 1) {
              const rrule = leafItems[itemIndex];
              if (!rrule.isSimple) {
                const result = rew(prover, maxt, context, term, etaTerm, etaThm, rrule);
                if (result !== undefined) return result;
              }
            }
          }
        }
      } finally {
        matched.length = matchedBase;
        work.length = workBase;
      }
    } else {
      work.length = workBase;
    }
  }
  const simprocsNet = context.simpset.simprocs;
  if (simprocsNet.kind !== "Leaf") {
    const matched = scratch.procMatched;
    const work = scratch.procWork;
    const matchedBase = matched.length;
    const workBase = work.length;
    collectMatchedTermNetNodes(false, simprocsNet, etaTerm, matched, work);
    const matchedEnd = matched.length;
    if (matchedEnd > matchedBase) {
      try {
        for (let index = matchedBase; index < matchedEnd; index += 1) {
          const leaf = matched[index];
          if (leaf.kind !== "Leaf") continue;
          const leafItems = leaf.items;
          for (let itemIndex = 0; itemIndex < leafItems.length; itemIndex += 1) {
            const proc = leafItems[itemIndex];
            if (!matches(proc.lhs, term, emptyTyEnv, emptyTEnv)) continue;
            const raw = proc.proc(context, etaTerm);
            if (raw === undefined) continue;
            const result = rews(prover, maxt, context, term, etaTerm, etaThm, mkProcrule(raw));
            if (result !== undefined) return result;
          }
        }
      } finally {
        matched.length = matchedBase;
        work.length = workBase;
      }
    } else {
      work.length = workBase;
    }
  }
  return undefined;
};

const congc = (
  prover: (thm: Thm) => Thm | undefined,
  maxt: number,
  cong: Thm,
  term: Term,
): Thm | undefined => {
  const rthm = incrIndexesThm(maxt + 1, cong);
  const rlhs = destEquals(stripImpConcl(rthm.prop))[0];
  const env = matchPattern(rlhs, term, { tyenv: emptyTyEnv, tenv: emptyTEnv });
  if (env === undefined) throw new MatchFailure();
  const instantiated = instantiateMatch(env, renameBoundvars(rlhs, term, rthm));
  const proved = prover(instantiated);
  if (proved === undefined) return undefined;
  const joined = checkConv(betaEtaConversion(term), proved);
  if (joined === undefined) return undefined;
  const [lhs, rhs] = destEquals(joined.prop);
  return aconv(lhs, rhs) ? undefined : joined;
};

class MatchFailure {}

const transitive1 = (first: Thm | undefined, second: Thm | undefined) =>
  first === undefined ? second : second === undefined ? first : transitive(first, second);

const instantiateABC = (rule: Thm, termA: Term, termB: Term, termC: Term) =>
  instantiate(
    [
      { variable: mkVar("A", 0, propT), term: termA },
      { variable: mkVar("B", 0, propT), term: termB },
      { variable: mkVar("C", 0, propT), term: termC },
    ],
    rule,
  );

export interface RewriteMode {
  readonly simprem: boolean;
  readonly useprem: boolean;
  readonly mutsimp: boolean;
}

interface PremRules {
  readonly rules: readonly PreparedRrule[];
  readonly asm: Thm | undefined;
}

const bottomc = (mode: RewriteMode, prover: Prover, maxidx: number) => {
  const scratch: RewriteScratch = {
    ruleMatched: [],
    ruleWork: [],
    procMatched: [],
    procWork: [],
  };
  // Deviation from Isabelle: botc loops instead of recursing, so an endless simpset hits the time limit, not the memory limit.
  const botc = (skel: Term, context: SimpContext, term: Term): Thm | undefined => {
    let chained: Thm | undefined;
    let currentSkel = skel;
    let current = term;
    for (;;) {
      if (currentSkel.kind === "Var") return chained;
      const sub = subc(currentSkel, context, current);
      const step = rewritec(
        prover,
        maxidx,
        context,
        sub === undefined ? current : rhsOf(sub),
        scratch,
      );
      if (step === undefined) return transitive1(chained, sub);
      chained = transitive1(transitive1(chained, sub), step.thm);
      currentSkel = step.skel;
      current = rhsOf(step.thm);
    }
  };
  const tryBotc = (context: SimpContext, term: Term) =>
    botc(SKEL0, context, term) ?? reflexive(term);
  const appc = (skel: Term, context: SimpContext, term: App): Thm | undefined => {
    const funThm = botc(skelFun(skel), context, term.fun);
    const argThm = botc(skelArg(skel), context, term.arg);
    if (funThm !== undefined) return combination(funThm, argThm ?? reflexive(term.arg));
    return argThm === undefined ? undefined : combination(reflexive(term.fun), argThm);
  };
  const subc = (skel: Term, context: SimpContext, term: Term): Thm | undefined => {
    if (term.kind === "Abs") {
      const variable = mkFree(boundName(context.bounds), term.type);
      const body = substBound(variable, term.body);
      const inner = botc(skelBody(skel), { ...context, bounds: context.bounds + 1 }, body);
      return inner === undefined ? undefined : abstractRule(term.name, variable, inner);
    }
    if (term.kind !== "App") return undefined;
    if (isImplies(term)) return impc(term, context);
    const head = term.fun;
    if (head.kind === "Abs") {
      const beta = betaConversion(false, term);
      const rest = subc(SKEL0, context, rhsOf(beta));
      return rest === undefined ? beta : transitive(beta, rest);
    }
    const congs = context.simpset.congs;
    if (isEmptyTable(congs)) return appc(skel, context, term);
    let headTerm: Term = head;
    while (headTerm.kind === "App") headTerm = headTerm.fun;
    const key =
      headTerm.kind === "Const"
        ? `1${headTerm.name}`
        : headTerm.kind === "Free"
          ? `0${headTerm.name}`
          : undefined;
    const cong = key === undefined ? undefined : lookupTable(congs, key);
    if (cong === undefined) return appc(skel, context, term);
    const [, args] = stripComb(head);
    try {
      const thm = congc((rule) => prover(context, rule), maxidx, cong, term);
      const result = thm === undefined ? term : rhsOf(thm);
      const [left, right] = result.kind === "App" ? [result.fun, result.arg] : [term.fun, term.arg];
      const congSkel = listComb(
        headTerm,
        args.map(() => mkVar("", 0, dummyT)),
      );
      const inner = botc(congSkel, context, left);
      return inner === undefined ? thm : transitive1(thm, combination(inner, reflexive(right)));
    } catch (error) {
      if (error instanceof MatchFailure) return appc(skel, context, term);
      throw error;
    }
  };
  const impc = (term: Term, context: SimpContext) =>
    mode.mutsimp ? mutImpc0([], term, [], context) : nonmutImpc(term, context);
  const rulesOfPrem = (prem: Term, context: SimpContext): PremRules => {
    if (maxidxOfTerm(prem) !== -1) return { rules: [], asm: undefined };
    const asm = assume(prem);
    const rawRules = extractSafeRrules(context, asm);
    const prepared: PreparedRrule[] = [];
    for (let index = 0; index < rawRules.length; index += 1) {
      prepared.push(prepareRrule(rawRules[index]));
    }
    return { rules: prepared, asm };
  };
  const insertPremRulesNet = (prem: PremRules, rulesNet: Net<Rrule>): Net<Rrule> => {
    const premRules = prem.rules;
    let current = rulesNet;
    for (let index = 0; index < premRules.length; index += 1) {
      current = insertPreparedRruleNet(premRules[index], current);
    }
    return current;
  };
  const withNetAndPrems = (
    context: SimpContext,
    rulesNet: Net<Rrule>,
    asms: readonly Thm[],
  ): SimpContext => {
    const simpset = context.simpset;
    if (rulesNet === simpset.rules && asms.length === 0) return context;
    const nextSimpset = rulesNet === simpset.rules ? simpset : { ...simpset, rules: rulesNet };
    return {
      ...context,
      simpset: asms.length === 0 ? nextSimpset : addPrems(asms, nextSimpset),
    };
  };
  const addRrules = (rules: readonly PremRules[], context: SimpContext): SimpContext => {
    let rulesNet = context.simpset.rules;
    const asms: Thm[] = [];
    for (let index = 0; index < rules.length; index += 1) {
      const prem = rules[index];
      rulesNet = insertPremRulesNet(prem, rulesNet);
      if (prem.asm !== undefined) asms.push(prem.asm);
    }
    return withNetAndPrems(context, rulesNet, asms);
  };
  const disch = (isReordered: boolean, prem: Term, eq: Thm): Thm => {
    const [lhs, rhs] = destEquals(eq.prop);
    const discharged = impliesElim(instantiateABC(impCong, prem, lhs, rhs), impliesIntr(prem, eq));
    if (!isReordered) return discharged;
    const [premA, concl] = destImplies(lhs);
    const [premB] = destImplies(rhs);
    return transitive(
      transitive(instantiateABC(swapPremsEq, premA, prem, concl), discharged),
      instantiateABC(swapPremsEq, prem, premB, concl),
    );
  };
  const rebuild = (
    prems: readonly Term[],
    concl: Term,
    rules: readonly PremRules[],
    prefixNets: readonly Net<Rrule>[],
    context: SimpContext,
    eq: Thm | undefined,
  ): Thm | undefined => {
    if (prems.length === 0) return eq;
    const prem = prems[0];
    const rest = prems.slice(1);
    const restRules = rules.slice(1);
    const restCount = restRules.length;
    const asms: Thm[] = [];
    for (let index = restCount - 1; index >= 0; index -= 1) {
      const asm = restRules[index].asm;
      if (asm !== undefined) asms.push(asm);
    }
    const inner = withNetAndPrems(context, prefixNets[restCount], asms);
    const nextConcl = mkImplies(prem, eq === undefined ? concl : rhsOf(eq));
    const dprem = eq === undefined ? undefined : disch(false, prem, eq);
    const step = rewritec(prover, maxidx, inner, nextConcl, scratch);
    if (step === undefined) return rebuild(rest, nextConcl, restRules, prefixNets, context, dprem);
    const joined = transitive1(dprem, step.thm);
    if (joined === undefined) throw new TlaIsabelleError("ERROR", "rebuild");
    return transitive1(
      rest.reduce((current, item) => disch(false, item, current), joined),
      mutImpc0([...rest].reverse(), rhsOf(step.thm), restRules.reverse(), context),
    );
  };
  const mutImpc0 = (
    prems: readonly Term[],
    concl: Term,
    rules: readonly PremRules[],
    context: SimpContext,
  ): Thm | undefined => {
    const newPrems = stripImpPrems(concl);
    const newRules: PremRules[] = [];
    for (const prem of newPrems) newRules.push(rulesOfPrem(prem, context));
    return mutImpc(
      [...prems, ...newPrems],
      stripImpConcl(concl),
      [...rules, ...newRules],
      [],
      [],
      [],
      [context.simpset.rules],
      context,
      -1,
      -1,
    );
  };
  const mutImpc = (
    prems: readonly Term[],
    concl: Term,
    rules: readonly PremRules[],
    donePrems: readonly Term[],
    doneRules: readonly PremRules[],
    eqns: readonly (Thm | undefined)[],
    prefixNets: Net<Rrule>[],
    context: SimpContext,
    changed: number,
    count: number,
  ): Thm | undefined => {
    if (prems.length === 0) {
      const folded = eqns.reduce<Thm | undefined>(
        (eq2, eq1, index) =>
          transitive1(eq1, eq2 === undefined ? undefined : disch(false, donePrems[index], eq2)),
        undefined,
      );
      if (changed > 0) {
        return transitive1(
          folded,
          mutImpc(
            [...donePrems].reverse(),
            concl,
            [...doneRules].reverse(),
            [],
            [],
            [],
            [context.simpset.rules],
            context,
            -1,
            changed,
          ),
        );
      }
      const asms: Thm[] = [];
      for (let index = doneRules.length - 1; index >= 0; index -= 1) {
        const asm = doneRules[index].asm;
        if (asm !== undefined) asms.push(asm);
      }
      const conclContext = withNetAndPrems(context, prefixNets[doneRules.length], asms);
      const rest = rebuild(
        donePrems,
        concl,
        doneRules,
        prefixNets,
        context,
        botc(SKEL0, conclContext, concl),
      );
      return transitive1(folded, rest);
    }
    const prem = prems[0];
    const otherPrems = prems.slice(1);
    const rule = rules[0];
    const otherRules = rules.slice(1);
    let simplified: Thm | undefined;
    if (count !== 0) {
      let rulesNet = prefixNets[doneRules.length];
      const asms: Thm[] = [];
      for (let index = doneRules.length - 1; index >= 0; index -= 1) {
        const asm = doneRules[index].asm;
        if (asm !== undefined) asms.push(asm);
      }
      for (let index = 0; index < otherRules.length; index += 1) {
        const otherRule = otherRules[index];
        rulesNet = insertPremRulesNet(otherRule, rulesNet);
        if (otherRule.asm !== undefined) asms.push(otherRule.asm);
      }
      simplified = botc(SKEL0, withNetAndPrems(context, rulesNet, asms), prem);
    }
    if (simplified === undefined) {
      prefixNets.push(insertPremRulesNet(rule, prefixNets[doneRules.length]));
      return mutImpc(
        otherPrems,
        concl,
        otherRules,
        [prem, ...donePrems],
        [rule, ...doneRules],
        [undefined, ...eqns],
        prefixNets,
        context,
        changed,
        count === 0 ? 0 : count - 1,
      );
    }
    const newPrem = rhsOf(simplified);
    const index =
      1 +
      simplified.hyps.reduce(
        (result, hyp) =>
          Math.max(
            result,
            otherPrems.findIndex((other) => aconv(other, hyp)),
          ),
        -1,
      );
    const newRule = rulesOfPrem(newPrem, context);
    const eqn = otherPrems
      .slice(0, index)
      .reduceRight(
        (current, item) => disch(true, item, current),
        impCongRule(simplified, reflexive(listImplies(otherPrems.slice(index), concl))),
      );
    prefixNets.push(insertPremRulesNet(newRule, prefixNets[doneRules.length]));
    return mutImpc(
      otherPrems,
      concl,
      otherRules,
      [newPrem, ...donePrems],
      [newRule, ...doneRules],
      [eqn, ...eqns],
      prefixNets,
      context,
      donePrems.length,
      -1,
    );
  };
  const nonmutImpc = (term: Term, context: SimpContext): Thm | undefined => {
    const [prem, conc] = destImplies(term);
    const first = mode.simprem ? botc(SKEL0, context, prem) : undefined;
    const simplifiedPrem = first === undefined ? prem : rhsOf(first);
    const inner = mode.useprem
      ? addRrules([rulesOfPrem(simplifiedPrem, context)], context)
      : context;
    const second = botc(SKEL0, inner, conc);
    if (second === undefined)
      return first === undefined ? undefined : impCongRule(first, reflexive(conc));
    const discharged = disch(false, simplifiedPrem, second);
    return first === undefined
      ? discharged
      : transitive(impCongRule(first, reflexive(conc)), discharged);
  };
  return tryBotc;
};

const flexflexUnique = (limits: Limits, thm: Thm): Thm => {
  if (thm.tpairs.length === 0) return thm;
  const distinct = distinctThms(listOfSeq(flexflexRule(limits, thm)));
  if (distinct.length === 1) return distinct[0];
  throw new TlaIsabelleError(
    "THM",
    distinct.length === 0
      ? "flexflex_unique: impossible constraints"
      : "flexflex_unique: multiple unifiers",
  );
};

export const rewriteCterm = (
  mode: RewriteMode,
  prover: Prover,
  context: SimpContext,
  term: Term,
): Thm => {
  const inner = { ...context, simpset: { ...context.simpset, depth: context.simpset.depth + 1 } };
  const wrapped: Prover = (current, thm) => {
    const result = prover(current, thm);
    return result === undefined ? undefined : flexflexUnique(context.limits, result);
  };
  return bottomc(mode, wrapped, maxidxOfTerm(term))(inner, term);
};

export const genericRewriteGoalTac =
  (mode: RewriteMode, prover: Prover, context: SimpContext, index: number) =>
  (state: Thm): Seq<Thm> =>
    index > 0 && index <= nprems(state)
      ? singleSeq(gconvRule((term) => rewriteCterm(mode, prover, context, term), index, state))
      : emptySeq;

export const rewriteRule = (limits: Limits, rules: readonly Thm[], thm: Thm): Thm =>
  rules.length === 0
    ? thm
    : fconvRule(
        (term) =>
          rewriteCterm(
            { simprem: true, useprem: false, mutsimp: false },
            simpleProver,
            makeSimpContext(limits, rules),
            term,
          ),
        thm,
      );
