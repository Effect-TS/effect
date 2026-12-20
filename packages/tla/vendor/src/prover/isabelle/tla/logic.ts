import { axiomThm, symmetric, type Thm } from "../pure/thm";
import { normHhfEq } from "../pure/drule";
import type { Claset, ClassicalData, ClassicalRule } from "../provers/classical";
import type { HypsubstData } from "../provers/hypsubst";
import type { Simpset } from "../pure/raw-simplifier";
import type { NetPair, TaggedRule } from "../pure/tactic";
import type { ContextRule } from "../tools/intuitionistic";
import {
  mkAbs,
  mkApp,
  mkBound,
  mkConst,
  mkFree,
  mkTFree,
  mkTVar,
  mkType,
  mkVar,
  type Term,
  type Typ,
} from "../pure/term";
import { typargsOf, type TypargPosition } from "../pure/consts";
import type { NamedCasesRule } from "../isar/induct";
import type { Tags } from "../isar/rule-cases";
import {
  getClassicalData,
  getFact,
  getHypsubstData,
  toNetPair,
  type LogicNetPair,
} from "./classical-setup";
import { LOGIC_DATA } from "./logic-data";
import { getSimpset } from "./simpdata";

const ATOMIZE_RULES = [
  "Zenon.atomize_object_bAll",
  "Zenon.atomize_meta_bAll",
  "PredicateLogic.atomize_conj",
  "PredicateLogic.atomize_eq",
  "PredicateLogic.atomize_not",
  "PredicateLogic.atomize_imp",
  "PredicateLogic.atomize_all",
];

const RULIFY_RULES = ["PredicateLogic.atomize_imp", "PredicateLogic.atomize_all"];

const DEFN_RULES = [
  "PredicateLogic.atomize_all",
  "PredicateLogic.atomize_imp",
  "PredicateLogic.atomize_eq",
];

const CASES_DEFAULT = "PredicateLogic.case_split";

type TypeNode = [0, number, ...number[]] | [1, number] | [2, number, number];
type TermNode =
  | [0, number, number]
  | [1, number, number]
  | [2, number, number, number]
  | [3, number]
  | [4, number, number, number]
  | [5, number, number];
type NetItem = [number, 0 | 1, number];
type ExtraNetItem = [number, number, 0 | 1, number];
type RawRule = [number, number, number[], number, number[]];
type RawCasesRule = [string, number, [string, string][]];

interface LogicJson {
  strings: string[];
  types: TypeNode[];
  terms: TermNode[];
  thms: number[];
  consts: ([string, number] | [string, number, number])[];
  names: [string, string][];
  facts: [string, number[]][];
  factNames: [string, string][];
  simps: number[];
  congs: [boolean, string, number][];
  weakCongs: [boolean, string][];
  simprocs: [string, number[]][];
  claset: {
    safeIs: RawRule[];
    safeEs: RawRule[];
    unsafeIs: RawRule[];
    unsafeEs: RawRule[];
    safe0: [NetItem[], NetItem[]];
    safep: [NetItem[], NetItem[]];
    unsafe: [NetItem[], NetItem[]];
    dup: [NetItem[], NetItem[]];
    extra: [ExtraNetItem[], ExtraNetItem[]];
  };
  contextRules: {
    bang: [ExtraNetItem[], ExtraNetItem[]];
    plain: [ExtraNetItem[], ExtraNetItem[]];
    query: [number[], number[]];
  };
  factTags: [string, number, [string, string][]][];
  casesRules: { type: RawCasesRule[]; pred: RawCasesRule[] };
}

export interface ConstInfo {
  readonly type: Typ;
  readonly typargs: readonly TypargPosition[];
  readonly abbreviation: Term | undefined;
}

export interface TlaLogic {
  readonly consts: ReadonlyMap<string, ConstInfo>;
  readonly constNames: ReadonlyMap<string, string>;
  readonly facts: ReadonlyMap<string, readonly Thm[]>;
  readonly factNames: ReadonlyMap<string, string>;
  readonly simpset: Simpset;
  readonly claset: Claset;
  readonly bspec: Thm;
  readonly hypsubst: HypsubstData;
  readonly classicalData: ClassicalData;
  readonly notE: Thm;
  readonly ccontr: Thm;
  readonly classicalRule: Thm;
  readonly atomizeRules: readonly Thm[];
  readonly defnRules: readonly Thm[];
  readonly rulifyRules: readonly Thm[];
  readonly contextRules: readonly NetPair<ContextRule>[];
  readonly factTags: ReadonlyMap<string, ReadonlyMap<number, Tags>>;
  readonly taggedThms: ReadonlySet<Thm | undefined>;
  readonly casesDefault: { readonly rule: Thm; readonly tags: Tags };
  readonly trivialRule: Thm;
  readonly casesRules: {
    readonly type: readonly NamedCasesRule[];
    readonly pred: readonly NamedCasesRule[];
  };
}

const parseLogic = (): TlaLogic => {
  const data: LogicJson = JSON.parse(LOGIC_DATA);
  const types: Typ[] = [];
  const getType = (id: number): Typ => {
    const known = types[id];
    if (known !== undefined) return known;
    const node = data.types[id];
    const type =
      node[0] === 0
        ? mkType(data.strings[node[1]], node.slice(2).map(getType))
        : node[0] === 1
          ? mkTFree(data.strings[node[1]])
          : mkTVar(data.strings[node[1]], node[2]);
    types[id] = type;
    return type;
  };
  const terms: Term[] = [];
  const getTerm = (id: number): Term => {
    const known = terms[id];
    if (known !== undefined) return known;
    const node = data.terms[id];
    const term =
      node[0] === 0
        ? mkConst(data.strings[node[1]], getType(node[2]))
        : node[0] === 1
          ? mkFree(data.strings[node[1]], getType(node[2]))
          : node[0] === 2
            ? mkVar(data.strings[node[1]], node[2], getType(node[3]))
            : node[0] === 3
              ? mkBound(node[1])
              : node[0] === 4
                ? mkAbs(data.strings[node[1]], getType(node[2]), getTerm(node[3]))
                : mkApp(getTerm(node[1]), getTerm(node[2]));
    terms[id] = term;
    return term;
  };
  const thms = data.thms.map((id) => axiomThm(getTerm(id)));
  const toRule = (raw: RawRule): ClassicalRule => ({
    rule: thms[raw[0]],
    internal: thms[raw[1]],
    swapped: raw[2].map((id) => thms[id]),
    dup: thms[raw[3]],
    dupSwapped: raw[4].map((id) => thms[id]),
  });
  const toItems = (pair: [NetItem[], NetItem[]]): LogicNetPair<TaggedRule> => {
    const [intro, elim] = pair.map((side) =>
      side.map((item) => ({ tag: item[0], isElim: item[1] === 1, rule: thms[item[2]] })),
    );
    return { intro, elim };
  };
  const toExtraItems = (pair: [ExtraNetItem[], ExtraNetItem[]]): LogicNetPair<ContextRule> => {
    const [intro, elim] = pair.map((side) =>
      side.map((item) => ({
        weight: item[0],
        tag: item[1],
        isElim: item[2] === 1,
        rule: thms[item[3]],
      })),
    );
    return { intro, elim };
  };
  const toOrderedItems = (pair: [number[], number[]]): LogicNetPair<ContextRule> => {
    const [intro, elim] = pair.map((side, isElim) =>
      side.map((id, tag) => ({ weight: 0, tag, isElim: isElim === 1, rule: thms[id] })),
    );
    return { intro, elim };
  };
  const toCasesRules = (rules: RawCasesRule[]) =>
    rules.map((entry) => ({ name: entry[0], rule: { rule: thms[entry[1]], tags: entry[2] } }));
  const factTags = new Map<string, Map<number, Tags>>();
  for (const entry of data.factTags)
    factTags.set(entry[0], new Map([...(factTags.get(entry[0]) ?? []), [entry[1], entry[2]]]));
  const facts = new Map(data.facts.map((entry) => [entry[0], entry[1].map((id) => thms[id])]));
  const factNames = new Map(data.factNames);
  const logicFacts = { facts };
  const hypsubst = getHypsubstData(logicFacts);
  const fullCasesDefault = factNames.get(CASES_DEFAULT) ?? CASES_DEFAULT;
  return {
    consts: new Map(
      data.consts.map((entry) => [
        entry[0],
        {
          type: getType(entry[1]),
          typargs: typargsOf(getType(entry[1])),
          abbreviation: entry.length === 3 ? getTerm(entry[2]) : undefined,
        },
      ]),
    ),
    constNames: new Map(data.names),
    facts,
    factNames,
    simpset: getSimpset({
      facts,
      simps: data.simps.map((id) => thms[id]),
      congs: data.congs.map((entry) => ({
        isConst: entry[0],
        name: entry[1],
        rule: thms[entry[2]],
      })),
      weakCongs: data.weakCongs.map((entry) => ({ isConst: entry[0], name: entry[1] })),
      simprocs: data.simprocs.map((entry) => ({ name: entry[0], lhss: entry[1].map(getTerm) })),
    }),
    claset: {
      safeIs: data.claset.safeIs.map(toRule),
      safeEs: data.claset.safeEs.map(toRule),
      unsafeIs: data.claset.unsafeIs.map(toRule),
      unsafeEs: data.claset.unsafeEs.map(toRule),
      swrappers: [],
      uwrappers: [],
      safe0: toNetPair(toItems(data.claset.safe0)),
      safep: toNetPair(toItems(data.claset.safep)),
      unsafe: toNetPair(toItems(data.claset.unsafe)),
      dup: toNetPair(toItems(data.claset.dup)),
      extra: toNetPair(toExtraItems(data.claset.extra)),
    },
    bspec: getFact(logicFacts, "SetTheory.bspec"),
    hypsubst,
    classicalData: getClassicalData(logicFacts, hypsubst),
    notE: getFact(logicFacts, "PredicateLogic.notE"),
    ccontr: getFact(logicFacts, "PredicateLogic.contradiction"),
    classicalRule: getFact(logicFacts, "PredicateLogic.classical"),
    atomizeRules: ATOMIZE_RULES.map((name) => getFact(logicFacts, name)),
    defnRules: DEFN_RULES.map((name) => symmetric(getFact(logicFacts, name))),
    rulifyRules: [...RULIFY_RULES.map((name) => symmetric(getFact(logicFacts, name))), normHhfEq],
    contextRules: [
      toNetPair(toExtraItems(data.contextRules.bang)),
      toNetPair(toExtraItems(data.contextRules.plain)),
      toNetPair(toOrderedItems(data.contextRules.query)),
    ],
    factTags,
    taggedThms: new Set(
      [...factTags].flatMap((entry) =>
        [...entry[1].keys()].map((index) => facts.get(entry[0])?.[index]),
      ),
    ),
    casesDefault: {
      rule: getFact(logicFacts, CASES_DEFAULT),
      tags: factTags.get(fullCasesDefault)?.get(0) ?? [],
    },
    trivialRule: getFact(logicFacts, "PredicateLogic.cases_trueI"),
    casesRules: {
      type: toCasesRules(data.casesRules.type),
      pred: toCasesRules(data.casesRules.pred),
    },
  };
};

let loadedLogic: TlaLogic | undefined;

export const loadLogic = (): TlaLogic => (loadedLogic ??= parseLogic());
