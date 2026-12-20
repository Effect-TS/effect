import { TlaIsabelleError } from "../../../errors";
import {
  absDef,
  asmRl,
  equalsCong,
  isNormHhf,
  multiResolves,
  normHhfEq,
  reflexiveThm,
  termI,
} from "../pure/drule";
import { isEquals, isImplies, listImplies, stripImpPrems, stripAssumsConcl } from "../pure/logic";
import { addSimps, congKey, makeSimpContext, type Simpset } from "../pure/raw-simplifier";
import { updateTable } from "../pure/table";
import { genericRewriteGoalTac, rewriteCterm, rewriteRule, simpleProver } from "../pure/rewriter";
import { appendSeq, emptySeq, mapSeq, mapsSeq, ofCell, singleSeq, type Seq } from "../pure/seq";
import { fconvRule, premsConv } from "../pure/conv";
import { atomizePremsTac } from "../pure/object-logic";
import { asmFullSimpTac, normHhf } from "../pure/simplifier";
import type { Limits } from "../pure/interrupt";
import {
  assumeTac,
  eresolveTac,
  flexflexTac,
  matchTac,
  resolveTac,
  type NetPair,
  insertTac,
} from "../pure/tactic";
import {
  allGoals,
  allTac,
  appendGoal,
  changedProp,
  noTac,
  orElse,
  primitive,
  primSeq,
  repeatAllNew,
  subgoal,
  thenAllNew,
  thenGoal,
  thenTac,
  type GoalTactic,
  type Tactic,
} from "../pure/tactical";
import {
  addFreeNames,
  addVars,
  funTs,
  listComb,
  mapAtyps,
  maxidxOfTerm,
  mkTVar,
  mkVar,
  stripAllBody,
  stripAllVars,
  stripComb,
  substBounds,
  aconv,
  type Term,
  type Var,
} from "../pure/term";
import {
  assume,
  bicompose,
  conclOf,
  forallIntr,
  impliesElim,
  impliesIntr,
  incrIndexesThm,
  instantiate,
  nprems,
  premsOf,
  trivial,
  type Thm,
} from "../pure/thm";
import { cleanName, variantList } from "../pure/name";
import { autoTac, clarsimpTac, forceTac, type ClasimpContext } from "../provers/clasimp";
import {
  addUnsafeDest,
  addUnsafeIntro,
  clarifyTac,
  fastTac,
  withClaset,
  type ClassicalContext,
} from "../provers/classical";
import {
  findRulesNetpair,
  proverTac,
  type ContextRule,
  type IntuitionisticContext,
} from "../tools/intuitionistic";
import { getThms, parseFactReferences } from "./attrib";
import type { IsarContext } from "./context";
import { casesMethod, type InductData } from "./induct";
import { syntaxError, type MethodText, type OuterToken } from "./theory";

export interface ProofContext {
  readonly limits: Limits;
  readonly simpset: Simpset;
  readonly classical: ClassicalContext;
  readonly intuitionistic: IntuitionisticContext;
  readonly atomizeRules: readonly Thm[];
  readonly defnRules: readonly Thm[];
  readonly rulifyRules: readonly Thm[];
  readonly blastDepthTac: (context: ClassicalContext, limit: number) => GoalTactic;
  readonly blastTac: (context: ClassicalContext) => GoalTactic;
  readonly contextRules: readonly NetPair<ContextRule>[];
  readonly induct: InductData;
}

export interface GoalState {
  readonly context: IsarContext;
  readonly goal: Thm;
}

type ContextTactic = (state: GoalState) => Seq<GoalState>;

export type Method = (facts: readonly Thm[]) => ContextTactic;

const toMethod =
  (method: (facts: readonly Thm[]) => Tactic): Method =>
  (facts) =>
  (state) =>
    mapSeq((goal: Thm) => ({ context: state.context, goal }), method(facts)(state.goal));

interface Modifier {
  readonly kind: "intro" | "dest" | "simp";
  readonly facts: readonly Thm[];
}

const parseModifiers = (isar: IsarContext, args: readonly OuterToken[]): Modifier[] => {
  const headerLength = (position: number) => {
    for (let length = 1; length <= 2; length += 1)
      if (args[position + length]?.kind === "symbol" && args[position + length].text === ":")
        return length;
    return 0;
  };
  const modifiers: Modifier[] = [];
  let position = 0;
  while (position < args.length) {
    const length = headerLength(position);
    if (length === 0) throw syntaxError(args[position]);
    const header = args
      .slice(position, position + length)
      .map((token) => token.text)
      .join(" ");
    position += length + 1;
    const start = position;
    while (position < args.length && headerLength(position) === 0) position += 1;
    const facts = getThms(isar, parseFactReferences(args.slice(start, position)));
    const kind =
      header === "intro"
        ? "intro"
        : header === "dest"
          ? "dest"
          : header === "simp" || header === "simp add" || header === "add"
            ? "simp"
            : undefined;
    if (kind === undefined)
      throw new TlaIsabelleError("ERROR", `Unsupported method modifier: ${header}`);
    modifiers.push({ kind, facts });
  }
  return modifiers;
};

const withModifiers = (context: ProofContext, modifiers: readonly Modifier[]): ClassicalContext =>
  modifiers.reduce(
    (classical, modifier) =>
      modifier.kind === "simp"
        ? classical
        : modifier.facts.reduce(
            (current, fact) =>
              withClaset(
                current,
                modifier.kind === "intro"
                  ? addUnsafeIntro(current, fact, context.atomizeRules)
                  : addUnsafeDest(current, fact, context.atomizeRules),
              ),
            classical,
          ),
    context.classical,
  );

const withSimps = (context: ProofContext, modifiers: readonly Modifier[]): Simpset => {
  const simps = modifiers.flatMap((modifier) => (modifier.kind === "simp" ? modifier.facts : []));
  return simps.length === 0
    ? context.simpset
    : addSimps({ limits: context.limits, simpset: context.simpset, bounds: 0 }, simps);
};

const getClasimp = (context: ProofContext, modifiers: readonly Modifier[]): ClasimpContext => ({
  classical: withModifiers(context, modifiers),
  simp: { limits: context.limits, simpset: withSimps(context, modifiers), bounds: 0 },
  blastDepthTac: context.blastDepthTac,
});

const insertAllTac = (context: ProofContext, facts: readonly Thm[]) =>
  allGoals((index) => insertTac(context.limits, facts, index));

const simpleMethodHead = (context: ProofContext, facts: readonly Thm[], tactic: GoalTactic) =>
  thenGoal((index) => insertTac(context.limits, facts, index), tactic)(1);

export const normHhfTac = (limits: Limits): GoalTactic => {
  const context = makeSimpContext(limits, [normHhfEq]);
  return thenGoal(
    resolveTac(limits, [asmRl]),
    subgoal((goal, index) =>
      isNormHhf(false, goal)
        ? allTac
        : genericRewriteGoalTac(
            { simprem: true, useprem: false, mutsimp: false },
            () => undefined,
            context,
            index,
          ),
    ),
  );
};

const ruleTac = (limits: Limits, rules: readonly Thm[], facts: readonly Thm[]): GoalTactic =>
  thenAllNew(
    (index) => (state) =>
      facts.length === 0
        ? resolveTac(limits, rules)(index)(state)
        : mapsSeq(
            (rule) => resolveTac(limits, [rule])(index)(state),
            multiResolves(limits, facts, rules),
          ),
    normHhfTac(limits),
  );

const someRuleTac = (context: ProofContext, facts: readonly Thm[]): GoalTactic =>
  thenAllNew(
    subgoal((goal, index) => {
      const [bang, plain, query] = context.contextRules.map((netpair) =>
        findRulesNetpair(false, facts, goal, netpair),
      );
      const extra = findRulesNetpair(true, facts, goal, context.classical.claset.extra);
      return (state) =>
        mapsSeq(
          (rule) => resolveTac(context.limits, [rule])(index)(state),
          multiResolves(context.limits, facts, [...bang, ...plain, ...extra, ...query]),
        );
    }),
    normHhfTac(context.limits),
  );

const distinctSubgoalsTac: Tactic = (state) => {
  const prems = premsOf(state);
  const distinct = prems.filter(
    (prem, index) => prems.findIndex((other) => aconv(other, prem)) === index,
  );
  if (distinct.length === prems.length) return singleSeq(state);
  const template = listImplies(prems, conclOf(state));
  const rule = impliesIntr(
    template,
    distinct.reduceRight(
      (result, prem) => impliesIntr(prem, result),
      prems.reduce((result, prem) => impliesElim(result, assume(prem)), assume(template)),
    ),
  );
  return singleSeq(impliesElim(rule, state));
};

const standardIntroClassesTac =
  (facts: readonly Thm[]): Tactic =>
  (state) => {
    if (facts.length > 0 || nprems(state) === 0) return emptySeq;
    if (premsOf(state).some((prem) => stripComb(stripAssumsConcl(prem))[0].kind === "Var"))
      throw new TlaIsabelleError("ERROR", "Unsupported intro_classes on a flexible goal");
    return distinctSubgoalsTac(state);
  };

const factTac = (limits: Limits, facts: readonly Thm[]): GoalTactic =>
  thenGoal(normHhfTac(limits), (index) =>
    facts.reduceRight<Tactic>(
      (rest, fact) => (state) =>
        appendSeq(
          primSeq((current: Thm) =>
            bicompose(
              limits,
              { flatten: true, match: false, incremented: true },
              {
                isElim: false,
                rule: liftAll(index, current, incrIndexesThm(current.maxidx + 1, fact)),
                subgoals: 0,
              },
              index,
              current,
            ),
          )(state),
          rest(state),
        ),
      noTac,
    ),
  );

const liftAll = (index: number, state: Thm, fact: Thm): Thm => {
  const vars = stripAllVars(stripImpPrems(state.prop)[index - 1]);
  const names = variantList(
    [],
    vars.map((variable) => cleanName(variable.name)),
  );
  const params = vars.map((variable, position) =>
    mkVar(
      names[position],
      fact.maxidx + 1,
      mapAtyps(
        (atom) =>
          atom.kind === "TVar" ? mkTVar(atom.name, atom.index + fact.maxidx + 1, atom.sort) : atom,
        variable.type,
      ),
    ),
  );
  const factVars = [fact.prop, ...fact.tpairs.flat()].reduceRight<Var[]>(
    (found, term) => addVars(term, found),
    [],
  );
  return params.reduceRight(
    (result, param) => forallIntr(param, result),
    instantiate(
      factVars.map((variable) => ({
        variable,
        term: listComb(
          mkVar(
            variable.name,
            variable.index,
            funTs(
              params.map((param) => param.type),
              variable.type,
            ),
          ),
          params,
        ),
      })),
      fact,
    ),
  );
};

export const metaRewriteConv = (context: ProofContext, term: Term): Thm => {
  const defnContext = makeSimpContext(context.limits, context.defnRules);
  return rewriteCterm(
    { simprem: false, useprem: false, mutsimp: false },
    () => undefined,
    {
      ...defnContext,
      simpset: {
        ...defnContext.simpset,
        congs: updateTable(
          defnContext.simpset.congs,
          congKey({ isConst: true, name: "Pure.eq" }),
          equalsCong,
        ),
      },
    },
    term,
  );
};

const metaRewriteRule = (context: ProofContext, thm: Thm): Thm =>
  fconvRule((term) => metaRewriteConv(context, term), thm);

const rewriteGoalsRule = (limits: Limits, rules: readonly Thm[], state: Thm): Thm =>
  fconvRule(
    premsConv((term) =>
      rewriteCterm(
        { simprem: true, useprem: true, mutsimp: true },
        simpleProver,
        makeSimpContext(limits, rules),
        term,
      ),
    ),
    state,
  );

const genUnfold =
  (rewrite: (limits: Limits, rules: readonly Thm[], thm: Thm) => Thm) =>
  (context: ProofContext, rules: readonly Thm[], thm: Thm): Thm => {
    const metaRules = rules.map((rule) => metaRewriteRule(context, rule));
    const absRules = metaRules.map((rule) => (isEquals(rule.prop) ? absDef(rule) : rule));
    return rewrite(context.limits, absRules, rewrite(context.limits, metaRules, thm));
  };

export const unfoldRule = genUnfold(rewriteRule);
export const unfoldGoals = genUnfold(rewriteGoalsRule);

const assumeRuleTac = (limits: Limits): GoalTactic =>
  thenGoal(
    normHhfTac(limits),
    subgoal((goal, index) => {
      const params = stripAllVars(goal);
      const names = variantList(
        addFreeNames(goal, []),
        params.map((param) => param.name),
      );
      const maxidx = maxidxOfTerm(goal) + 1;
      const body = substBounds(
        params.map((param, offset) => mkVar(names[offset], maxidx, param.type)).reverse(),
        stripAllBody(goal),
      );
      const rules = stripImpPrems(body).filter(
        (prem) =>
          isImplies(prem) ||
          (prem.kind === "App" && prem.fun.kind === "Const" && prem.fun.name === "Pure.all"),
      );
      return rules.reduceRight<GoalTactic>(
        (tactic, rule) =>
          appendGoal(
            thenAllNew(eresolveTac(limits, [normHhf(limits, trivial(rule))]), assumeTac(limits)),
            tactic,
          ),
        () => noTac,
      )(index);
    }),
  );

const assmTac = (limits: Limits): GoalTactic => {
  const condRtac = (isRule: (concl: Term) => boolean, rule: Thm) =>
    subgoal((goal, index) =>
      isRule(stripAssumsConcl(goal)) ? resolveTac(limits, [rule])(index) : noTac,
    );
  return appendGoal(
    assumeTac(limits),
    appendGoal(
      assumeRuleTac(limits),
      appendGoal(
        condRtac(isEquals, reflexiveThm),
        condRtac(
          (concl) =>
            concl.kind === "App" && concl.fun.kind === "Const" && concl.fun.name === "Pure.term",
          termI,
        ),
      ),
    ),
  );
};

const allAssmTac =
  (limits: Limits) =>
  (index: number): Tactic =>
  (state) =>
    index > nprems(state)
      ? singleSeq(state)
      : orElse(
          thenTac(assmTac(limits)(index), allAssmTac(limits)(index)),
          allAssmTac(limits)(index + 1),
        )(state);

export const finishTac =
  (limits: Limits): Tactic =>
  (state) =>
    mapsSeq(flexflexTac(limits), allAssmTac(limits)(1)(state));

const repeat =
  (tactic: ContextTactic): ContextTactic =>
  (state) => {
    const results = tactic(state);
    const cell = results.pull();
    return cell === undefined
      ? singleSeq(state)
      : appendSeq(repeat(tactic)(cell[0]), mapsSeq(repeat(tactic), cell[1]));
  };

const orElseContext =
  (first: ContextTactic, second: ContextTactic): ContextTactic =>
  (state) => {
    const cell = first(state).pull();
    return cell === undefined ? second(state) : ofCell(cell);
  };

const methodSource = (
  context: ProofContext,
  isar: IsarContext,
  name: string,
  args: readonly OuterToken[],
): ((facts: readonly Thm[]) => Tactic) => {
  const thms = () => getThms(isar, parseFactReferences(args));
  const noArgs = () => {
    if (args.length > 0) throw syntaxError(args[0]);
  };
  switch (name) {
    case "auto": {
      const modifiers = parseModifiers(isar, args);
      return (facts) =>
        thenTac(insertAllTac(context, facts), changedProp(autoTac(getClasimp(context, modifiers))));
    }
    case "clarsimp": {
      const modifiers = parseModifiers(isar, args);
      return (facts) =>
        simpleMethodHead(context, facts, (index) =>
          changedProp(clarsimpTac(getClasimp(context, modifiers))(index)),
        );
    }
    case "force": {
      const modifiers = parseModifiers(isar, args);
      return (facts) =>
        simpleMethodHead(
          context,
          facts,
          forceTac(getClasimp(context, modifiers), context.atomizeRules),
        );
    }
    case "blast": {
      const modifiers = parseModifiers(isar, args);
      return (facts) =>
        simpleMethodHead(context, facts, context.blastTac(withModifiers(context, modifiers)));
    }
    case "fast": {
      const modifiers = parseModifiers(isar, args);
      return (facts) =>
        simpleMethodHead(
          context,
          facts,
          fastTac(withModifiers(context, modifiers), context.atomizeRules),
        );
    }
    case "clarify": {
      const modifiers = parseModifiers(isar, args);
      return (facts) =>
        simpleMethodHead(context, facts, (index) =>
          changedProp(clarifyTac(withModifiers(context, modifiers))(index)),
        );
    }
    case "simp": {
      const modifiers = parseModifiers(isar, args);
      if (modifiers.some((modifier) => modifier.kind !== "simp"))
        throw new TlaIsabelleError("ERROR", "Unsupported method modifier for simp");
      const simpset = withSimps(context, modifiers);
      return (facts) =>
        simpleMethodHead(context, facts, (index) =>
          changedProp(asmFullSimpTac({ limits: context.limits, simpset, bounds: 0 })(index)),
        );
    }
    case "iprover":
      noArgs();
      return (facts) =>
        simpleMethodHead(
          context,
          facts,
          thenGoal(
            atomizePremsTac(context.limits, context.atomizeRules),
            proverTac(context.intuitionistic),
          ),
        );
    case "intro": {
      const rules = thms();
      return (facts) =>
        simpleMethodHead(context, facts, (index) =>
          changedProp(repeatAllNew(matchTac(context.limits, rules))(index)),
        );
    }
    case "rule": {
      const rules = thms();
      return (facts) =>
        rules.length === 0
          ? someRuleTac(context, facts)(1)
          : ruleTac(context.limits, rules, facts)(1);
    }
    case "standard":
      noArgs();
      return (facts) => orElse(someRuleTac(context, facts)(1), standardIntroClassesTac(facts));
    case "fact": {
      const rules = thms();
      if (rules.length === 0) throw new TlaIsabelleError("ERROR", "Unsupported method: fact");
      return (facts) => simpleMethodHead(context, facts, factTac(context.limits, rules));
    }
    case "unfold": {
      const rules = thms();
      return (facts) =>
        thenTac(
          insertAllTac(context, facts),
          changedProp(primitive((state) => unfoldGoals(context, rules, state))),
        );
    }
    case "-":
      noArgs();
      return (facts) => insertAllTac(context, facts);
    default:
      throw new TlaIsabelleError("ERROR", `Undefined method: ${name}`);
  }
};

export const evaluate = (isar: IsarContext, text: MethodText): Method => {
  const context = isar.tactics;
  switch (text.kind) {
    case "source":
      return text.name === "cases"
        ? casesMethod(isar, text.args)
        : toMethod(methodSource(context, isar, text.name, text.args));
    case "then": {
      const methods = text.texts.map((inner) => evaluate(isar, inner));
      return (facts) => (state) =>
        methods.reduce<Seq<GoalState>>(
          (results, method) => mapsSeq(method(facts), results),
          singleSeq(state),
        );
    }
    case "orelse": {
      const methods = text.texts.map((inner) => evaluate(isar, inner));
      return (facts) =>
        methods.reduceRight<ContextTactic>(
          (rest, method) => orElseContext(method(facts), rest),
          () => emptySeq,
        );
    }
    case "try": {
      const method = evaluate(isar, text.texts[0]);
      return (facts) => orElseContext(method(facts), (state) => singleSeq(state));
    }
    case "repeat1": {
      const method = evaluate(isar, text.texts[0]);
      return (facts) => (state) => mapsSeq(repeat(method(facts)), method(facts)(state));
    }
  }
};
