import type { Seq } from "../../pure/seq";
import type { GoalTactic } from "../../pure/tactical";
import { checkInterrupt } from "../../pure/interrupt";
import { cons, type List } from "../../pure/list";
import type { Thm } from "../../pure/thm";
import {
  addLit,
  equalSubst,
  joinMd,
  log4,
  match,
  negOfGoal,
  negOfGoals,
  nextVars,
  prune,
  tryClose,
} from "./branch";
import { hasNetRules, negOfGoalTac, netMkRules, type TableauRule } from "./rules";
import {
  BACKTRACK,
  backtrackTo,
  clearTo,
  unify,
  type BacktrackSignal,
  type BlastState,
  type Branch,
  type Choices,
  type Formula,
  type Level,
} from "./state";
import {
  addPremsVarsList,
  addTermVars,
  isGoal,
  norm,
  sameVars,
  varsInVars,
  type BlastTerm,
  type VarRef,
} from "./term";

type Tactics = List<GoalTactic> | undefined;

export type ProveResult = Seq<Thm> | BacktrackSignal;

export type Continuation = (tactics: Tactics, choices: Choices) => ProveResult;

type Step =
  | { readonly kind: "done"; readonly result: ProveResult }
  | {
      readonly kind: "next";
      readonly tactics: Tactics;
      readonly choices: Choices;
      readonly brs: readonly Branch[];
    };

const EMPTY_BRANCHES: readonly Branch[] = [];
const EMPTY_FORMULAS: readonly Formula[] = [];

const done = (result: ProveResult): Step => ({ kind: "done", result });

const addPremsVars = addPremsVarsList;

export const prove = (
  state: BlastState,
  initial: readonly Branch[],
  cont: Continuation,
): ProveResult => {
  const context = state.context;
  const safeList = [context.claset.safe0, context.claset.safep];
  const unsafeList = [context.claset.unsafe];

  const safeStep = (tactics: Tactics, choices: Choices, brs: readonly Branch[]): Step => {
    const branch = brs[0];
    if (branch.lim < 0) return done(backtrackTo(choices));
    const head = branch.pairs[0];
    const md = head.safe[0].md;
    const queued: Level = {
      safe: head.safe.length === 1 ? EMPTY_FORMULAS : head.safe.slice(1),
      unsafe: head.unsafe,
    };
    const pairs = branch.pairs.length === 1 ? [queued] : [queued, ...branch.pairs.slice(1)];
    const formula = norm(head.safe[0].term);
    const rest = brs.length === 1 ? EMPTY_BRANCHES : brs.slice(1);
    const substituted = equalSubst(state, formula, { ...branch, pairs });
    if (substituted !== undefined)
      return {
        kind: "next",
        tactics: cons(context.data.hypSubstTac(context.limits), tactics),
        choices,
        brs: rest.length === 0 ? [substituted] : [substituted, ...rest],
      };
    const token = {};
    const ntrl = state.trail.length;
    const nbrs = brs.length;
    let cachedNextVars: readonly BlastTerm[] | undefined;
    const getNextVars = (): readonly BlastTerm[] => {
      if (cachedNextVars === undefined) cachedNextVars = nextVars(rest);
      return cachedNextVars;
    };
    const newBr = (vars: readonly VarRef[], lim: number, prems: TableauRule["prems"]): Branch[] => {
      const next: Branch[] = [];
      for (let index = 0; index < prems.length; index++) {
        const prem = prems[index];
        const level = { safe: joinMd(md, prem), unsafe: [] };
        next.push(
          prem.some(isGoal)
            ? {
                pairs: [level, ...negOfGoals(state, pairs)],
                lits: branch.lits.map((lit) => negOfGoal(state, lit)),
                vars,
                lim,
              }
            : { pairs: [level, ...pairs], lits: branch.lits, vars, lim },
        );
      }
      for (let index = 0; index < rest.length; index++) next.push(rest[index]);
      return next;
    };
    const tryLiteral = (literal: BlastTerm): ProveResult | undefined => {
      const tactic = tryClose(state, formula, literal);
      if (tactic === undefined) return undefined;
      const nextChoices = prune(state, nbrs, getNextVars(), cons({ ntrl, nbrs, token }, choices));
      const outcome = prv(cons(tactic, tactics), nextChoices, rest);
      if (outcome !== BACKTRACK) return outcome;
      if (BACKTRACK.token !== token) return BACKTRACK;
      clearTo(state, ntrl);
      return undefined;
    };
    const closeF = (literals: readonly BlastTerm[]): ProveResult | undefined => {
      for (let index = 0; index < literals.length; index++) {
        const outcome = tryLiteral(literals[index]);
        if (outcome !== undefined) return outcome;
      }
      return undefined;
    };
    const closeFl = (levels: readonly Level[]): ProveResult | undefined => {
      for (let levelIndex = 0; levelIndex < levels.length; levelIndex++) {
        const level = levels[levelIndex];
        const safe = level.safe;
        for (let index = 0; index < safe.length; index++) {
          const outcome = tryLiteral(safe[index].term);
          if (outcome !== undefined) return outcome;
        }
        const unsafe = level.unsafe;
        for (let index = 0; index < unsafe.length; index++) {
          const outcome = tryLiteral(unsafe[index].term);
          if (outcome !== undefined) return outcome;
        }
      }
      return undefined;
    };
    const deeper = (): ProveResult | undefined => {
      const rules = netMkRules(state, formula, branch.vars, safeList);
      for (let position = 0; position < rules.length; position += 1) {
        const rule = rules[position];
        if (!unify(state, addTermVars(rule.major, []), rule.major, formula)) continue;
        const isUpdated = ntrl < state.trail.length;
        const lim = isUpdated ? branch.lim - (1 + log4(rules.length)) : branch.lim;
        const vars = addPremsVars(rule.prems, varsInVars(branch.vars));
        const nextChoices = cons({ ntrl, nbrs, token }, choices);
        const nextTactics = cons(rule.tactic(isUpdated, false, true), tactics);
        let outcome: ProveResult;
        if (rule.prems.length === 0) {
          outcome = prv(nextTactics, prune(state, nbrs, getNextVars(), nextChoices), rest);
        } else if (lim < 0) {
          clearTo(state, ntrl);
          return undefined;
        } else {
          outcome = prv(nextTactics, nextChoices, newBr(vars, lim, rule.prems));
        }
        if (outcome !== BACKTRACK) return outcome;
        if (BACKTRACK.token !== token) return BACKTRACK;
        if (!isUpdated) return backtrackTo(choices);
        clearTo(state, ntrl);
      }
      return undefined;
    };
    const closed = closeF(branch.lits) ?? closeFl(pairs) ?? deeper();
    if (closed !== undefined) return done(closed);
    if (!hasNetRules(state, formula, unsafeList)) {
      const nextBranch: Branch = {
        pairs,
        lits: addLit(state, formula, branch.lits),
        vars: branch.vars,
        lim: branch.lim,
      };
      return {
        kind: "next",
        tactics,
        choices,
        brs: rest.length === 0 ? [nextBranch] : [nextBranch, ...rest],
      };
    }
    const deferred: Formula = { term: negOfGoal(state, formula), md };
    const nextLevel: Level = { safe: queued.safe, unsafe: [...queued.unsafe, deferred] };
    const nextBranch: Branch = {
      pairs: pairs.length === 1 ? [nextLevel] : [nextLevel, ...pairs.slice(1)],
      lits: branch.lits,
      vars: branch.vars,
      lim: branch.lim,
    };
    return {
      kind: "next",
      tactics: isGoal(formula) ? cons(negOfGoalTac(state), tactics) : tactics,
      choices,
      brs: rest.length === 0 ? [nextBranch] : [nextBranch, ...rest],
    };
  };

  const unsafeStep = (tactics: Tactics, choices: Choices, brs: readonly Branch[]): Step => {
    const branch = brs[0];
    if (branch.lim < 1) return done(backtrackTo(choices));
    const rest = brs.length === 1 ? EMPTY_BRANCHES : brs.slice(1);
    const queued = branch.pairs[0].unsafe;
    const md = queued[0].md;
    const others = queued.length === 1 ? EMPTY_FORMULAS : queued.slice(1);
    const formula = norm(queued[0].term);
    const ntrl = state.trail.length;
    const rules = netMkRules(state, formula, branch.vars, unsafeList);
    const token = {};
    const newPrem = (
      vars: readonly VarRef[],
      pattern: BlastTerm,
      isDup: boolean,
      lim: number,
      prem: readonly BlastTerm[],
    ): Branch => {
      const safe = prem.map((term) => ({ term, md: false }));
      const unsafe = isDup ? [...others, { term: negOfGoal(state, formula), md }] : others;
      return {
        pairs: prem.some((term) => match(state, pattern, term))
          ? [{ safe, unsafe }]
          : [
              { safe, unsafe: [] },
              { safe: [], unsafe },
            ],
        lits: prem.some(isGoal) ? branch.lits.map((lit) => negOfGoal(state, lit)) : branch.lits,
        vars,
        lim,
      };
    };
    const deeper = (): ProveResult | undefined => {
      for (let position = 0; position < rules.length; position += 1) {
        const rule = rules[position];
        if (!unify(state, addTermVars(rule.major, []), rule.major, formula)) continue;
        const isUpdated = ntrl < state.trail.length;
        const vars = varsInVars(branch.vars);
        const newVars = addPremsVars(rule.prems, vars);
        const isDup = md;
        const lim = isUpdated ? branch.lim - (1 + log4(rules.length)) : branch.lim - 1;
        const mayUndo = position + 1 < rules.length || isUpdated || sameVars(vars, newVars);
        const tactic = rule.tactic(isUpdated, isDup, true);
        if (lim < 0 && rule.prems.length > 0) {
          clearTo(state, ntrl);
          return undefined;
        }
        const nextBranches: Branch[] = [];
        for (let premIndex = 0; premIndex < rule.prems.length; premIndex++) {
          nextBranches.push(newPrem(newVars, rule.major, isDup, lim, rule.prems[premIndex]));
        }
        for (let restIndex = 0; restIndex < rest.length; restIndex++) {
          nextBranches.push(rest[restIndex]);
        }
        const outcome = prv(
          cons(tactic, tactics),
          cons({ ntrl, nbrs: brs.length, token }, choices),
          nextBranches,
        );
        if (outcome !== BACKTRACK) return outcome;
        if (BACKTRACK.token !== token) return BACKTRACK;
        if (!mayUndo) return backtrackTo(choices);
        clearTo(state, ntrl);
      }
      return undefined;
    };
    const closed = deeper();
    if (closed !== undefined) return done(closed);
    return {
      kind: "next",
      tactics,
      choices,
      brs: [
        {
          pairs: [{ safe: [], unsafe: others }],
          lits: [formula, ...branch.lits],
          vars: branch.vars,
          lim: branch.lim,
        },
        ...rest,
      ],
    };
  };

  const prv = (
    initialTactics: Tactics,
    initialChoices: Choices,
    branches: readonly Branch[],
  ): ProveResult => {
    let tactics = initialTactics;
    let choices = initialChoices;
    let brs = branches;
    for (;;) {
      checkInterrupt(context.limits);
      if (brs.length === 0) return cont(tactics, choices);
      const branch = brs[0];
      const head = branch.pairs[0];
      if (head === undefined) return backtrackTo(choices);
      const step =
        head.safe.length > 0
          ? safeStep(tactics, choices, brs)
          : branch.pairs.length === 1 && head.unsafe.length > 0
            ? unsafeStep(tactics, choices, brs)
            : undefined;
      if (step?.kind === "done") return step.result;
      if (step !== undefined) {
        tactics = step.tactics;
        choices = step.choices;
        brs = step.brs;
        continue;
      }
      if (branch.pairs.length > 1) {
        const below = branch.pairs[1];
        brs = [
          {
            pairs: [
              { safe: below.safe, unsafe: [...head.unsafe, ...below.unsafe] },
              ...branch.pairs.slice(2),
            ],
            lits: branch.lits,
            vars: branch.vars,
            lim: branch.lim,
          },
          ...brs.slice(1),
        ];
        continue;
      }
      return backtrackTo(choices);
    }
  };

  return prv(
    undefined,
    cons({ ntrl: state.trail.length, nbrs: initial.length, token: undefined }, undefined),
    initial,
  );
};
