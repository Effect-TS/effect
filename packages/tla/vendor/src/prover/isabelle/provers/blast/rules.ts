import { TlaIsabelleError } from "../../../../errors";
import { revcutRl, zeroVarIndexes } from "../../pure/drule";
import { collectUnifyTermNet, someUnifyTermNet } from "../../pure/net";
import { seqHead, singleSeq } from "../../pure/seq";
import { thenGoal, thenTac, type GoalTactic, type Tactic } from "../../pure/tactical";
import {
  ematchTac,
  eresolveTac,
  matchTac,
  orderTagged,
  resolveTac,
  rotateTac,
  type NetPair,
  type TaggedRule,
} from "../../pure/tactic";
import { dummyT, mkApp, mkConst } from "../../pure/term";
import { assumption, rotateRule, rs, rsn, type Thm } from "../../pure/thm";
import { nextSkolemId, type BlastState } from "./state";
import {
  FALSE_NAME,
  GOAL_NAME,
  blastSubstBound,
  destConstApp,
  fromTerm,
  instantiateTemplate,
  mkBlastConst,
  mkBlastSkolem,
  mkBlastVar,
  mkGoal,
  splitGoalPrems,
  stripBlastImpConcl,
  stripBlastImpPrems,
  toTemplate,
  toTerm,
  type BlastTerm,
  type Template,
  type VarRef,
} from "./term";

export interface TableauRule {
  readonly major: BlastTerm;
  readonly prems: readonly (readonly BlastTerm[])[];
  readonly tactic: (isUpdated: boolean, isDup: boolean, isRotated: boolean) => GoalTactic;
}

export interface RuleTemplate {
  readonly count: number;
  readonly concl: number | undefined;
  readonly skolems: number;
  readonly major: Template | undefined;
  readonly prems: readonly (readonly Template[])[];
}

const deleteConcl = (state: BlastState, prems: readonly BlastTerm[]): BlastTerm[] | undefined => {
  const position = prems.findIndex((prem) => {
    if (prem.kind !== "App" || prem.fun.kind !== "Const") return false;
    const arg = prem.arg;
    return (
      arg.kind === "Var" &&
      arg.ref.value?.kind === "Const" &&
      arg.ref.value.name === FALSE_NAME &&
      (prem.fun.name === GOAL_NAME || prem.fun.name === state.context.data.notName)
    );
  });
  return position === -1 ? undefined : [...prems.slice(0, position), ...prems.slice(position + 1)];
};

const skoPrem = (skolems: BlastTerm[], prem: BlastTerm): BlastTerm => {
  const body = destConstApp(prem, "Pure.all");
  if (body?.kind !== "Abs") return prem;
  const skolem = mkBlastSkolem(0, []);
  skolems.push(skolem);
  return skoPrem(skolems, blastSubstBound(skolem, body.body));
};

const illFormed = (skolems: number): RuleTemplate => ({
  count: 0,
  concl: undefined,
  skolems,
  major: undefined,
  prems: [],
});

const makeElimTemplate = (state: BlastState, rule: Thm): RuleTemplate => {
  const trueprop = state.context.data.trueprop;
  const term = fromTerm(state.context.consts, rule.prop);
  const refs: VarRef[] = [];
  toTemplate(refs, [], term);
  const prems = stripBlastImpPrems(trueprop, term);
  const concl = stripBlastImpConcl(trueprop, term);
  if (prems.length === 0 || concl.kind !== "Var") return illFormed(0);
  concl.ref.value = mkBlastConst(FALSE_NAME);
  const skolems: BlastTerm[] = [];
  const converted: BlastTerm[][] = [];
  for (const prem of prems.slice(1)) {
    const deleted = deleteConcl(state, splitGoalPrems(trueprop, skoPrem(skolems, prem)));
    if (deleted === undefined) return illFormed(skolems.length);
    converted.push(deleted);
  }
  return {
    count: refs.length,
    concl: refs.indexOf(concl.ref),
    skolems: skolems.length,
    major: toTemplate(refs, skolems, prems[0]),
    prems: converted.map((prem) => prem.map((item) => toTemplate(refs, skolems, item))),
  };
};

const makeIntroTemplate = (state: BlastState, rule: Thm): RuleTemplate => {
  const trueprop = state.context.data.trueprop;
  const term = fromTerm(state.context.consts, rule.prop);
  const refs: VarRef[] = [];
  toTemplate(refs, [], term);
  const skolems: BlastTerm[] = [];
  const converted = stripBlastImpPrems(trueprop, term).map((prem) =>
    splitGoalPrems(trueprop, skoPrem(skolems, prem)),
  );
  return {
    count: refs.length,
    concl: undefined,
    skolems: skolems.length,
    major: toTemplate(refs, skolems, mkGoal(stripBlastImpConcl(trueprop, term))),
    prems: converted.map((prem) => prem.map((item) => toTemplate(refs, skolems, item))),
  };
};

const revDupElim = (rule: Thm) => {
  const result = seqHead(assumption(undefined, 2, rsn(rule, 2, revcutRl)));
  if (result === undefined) throw new TlaIsabelleError("ERROR", "rev_dup_elim: Seq.hd");
  return result;
};

const countNewHyps = (prem: readonly BlastTerm[]) =>
  prem.filter((term) => destConstApp(term, GOAL_NAME) === undefined).length;

const rotSubgoalsTac =
  (isRotated: boolean, prems: readonly (readonly BlastTerm[])[]): GoalTactic =>
  (index) =>
  (state) =>
    singleSeq(
      (isRotated ? prems.map(countNewHyps) : []).reduce(
        (current, count, offset) =>
          count === 0 ? current : rotateRule(-count, index + offset, current),
        state,
      ),
    );

const emtac = (state: BlastState, isUpdated: boolean, rule: Thm): GoalTactic =>
  isUpdated ? eresolveTac(state.context.limits, [rule]) : ematchTac(state.context.limits, [rule]);

const rmtac = (state: BlastState, isUpdated: boolean, rule: Thm): GoalTactic =>
  isUpdated ? resolveTac(state.context.limits, [rule]) : matchTac(state.context.limits, [rule]);

const elimRuleTactic =
  (state: BlastState, rule: Thm, prems: readonly (readonly BlastTerm[])[]) =>
  (isUpdated: boolean, isDup: boolean, isRotated: boolean) =>
  (index: number): Tactic =>
    thenTac(
      emtac(state, isUpdated, isDup ? revDupElim(rule) : rule)(index),
      rotSubgoalsTac(isRotated, prems)(index),
    );

const intrRuleTactic =
  (state: BlastState, rule: Thm, prems: readonly (readonly BlastTerm[])[]) =>
  (isUpdated: boolean, isDup: boolean, isRotated: boolean) =>
  (index: number): Tactic =>
    thenTac(
      rmtac(
        state,
        isUpdated,
        isDup ? zeroVarIndexes(rs(rule, state.context.data.classical)) : rule,
      )(index),
      rotSubgoalsTac(isRotated, prems)(index),
    );

class InstantiatedRule implements TableauRule {
  private readonly state: BlastState;
  private readonly rule: Thm;
  private readonly isIntro: boolean;
  private readonly template: RuleTemplate;
  private readonly majorTemplate: Template;
  private readonly skolems: readonly BlastTerm[];
  private vars: readonly BlastTerm[] | undefined;
  private instantiatedMajor: BlastTerm | undefined;
  private instantiatedPrems: readonly (readonly BlastTerm[])[] | undefined;

  constructor(
    state: BlastState,
    rule: Thm,
    isIntro: boolean,
    template: RuleTemplate,
    majorTemplate: Template,
    skolems: readonly BlastTerm[],
  ) {
    this.state = state;
    this.rule = rule;
    this.isIntro = isIntro;
    this.template = template;
    this.majorTemplate = majorTemplate;
    this.skolems = skolems;
  }

  private getVars() {
    if (this.vars !== undefined) return this.vars;
    const vars: BlastTerm[] = [];
    for (let index = 0; index < this.template.count; index += 1)
      vars.push(
        mkBlastVar({
          value: index === this.template.concl ? mkBlastConst(FALSE_NAME) : undefined,
          stamp: 0,
        }),
      );
    this.vars = vars;
    return vars;
  }

  get major() {
    this.instantiatedMajor ??= instantiateTemplate(
      this.getVars(),
      this.skolems,
      this.majorTemplate,
    );
    return this.instantiatedMajor;
  }

  get prems() {
    this.instantiatedPrems ??= this.template.prems.map((prem) =>
      prem.map((template) => instantiateTemplate(this.getVars(), this.skolems, template)),
    );
    return this.instantiatedPrems;
  }

  tactic(isUpdated: boolean, isDup: boolean, isRotated: boolean) {
    return (this.isIntro ? intrRuleTactic : elimRuleTactic)(this.state, this.rule, this.prems)(
      isUpdated,
      isDup,
      isRotated,
    );
  }
}

const getRuleTemplate = (state: BlastState, rule: Thm, isIntro: boolean) => {
  const templates = isIntro ? state.context.introTemplates : state.context.elimTemplates;
  const known = templates.get(rule);
  if (known !== undefined) return known;
  const template = isIntro ? makeIntroTemplate(state, rule) : makeElimTemplate(state, rule);
  templates.set(rule, template);
  return template;
};

const EMPTY_SKOLEMS: readonly BlastTerm[] = [];

const instantiateRule = (
  state: BlastState,
  vars: readonly VarRef[],
  rule: Thm,
  isIntro: boolean,
): TableauRule | undefined => {
  const template = getRuleTemplate(state, rule, isIntro);
  if (template.major === undefined) return undefined;
  if (template.skolems === 0) {
    return new InstantiatedRule(state, rule, isIntro, template, template.major, EMPTY_SKOLEMS);
  }
  const skolems: BlastTerm[] = [];
  for (let slot = 0; slot < template.skolems; slot += 1)
    skolems.push(mkBlastSkolem(nextSkolemId(state), vars));
  return new InstantiatedRule(state, rule, isIntro, template, template.major, skolems);
};

const isVarForm = (state: BlastState, term: BlastTerm) =>
  term.kind === "Var" || destConstApp(term, state.context.data.notName)?.kind === "Var";

export const hasNetRules = (
  state: BlastState,
  formula: BlastTerm,
  netpairs: readonly NetPair<TaggedRule>[],
): boolean => {
  const goal = destConstApp(formula, GOAL_NAME);
  if (goal === undefined && isVarForm(state, formula)) return false;
  const trueprop = mkConst(state.context.data.trueprop, dummyT);
  const pattern =
    goal === undefined ? mkApp(trueprop, toTerm(3, formula)) : mkApp(trueprop, toTerm(2, goal));
  const isIntro = goal !== undefined;
  for (let index = 0; index < netpairs.length; index++) {
    const netpair = netpairs[index];
    if (
      someUnifyTermNet(
        isIntro ? netpair.intro : netpair.elim,
        pattern,
        (item) => getRuleTemplate(state, item.rule, isIntro).major !== undefined,
        state.netMatched,
        state.netWork,
      )
    ) {
      return true;
    }
  }
  return false;
};

export const netMkRules = (
  state: BlastState,
  formula: BlastTerm,
  vars: readonly VarRef[],
  netpairs: readonly NetPair<TaggedRule>[],
): TableauRule[] => {
  const goal = destConstApp(formula, GOAL_NAME);
  if (goal === undefined && isVarForm(state, formula)) return [];
  const trueprop = mkConst(state.context.data.trueprop, dummyT);
  const pattern =
    goal === undefined ? mkApp(trueprop, toTerm(3, formula)) : mkApp(trueprop, toTerm(2, goal));
  const isIntro = goal !== undefined;
  const matched: TaggedRule[] = [];
  for (let index = 0; index < netpairs.length; index++) {
    const netpair = netpairs[index];
    collectUnifyTermNet(
      isIntro ? netpair.intro : netpair.elim,
      pattern,
      matched,
      state.netMatched,
      state.netWork,
    );
  }
  if (matched.length === 0) return [];
  const ordered = orderTagged(matched);
  const rules: TableauRule[] = [];
  for (let index = 0; index < ordered.length; index++) {
    const instantiated = instantiateRule(state, vars, ordered[index].rule, isIntro);
    if (instantiated !== undefined) rules.push(instantiated);
  }
  return rules;
};

export const negOfGoalTac = (state: BlastState): GoalTactic =>
  thenGoal(resolveTac(state.context.limits, [state.context.data.ccontr]), rotateTac(-1));
