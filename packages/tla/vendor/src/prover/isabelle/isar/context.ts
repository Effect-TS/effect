import { TlaIsabelleError } from "../../../errors";
import { protectD } from "../pure/drule";
import { above, betaNorm, emptyEnvir, normTerm, type Envir } from "../pure/envir";
import { incrIndexes, protect } from "../pure/logic";
import { filterSeq, seqHead } from "../pure/seq";
import { normHhf, normHhfProtect } from "../pure/simplifier";
import {
  fastypeOf,
  mapAtyps,
  mapTypes,
  maxidxOfTerm,
  mkTVar,
  mkVar,
  propT,
  updateAbs,
  updateApp,
  type Term,
  type Typ,
  type Var,
} from "../pure/term";
import { assume, generalize, impliesElim, impliesIntr, instantiate, type Thm } from "../pure/thm";
import { smashUnifiers } from "../pure/unify";
import type { ConstInfo } from "../tla/logic";
import { parseProp, parseTerm } from "./inner-syntax";
import type { ProofContext } from "./method";
import type { Cases, RuleCase } from "./rule-cases";
import { checkProps } from "./type-check";

interface NameScope {
  readonly consts: ReadonlyMap<string, ConstInfo>;
  readonly constNames: ReadonlyMap<string, string>;
}

interface Assumption {
  readonly isPresumed: boolean;
  readonly props: readonly Term[];
}

export interface IsarContext {
  readonly scope: NameScope;
  readonly getGlobalFact: (name: string) => readonly Thm[];
  readonly tactics: ProofContext;
  readonly fixes: readonly string[];
  readonly types: ReadonlyMap<string, Typ>;
  readonly assumptions: readonly Assumption[];
  readonly facts: ReadonlyMap<string, readonly Thm[]>;
  readonly binds: ReadonlyMap<string, Term>;
  readonly calculation: { readonly result: readonly Thm[]; readonly level: number } | undefined;
  readonly isBody: boolean;
  readonly cases: ReadonlyMap<string, RuleCase>;
}

export type ReadMode = "default" | "schematic" | "pattern";

const bindKey = (name: string, index: number) => `${name}.${index}`;

export const getFact = (context: IsarContext, name: string): readonly Thm[] =>
  context.facts.get(name) ?? context.getGlobalFact(name);

export const putFacts = (
  context: IsarContext,
  name: string,
  thms: readonly Thm[] | undefined,
): IsarContext => ({
  ...context,
  facts: new Map(
    thms === undefined
      ? [...context.facts].filter((entry) => entry[0] !== name)
      : [...context.facts, [name, thms]],
  ),
});

const freeNames = (term: Term, names: string[] = []): string[] => {
  if (term.kind === "Free" && !names.includes(term.name)) names.push(term.name);
  if (term.kind === "Abs") freeNames(term.body, names);
  if (term.kind === "App") {
    freeNames(term.fun, names);
    freeNames(term.arg, names);
  }
  return names;
};

const freeTypes = (term: Term, types: Map<string, Typ>): Map<string, Typ> => {
  if (term.kind === "Free" && !types.has(term.name)) types.set(term.name, term.type);
  if (term.kind === "Abs") freeTypes(term.body, types);
  if (term.kind === "App") {
    freeTypes(term.fun, types);
    freeTypes(term.arg, types);
  }
  return types;
};

export const declareTerm = (context: IsarContext, term: Term): IsarContext => ({
  ...context,
  types: freeTypes(term, new Map(context.types)),
});

export const addFixes = (context: IsarContext, names: readonly string[]): IsarContext => {
  const duplicate = names.find((name, index) => names.indexOf(name) !== index);
  if (duplicate !== undefined)
    throw new TlaIsabelleError("ERROR", `Duplicate fixed variable(s): ${duplicate}`);
  return { ...context, fixes: [...context.fixes, ...names] };
};

export const augment = (context: IsarContext, term: Term): IsarContext =>
  declareTerm(
    context.isBody
      ? context
      : addFixes(
          context,
          freeNames(term).filter((name) => !context.fixes.includes(name)),
        ),
    term,
  );

export const bindTerm = (context: IsarContext, name: string, index: number, term: Term) =>
  declareTerm(
    { ...context, binds: new Map([...context.binds, [bindKey(name, index), term]]) },
    term,
  );

export const maybeBindTerm = (
  context: IsarContext,
  name: string,
  index: number,
  term: Term | undefined,
) =>
  term === undefined
    ? {
        ...context,
        binds: new Map([...context.binds].filter((entry) => entry[0] !== bindKey(name, index))),
      }
    : bindTerm(context, name, index, term);

export const updateCases = (context: IsarContext, cases: Cases): IsarContext => ({
  ...context,
  cases: cases.reduce((result, entry) => {
    if (entry.name === "") return result;
    const updated = new Map(result);
    if (entry.case === undefined) updated.delete(entry.name);
    else updated.set(entry.name, entry.case);
    return updated;
  }, context.cases),
});

const expandBinds = (context: IsarContext, term: Term): Term => {
  const expand = (current: Term): Term => {
    switch (current.kind) {
      case "Var":
        return context.binds.get(bindKey(current.name, current.index)) ?? current;
      case "Abs":
        return updateAbs(current, expand(current.body));
      case "App":
        return updateApp(current, expand(current.fun), expand(current.arg));
      default:
        return current;
    }
  };
  return betaNorm(expand(term));
};

export const readTerms = (
  context: IsarContext,
  items: readonly { readonly text: string; readonly type?: Typ }[],
  mode: ReadMode,
): Term[] => {
  const checked = checkProps(
    context.scope,
    items.map((item) => ({
      ast: item.type === undefined ? parseProp(item.text) : parseTerm(item.text),
      fixed: new Set(context.fixes),
      type: item.type,
    })),
    {
      fixedTypes: context.types,
      varTypes:
        mode === "pattern"
          ? undefined
          : (name, index) => {
              const bound = context.binds.get(bindKey(name, index));
              return bound === undefined ? undefined : fastypeOf(bound);
            },
      isPattern: mode === "pattern",
    },
  );
  if (mode === "pattern") return checked;
  const expanded = checked.map((term) => expandBinds(context, term));
  if (mode === "default" && varsOf(expanded).length > 0)
    throw new TlaIsabelleError("ERROR", "Unbound schematic variable");
  return expanded;
};

const decrIndexes = (term: Term, maxidx: number, offset: number): Term => {
  const decrType = (type: Typ) =>
    mapAtyps(
      (atom) =>
        atom.kind === "TVar" && atom.index > maxidx
          ? mkTVar(atom.name, atom.index - offset, atom.sort)
          : atom,
      type,
    );
  const decrVars = (current: Term): Term => {
    switch (current.kind) {
      case "Var":
        return current.index > maxidx
          ? mkVar(current.name, current.index - offset, current.type)
          : current;
      case "Abs":
        return updateAbs(current, decrVars(current.body));
      case "App":
        return updateApp(current, decrVars(current.fun), decrVars(current.arg));
      default:
        return current;
    }
  };
  return decrVars(mapTypes(decrType, term));
};

export const varsOf = (terms: readonly Term[]): Var[] => {
  const found: Var[] = [];
  const visit = (term: Term) => {
    if (
      term.kind === "Var" &&
      !found.some((other) => other.name === term.name && other.index === term.index)
    )
      found.push(term);
    if (term.kind === "Abs") visit(term.body);
    if (term.kind === "App") {
      visit(term.fun);
      visit(term.arg);
    }
  };
  for (const term of terms) visit(term);
  return found;
};

export const simultMatches = (
  context: IsarContext,
  object: Term,
  patterns: readonly Term[],
): [string, number, Term][] => {
  const maxidx = maxidxOfTerm(object);
  const offset = maxidx + 1;
  const pairs = patterns.map((pattern): [Term, Term] => [incrIndexes([], offset, pattern), object]);
  const envir = seqHead(
    filterSeq(
      (candidate: Envir) => above(candidate, maxidx),
      smashUnifiers(
        context.tactics.limits,
        pairs,
        emptyEnvir(pairs.reduce((result, pair) => Math.max(result, maxidxOfTerm(pair[0])), maxidx)),
      ),
    ),
  );
  if (envir === undefined) throw new TlaIsabelleError("ERROR", "Pattern match failed!");
  return varsOf(pairs.map((pair) => pair[0])).flatMap((variable): [string, number, Term][] => {
    const normalized = normTerm(envir, variable);
    return normalized.kind === "Var" &&
      normalized.name === variable.name &&
      normalized.index === variable.index
      ? []
      : [[variable.name, variable.index - offset, decrIndexes(normalized, maxidx, offset)]];
  });
};

export const addAssumptions = (
  context: IsarContext,
  isPresumed: boolean,
  props: readonly Term[],
): [Thm[], IsarContext] => [
  props.map((prop) => normHhf(context.tactics.limits, assume(prop))),
  { ...context, assumptions: [...context.assumptions, { isPresumed, props }] },
];

export const assumptionsOf = (context: IsarContext) =>
  context.assumptions.flatMap((assumption) => assumption.props);

const impliesIntrProtected = (props: readonly Term[], thm: Thm): Thm =>
  props.reduceRight(
    (result, prop) => impliesIntr(protect(prop), result),
    props.reduce(
      (result, prop) =>
        impliesElim(
          result,
          impliesElim(
            instantiate([{ variable: mkVar("A", 0, propT), term: prop }], protectD),
            assume(protect(prop)),
          ),
        ),
      props.reduceRight((result, prop) => impliesIntr(prop, result), thm),
    ),
  );

export const exportThm = (
  inner: IsarContext,
  outer: IsarContext,
  isGoal: boolean,
  thm: Thm,
): Thm => {
  const discharged = normHhfProtect(
    inner.tactics.limits,
    inner.assumptions
      .slice(outer.assumptions.length)
      .reduceRight(
        (result, assumption) =>
          isGoal && !assumption.isPresumed
            ? impliesIntrProtected(assumption.props, result)
            : assumption.props.reduceRight((current, prop) => impliesIntr(prop, current), result),
        normHhfProtect(inner.tactics.limits, thm),
      ),
  );
  return generalize(
    inner.fixes.filter((name) => !outer.fixes.includes(name)),
    discharged.maxidx + 1,
    discharged,
  );
};
