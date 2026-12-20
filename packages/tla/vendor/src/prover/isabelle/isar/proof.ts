import { TlaIsabelleError } from "../../../errors";
import { protectD, protectI } from "../pure/drule";
import { conclude } from "../pure/goal";
import type { Limits } from "../pure/interrupt";
import { isProtected, stripAssumsConcl, stripParams } from "../pure/logic";
import {
  appendSeq,
  emptySeq,
  filterSeq,
  mapSeq,
  mapsSeq,
  seqHead,
  singleSeq,
  type Seq,
} from "../pure/seq";
import { normHhf } from "../pure/simplifier";
import { eresolveTac, resolveTac } from "../pure/tactic";
import { subgoal, thenGoal, type GoalTactic, type Tactic } from "../pure/tactical";
import { aconv, existsSubterm, mkAbs, mkFree, mkVar, propT, type Term } from "../pure/term";
import { bicompose, incrIndexesThm, instantiate, nprems, type Thm } from "../pure/thm";
import {
  addAssumptions,
  addFixes,
  assumptionsOf,
  augment,
  bindTerm,
  declareTerm,
  exportThm,
  maybeBindTerm,
  putFacts,
  readTerms,
  simultMatches,
  updateCases,
  type IsarContext,
  type ReadMode,
} from "./context";
import { applyAttributes } from "./attrib";
import { evaluate, finishTac, normHhfTac, unfoldGoals, unfoldRule, type GoalState } from "./method";
import { applyCase, dropJudgment } from "./rule-cases";
import { parseType } from "./inner-syntax";
import type { AttributeSource, FixedVariable, MethodText, StatementPart } from "./theory";

const initGoal = (prop: Term) =>
  instantiate([{ variable: mkVar("A", 0, propT), term: prop }], protectI);

type Mode = "forward" | "chain" | "backward";

type AfterQed = (resultContext: IsarContext, results: readonly Thm[], state: State) => State;

interface Goal {
  readonly props: readonly Term[];
  readonly using: readonly Thm[];
  readonly goal: Thm;
  readonly afterQed: AfterQed;
}

interface Node {
  readonly context: IsarContext;
  readonly facts: readonly Thm[] | undefined;
  readonly mode: Mode;
  readonly goal: Goal | undefined;
}

export type State = readonly Node[];

const error = (message: string) => new TlaIsabelleError("ERROR", message);

const hasVars = (term: Term) => existsSubterm((sub) => sub.kind === "Var", term);

const top = (state: State) => state[state.length - 1];

const mapTop = (state: State, map: (node: Node) => Node): State => [
  ...state.slice(0, -1),
  map(top(state)),
];

export const contextOf = (state: State) => top(state).context;

const mapContext = (state: State, map: (context: IsarContext) => IsarContext) =>
  mapTop(state, (node) => ({ ...node, context: map(node.context) }));

const openBlock = (state: State): State => [...state, top(state)];

const closeBlock = (state: State): State => {
  if (state.length <= 1) throw error("Unbalanced block parentheses");
  return state.slice(0, -1);
};

const putFactsOf = (state: State, facts: readonly Thm[] | undefined): State =>
  mapTop(state, (node) => ({ ...node, facts, context: putFacts(node.context, "this", facts) }));

const theFacts = (state: State) => {
  const facts = top(state).facts;
  if (facts === undefined) throw error("No current facts available");
  return facts;
};

const assertMode = (state: State, modes: readonly Mode[]) => {
  if (!modes.includes(top(state).mode))
    throw error(`Illegal application of proof command in ${top(state).mode} mode`);
  return state;
};

const putMode = (state: State, mode: Mode) => mapTop(state, (node) => ({ ...node, mode }));

const findGoal = (state: State): [number, IsarContext, Goal] => {
  for (let index = state.length - 1; index >= 0; index -= 1) {
    const goal = state[index].goal;
    if (goal !== undefined) return [index, state[index].context, goal];
  }
  throw error("No proof goal");
};

const mapGoal = (state: State, map: (context: IsarContext, goal: Goal) => [IsarContext, Goal]) => {
  const [index, context, goal] = findGoal(state);
  const [newContext, newGoal] = map(context, goal);
  return state.map((node, position) =>
    position === index ? { ...node, context: newContext, goal: newGoal } : node,
  );
};

const provideGoal = (state: State, thm: Thm) =>
  mapGoal(state, (context, goal) => [context, { ...goal, goal: thm }]);

const usingFacts = (state: State, using: readonly Thm[]) =>
  mapGoal(state, (context, goal) => [context, { ...goal, using }]);

const refine = (state: State, text: MethodText): Seq<State> => {
  const [, goalContext, goal] = findGoal(state);
  const method = evaluate(contextOf(state), text);
  return mapSeq(
    (result: GoalState) => mapGoal(state, () => [result.context, { ...goal, goal: result.goal }]),
    method(goal.using)({ context: goalContext, goal: goal.goal }),
  );
};

const STANDARD_TEXT: MethodText = { kind: "source", name: "standard", args: [] };

export const proof = (state: State, text: MethodText | undefined): Seq<State> => {
  assertMode(state, ["backward"]);
  return mapSeq(
    (result: State) =>
      mapTop(openBlock(putMode(usingFacts(result, []), "forward")), (node) => ({
        ...node,
        goal: undefined,
      })),
    refine(state, text ?? STANDARD_TEXT),
  );
};

const theResult = <Item>(seq: Seq<Item>, message: string): Item => {
  const result = seqHead(seq);
  if (result === undefined) throw error(message);
  return result;
};

const endProof = (state: State, text: MethodText | undefined): Seq<State> => {
  assertMode(state, ["forward"]);
  const closed = usingFacts(closeBlock(state), []);
  if (top(closed).goal === undefined) throw error("No goal in this block");
  const finish: Seq<State> = text === undefined ? singleSeq(closed) : refine(closed, text);
  return filterSeq(
    (result: State) => nprems(findGoal(result)[2].goal) === 0,
    mapsSeq(
      (result: State) =>
        mapSeq(
          (thm: Thm) => provideGoal(result, thm),
          finishTac(contextOf(result).tactics.limits)(findGoal(result)[2].goal),
        ),
      finish,
    ),
  );
};

const concludeGoal = (context: IsarContext, goal: Goal): Thm => {
  if (nprems(goal.goal) !== 0) throw error("Failed to finish proof");
  const thm = conclude(goal.goal);
  if (thm.tpairs.length > 0) throw error("Unsupported flex-flex constraints in result");
  const assumptions = assumptionsOf(context);
  if (!thm.hyps.every((hyp) => assumptions.some((assumption) => aconv(hyp, assumption))))
    throw error("Undeclared hyps");
  if (!aconv(thm.prop, goal.props[0])) throw error("Proved a different theorem");
  return thm;
};

const genericQed = (state: State): State => {
  const [, context, goal] = findGoal(state);
  if (top(state).goal === undefined) throw error("No current goal");
  return goal.afterQed(context, [concludeGoal(context, goal)], closeBlock(state));
};

export const qed = (state: State, text: MethodText | undefined): State =>
  genericQed(theResult(endProof(state, text), "Failed to finish proof"));

export const terminalProof = (
  state: State,
  initial: MethodText,
  terminal: MethodText | undefined,
): State =>
  genericQed(
    theResult(
      mapsSeq((result: State) => endProof(result, terminal), proof(state, initial)),
      "Failed to finish proof",
    ),
  );

const thesisOf = (prop: Term) =>
  stripParams(prop).reduceRight(
    (body, param) => mkAbs(param.name, param.type, body),
    dropJudgment(stripAssumsConcl(prop)),
  );

const genericGoal = (
  state: State,
  goalContext: IsarContext,
  props: readonly Term[],
  afterQed: AfterQed,
): State => {
  if (props.length !== 1) throw error("Unsupported goal of several propositions");
  const isChaining = top(state).mode === "chain";
  assertMode(state, ["forward", "chain"]);
  const opened = putMode(openBlock(putMode(state, "forward")), "backward");
  const goalState = mapTop(opened, (node) => ({
    ...node,
    context: maybeBindTerm({ ...goalContext, isBody: true }, "thesis", 0, thesisOf(props[0])),
    goal: { props, using: [], goal: initGoal(props[0]), afterQed },
  }));
  return putFactsOf(isChaining ? usingFacts(goalState, theFacts(state)) : goalState, undefined);
};

interface Statement {
  readonly props: readonly (readonly Term[])[];
  readonly context: IsarContext;
  readonly binds: readonly [string, number, Term][];
}

export const readStatement = (
  context: IsarContext,
  parts: readonly StatementPart[],
  mode: ReadMode,
): Statement => {
  const flat = parts.flatMap((part) => part.props);
  const props = readTerms(
    context,
    flat.map((propp) => ({ text: propp.text })),
    mode,
  );
  const propsContext = props.reduce(declareTerm, context);
  const binds = flat.flatMap((propp, index) =>
    propp.patterns.length === 0
      ? []
      : simultMatches(
          propsContext,
          props[index],
          readTerms(
            propsContext,
            propp.patterns.map((pattern) => ({ text: pattern })),
            "pattern",
          ),
        ),
  );
  let offset = 0;
  const grouped = parts.map((part) => {
    const group = props.slice(offset, offset + part.props.length);
    offset += part.props.length;
    return group;
  });
  return {
    props: grouped,
    context: bindAll(propsContext, binds),
    binds,
  };
};

const bindAll = (context: IsarContext, binds: readonly [string, number, Term][]) =>
  binds.reduce((result, bind) => bindTerm(result, ...bind), context);

const localResults = (
  state: State,
  parts: readonly StatementPart[],
  results: readonly (readonly Thm[])[],
): State => {
  const noted: Thm[] = [];
  const named = parts.reduce((context, part, index) => {
    const [declared, thms] = applyAttributes(context, part.attributes, results[index]);
    noted.push(...thms);
    return part.name === undefined ? declared : putFacts(declared, part.name, thms);
  }, contextOf(state));
  return putFactsOf(
    mapContext(state, () => named),
    noted,
  );
};

const localGoal = (state: State, parts: readonly StatementPart[], afterQed: AfterQed): State => {
  const statement = readStatement(contextOf(state), parts, "default");
  const props = statement.props.flat();
  const goalContext = props.reduce(augment, statement.context);
  return genericGoal(state, goalContext, props, (resultContext, results, outer) => {
    const bound = mapContext(outer, (context) => bindAll(context, statement.binds));
    const exported = results.map((result) =>
      exportThm(resultContext, contextOf(bound), false, result),
    );
    let offset = 0;
    const grouped = statement.props.map((group) => {
      const slice = exported.slice(offset, offset + group.length);
      offset += group.length;
      return slice;
    });
    return afterQed(resultContext, results, localResults(bound, parts, grouped));
  });
};

const finishGoalTac = (limits: Limits, count: number): GoalTactic =>
  count === 0
    ? () => (state) => singleSeq(state)
    : thenGoal(
        normHhfTac(limits),
        subgoal((goal, index) =>
          isProtected(stripAssumsConcl(goal))
            ? (state: Thm) =>
                mapsSeq(
                  finishGoalTac(limits, count - 1)(index),
                  eresolveTac(limits, [protectI])(index)(state),
                )
            : finishGoalTac(limits, count - 1)(index + 1),
        ),
      );

const goalTac = (limits: Limits, rule: Thm): GoalTactic =>
  thenGoal(
    thenGoal(normHhfTac(limits), resolveTac(limits, [rule])),
    finishGoalTac(limits, nprems(rule)),
  );

const findGoalTac =
  (tactic: GoalTactic): Tactic =>
  (state) => {
    const find = (index: number): Seq<Thm> =>
      index > nprems(state) ? emptySeq : appendSeq(tactic(index)(state), find(index + 1));
    return find(1);
  };

const protectPrems = (thm: Thm): Thm => {
  let result = thm;
  for (let index = nprems(thm); index >= 1; index -= 1) {
    const protectedResult = seqHead(
      bicompose(
        undefined,
        { flatten: false, match: false, incremented: true },
        { isElim: false, rule: incrIndexesThm(result.maxidx + 1, protectD), subgoals: 1 },
        index,
        result,
      ),
    );
    if (protectedResult === undefined) throw error("protect_prems");
    result = protectedResult;
  }
  return result;
};

const refineGoals = (resultContext: IsarContext, results: readonly Thm[], state: State): State => {
  const [, goalContext, goal] = findGoal(state);
  const limits = goalContext.tactics.limits;
  const rules = results.map((result) =>
    exportThm(resultContext, goalContext, true, protectPrems(normHhf(limits, result))),
  );
  const refined = rules.reduce<Seq<Thm>>(
    (states, rule) => mapsSeq(findGoalTac(goalTac(limits, rule)), states),
    singleSeq(goal.goal),
  );
  return provideGoal(state, theResult(refined, "Failed to refine any pending goal"));
};

export const have = (state: State, parts: readonly StatementPart[]) =>
  localGoal(state, parts, (_context, _results, result) => result);

export const show = (state: State, parts: readonly StatementPart[]) =>
  localGoal(state, parts, refineGoals);

export const chain = (state: State) =>
  putMode(putFactsOf(assertMode(state, ["forward"]), theFacts(state)), "chain");

const updateCalculation = (state: State, result: readonly Thm[] | undefined): State =>
  mapContext(state, (context) => ({
    ...putFacts(context, "calculation", result),
    calculation: result === undefined ? undefined : { result, level: state.length },
  }));

export const collect = (state: State, isFinal: boolean): State => {
  const facts = theFacts(assertMode(state, isFinal ? ["forward"] : ["forward", "chain"]));
  const calculation = contextOf(state).calculation;
  const previous = calculation?.level === state.length ? calculation.result : undefined;
  if (previous === undefined && isFinal) throw error("No calculation yet");
  const result = [...(previous ?? []), ...facts];
  const updated = updateCalculation(state, result);
  return isFinal
    ? putMode(putFactsOf(updateCalculation(updated, undefined), result), "chain")
    : updated;
};

const assumeProps = (
  state: State,
  groups: readonly {
    readonly name: string | undefined;
    readonly attributes: readonly AttributeSource[];
    readonly props: readonly Term[];
  }[],
): State => {
  assertMode(state, ["forward"]);
  const props = groups.flatMap((group) => group.props);
  const [thms, context] = addAssumptions(contextOf(state), false, props);
  let offset = 0;
  const noted: Thm[] = [];
  const named = groups.reduce(
    (current, group) => {
      const [declared, slice] = applyAttributes(
        current,
        group.attributes,
        thms.slice(offset, offset + group.props.length),
      );
      offset += group.props.length;
      noted.push(...slice);
      return group.name === undefined ? declared : putFacts(declared, group.name, slice);
    },
    props.reduce(declareTerm, context),
  );
  return putFactsOf(
    mapContext(state, () => named),
    noted,
  );
};

export const assume = (state: State, parts: readonly StatementPart[]): State => {
  assertMode(state, ["forward"]);
  const statement = readStatement(contextOf(state), parts, "default");
  return assumeProps(
    mapContext(state, (context) => bindAll(context, statement.binds)),
    parts.map((part, index) => ({
      name: part.name,
      attributes: part.attributes,
      props: statement.props[index],
    })),
  );
};

export const invokeCase = (
  state: State,
  binding: string | undefined,
  name: string,
  params: readonly (string | undefined)[],
): State => {
  const context = contextOf(assertMode(state, ["forward"]));
  const ruleCase = context.cases.get(name);
  if (ruleCase === undefined) throw error(`Undefined case: "${name}"`);
  if (params.length > ruleCase.fixes.length) throw error(`Too many parameters for case "${name}"`);
  if (ruleCase.assumes.some((assumption) => assumption.props.some(hasVars)))
    throw error(`Illegal schematic variable(s) in case "${name}"`);
  const fixes = ruleCase.fixes.map((fix, index) => ({ ...fix, name: params[index] ?? fix.name }));
  const fixed = addFixes(
    {
      ...context,
      types: new Map([...context.types, ...fixes.map((fix) => [fix.name, fix.type] as const)]),
    },
    fixes.map((fix) => fix.name),
  );
  const applied = applyCase(
    fixes.map((fix) => mkFree(fix.name, fix.type)),
    ruleCase,
  );
  const bound = applied.binds.reduce(
    (current, bind) =>
      maybeBindTerm(
        current,
        bind.name,
        bind.index,
        bind.term !== undefined && hasVars(bind.term) ? undefined : bind.term,
      ),
    fixed,
  );
  const caseName = binding ?? name;
  const assumed = assumeProps(
    mapContext(state, () => updateCases(bound, applied.cases)),
    applied.assumes.map((assumption) => ({
      name: assumption.name === "" ? undefined : `${caseName}.${assumption.name}`,
      attributes: [],
      props: assumption.props,
    })),
  );
  return mapContext(assumed, (current) => putFacts(current, caseName, theFacts(assumed)));
};

export const fix = (state: State, variables: readonly FixedVariable[]): State =>
  putFactsOf(
    mapContext(assertMode(state, ["forward"]), (context) => {
      const types = new Map(context.types);
      for (const variable of variables)
        if (variable.type === undefined) types.delete(variable.name);
        else types.set(variable.name, parseType(variable.type));
      return addFixes(
        { ...context, types },
        variables.map((variable) => variable.name),
      );
    }),
    undefined,
  );

export const next = (state: State): State =>
  putFactsOf(
    mapTop(openBlock(closeBlock(assertMode(state, ["forward"]))), (node) => ({
      ...node,
      goal: undefined,
    })),
    undefined,
  );

export const using = (state: State, facts: readonly Thm[]): State =>
  usingFacts(assertMode(state, ["backward"]), [...findGoal(state)[2].using, ...facts]);

export const unfolding = (state: State, facts: readonly Thm[]): State =>
  mapGoal(assertMode(state, ["backward"]), (context, goal) => [
    context,
    {
      ...goal,
      using: goal.using.map((thm) => unfoldRule(context.tactics, facts, thm)),
      goal: unfoldGoals(context.tactics, facts, goal.goal),
    },
  ]);

export const from = (state: State, facts: readonly Thm[], isWith: boolean): State =>
  chain(
    putFactsOf(assertMode(state, ["forward"]), isWith ? [...facts, ...theFacts(state)] : facts),
  );

export const theorem = (
  context: IsarContext,
  props: readonly Term[],
  afterQed: (resultContext: IsarContext, results: readonly Thm[]) => void,
): State =>
  genericGoal(
    [{ context, facts: undefined, mode: "forward", goal: undefined }],
    context,
    props,
    (resultContext, results, state) => {
      afterQed(resultContext, results);
      return state;
    },
  );

export const isFinished = (state: State) => state.length === 1;
