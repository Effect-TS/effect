import {
  EQ_ID,
  FALSE,
  isApp,
  TRUE,
  type AppExpr,
  type Expr,
  type Expressions,
  type NegatedRelationExpr,
  type RelationExpr,
} from "../expr";
import {
  cons,
  EMPTY_NODE_BRANCHES,
  EMPTY_NODE_EXPRS,
  insertNode,
  LAZY_GOOD_RULE,
  type Node,
  type Priority,
  type Queue,
} from "../node";
import type { Phrase } from "../parse";
import { makeRule, type Rule } from "../proof";
import { getFunctionNodes, getFunctionSetNodes } from "./functions";
import { getRecordNodes, getTupleNodes } from "./records";
import { getRewriteNodes } from "./rewrites";
import {
  getMembershipNodes,
  getMetaMembershipNodes,
  getSetEqualityNodes,
  getSubsetNodes,
} from "./sets";
import {
  equal,
  FUNCTION_CONSTRUCTORS,
  getLiteral,
  isNotEquiv,
  isVariable,
  makeExtensionNode,
  makeInstanceNode,
  member,
  SET_CONSTRUCTORS,
  type Item,
  type Literal,
  type TlaContext,
} from "./terms";

const OTHER_SYMBOLS = [
  "TLA.in",
  "TLA.isAFcn",
  "TLA.cond",
  "TLA.CASE",
  "TLA.tuple",
  "TLA.record",
  "TLA.fapply",
  "TLA.box",
];

export const PREDEFINED_SYMBOLS = [
  "=",
  ...SET_CONSTRUCTORS,
  ...FUNCTION_CONSTRUCTORS,
  ...OTHER_SYMBOLS,
];

const makeDefinition = (
  exprs: Expressions,
  name: string,
  symbol: string,
  params: string[],
  body: Expr,
): Phrase => ({
  kind: "def",
  definition: {
    kind: "real",
    name,
    symbol,
    params: params.map((param) => exprs.evar(param)),
    body,
  },
});

export const getBuiltInDefinitions = (exprs: Expressions): Phrase[] => {
  const bound = exprs.evar("x");
  const membership = exprs.eapp("TLA.in", [bound, exprs.evar("S")]);
  const holds = exprs.eapp("P", [bound]);
  return [
    makeDefinition(
      exprs,
      "subset_def",
      "TLA.subseteq",
      ["A", "B"],
      exprs.eapp("TLA.bAll", [
        exprs.evar("A"),
        exprs.elam(bound, "", exprs.eapp("TLA.in", [bound, exprs.evar("B")])),
      ]),
    ),
    makeDefinition(
      exprs,
      "bAll_def",
      "TLA.bAll",
      ["S", "P"],
      exprs.eall(bound, "", exprs.eimply(membership, holds)),
    ),
    makeDefinition(
      exprs,
      "bEx_def",
      "TLA.bEx",
      ["S", "P"],
      exprs.eex(bound, "", exprs.eand(membership, holds)),
    ),
    makeDefinition(
      exprs,
      "bChoose_def",
      "TLA.bChoice",
      ["S", "P"],
      exprs.etau(bound, "", exprs.eand(membership, holds)),
    ),
    makeDefinition(
      exprs,
      "prod_def",
      "TLA.prod",
      ["A", "B"],
      exprs.eapp("TLA.Product", [exprs.eapp("TLA.tuple", [exprs.evar("A"), exprs.evar("B")])]),
    ),
  ];
};

const getSetValues = (set: Expr): [Expr[], boolean] => {
  if (isVariable(set, "TLA.emptyset")) return [[], false];
  if (isApp(set, "TLA.upair", 2)) return [set.args, false];
  if (isApp(set, "TLA.set")) return [set.args, false];
  if (isApp(set, "TLA.addElt", 2)) {
    const rest = getSetValues(set.args[1]);
    return [[set.args[0], ...rest[0]], rest[1]];
  }
  if (isApp(set, "TLA.union", 2)) {
    const left = getSetValues(set.args[0]);
    const right = getSetValues(set.args[1]);
    return [[...left[0], ...right[0]], left[1] || right[1]];
  }
  return [[], true];
};

const getBooleanNodes = (literal: Literal): Item[] | undefined => {
  const exprs = literal.context.exprs;
  const formula = literal.formula;
  const isNegated = literal.isNegated;
  const atom = literal.atom;
  const relation = literal.relation;
  if (atom.kind === "meta")
    return makeInstanceNode(literal, "arity", atom.args[0], isNegated ? TRUE : FALSE);
  if (relation?.symbol !== "=") return undefined;
  const left = relation.args[0];
  const right = relation.args[1];
  if (right.kind === "true")
    return isNegated
      ? makeExtensionNode(
          literal,
          "prop",
          makeRule("noteq_x_true", [formula, exprs.enot(left), left]),
          [[exprs.enot(left)]],
        )
      : makeExtensionNode(literal, "prop", makeRule("eq_x_true", [formula, left, left]), [[left]]);
  if (left.kind === "true")
    return isNegated
      ? makeExtensionNode(
          literal,
          "prop",
          makeRule("noteq_true_x", [formula, exprs.enot(right), right]),
          [[exprs.enot(right)]],
        )
      : makeExtensionNode(literal, "prop", makeRule("eq_true_x", [formula, right, right]), [
          [right],
        ]);
  if (!isNegated && right.kind === "false")
    return makeExtensionNode(
      literal,
      "prop",
      makeRule("eq_x_false", [formula, exprs.enot(left), left]),
      [[exprs.enot(left)]],
    );
  if (!isNegated && left.kind === "false")
    return makeExtensionNode(
      literal,
      "prop",
      makeRule("eq_false_x", [formula, exprs.enot(right), right]),
      [[exprs.enot(right)]],
    );
  return undefined;
};

const getChoiceNodes = (literal: Literal): Item[] | undefined => {
  const exprs = literal.context.exprs;
  const formula = literal.formula;
  const goalness = literal.goalness;
  const isNegated = literal.isNegated;
  const relation = literal.relation;
  if (relation === undefined) return undefined;
  const left = relation.args[0];
  const right = relation.args[1];
  const isEquality = relation.symbol === "=";
  if (
    isNegated &&
    isEquality &&
    left.kind === "tau" &&
    right.kind === "tau" &&
    !isNotEquiv(left.args[1]) &&
    !isNotEquiv(right.args[1])
  ) {
    const bound = exprs.newVar();
    const leftBody = exprs.substitute([[left.args[0], bound]], left.args[1]);
    const rightBody = exprs.substitute([[right.args[0], bound]], right.args[1]);
    const differ = exprs.eex(bound, left.symbol, exprs.eapp("$notequiv", [leftBody, rightBody]));
    return makeExtensionNode(
      literal,
      { instance: differ },
      makeRule("choose_diff_choose", [
        formula,
        differ,
        exprs.elam(left.args[0], left.symbol, left.args[1]),
        exprs.elam(right.args[0], right.symbol, right.args[1]),
      ]),
      [[differ]],
    );
  }
  if (!isNegated && relation.symbol === "$notequiv")
    return makeExtensionNode(literal, "arity", makeRule("notequivdef", []), [
      [exprs.enot(exprs.eequiv(left, right))],
    ]);
  const choice = right.kind === "tau" ? right : left.kind === "tau" ? left : undefined;
  if (isNegated && isEquality && choice !== undefined) {
    const term = right.kind === "tau" ? left : right;
    const exists = exprs.eex(choice.args[0], choice.symbol, choice.args[1]);
    const notExists = exprs.enot(exists);
    const notHolds = exprs.enot(exprs.substitute([[choice.args[0], term]], choice.args[1]));
    return [
      {
        conclusions: [],
        rule: makeRule("notequalchoose", [
          exists,
          notExists,
          notHolds,
          exprs.elam(choice.args[0], choice.symbol, choice.args[1]),
          term,
        ]),
        priority: { instance: notExists },
        goalness,
        branches: [[exists], [notExists, notHolds]],
      },
    ];
  }
  return undefined;
};

const getEnumeratedQuantifier = (formula: Expr) => {
  const isEnumerated = (set: Expr) =>
    isVariable(set, "TLA.emptyset") ||
    (set.kind === "app" &&
      ["TLA.addElt", "TLA.upair", "TLA.set", "TLA.union"].includes(set.symbol));
  if (formula.kind === "all") {
    const body = formula.args[1];
    if (
      body.kind === "imply" &&
      isApp(body.args[0], "TLA.in", 2) &&
      isEnumerated(body.args[0].args[1])
    )
      return { quantified: formula, set: body.args[0].args[1] };
  }
  if (formula.kind === "not" && formula.args[0].kind === "ex") {
    const body = formula.args[0].args[1];
    if (
      body.kind === "and" &&
      isApp(body.args[0], "TLA.in", 2) &&
      isEnumerated(body.args[0].args[1])
    )
      return { quantified: formula.args[0], set: body.args[0].args[1] };
  }
  return undefined;
};

const getEnumeratedNodes = (literal: Literal): Item[] | undefined => {
  const enumerated = getEnumeratedQuantifier(literal.formula);
  if (enumerated !== undefined) {
    const values = getSetValues(enumerated.set);
    const nodes: Item[] = values[0].flatMap((value) =>
      makeInstanceNode(literal, "arity", enumerated.quantified, value),
    );
    return values[1] ? nodes : [...nodes, "stop"];
  }
  return undefined;
};

const getNaturalNodes = (literal: Literal): Item[] | undefined => {
  const exprs = literal.context.exprs;
  const formula = literal.formula;
  const isNegated = literal.isNegated;
  const relation = literal.relation;
  if (isNegated && relation?.symbol === "TLA.in" && isVariable(relation.args[1], "arith.N")) {
    const left = relation.args[0];
    if (isVariable(left, "0"))
      return makeExtensionNode(literal, "prop", makeRule("in_nat_0", [formula]), []);
    if (isApp(left, "TLA.fapply", 2) && isVariable(left.args[0], "TLA.Succ")) {
      const previous = exprs.enot(member(exprs, left.args[1], exprs.evar("arith.N")));
      return makeExtensionNode(
        literal,
        "prop",
        makeRule("in_nat_succ", [formula, previous, left.args[1]]),
        [[previous]],
      );
    }
    if (left.kind === "meta")
      return makeInstanceNode(literal, { instance: left.args[0] }, left.args[0], exprs.evar("0"));
  }
  return undefined;
};

const getPropNodes = (context: TlaContext, formula: Expr, goalness: number): Item[] => {
  const literal = getLiteral(context, formula, goalness);
  return (
    getBooleanNodes(literal) ??
    getMembershipNodes(literal) ??
    getFunctionSetNodes(literal) ??
    getSetEqualityNodes(literal) ??
    getFunctionNodes(literal) ??
    getChoiceNodes(literal) ??
    getEnumeratedNodes(literal) ??
    getNaturalNodes(literal) ??
    getMetaMembershipNodes(literal) ??
    (!literal.isNegated && isApp(literal.atom, "TLA.box", 1)
      ? makeExtensionNode(literal, "prop", makeRule("box_p", [formula, literal.atom.args[0]]), [
          [literal.atom.args[0]],
        ])
      : undefined) ??
    getTupleNodes(literal) ??
    getRecordNodes(literal) ??
    getSubsetNodes(literal) ??
    []
  );
};

const getBoundedInstances = (context: TlaContext, formula: Expr, goalness: number): Node[] => {
  const exprs = context.exprs;
  const index = context.index;
  const makeNode = (
    name: "all_in" | "notex_in",
    bounded: Expr,
    membership: Expr,
    set: Expr,
    predicate: Expr,
    term: Expr,
  ): Node => {
    const instance =
      name === "all_in" ? exprs.apply(predicate, term) : exprs.enot(exprs.apply(predicate, term));
    return {
      conclusions: bounded === formula ? [membership, formula] : [formula, bounded],
      rule: makeRule(name, [bounded, membership, instance, set, predicate]),
      priority: { instance: formula },
      goalness,
      branches: [[instance]],
    };
  };
  const getTermsIn = (set: Expr) =>
    index
      .findPositive("TLA.in")
      .map((entry) => entry[0])
      .filter(
        (membership): membership is RelationExpr =>
          isApp(membership, "TLA.in", 2) &&
          membership.args[0].metas.length === 0 &&
          membership.args[1] === set,
      );
  if (isApp(formula, "TLA.in", 2) && formula.args[0].metas.length === 0) {
    const term = formula.args[0];
    const set = formula.args[1];
    const universals = index
      .findPositive("TLA.bAll")
      .map((entry) => entry[0])
      .filter(
        (bounded): bounded is RelationExpr =>
          isApp(bounded, "TLA.bAll", 2) && bounded.args[0] === set,
      );
    const existentials = index
      .findNegative("TLA.bEx")
      .map((entry) => entry[0])
      .filter(
        (bounded): bounded is NegatedRelationExpr =>
          bounded.kind === "not" &&
          isApp(bounded.args[0], "TLA.bEx", 2) &&
          bounded.args[0].args[0] === set,
      );
    const notExists = existentials.map((bounded) =>
      makeNode("notex_in", bounded, formula, set, bounded.args[0].args[1], term),
    );
    const forAll = universals.map((bounded) =>
      makeNode("all_in", bounded, formula, set, bounded.args[1], term),
    );
    return [...forAll.reverse(), ...notExists];
  }
  if (isApp(formula, "TLA.bAll", 2))
    return getTermsIn(formula.args[0]).map((membership) =>
      makeNode("all_in", formula, membership, formula.args[0], formula.args[1], membership.args[0]),
    );
  if (formula.kind === "not" && isApp(formula.args[0], "TLA.bEx", 2)) {
    const bounded = formula.args[0];
    return getTermsIn(bounded.args[0]).map((membership) =>
      makeNode(
        "notex_in",
        formula,
        membership,
        bounded.args[0],
        bounded.args[1],
        membership.args[0],
      ),
    );
  }
  return [];
};

class LazyPropEqNode implements Node {
  declare conclusions: Expr[];
  declare rule: Rule;
  declare priority: Priority;
  goalness: number;
  declare branches: Expr[][];
  declare branchCount: number;
  declare words: number;
  readonly exprs: Expressions;
  readonly flags: number;
  readonly formula: Expr;
  readonly equality: AppExpr;

  constructor(
    exprs: Expressions,
    flags: number,
    formula: Expr,
    equality: AppExpr,
    goalness: number,
  ) {
    this.exprs = exprs;
    this.flags = flags;
    this.formula = formula;
    this.equality = equality;
    this.goalness = goalness;
  }

  materialize(node: Node): void {
    const self = node as LazyPropEqNode;
    const exprs = self.exprs;
    const isNegated = (self.flags & 1) !== 0;
    const isLeft = (self.flags & 2) !== 0;
    const formula = self.formula;
    const equality = self.equality;
    const left = equality.args[0];
    const right = equality.args[1];
    const proposition = isNegated && formula.kind === "not" ? formula.args[0] : formula;
    const differ = exprs.enot(equal(exprs, proposition, isLeft ? left : right));
    const other = isLeft ? right : left;
    const rest = isNegated ? exprs.enot(other) : other;
    self.conclusions = [formula, equality];
    self.rule = makeRule(
      isNegated ? (isLeft ? "np_eq_l" : "np_eq_r") : isLeft ? "p_eq_l" : "p_eq_r",
      isNegated
        ? [formula, equality, differ, rest, proposition, left, right]
        : [formula, equality, differ, other, formula, left, right],
    );
    self.branches = [[differ], [rest]];
    self.materialize = undefined as unknown as (node: Node) => void;
  }
}
LazyPropEqNode.prototype.conclusions = EMPTY_NODE_EXPRS;
LazyPropEqNode.prototype.rule = LAZY_GOOD_RULE;
LazyPropEqNode.prototype.priority = "arity_eq";
LazyPropEqNode.prototype.branches = EMPTY_NODE_BRANCHES;
LazyPropEqNode.prototype.branchCount = 2;
LazyPropEqNode.prototype.words = 32;

const EMPTY_NODES: Node[] = [];

const getPropositionEqualityNodes = (
  context: TlaContext,
  formula: Expr,
  goalness: number,
): Node[] => {
  const exprs = context.exprs;
  const index = context.index;
  const atom = formula.kind === "not" ? formula.args[0] : formula;
  if (atom.kind !== "app") return EMPTY_NODES;
  const headId = atom.symbolId * 2;
  const leftList = index.getTransLeftById(EQ_ID, headId);
  const rightList = index.getTransRightById(EQ_ID, headId);
  if (
    (leftList === undefined || leftList.length === 0) &&
    (rightList === undefined || rightList.length === 0)
  ) {
    return EMPTY_NODES;
  }
  const negBit = formula.kind === "not" ? 1 : 0;
  const result: Node[] = [];
  if (leftList !== undefined) {
    const leftFlags = negBit | 2;
    for (let position = leftList.length - 1; position >= 0; position--) {
      result.push(new LazyPropEqNode(exprs, leftFlags, formula, leftList[position], goalness));
    }
  }
  if (rightList !== undefined) {
    for (let position = rightList.length - 1; position >= 0; position--) {
      result.push(new LazyPropEqNode(exprs, negBit, formula, rightList[position], goalness));
    }
  }
  return result;
};

const getEqualityPropositionNodes = (
  context: TlaContext,
  formula: Expr,
  isLeft: boolean,
): Node[] => {
  if (formula.kind !== "app" || formula.symbolId !== EQ_ID || formula.args.length !== 2) {
    return EMPTY_NODES;
  }
  const term = formula.args[isLeft ? 0 : 1];
  if (term.kind !== "app") return EMPTY_NODES;
  const index = context.index;
  const posList = index.getPositiveById(term.symbolId);
  const negList = index.getNegativeById(term.symbolId);
  if (
    (posList === undefined || posList.length === 0) &&
    (negList === undefined || negList.length === 0)
  ) {
    return EMPTY_NODES;
  }
  const exprs = context.exprs;
  const leftBit = isLeft ? 2 : 0;
  const result: Node[] = [];
  if (posList !== undefined) {
    for (let position = posList.length - 1; position >= 0; position--) {
      const entry = posList[position];
      result.push(new LazyPropEqNode(exprs, leftBit, entry, formula, index.getGoalness(entry)));
    }
  }
  if (negList !== undefined) {
    const negFlags = leftBit | 1;
    for (let position = negList.length - 1; position >= 0; position--) {
      const entry = negList[position];
      result.push(new LazyPropEqNode(exprs, negFlags, entry, formula, index.getGoalness(entry)));
    }
  }
  return result;
};

export const addExtensionNodes = (
  context: TlaContext,
  queue: Queue,
  formula: Expr,
  goalness: number,
): boolean => {
  // Zenon's OCaml evaluates the operands of @ right to left, so the last rules run first.
  const bounded = getBoundedInstances(context, formula, goalness);
  const right = getEqualityPropositionNodes(context, formula, false);
  const left = getEqualityPropositionNodes(context, formula, true);
  const propositions = getPropositionEqualityNodes(context, formula, goalness);
  const rewrites = getRewriteNodes(context, formula, goalness);
  const props = getPropNodes(context, formula, goalness);
  for (let index = 0; index < props.length; index++) {
    const item = props[index];
    if (item === "stop") return true;
    insertNode(queue, item);
  }
  for (let index = 0; index < rewrites.length; index++) {
    const item = rewrites[index];
    if (item === "stop") return true;
    insertNode(queue, item);
  }
  if (propositions.length > 0 || left.length > 0 || right.length > 0) {
    let eqBack = queue.eqBack;
    let eqBackLast = queue.eqBackLast;
    let addedWords = 0;
    for (let index = 0; index < propositions.length; index++) {
      const node = propositions[index];
      eqBack = cons(node, eqBack);
      if (eqBackLast === undefined) eqBackLast = node;
      addedWords += 32;
    }
    for (let index = 0; index < left.length; index++) {
      const node = left[index];
      eqBack = cons(node, eqBack);
      if (eqBackLast === undefined) eqBackLast = node;
      addedWords += 32;
    }
    for (let index = 0; index < right.length; index++) {
      const node = right[index];
      eqBack = cons(node, eqBack);
      if (eqBackLast === undefined) eqBackLast = node;
      addedWords += 32;
    }
    queue.nodeWords += addedWords;
    queue.eqBack = eqBack;
    queue.eqBackLast = eqBackLast;
  }
  for (let index = 0; index < bounded.length; index++) insertNode(queue, bounded[index]);
  return false;
};
