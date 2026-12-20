import { forallIntrVars, compIncr, makeElim, revcutRl } from "./drule";
import { checkInterrupt, type Limits } from "./interrupt";
import { stripAssums } from "./logic";
import { collectUnifyTermNet, insertTermNet, type Net } from "./net";
import {
  assumption,
  bicompose,
  biresolution,
  conclOf,
  flexflexRule,
  majorPremOf,
  nprems,
  rotateRule,
  tryEqAssumption,
  type BiresRule,
  type Thm,
} from "./thm";
import { emptySeq, singleSeq } from "./seq";
import {
  allTac,
  every,
  primitive,
  primSeq,
  subgoal,
  type GoalTactic,
  type Tactic,
} from "./tactical";

export const assumeTac =
  (limits: Limits): GoalTactic =>
  (index) =>
    primSeq((state) => {
      checkInterrupt(limits);
      return assumption(limits, index, state);
    });

export const eqAssumeTac: GoalTactic = (index) => (state) => {
  const result = tryEqAssumption(index, state);
  return result === undefined ? emptySeq : singleSeq(result);
};

export const composeTac =
  (limits: Limits, isElim: boolean, rule: Thm, subgoals: number): GoalTactic =>
  (index) =>
    primSeq((state) =>
      bicompose(
        limits,
        { flatten: true, match: false, incremented: false },
        { isElim, rule, subgoals },
        index,
        state,
      ),
    );

const biresolveTac =
  (limits: Limits, isMatch: boolean, rules: readonly BiresRule[]): GoalTactic =>
  (index) =>
    primSeq((state) => {
      checkInterrupt(limits);
      return biresolution(limits, isMatch, rules, index, state);
    });

export const resolveTac = (limits: Limits, rules: readonly Thm[]) =>
  biresolveTac(
    limits,
    false,
    rules.map((rule) => ({ isElim: false, rule })),
  );

export const eresolveTac = (limits: Limits, rules: readonly Thm[]) =>
  biresolveTac(
    limits,
    false,
    rules.map((rule) => ({ isElim: true, rule })),
  );

export const dresolveTac = (limits: Limits, rules: readonly Thm[]) =>
  eresolveTac(limits, rules.map(makeElim));

export const matchTac = (limits: Limits, rules: readonly Thm[]) =>
  biresolveTac(
    limits,
    true,
    rules.map((rule) => ({ isElim: false, rule })),
  );

export const ematchTac = (limits: Limits, rules: readonly Thm[]) =>
  biresolveTac(
    limits,
    true,
    rules.map((rule) => ({ isElim: true, rule })),
  );

export const flexflexTac = (limits: Limits): Tactic =>
  primSeq((state) => flexflexRule(limits, state));

export interface TaggedRule {
  readonly tag: number;
  readonly isElim: boolean;
  readonly rule: Thm;
}

export interface NetPair<Tagged> {
  readonly intro: Net<Tagged>;
  readonly elim: Net<Tagged>;
}

export const insertTaggedBrl = <Tagged extends BiresRule>(
  tagged: Tagged,
  netpair: NetPair<Tagged>,
): NetPair<Tagged> =>
  tagged.isElim
    ? { intro: netpair.intro, elim: insertTermNet(majorPremOf(tagged.rule), tagged, netpair.elim) }
    : { intro: insertTermNet(conclOf(tagged.rule), tagged, netpair.intro), elim: netpair.elim };

const compareTag = (left: { tag: number }, right: { tag: number }) => left.tag - right.tag;

export const orderTagged = (rules: readonly TaggedRule[]): TaggedRule[] => {
  const count = rules.length;
  if (count <= 1) return count === 0 ? [] : [rules[0]];
  const sorted = rules.slice();
  if (count <= 16) {
    for (let index = 1; index < count; index += 1) {
      const entry = sorted[index];
      let position = index;
      for (; position > 0 && sorted[position - 1].tag > entry.tag; position -= 1)
        sorted[position] = sorted[position - 1];
      sorted[position] = entry;
    }
  } else {
    sorted.sort(compareTag);
  }
  const result: TaggedRule[] = [];
  for (let index = 0; index < count; index += 1)
    if (index + 1 === count || sorted[index + 1].tag !== sorted[index].tag)
      result.push(sorted[index]);
  return result;
};

export const biresolutionFromNetsTac = <Tagged extends BiresRule>(
  limits: Limits,
  order: (rules: Tagged[]) => BiresRule[],
  isMatch: boolean,
  netpair: NetPair<Tagged>,
): GoalTactic => {
  const matched: Net<Tagged>[] = [];
  const work: Net<Tagged>[] = [];
  return subgoal((goal, index) => {
    const [hyps, concl] = stripAssums(goal);
    const rules: Tagged[] = [];
    collectUnifyTermNet(netpair.intro, concl, rules, matched, work);
    for (let hypIndex = 0; hypIndex < hyps.length; hypIndex++) {
      collectUnifyTermNet(netpair.elim, hyps[hypIndex], rules, matched, work);
    }
    return primSeq((state) => {
      checkInterrupt(limits);
      return biresolution(limits, isMatch, order(rules), index, state);
    });
  });
};

export const biresolveFromNetsTac = (limits: Limits, netpair: NetPair<TaggedRule>) =>
  biresolutionFromNetsTac(limits, orderTagged, false, netpair);

export const bimatchFromNetsTac = (limits: Limits, netpair: NetPair<TaggedRule>) =>
  biresolutionFromNetsTac(limits, orderTagged, true, netpair);

export const subgoalsOfBrl = (brule: BiresRule) =>
  brule.isElim ? nprems(brule.rule) - 1 : nprems(brule.rule);

export const rotateTac =
  (count: number): GoalTactic =>
  (index) =>
    count === 0 ? allTac : primitive((state) => rotateRule(count, index, state));

export const insertTac = (limits: Limits, facts: readonly Thm[], index: number): Tactic =>
  every(facts.map((fact) => resolveTac(limits, [compIncr(forallIntrVars(fact), revcutRl)])(index)));
