import { TlaIsabelleError } from "../../../errors";
import { emptyNet } from "../pure/net";
import { thenGoal } from "../pure/tactical";
import type { Limits } from "../pure/interrupt";
import {
  assumeTac,
  dresolveTac,
  insertTaggedBrl,
  type NetPair,
  type TaggedRule,
} from "../pure/tactic";
import type { Term } from "../pure/term";
import type { Thm } from "../pure/thm";
import { addbefore, type Claset, type ClassicalData } from "../provers/classical";
import { hypSubstTac, type HypsubstData } from "../provers/hypsubst";

export interface LogicFacts {
  readonly facts: ReadonlyMap<string, readonly Thm[]>;
}

export interface LogicNetPair<Item> {
  readonly intro: readonly Item[];
  readonly elim: readonly Item[];
}

export const getFact = (logic: LogicFacts, name: string): Thm => {
  const thms = logic.facts.get(name);
  if (thms === undefined || thms.length !== 1)
    throw new TlaIsabelleError("ERROR", `Undefined fact: ${name}`);
  return thms[0];
};

const tryDestBinary = (name: string, term: Term): [Term, Term] | undefined =>
  term.kind === "App" &&
  term.fun.kind === "App" &&
  term.fun.fun.kind === "Const" &&
  term.fun.fun.name === name
    ? [term.fun.arg, term.arg]
    : undefined;

const destBinary = (name: string, term: Term): [Term, Term] => {
  const pair = tryDestBinary(name, term);
  if (pair !== undefined) return pair;
  throw new TlaIsabelleError("TERM", `dest ${name}`);
};

const tryDestTrueprop = (term: Term): Term | undefined =>
  term.kind === "App" && term.fun.kind === "Const" && term.fun.name === "PredicateLogic.Trueprop"
    ? term.arg
    : undefined;

const destTrueprop = (term: Term): Term => {
  const inner = tryDestTrueprop(term);
  if (inner !== undefined) return inner;
  throw new TlaIsabelleError("TERM", "dest_Trueprop");
};

export const getHypsubstData = (logic: LogicFacts): HypsubstData => ({
  destTrueprop,
  tryDestTrueprop,
  destEq: (term) => destBinary("PredicateLogic.eq", term),
  tryDestEq: (term) => tryDestBinary("PredicateLogic.eq", term),
  destImp: (term) => destBinary("PredicateLogic.imp", term),
  eqReflection: getFact(logic, "PredicateLogic.eq_reflection"),
  revEqReflection: getFact(logic, "PredicateLogic.meta_to_obj_eq"),
  impIntr: getFact(logic, "PredicateLogic.impI"),
  revMp: getFact(logic, "PredicateLogic.rev_mp"),
  subst: getFact(logic, "PredicateLogic.subst"),
  sym: getFact(logic, "PredicateLogic.sym"),
  thinRefl: getFact(logic, "PredicateLogic.thin_refl"),
});

export const getClassicalData = (logic: LogicFacts, hypsubst: HypsubstData): ClassicalData => ({
  impElim: getFact(logic, "PredicateLogic.impCE'"),
  notElim: getFact(logic, "PredicateLogic.notE"),
  swap: getFact(logic, "PredicateLogic.swap"),
  classical: getFact(logic, "PredicateLogic.classical"),
  judgment: "PredicateLogic.Trueprop",
  hypSubstTacs: [(limits: Limits) => hypSubstTac({ limits, data: hypsubst })],
});

export const toNetPair = <Item extends TaggedRule>(pair: LogicNetPair<Item>): NetPair<Item> => {
  const insertAll = (items: readonly Item[], netpair: NetPair<Item>) =>
    items.reduceRight((result, item) => insertTaggedBrl(item, result), netpair);
  return insertAll(pair.elim, insertAll(pair.intro, { intro: emptyNet, elim: emptyNet }));
};

export const withBspecWrapper = (claset: Claset, bspec: Thm, limits: Limits): Claset =>
  addbefore(claset, "bspec", thenGoal(dresolveTac(limits, [bspec]), assumeTac(limits)));
