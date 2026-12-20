import { remdupsRl } from "../pure/drule";
import { selectGoal } from "../pure/goal";
import { unifyTermNet } from "../pure/net";
import { deepen } from "../pure/search";
import { stripAssums, stripAssumsConcl, stripAssumsHyp } from "../pure/logic";
import type { Limits } from "../pure/interrupt";
import {
  assumeTac,
  biresolutionFromNetsTac,
  eqAssumeTac,
  ematchTac,
  type NetPair,
} from "../pure/tactic";
import {
  allTac,
  appendGoal,
  noTac,
  orElse,
  orElseGoal,
  repeatDeterm1,
  repeatDetermN,
  subgoal,
  thenAllNew,
  thenTac,
  type GoalTactic,
} from "../pure/tactical";
import { aconv, type Term } from "../pure/term";
import type { BiresRule, Thm } from "../pure/thm";

export interface ContextRule {
  readonly weight: number;
  readonly tag: number;
  readonly isElim: boolean;
  readonly rule: Thm;
}

export interface IntuitionisticContext {
  readonly limits: Limits;
  readonly safeRules: NetPair<ContextRule>;
  readonly rules: NetPair<ContextRule>;
}

interface Visited {
  readonly hyps: readonly Term[];
  readonly concl: Term;
  readonly next: Visited | undefined;
}

const compareWeighted = (left: ContextRule, right: ContextRule) =>
  left.weight - right.weight || left.tag - right.tag;

const compareUnweighted = (left: ContextRule, right: ContextRule) => left.tag - right.tag;

const orderContextRules = (rules: readonly ContextRule[], isWeighted: boolean): ContextRule[] => {
  const count = rules.length;
  if (count <= 1) return count === 0 ? [] : [rules[0]];
  const sorted = rules.slice();
  if (count <= 16) {
    for (let index = 1; index < count; index += 1) {
      const entry = sorted[index];
      let position = index;
      while (position > 0) {
        const prev = sorted[position - 1];
        const cmp = isWeighted
          ? prev.weight - entry.weight || prev.tag - entry.tag
          : prev.tag - entry.tag;
        if (cmp <= 0) break;
        sorted[position] = prev;
        position -= 1;
      }
      sorted[position] = entry;
    }
  } else {
    sorted.sort(isWeighted ? compareWeighted : compareUnweighted);
  }
  const result: ContextRule[] = [];
  for (let index = 0; index < count; index += 1) {
    const rule = sorted[index];
    if (
      index + 1 >= count ||
      sorted[index + 1].weight !== rule.weight ||
      sorted[index + 1].tag !== rule.tag
    ) {
      result.push(rule);
    }
  }
  return result;
};

const orderRules = (rules: ContextRule[]): BiresRule[] => orderContextRules(rules, true);

export const findRulesNetpair = (
  isWeighted: boolean,
  facts: readonly Thm[],
  goal: Term,
  netpair: NetPair<ContextRule>,
): Thm[] => {
  const result: Thm[] = [];
  if (facts.length > 0) {
    const elims = orderContextRules(
      unifyTermNet(netpair.elim, stripAssumsConcl(facts[0].prop)),
      isWeighted,
    );
    for (let index = 0; index < elims.length; index += 1) result.push(elims[index].rule);
  }
  const intros = orderContextRules(unifyTermNet(netpair.intro, stripAssumsConcl(goal)), isWeighted);
  for (let index = 0; index < intros.length; index += 1) result.push(intros[index].rule);
  return result;
};

const countDuplicates = (terms: readonly Term[]): number => {
  const count = terms.length;
  if (count <= 1) return 0;
  let duplicates = 0;
  for (let index = 1; index < count; index += 1) {
    const term = terms[index];
    for (let prior = 0; prior < index; prior += 1) {
      if (aconv(terms[prior], term)) {
        duplicates += 1;
        break;
      }
    }
  }
  return duplicates;
};

const isSubset = (left: readonly Term[], right: readonly Term[]): boolean => {
  for (let index = 0; index < left.length; index += 1) {
    const term = left[index];
    let found = false;
    for (let rightIndex = 0; rightIndex < right.length; rightIndex += 1) {
      if (aconv(term, right[rightIndex])) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
};

const remdupsTac = (limits: Limits): GoalTactic =>
  subgoal((goal, index) => {
    const prems = stripAssumsHyp(goal);
    const duplicates = countDuplicates(prems);
    if (duplicates === 0) return allTac;
    return repeatDetermN(
      duplicates,
      thenTac(ematchTac(limits, [remdupsRl])(index), eqAssumeTac(index)),
    );
  });

const stepTac = (context: IntuitionisticContext): GoalTactic => {
  const limits = context.limits;
  const biresTac = (isMatch: boolean, netpair: NetPair<ContextRule>) =>
    biresolutionFromNetsTac(limits, orderRules, isMatch, netpair);
  const safeStepTac = thenAllNew(
    orElseGoal(eqAssumeTac, biresTac(true, context.safeRules)),
    remdupsTac(limits),
  );
  const unsafeStepTac = thenAllNew(
    appendGoal(
      assumeTac(limits),
      appendGoal(biresTac(false, context.safeRules), biresTac(false, context.rules)),
    ),
    remdupsTac(limits),
  );
  return (index) => orElse(repeatDeterm1(safeStepTac(index)), unsafeStepTac(index));
};

const intproverTac = (
  step: GoalTactic,
  visited: Visited | undefined,
  depth: number,
  limit: number,
): GoalTactic =>
  subgoal((goal, index) => {
    if (depth > limit) return noTac;
    const [hyps, concl] = stripAssums(goal);
    const hypCount = hyps.length;
    for (let other = visited; other !== undefined; other = other.next) {
      if (
        other.hyps.length === hypCount &&
        aconv(other.concl, concl) &&
        isSubset(other.hyps, hyps) &&
        isSubset(hyps, other.hyps)
      ) {
        return noTac;
      }
    }
    return thenAllNew(
      step,
      intproverTac(step, { hyps, concl, next: visited }, depth + 1, limit),
    )(index);
  });

export const proverTac = (context: IntuitionisticContext): GoalTactic => {
  const step = stepTac(context);
  return selectGoal(deepen(2, 20, (limit) => intproverTac(step, undefined, 0, limit), 4)(1));
};
