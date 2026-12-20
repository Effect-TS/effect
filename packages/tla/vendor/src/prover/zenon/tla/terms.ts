import { TlaZenonError } from "../../../errors";
import {
  EQ_ID,
  FAPPLY_ID,
  IN_ID,
  isApp,
  isRelation,
  type Expr,
  type Expressions,
  type RelationExpr,
} from "../expr";
import type { Index } from "../index-table";
import type { Node, Priority } from "../node";
import { makeRule, type Rule } from "../proof";

export type Item = Node | "stop";

export const SET_CONSTRUCTORS = new Set([
  "TLA.emptyset",
  "TLA.upair",
  "TLA.addElt",
  "TLA.set",
  "TLA.infinity",
  "TLA.SUBSET",
  "TLA.UNION",
  "TLA.INTER",
  "TLA.cup",
  "TLA.cap",
  "TLA.setminus",
  "TLA.subsetOf",
  "TLA.setOfAll",
  "TLA.FuncSet",
  "TLA.DOMAIN",
  "TLA.Product",
  "arith.N",
  "arith.Z",
  "arith.R",
  "arith.natrange",
  "arith.intrange",
  "TLA.Seq",
  "TLA.recordset",
]);

export const FUNCTION_CONSTRUCTORS = new Set(["TLA.Fcn", "TLA.except", "TLA.oneArg", "TLA.extend"]);

export const isVariable = (expression: Expr, name: string) =>
  expression.kind === "var" && expression.symbol === name;

export const isConstructor = (constructors: ReadonlySet<string>, expression: Expr) =>
  (expression.kind === "var" || expression.kind === "app") && constructors.has(expression.symbol);

export const isNotEquiv = (expression: Expr) => isApp(expression, "$notequiv");

const isString = (expression: Expr) => isApp(expression, "$string");

export const equal = (exprs: Expressions, left: Expr, right: Expr) =>
  exprs.eapp2ById("=", EQ_ID, left, right);

export const member = (exprs: Expressions, element: Expr, set: Expr) =>
  exprs.eapp2ById("TLA.in", IN_ID, element, set);

export const fapply = (exprs: Expressions, fcn: Expr, argument: Expr) =>
  exprs.eapp2ById("TLA.fapply", FAPPLY_ID, fcn, argument);

export const domain = (exprs: Expressions, fcn: Expr) => exprs.eapp1("TLA.DOMAIN", fcn);

export const getBranches = (formulas: Expr[]) => formulas.map((formula) => [formula]);

export const makeNatural = (exprs: Expressions, count: number) => {
  let result: Expr = exprs.evar("0");
  for (let index = 0; index < count; index++)
    result = fapply(exprs, exprs.evar("TLA.Succ"), result);
  return result;
};

export const isTriviallyNotIn = (element: Expr, set: Expr) =>
  isString(element) &&
  isApp(set, "TLA.set") &&
  set.args.every((inner) => isString(inner) && inner !== element);

export const getPairs = (args: Expr[]) => {
  const pairs: [Expr, Expr][] = [];
  for (let index = 0; index + 1 < args.length; index += 2)
    pairs.push([args[index], args[index + 1]]);
  return pairs;
};

export interface TlaContext {
  index: Index;
  exprs: Expressions;
}

export interface Literal {
  context: TlaContext;
  formula: Expr;
  goalness: number;
  isNegated: boolean;
  atom: Expr;
  relation: RelationExpr | undefined;
}

export const getLiteral = (context: TlaContext, formula: Expr, goalness: number): Literal => {
  const atom = formula.kind === "not" ? formula.args[0] : formula;
  return {
    context,
    formula,
    goalness,
    isNegated: formula.kind === "not",
    atom,
    relation: isRelation(atom) ? atom : undefined,
  };
};

export const makeExtensionNode = (
  literal: Literal,
  priority: Priority,
  rule: Rule,
  branches: Expr[][],
): Node[] => [
  {
    conclusions: [literal.formula],
    rule,
    priority,
    goalness: literal.goalness,
    branches,
  },
];

export const makeInstanceNode = (
  literal: Literal,
  priority: Priority,
  quantified: Expr,
  term: Expr,
): Node[] => {
  const exprs = literal.context.exprs;
  const goalness = literal.goalness;
  if (quantified.kind === "all")
    return [
      {
        conclusions: [quantified],
        rule: makeRule("all", [quantified, term]),
        priority,
        goalness,
        branches: [[exprs.substitute([[quantified.args[0], term]], quantified.args[1])]],
      },
    ];
  if (quantified.kind === "ex") {
    const negated = exprs.enot(quantified);
    return [
      {
        conclusions: [negated],
        rule: makeRule("not_ex", [negated, term]),
        priority,
        goalness,
        branches: [
          [exprs.substitute([[quantified.args[0], term]], exprs.enot(quantified.args[1]))],
        ],
      },
    ];
  }
  throw new TlaZenonError("Zenon: instantiating a formula that isn't quantified");
};
