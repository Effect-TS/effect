import { isIsabelleError, TlaIsabelleError } from "../../../errors";
import { asmRl, compIncr, revcutRl, thinRl, zeroVarIndexes } from "../pure/drule";
import { aeconv, etaContract } from "../pure/envir";
import {
  isAllAbs,
  isImplies,
  occs,
  stripAssumsConcl,
  stripAssumsHyp,
  stripParams,
} from "../pure/logic";
import { isBoundName } from "../pure/name";
import { emptySimpset, type SimpContext } from "../pure/raw-simplifier";
import { seqHead } from "../pure/seq";
import { asmLrSimpTac } from "../pure/simplifier";
import {
  determ,
  every,
  firstGoal,
  noTac,
  repeatDetermN,
  repeatDeterm1,
  subgoal,
  thenTac,
  allTac,
  type GoalTactic,
  type Tactic,
} from "../pure/tactical";
import type { Limits } from "../pure/interrupt";
import { composeTac, ematchTac, eresolveTac, resolveTac, rotateTac } from "../pure/tactic";
import {
  abstractOver,
  binderTypes,
  bodyType,
  flagsOf,
  HAS_VAR,
  existsType,
  fastypeOf1,
  funTs,
  headOf,
  incrBoundvars,
  looseBvar1,
  maxidxOfTyp,
  mkAbs,
  mkBound,
  mkVar,
  substBounds,
  type Term,
} from "../pure/term";
import { emptyTyEnv, matchTypes, substType } from "../pure/type";
import {
  assumption,
  instantiate,
  instantiateTypes,
  liftRule,
  premOf,
  premsOf,
  rs,
  rsn,
  symmetric,
  type Thm,
} from "../pure/thm";

export interface HypsubstData {
  readonly destTrueprop: (term: Term) => Term;
  readonly tryDestTrueprop?: (term: Term) => Term | undefined;
  readonly destEq: (term: Term) => [Term, Term];
  readonly tryDestEq?: (term: Term) => [Term, Term] | undefined;
  readonly destImp: (term: Term) => [Term, Term];
  readonly eqReflection: Thm;
  readonly revEqReflection: Thm;
  readonly impIntr: Thm;
  readonly revMp: Thm;
  readonly subst: Thm;
  readonly sym: Thm;
  readonly thinRefl: Thm;
}

interface HypsubstContext {
  readonly limits: Limits;
  readonly data: HypsubstData;
}

class EqVar {}

const tryDestTruepropEq = (data: HypsubstData, term: Term): [Term, Term] | undefined => {
  if (data.tryDestTrueprop !== undefined && data.tryDestEq !== undefined) {
    const inner = data.tryDestTrueprop(term);
    return inner === undefined ? undefined : data.tryDestEq(inner);
  }
  try {
    return data.destEq(data.destTrueprop(term));
  } catch (error) {
    if (isIsabelleError(error, "TERM")) return undefined;
    throw error;
  }
};

const inspectContract = (term: Term) => {
  const contracted = etaContract(term);
  return contracted.kind === "Free" && isBoundName(contracted.name) ? mkBound(0) : contracted;
};

const hasVars = (term: Term) => (flagsOf(term) & HAS_VAR) !== 0;
const hasTVars = (term: Term) => existsType((type) => maxidxOfTyp(type) >= 0, term);

const inspectPair = (
  isBound: boolean,
  isNoVars: boolean,
  left: Term,
  right: Term,
): [boolean, Term] | undefined => {
  if (isNoVars && (hasTVars(left) || hasTVars(right))) return undefined;
  const leftContracted = inspectContract(left);
  const rightContracted = inspectContract(right);
  if (leftContracted.kind === "Bound") {
    if (looseBvar1(right, leftContracted.index) || (isNoVars && hasVars(right))) return undefined;
    return [true, leftContracted];
  }
  if (rightContracted.kind === "Bound") {
    if (looseBvar1(left, rightContracted.index) || (isNoVars && hasVars(left))) return undefined;
    return [false, rightContracted];
  }
  if (leftContracted.kind === "Free") {
    if (isBound || occs(leftContracted, right) || (isNoVars && hasVars(right))) return undefined;
    return [true, leftContracted];
  }
  if (rightContracted.kind === "Free") {
    if (isBound || occs(rightContracted, left) || (isNoVars && hasVars(left))) return undefined;
    return [false, rightContracted];
  }
  return undefined;
};

const eqVar = (
  data: HypsubstData,
  isBound: boolean,
  isNoVars: boolean,
  isCheckingFrees: boolean,
  goal: Term,
): [number, [boolean, boolean]] | undefined => {
  const checkFree = (
    conclusion: Term,
    hyps: readonly Term[],
    isOriented: boolean,
    variable: Term,
  ): [boolean, boolean] | undefined => {
    if (variable.kind !== "Free") return [isOriented, false];
    if (!isCheckingFrees || !isOriented || occs(variable, conclusion)) return [isOriented, true];
    for (let index = 0; index < hyps.length; index++) {
      if (occs(variable, hyps[index])) return [isOriented, true];
    }
    return undefined;
  };
  let count = 0;
  let current = goal;
  const hyps: Term[] = [];
  for (;;) {
    if (isAllAbs(current)) {
      current = current.arg.body;
      continue;
    }
    if (isImplies(current)) {
      const premise = current.fun.arg;
      const conclusion = current.arg;
      const pair = tryDestTruepropEq(data, premise);
      if (pair !== undefined) {
        const inspected = inspectPair(isBound, isNoVars, pair[0], pair[1]);
        if (inspected !== undefined) {
          const checked = checkFree(conclusion, hyps, inspected[0], inspected[1]);
          if (checked !== undefined) return [count, checked];
        }
      }
      hyps.push(premise);
      count++;
      current = conclusion;
      continue;
    }
    return undefined;
  }
};

const withEqVar = (build: (goal: Term, index: number) => Tactic): GoalTactic =>
  subgoal((goal, index) => {
    try {
      return build(goal, index);
    } catch (error) {
      if (error instanceof EqVar || isIsabelleError(error, "THM")) return noTac;
      throw error;
    }
  });

const mkEqs = (data: HypsubstData, isBound: boolean, thm: Thm): Thm[] => {
  const pair = tryDestTruepropEq(data, thm.prop);
  if (pair === undefined) return [];
  const inspected = inspectPair(isBound, false, pair[0], pair[1]);
  if (inspected === undefined) return [];
  return inspected[0] ? [rs(thm, data.eqReflection)] : [symmetric(rs(thm, data.eqReflection))];
};

const genHypSubstTac = (context: HypsubstContext, isBound: boolean): GoalTactic =>
  withEqVar((goal, index) => {
    const found = eqVar(context.data, isBound, true, true, goal);
    if (found === undefined) return noTac;
    const [count, [orientation, isFree]] = found;
    const simpContext: SimpContext = {
      limits: context.limits,
      simpset: {
        ...emptySimpset,
        mkRews: { mk: (thm) => mkEqs(context.data, isBound, thm), mkEqTrue: () => undefined },
      },
      bounds: 0,
    };
    return every([
      rotateTac(count)(index),
      asmLrSimpTac(simpContext)(index),
      !isFree
        ? eresolveTac(context.limits, [thinRl])(index)
        : orientation
          ? eresolveTac(context.limits, [context.data.revMp])(index)
          : eresolveTac(context.limits, [rs(context.data.sym, context.data.revMp)])(index),
      rotateTac(-count)(index),
      isFree ? resolveTac(context.limits, [context.data.impIntr])(index) : allTac,
    ]);
  });

const getSsubst = (data: HypsubstData) => zeroVarIndexes(rs(data.sym, data.subst));

const instSubstTac = (context: HypsubstContext, isLeft: boolean, rule: Thm): GoalTactic =>
  subgoal((goal, index) => (state) => {
    const data = context.data;
    const hyp = stripAssumsHyp(goal)[0];
    const rawPair = hyp === undefined ? undefined : tryDestTruepropEq(data, hyp);
    if (rawPair === undefined) return noTac(state);
    const left = etaContract(rawPair[0]);
    const right = etaContract(rawPair[1]);
    const params = stripParams(goal);
    const paramType = fastypeOf1(
      [...params].reverse().map((param) => param.type),
      left,
    );
    const conclusion = data.destTrueprop(stripAssumsConcl(goal));
    const lifted = liftRule(goal, state.maxidx, rule);
    const head = headOf(data.destTrueprop(stripAssumsConcl(lifted.prop)));
    const [leftVar, rightVar] = data.destEq(
      data.destTrueprop(stripAssumsConcl(premsOf(lifted)[0])),
    );
    if (head.kind !== "Var") throw new TlaIsabelleError("TERM", "dest_Var");
    const binders = binderTypes(head.type);
    const paramTypes = binders.slice(0, -1);
    const lastType = binders[binders.length - 1];
    const absParams = (body: Term) =>
      params.reduceRight((result, param) => mkAbs(param.name, param.type, result), body);
    const chosen = isLeft ? left : right;
    const body =
      chosen.kind === "Bound"
        ? substBounds(
            [
              ...Array.from({ length: chosen.index }, (_value, position) => mkBound(position + 1)),
              mkBound(0),
              ...Array.from({ length: params.length - chosen.index - 1 }, (_value, position) =>
                mkBound(chosen.index + 2 + position),
              ),
            ],
            conclusion,
          )
        : abstractOver(chosen, incrBoundvars(1, conclusion));
    const motive = absParams(mkAbs("x", paramType, body));
    const tyenv = matchTypes(lastType, paramType, emptyTyEnv);
    if (tyenv === undefined) throw new TlaIsabelleError("TYPE", "Thm.match");
    const leftHead = headOf(leftVar);
    const rightHead = headOf(rightVar);
    if (leftHead.kind !== "Var" || rightHead.kind !== "Var")
      throw new TlaIsabelleError("TERM", "dest_Var");
    const instantiated = instantiate(
      [
        {
          variable: mkVar(
            head.name,
            head.index,
            funTs(
              [...paramTypes.map((type) => substType(tyenv, type)), paramType],
              substType(tyenv, bodyType(head.type)),
            ),
          ),
          term: motive,
        },
        {
          variable: mkVar(
            leftHead.name,
            leftHead.index,
            funTs(
              paramTypes.map((type) => substType(tyenv, type)),
              paramType,
            ),
          ),
          term: absParams(left),
        },
        {
          variable: mkVar(
            rightHead.name,
            rightHead.index,
            funTs(
              paramTypes.map((type) => substType(tyenv, type)),
              paramType,
            ),
          ),
          term: absParams(right),
        },
      ],
      instantiateTypes(tyenv, lifted),
    );
    return composeTac(
      context.limits,
      true,
      compIncr(instantiated, asmRl),
      premsOf(rule).length,
    )(index)(state);
  });

const varsGenHypSubstTac = (context: HypsubstContext, isBound: boolean): GoalTactic =>
  withEqVar((goal, index) => {
    const count = stripAssumsHyp(goal).length - 1;
    const found = eqVar(context.data, isBound, false, true, goal);
    if (found === undefined) return noTac;
    const [position, [orientation, isFree]] = found;
    const ssubst = getSsubst(context.data);
    const base = isFree ? revDupElim(ssubst) : ssubst;
    const rule = orientation ? base : rs(context.data.sym, base);
    return determ(
      every([
        repeatDetermN(position, eresolveTac(context.limits, [context.data.revMp])(index)),
        rotateTac(1)(index),
        repeatDetermN(count - position, eresolveTac(context.limits, [context.data.revMp])(index)),
        instSubstTac(context, orientation, rule)(index),
        repeatDetermN(
          count,
          thenTac(resolveTac(context.limits, [context.data.impIntr])(index), rotateTac(-1)(index)),
        ),
      ]),
    );
  });

const revDupElim = (thm: Thm) => {
  const result = seqHead(assumption(undefined, 2, rsn(thm, 2, revcutRl)));
  if (result === undefined) throw new TlaIsabelleError("THM", "rev_dup_elim");
  return result;
};

export const hypSubstTac =
  (context: HypsubstContext): GoalTactic =>
  (index) =>
    repeatDeterm1(
      firstGoal([
        ematchTac(context.limits, [context.data.thinRefl]),
        genHypSubstTac(context, false),
        varsGenHypSubstTac(context, false),
      ])(index),
    );

const reverseNTac = (context: HypsubstContext, count: number, index: number): Tactic =>
  count === 0
    ? allTac
    : count === 1
      ? rotateTac(-1)(index)
      : thenTac(
          repeatDetermN(
            count,
            thenTac(rotateTac(-1)(index), eresolveTac(context.limits, [context.data.revMp])(index)),
          ),
          repeatDetermN(
            count,
            thenTac(
              resolveTac(context.limits, [context.data.impIntr])(index),
              rotateTac(-1)(index),
            ),
          ),
        );

const allImpIntrTac = (context: HypsubstContext, hyps: readonly Term[], index: number): Tactic => {
  const imptac =
    (count: number, remaining: readonly Term[]): Tactic =>
    (state) => {
      if (remaining.length === 0) return reverseNTac(context, count, index)(state);
      const [hyp] = context.data.destImp(
        context.data.destTrueprop(stripAssumsConcl(premOf(state, index))),
      );
      const isSame = aeconv(remaining[0], hyp);
      const tactic = isSame
        ? thenTac(resolveTac(context.limits, [context.data.impIntr])(index), rotateTac(-1)(index))
        : resolveTac(context.limits, [context.data.impIntr])(index);
      const cell = tactic(state).pull();
      return cell === undefined
        ? allTac(state)
        : imptac(isSame ? count : count + 1, remaining.slice(1))(cell[0]);
    };
  return imptac(0, [...hyps].reverse());
};

export const blastHypSubstTac = (context: HypsubstContext): GoalTactic =>
  withEqVar((goal, index) => {
    const found = eqVar(context.data, false, false, false, goal);
    if (found === undefined) return noTac;
    const [count, [orientation]] = found;
    const allHyps = stripAssumsHyp(goal).map(context.data.destTrueprop);
    const hyps = [...allHyps.slice(0, count), ...allHyps.slice(count + 1)];
    return determ(
      every([
        repeatDetermN(count, eresolveTac(context.limits, [context.data.revMp])(index)),
        rotateTac(1)(index),
        repeatDetermN(
          hyps.length - count,
          eresolveTac(context.limits, [context.data.revMp])(index),
        ),
        instSubstTac(
          context,
          orientation,
          orientation ? getSsubst(context.data) : context.data.subst,
        )(index),
        allImpIntrTac(context, hyps, index),
      ]),
    );
  });
