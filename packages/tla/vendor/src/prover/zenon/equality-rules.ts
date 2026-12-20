import { TlaZenonError } from "../../errors";
import {
  EQ_ID,
  IN_ID,
  isNegatedRelation,
  isRelation,
  isMeta,
  preunify,
  type BinderExpr,
  type Expr,
  type NegatedRelationExpr,
  type NotExpr,
  type RelationExpr,
  type Expressions,
  getStringValue,
} from "./expr";
import {
  cons,
  EMPTY_NODE_BRANCHES,
  EMPTY_NODE_EXPRS,
  insertNode,
  LAZY_GOOD_RULE,
  type Node,
  type Priority,
  type Queue,
  makeNode,
} from "./node";
import { makeRelationRule, makeRule, type Rule } from "./proof";
import type { SearchContext, SearchRule } from "./rules";

const makeInequalities = (exprs: Expressions, left: Expr[], right: Expr[]) => {
  // eslint-disable-next-line unicorn/no-new-array
  const result = new Array<Expr[]>(left.length);
  for (let index = 0; index < left.length; index++) {
    result[index] = [exprs.eneq(left[index], right[index])];
  }
  return result;
};

class LazyInstanceNode implements Node {
  declare conclusions: Expr[];
  declare rule: Rule;
  priority: Priority;
  goalness: number;
  declare branches: Expr[][];
  declare branchCount: number;
  declare words: number;
  readonly exprs: Expressions;
  readonly quantified: BinderExpr;
  readonly term: Expr;
  readonly isEx: boolean;

  constructor(
    exprs: Expressions,
    conclusions: Expr[],
    rule: Rule,
    quantified: BinderExpr,
    term: Expr,
    goalness: number,
    isEx: boolean,
  ) {
    this.exprs = exprs;
    this.conclusions = conclusions;
    this.rule = rule;
    this.priority = { instance: quantified };
    this.goalness = goalness;
    this.quantified = quantified;
    this.term = term;
    this.isEx = isEx;
  }

  materialize(node: Node): void {
    const self = node as LazyInstanceNode;
    const body = self.isEx ? self.exprs.enot(self.quantified.args[1]) : self.quantified.args[1];
    self.branches = [[self.exprs.substituteOne(self.quantified.args[0], self.term, body)]];
    self.materialize = undefined as unknown as (node: Node) => void;
  }
}
LazyInstanceNode.prototype.branches = EMPTY_NODE_BRANCHES;
LazyInstanceNode.prototype.branchCount = 1;
LazyInstanceNode.prototype.words = 22;

const makeInstance = (
  exprs: Expressions,
  queue: Queue,
  quantified: Expr,
  term: Expr,
  goalness: number,
): void => {
  if (quantified.kind === "all") {
    insertNode(
      queue,
      new LazyInstanceNode(
        exprs,
        [quantified],
        makeRule("all", [quantified, term]),
        quantified,
        term,
        goalness,
        false,
      ),
    );
    return;
  }
  if (quantified.kind === "ex") {
    const negated = exprs.enot(quantified);
    insertNode(
      queue,
      new LazyInstanceNode(
        exprs,
        [negated],
        makeRule("not_ex", [negated, term]),
        quantified,
        term,
        goalness,
        true,
      ),
    );
    return;
  }
  if (quantified.kind === "app") return;
  throw new TlaZenonError("Zenon: make_inst on a formula that isn't quantified");
};

const isGoodMatch = (left: Expr, right: Expr): boolean => {
  if (left.kind === "meta" || right.kind === "meta") return true;
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case "var":
    case "app":
      return left.symbolId === right.symbolId;
    case "not":
      return right.kind === "not" && isGoodMatch(left.args[0], right.args[0]);
    case "and":
    case "or":
    case "imply":
    case "equiv": {
      const rightArgs: Expr[] = right.args;
      return isGoodMatch(left.args[0], rightArgs[0]) || isGoodMatch(left.args[1], rightArgs[1]);
    }
    case "true":
    case "false":
      return true;
    case "tau":
      return left === right;
    default:
      return false;
  }
};

class LazyNotEquivNode implements Node {
  declare conclusions: Expr[];
  declare rule: Rule;
  priority: Priority;
  goalness: number;
  declare branches: Expr[][];
  branchCount: number;
  words: number;
  readonly exprs: Expressions;
  readonly isSymmetric: boolean;
  readonly atom: Expr;
  readonly negation: NotExpr;

  constructor(
    exprs: Expressions,
    isSymmetric: boolean,
    atom: Expr,
    negation: NotExpr,
    priority: Priority,
    goalness: number,
    branchCount: number,
  ) {
    this.exprs = exprs;
    this.isSymmetric = isSymmetric;
    this.atom = atom;
    this.negation = negation;
    this.priority = priority;
    this.goalness = goalness;
    this.branchCount = branchCount;
    // 3 + 6 + 3*2 + 1 + 2 + (isObj ? 2 : 0) + 1 + branchCount + 3*branchCount
    this.words = 19 + (typeof priority === "object" ? 2 : 0) + 4 * branchCount;
  }

  materialize(node: Node): void {
    const self = node as LazyNotEquivNode;
    const atom = self.atom;
    const negation = self.negation;
    const args: Expr[] = atom.args;
    const negatedArgs: Expr[] = negation.args[0].args;
    self.conclusions = [atom, negation];
    self.rule = self.isSymmetric
      ? makeRelationRule("p_not_p_sym", atom.symbol, [atom, negation])
      : makeRule("p_not_p", [atom, negation]);
    self.branches = makeInequalities(
      self.exprs,
      self.isSymmetric ? [args[1], args[0]] : args,
      negatedArgs,
    );
    self.materialize = undefined as unknown as (node: Node) => void;
  }
}
LazyNotEquivNode.prototype.conclusions = EMPTY_NODE_EXPRS;
LazyNotEquivNode.prototype.rule = LAZY_GOOD_RULE;
LazyNotEquivNode.prototype.branches = EMPTY_NODE_BRANCHES;

const createNotEquivNode = (
  exprs: Expressions,
  isSymmetric: boolean,
  atom: Expr,
  posGoalness: number,
  negation: NotExpr,
  negGoalness: number,
): Node | undefined => {
  const negated = negation.args[0];
  const args: Expr[] = atom.args;
  const negatedArgs: Expr[] = negated.args;
  if (
    atom.kind === "app" &&
    atom.symbolId === IN_ID &&
    args.length === 2 &&
    args[1].kind === "var" &&
    negatedArgs.length === 2 &&
    args[1] !== negatedArgs[1] &&
    !isMeta(args[0]) &&
    !isMeta(args[1]) &&
    !isMeta(negatedArgs[0]) &&
    !isMeta(negatedArgs[1]) &&
    args[0] !== negatedArgs[0]
  )
    return undefined;
  if ((isSymmetric && negatedArgs.length !== 2) || args.length !== negatedArgs.length)
    return undefined;
  let isGood = true;
  for (let index = 0; index < args.length; index++) {
    if (!isGoodMatch(args[index], negatedArgs[index])) {
      isGood = false;
      break;
    }
  }
  const priority: Priority = isGood
    ? atom.symbolId === EQ_ID
      ? "arity_eq"
      : "arity"
    : { instance: atom };
  return new LazyNotEquivNode(
    exprs,
    isSymmetric,
    atom,
    negation,
    priority,
    posGoalness < negGoalness ? posGoalness : negGoalness,
    args.length,
  );
};

export const addStringEqualities: SearchRule = (context, queue, formula, goalness) => {
  const exprs = context.exprs;
  if (formula.kind !== "app" || formula.symbolId !== EQ_ID || formula.args.length !== 2)
    return false;
  const isRightString = getStringValue(formula.args[1]) !== undefined;
  if (!isRightString && getStringValue(formula.args[0]) === undefined) return false;
  const string = isRightString ? formula.args[1] : formula.args[0];
  const term = isRightString ? formula.args[0] : formula.args[1];
  const names = isRightString
    ? (["stringdiffll", "stringdifflr"] as const)
    : (["stringdiffrl", "stringdiffrr"] as const);
  const visit = (name: (typeof names)[number], isReversed: boolean, pairs: [Expr, Expr][]) => {
    for (let position = pairs.length - 1; position >= 0; position--) {
      const pair = pairs[position];
      const otherString = pair[1];
      if (string === otherString) continue;
      const equality = exprs.eeq(
        isReversed ? otherString : pair[0],
        isReversed ? pair[0] : otherString,
      );
      insertNode(
        queue,
        makeNode(
          [formula, equality],
          makeRule(name, [term, string, pair[0], otherString]),
          "prop",
          goalness,
          [[exprs.eneq(term, pair[0])]],
        ),
      );
    }
  };
  visit(names[0], false, context.index.getStringEqualities());
  visit(names[1], true, context.index.getReversedStringEqualities());
  return false;
};

export const addReflexivity: SearchRule = (context, queue, formula, goalness) => {
  const exprs = context.exprs;
  if (formula.kind !== "not") return false;
  const atom = formula.args[0];
  if (atom.kind !== "app" || atom.args.length !== 2) return false;
  const left = atom.args[0];
  const right = atom.args[1];
  if (atom.symbolId !== EQ_ID) {
    if (!context.relations.isReflexiveById(atom.symbolId)) return false;
    insertNode(
      queue,
      makeNode([formula], makeRelationRule("refl", atom.symbol, [left, right]), "arity", goalness, [
        [exprs.eneq(left, right)],
      ]),
    );
    return false;
  }
  if (left.kind === "meta" && right.kind === "meta") {
    makeInstance(exprs, queue, right.args[0], left, goalness);
    makeInstance(exprs, queue, left.args[0], right, goalness);
    return false;
  }
  if (left.kind === "meta") makeInstance(exprs, queue, left.args[0], right, goalness);
  else if (right.kind === "meta") makeInstance(exprs, queue, right.args[0], left, goalness);
  return false;
};

export const addPreunification: SearchRule = (context, queue, formula, goalness) => {
  const matches =
    formula.kind === "not" && formula.args[0].kind === "app"
      ? context.index.getPositiveById(formula.args[0].symbolId)
      : formula.kind === "app"
        ? context.index.getNegativeById(formula.symbolId)
        : undefined;
  if (matches === undefined) return false;
  for (let matchIndex = matches.length - 1; matchIndex >= 0; matchIndex--) {
    const pairs = preunify(matches[matchIndex], formula);
    for (let pairIndex = 0; pairIndex < pairs.length; pairIndex++)
      makeInstance(
        context.exprs,
        queue,
        pairs[pairIndex][0],
        pairs[pairIndex][1],
        Math.min(goalness, context.index.getGoalness(matches[matchIndex])),
      );
  }
  return false;
};

export const addCongruence: SearchRule = (context, queue, formula, goalness) => {
  const exprs = context.exprs;
  if (formula.kind !== "not") return false;
  const eq = formula.args[0];
  if (eq.kind !== "app" || eq.symbolId !== EQ_ID || eq.args.length !== 2) return false;
  const left = eq.args[0];
  const right = eq.args[1];
  const leftString = getStringValue(left);
  const rightString = getStringValue(right);
  if (leftString !== undefined && rightString !== undefined && leftString !== rightString)
    return false;
  if (left.kind !== "app" || right.kind !== "app" || left.symbolId !== right.symbolId) return false;
  if (left.args.length !== right.args.length) return false;
  insertNode(
    queue,
    makeNode(
      [formula],
      makeRule("not_equal", [left, right]),
      "arity",
      goalness,
      makeInequalities(exprs, left.args, right.args),
    ),
  );
  return false;
};

class LazyTransNode implements Node {
  declare conclusions: Expr[];
  declare rule: Rule;
  priority: Priority;
  goalness: number;
  declare branches: Expr[][];
  declare branchCount: number;
  declare words: number;
  readonly exprs: Expressions;
  readonly isSymmetric: boolean;
  readonly atom: RelationExpr;
  readonly negation: NegatedRelationExpr;

  constructor(
    exprs: Expressions,
    isSymmetric: boolean,
    atom: RelationExpr,
    negation: NegatedRelationExpr,
    goalness: number,
  ) {
    this.exprs = exprs;
    this.isSymmetric = isSymmetric;
    this.atom = atom;
    this.negation = negation;
    this.priority = atom.symbolId === EQ_ID ? "arity_eq" : "arity";
    this.goalness = goalness;
  }

  materialize(node: Node): void {
    const self = node as LazyTransNode;
    const exprs = self.exprs;
    const atom = self.atom;
    const negation = self.negation;
    const negated = negation.args[0];
    const relation = atom.symbol;
    const relationId = atom.symbolId;
    const left = atom.args[0];
    const right = atom.args[1];
    const negatedLeft = negated.args[0];
    const negatedRight = negated.args[1];
    const term0 = self.isSymmetric ? negatedRight : negatedLeft;
    const term3 = self.isSymmetric ? negatedLeft : negatedRight;
    const isEq = relationId === EQ_ID;
    const firstNeq = exprs.eneq(term0, left);
    const secondNeq = exprs.eneq(right, term3);
    self.conclusions = [atom, negation];
    self.rule = makeRule(self.isSymmetric ? "trans_sym" : "trans", [atom, negation]);
    self.branches = [
      [firstNeq, isEq ? firstNeq : exprs.enot(exprs.eapp2ById(relation, relationId, term0, left))],
      [
        secondNeq,
        isEq ? secondNeq : exprs.enot(exprs.eapp2ById(relation, relationId, right, term3)),
      ],
    ];
    self.materialize = undefined as unknown as (node: Node) => void;
  }
}
LazyTransNode.prototype.conclusions = EMPTY_NODE_EXPRS;
LazyTransNode.prototype.rule = LAZY_GOOD_RULE;
LazyTransNode.prototype.branches = EMPTY_NODE_BRANCHES;
LazyTransNode.prototype.branchCount = 2;
LazyTransNode.prototype.words = 33;

const makeTransNode = (
  exprs: Expressions,
  isSymmetric: boolean,
  atom: RelationExpr,
  posGoalness: number,
  negation: NegatedRelationExpr,
  negGoalness: number,
): Node =>
  new LazyTransNode(
    exprs,
    isSymmetric,
    atom,
    negation,
    posGoalness < negGoalness ? posGoalness : negGoalness,
  );

class LazyTransEqualityNode implements Node {
  declare conclusions: Expr[];
  declare rule: Rule;
  priority: Priority;
  goalness: number;
  declare branches: Expr[][];
  declare branchCount: number;
  declare words: number;
  readonly context: SearchContext;
  readonly isSymmetric: boolean;
  readonly equality: RelationExpr;
  readonly negation: NegatedRelationExpr;

  constructor(
    context: SearchContext,
    isSymmetric: boolean,
    equality: RelationExpr,
    negation: NegatedRelationExpr,
    goalness: number,
  ) {
    this.context = context;
    this.isSymmetric = isSymmetric;
    this.equality = equality;
    this.negation = negation;
    this.priority = negation.args[0].symbolId === EQ_ID ? "arity_eq" : "arity";
    this.goalness = goalness;
  }

  materialize(node: Node): void {
    const self = node as LazyTransEqualityNode;
    const context = self.context;
    const exprs = context.exprs;
    const equality = self.equality;
    const negation = self.negation;
    const left = equality.args[0];
    const right = equality.args[1];
    const negated = negation.args[0];
    const relation = negated.symbol;
    const relationId = negated.symbolId;
    const isEq = relationId === EQ_ID;
    const negatedLeft = negated.args[0];
    const negatedRight = negated.args[1];
    const isRelationSymmetric = isEq || context.relations.isSymmetricById(relationId);
    const term0 = self.isSymmetric && isRelationSymmetric ? negatedRight : negatedLeft;
    const term1 = self.isSymmetric && !isRelationSymmetric ? right : left;
    const term2 = self.isSymmetric && !isRelationSymmetric ? left : right;
    const term3 = self.isSymmetric && isRelationSymmetric ? negatedLeft : negatedRight;
    const first = exprs.enot(exprs.eapp2ById(relation, relationId, term0, term1));
    const second = exprs.enot(exprs.eapp2ById(relation, relationId, term2, term3));
    const name = self.isSymmetric
      ? isRelationSymmetric
        ? "trans_eq_sym"
        : "trans_eq2"
      : "trans_eq";
    self.conclusions = [equality, negation];
    self.rule = makeRule(name, [left, right, negation]);
    self.branches = [
      [isEq ? first : exprs.eneq(term0, term1), first],
      [first, second],
      [isEq ? second : exprs.eneq(term2, term3), second],
    ];
    self.materialize = undefined as unknown as (node: Node) => void;
  }
}
LazyTransEqualityNode.prototype.conclusions = EMPTY_NODE_EXPRS;
LazyTransEqualityNode.prototype.rule = LAZY_GOOD_RULE;
LazyTransEqualityNode.prototype.branches = EMPTY_NODE_BRANCHES;
LazyTransEqualityNode.prototype.branchCount = 3;
LazyTransEqualityNode.prototype.words = 41;

const makeTransEqualityNode = (
  context: SearchContext,
  isSymmetric: boolean,
  equality: RelationExpr,
  eqGoalness: number,
  negation: NegatedRelationExpr,
  negGoalness: number,
): Node =>
  new LazyTransEqualityNode(
    context,
    isSymmetric,
    equality,
    negation,
    eqGoalness < negGoalness ? eqGoalness : negGoalness,
  );

export const addTransitivity: SearchRule = (context, queue, formula, goalness) => {
  const exprs = context.exprs;
  const index = context.index;
  const relations = context.relations;
  if (isRelation(formula) && formula.symbolId === EQ_ID) {
    const left = formula.args[0];
    const right = formula.args[1];
    if (left.kind === "meta" && right.kind === "meta") {
      const negatives = index.getNegativeById(EQ_ID);
      if (negatives === undefined || negatives.length === 0) return false;
      let eqBack = queue.eqBack;
      let eqBackLast = queue.eqBackLast;
      let addedWords = 0;
      for (let position = negatives.length - 1; position >= 0; position--) {
        const match = negatives[position];
        if (isNegatedRelation(match)) {
          const matchGoalness = index.getGoalness(match);
          const node = new LazyTransEqualityNode(
            context,
            false,
            formula,
            match,
            goalness < matchGoalness ? goalness : matchGoalness,
          );
          eqBack = cons(node, eqBack);
          if (eqBackLast === undefined) eqBackLast = node;
          addedWords += 41;
        }
      }
      if (addedWords > 0) {
        queue.nodeWords += addedWords;
        queue.eqBack = eqBack;
        queue.eqBackLast = eqBackLast;
      }
      return false;
    }
    if (!index.addTrans(formula)) return false;
    const leftHead = index.getHeadIdOfExpr(left);
    const rightHead = index.getHeadIdOfExpr(right);
    if (leftHead === -1 || rightHead === -1) return false;
    const leftLeft = index.getAllNegTransLeftById(leftHead);
    const leftRight = index.getAllNegTransLeftById(rightHead);
    const rightLeft = index.getAllNegTransRightById(leftHead);
    const rightRight = index.getAllNegTransRightById(rightHead);
    let eqBack = queue.eqBack;
    let eqBackLast = queue.eqBackLast;
    let nary = queue.nary;
    let addedWords = 0;
    if (leftLeft !== undefined) {
      for (let position = leftLeft.length - 1; position >= 0; position--) {
        const match = leftLeft[position];
        const mg = index.getGoalness(match);
        const node = new LazyTransEqualityNode(
          context,
          false,
          formula,
          match,
          goalness < mg ? goalness : mg,
        );
        addedWords += 41;
        if (node.priority === "arity_eq") {
          eqBack = cons(node, eqBack);
          if (eqBackLast === undefined) eqBackLast = node;
        } else {
          nary = cons(node, nary);
        }
      }
    }
    if (leftRight !== undefined) {
      for (let position = leftRight.length - 1; position >= 0; position--) {
        const match = leftRight[position];
        const mg = index.getGoalness(match);
        const node = new LazyTransEqualityNode(
          context,
          true,
          formula,
          match,
          goalness < mg ? goalness : mg,
        );
        addedWords += 41;
        if (node.priority === "arity_eq") {
          eqBack = cons(node, eqBack);
          if (eqBackLast === undefined) eqBackLast = node;
        } else {
          nary = cons(node, nary);
        }
      }
    }
    if (rightLeft !== undefined) {
      for (let position = rightLeft.length - 1; position >= 0; position--) {
        const match = rightLeft[position];
        const mg = index.getGoalness(match);
        const node = new LazyTransEqualityNode(
          context,
          true,
          formula,
          match,
          goalness < mg ? goalness : mg,
        );
        addedWords += 41;
        if (node.priority === "arity_eq") {
          eqBack = cons(node, eqBack);
          if (eqBackLast === undefined) eqBackLast = node;
        } else {
          nary = cons(node, nary);
        }
      }
    }
    if (rightRight !== undefined) {
      for (let position = rightRight.length - 1; position >= 0; position--) {
        const match = rightRight[position];
        const mg = index.getGoalness(match);
        const node = new LazyTransEqualityNode(
          context,
          false,
          formula,
          match,
          goalness < mg ? goalness : mg,
        );
        addedWords += 41;
        if (node.priority === "arity_eq") {
          eqBack = cons(node, eqBack);
          if (eqBackLast === undefined) eqBackLast = node;
        } else {
          nary = cons(node, nary);
        }
      }
    }
    if (addedWords > 0) {
      queue.nodeWords += addedWords;
      queue.eqBack = eqBack;
      queue.eqBackLast = eqBackLast;
      queue.nary = nary;
    }
    return false;
  }
  if (isRelation(formula) && relations.isTransitiveById(formula.symbolId)) {
    if (!index.addTrans(formula)) return false;
    const relationId = formula.symbolId;
    const leftHead = index.getHeadIdOfExpr(formula.args[0]);
    const rightHead = index.getHeadIdOfExpr(formula.args[1]);
    if (leftHead === -1 || rightHead === -1) return false;
    const isSymmetric = relations.isSymmetricById(relationId);
    const leftLeft = index.getNegTransLeftById(relationId, leftHead);
    const leftRight = isSymmetric ? index.getNegTransLeftById(relationId, rightHead) : undefined;
    const rightLeft = isSymmetric ? index.getNegTransRightById(relationId, leftHead) : undefined;
    const rightRight = index.getNegTransRightById(relationId, rightHead);
    let binary = queue.binary;
    let addedWords = 0;
    if (leftLeft !== undefined) {
      for (let position = leftLeft.length - 1; position >= 0; position--) {
        const match = leftLeft[position];
        binary = cons(
          makeTransNode(exprs, false, formula, goalness, match, index.getGoalness(match)),
          binary,
        );
        addedWords += 33;
      }
    }
    if (leftRight !== undefined) {
      for (let position = leftRight.length - 1; position >= 0; position--) {
        const match = leftRight[position];
        binary = cons(
          makeTransNode(exprs, true, formula, goalness, match, index.getGoalness(match)),
          binary,
        );
        addedWords += 33;
      }
    }
    if (rightLeft !== undefined) {
      for (let position = rightLeft.length - 1; position >= 0; position--) {
        const match = rightLeft[position];
        binary = cons(
          makeTransNode(exprs, true, formula, goalness, match, index.getGoalness(match)),
          binary,
        );
        addedWords += 33;
      }
    }
    if (rightRight !== undefined) {
      for (let position = rightRight.length - 1; position >= 0; position--) {
        const match = rightRight[position];
        binary = cons(
          makeTransNode(exprs, false, formula, goalness, match, index.getGoalness(match)),
          binary,
        );
        addedWords += 33;
      }
    }
    if (addedWords > 0) {
      queue.nodeWords += addedWords;
      queue.binary = binary;
    }
    return false;
  }
  if (!isNegatedRelation(formula)) return false;
  const atom = formula.args[0];
  const relationId = atom.symbolId;
  if (!relations.isTransitiveById(relationId)) return false;
  index.addNegTrans(formula);
  const leftHead = index.getHeadIdOfExpr(atom.args[0]);
  const rightHead = index.getHeadIdOfExpr(atom.args[1]);
  if (leftHead === -1 || rightHead === -1) return false;
  const isSymmetric = relations.isSymmetricById(relationId);
  let eqBack = queue.eqBack;
  let eqBackLast = queue.eqBackLast;
  let binary = queue.binary;
  let nary = queue.nary;
  let addedWords = 0;
  if (relationId !== EQ_ID) {
    const eqRightRight = index.getTransRightById(EQ_ID, rightHead);
    if (eqRightRight !== undefined) {
      for (let position = 0; position < eqRightRight.length; position++) {
        const match = eqRightRight[position];
        nary = cons(
          makeTransEqualityNode(context, false, match, index.getGoalness(match), formula, goalness),
          nary,
        );
        addedWords += 41;
      }
    }
    const eqLeftRight = index.getTransLeftById(EQ_ID, rightHead);
    if (eqLeftRight !== undefined) {
      for (let position = 0; position < eqLeftRight.length; position++) {
        const match = eqLeftRight[position];
        nary = cons(
          makeTransEqualityNode(context, true, match, index.getGoalness(match), formula, goalness),
          nary,
        );
        addedWords += 41;
      }
    }
    const eqRightLeft = index.getTransRightById(EQ_ID, leftHead);
    if (eqRightLeft !== undefined) {
      for (let position = 0; position < eqRightLeft.length; position++) {
        const match = eqRightLeft[position];
        nary = cons(
          makeTransEqualityNode(context, true, match, index.getGoalness(match), formula, goalness),
          nary,
        );
        addedWords += 41;
      }
    }
    const eqLeftLeft = index.getTransLeftById(EQ_ID, leftHead);
    if (eqLeftLeft !== undefined) {
      for (let position = 0; position < eqLeftLeft.length; position++) {
        const match = eqLeftLeft[position];
        nary = cons(
          makeTransEqualityNode(context, false, match, index.getGoalness(match), formula, goalness),
          nary,
        );
        addedWords += 41;
      }
    }
  }
  const isEqRel = relationId === EQ_ID;
  const relLeftLeft = index.getTransLeftById(relationId, leftHead);
  if (relLeftLeft !== undefined) {
    for (let position = relLeftLeft.length - 1; position >= 0; position--) {
      const match = relLeftLeft[position];
      const node = makeTransNode(exprs, false, match, index.getGoalness(match), formula, goalness);
      addedWords += 33;
      if (isEqRel) {
        eqBack = cons(node, eqBack);
        if (eqBackLast === undefined) eqBackLast = node;
      } else {
        binary = cons(node, binary);
      }
    }
  }
  if (isSymmetric) {
    const relRightLeft = index.getTransRightById(relationId, leftHead);
    if (relRightLeft !== undefined) {
      for (let position = relRightLeft.length - 1; position >= 0; position--) {
        const match = relRightLeft[position];
        const node = makeTransNode(exprs, true, match, index.getGoalness(match), formula, goalness);
        addedWords += 33;
        if (isEqRel) {
          eqBack = cons(node, eqBack);
          if (eqBackLast === undefined) eqBackLast = node;
        } else {
          binary = cons(node, binary);
        }
      }
    }
    const relLeftRight = index.getTransLeftById(relationId, rightHead);
    if (relLeftRight !== undefined) {
      for (let position = relLeftRight.length - 1; position >= 0; position--) {
        const match = relLeftRight[position];
        const node = makeTransNode(exprs, true, match, index.getGoalness(match), formula, goalness);
        addedWords += 33;
        if (isEqRel) {
          eqBack = cons(node, eqBack);
          if (eqBackLast === undefined) eqBackLast = node;
        } else {
          binary = cons(node, binary);
        }
      }
    }
  }
  const relRightRight = index.getTransRightById(relationId, rightHead);
  if (relRightRight !== undefined) {
    for (let position = relRightRight.length - 1; position >= 0; position--) {
      const match = relRightRight[position];
      const node = makeTransNode(exprs, false, match, index.getGoalness(match), formula, goalness);
      addedWords += 33;
      if (isEqRel) {
        eqBack = cons(node, eqBack);
        if (eqBackLast === undefined) eqBackLast = node;
      } else {
        binary = cons(node, binary);
      }
    }
  }
  if (addedWords > 0) {
    queue.nodeWords += addedWords;
    queue.eqBack = eqBack;
    queue.eqBackLast = eqBackLast;
    queue.binary = binary;
    queue.nary = nary;
  }
  return false;
};

export const addSymmetricMatches: SearchRule = (context, queue, formula, goalness) => {
  const atom = formula.kind === "not" ? formula.args[0] : formula;
  if (atom.kind !== "app" || atom.args.length !== 2 || atom.symbolId === EQ_ID) return false;
  if (!context.relations.isSymmetricById(atom.symbolId)) return false;
  const index = context.index;
  const exprs = context.exprs;
  if (formula.kind === "not") {
    const matches = index.getPositiveById(atom.symbolId);
    if (matches === undefined || matches.length === 0) return false;
    for (let position = matches.length - 1; position >= 0; position--) {
      const match = matches[position];
      const node = createNotEquivNode(
        exprs,
        true,
        match,
        index.getGoalness(match),
        formula,
        goalness,
      );
      if (node !== undefined) insertNode(queue, node);
    }
    return false;
  }
  const matches = index.getNegativeById(atom.symbolId);
  if (matches === undefined || matches.length === 0) return false;
  for (let position = matches.length - 1; position >= 0; position--) {
    const match = matches[position];
    const node = createNotEquivNode(
      exprs,
      true,
      formula,
      goalness,
      match,
      index.getGoalness(match),
    );
    if (node !== undefined) insertNode(queue, node);
  }
  return false;
};

export const addMatches: SearchRule = (context, queue, formula, goalness) => {
  const atom = formula.kind === "not" ? formula.args[0] : formula;
  if (atom.kind !== "app" || atom.symbolId === EQ_ID) return false;
  const index = context.index;
  const exprs = context.exprs;
  if (formula.kind === "not") {
    const matches = index.getPositiveById(atom.symbolId);
    if (matches === undefined || matches.length === 0) return true;
    for (let position = matches.length - 1; position >= 0; position--) {
      const match = matches[position];
      const node = createNotEquivNode(
        exprs,
        false,
        match,
        index.getGoalness(match),
        formula,
        goalness,
      );
      if (node !== undefined) insertNode(queue, node);
    }
    return true;
  }
  const matches = index.getNegativeById(atom.symbolId);
  if (matches === undefined || matches.length === 0) return true;
  for (let position = matches.length - 1; position >= 0; position--) {
    const match = matches[position];
    const node = createNotEquivNode(
      exprs,
      false,
      formula,
      goalness,
      match,
      index.getGoalness(match),
    );
    if (node !== undefined) insertNode(queue, node);
  }
  return true;
};
