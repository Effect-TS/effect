import {
  type AstManager,
  FAMILY_ARITH,
  FAMILY_ARRAY,
  FAMILY_BASIC,
  FAMILY_BV,
  FAMILY_FPA,
  FAMILY_LABEL,
  FAMILY_MODEL_VALUE,
  FAMILY_USER,
  OP_ADD,
  OP_AND,
  OP_DIV,
  OP_EQ,
  OP_GE,
  OP_IDIV,
  OP_IMPLIES,
  OP_ITE,
  OP_LE,
  OP_MOD,
  OP_MUL,
  OP_NOT,
  OP_OR,
  OP_REM,
  OP_SELECT,
  OP_STORE,
  OP_XOR,
  SORT_INT,
  SORT_REAL,
} from "./ast";
import { Rational } from "./rational";

export interface StaticFeatures {
  isCnf: boolean;
  numClauses: number;
  numBinClauses: number;
  numUnits: number;
  numQuantifiers: number;
  numQuantifiersWithPatterns: number;
  numBoolConstants: number;
  maxIteTreeDepth: number;
  numIteTerms: number;
  numUninterpretedConstants: number;
  numUninterpretedFunctions: number;
  hasRational: boolean;
  hasInt: boolean;
  hasReal: boolean;
  hasBv: boolean;
  hasFpa: boolean;
  hasArrays: boolean;
  hasExtArrays: boolean;
  arithKSum: Rational;
  numArithTerms: number;
  numArithEqs: number;
  numArithIneqs: number;
  numDiffTerms: number;
  numDiffEqs: number;
  numDiffIneqs: number;
  numNonLinear: number;
  numTheories: number;
}

const MINUS_ONE = Rational.of(-1n);
const GATE_OP_MASK =
  (1 << OP_ITE) | (1 << OP_AND) | (1 << OP_OR) | (1 << OP_XOR) | (1 << OP_IMPLIES) | (1 << OP_EQ);
const BUILTIN_FAMILY_MASK =
  (1 << FAMILY_BASIC) | (1 << FAMILY_USER) | (1 << FAMILY_MODEL_VALUE) | (1 << FAMILY_LABEL);

const NODE_PRE_PROCESSED = 1;
const NODE_POST_PROCESSED = 2;

const isDivOp = (op: number) => op === OP_DIV || op === OP_IDIV || op === OP_REM || op === OP_MOD;

export const isDense = (features: StaticFeatures) =>
  features.numUninterpretedConstants < 1000 &&
  features.numArithEqs + features.numArithIneqs > features.numUninterpretedConstants * 9;

export const collectStaticFeatures = (
  manager: AstManager,
  formulas: readonly number[],
): StaticFeatures => {
  const features = {
    isCnf: true,
    numClauses: 0,
    numBinClauses: 0,
    numUnits: 0,
    numQuantifiers: 0,
    numQuantifiersWithPatterns: 0,
    numBoolConstants: 0,
    maxIteTreeDepth: 0,
    numIteTerms: 0,
    numUninterpretedConstants: 0,
    numUninterpretedFunctions: 0,
    hasRational: false,
    hasInt: false,
    hasReal: false,
    hasBv: false,
    hasFpa: false,
    hasArrays: false,
    hasExtArrays: false,
    arithKSum: Rational.zero,
    numArithTerms: 0,
    numArithEqs: 0,
    numArithIneqs: 0,
    numDiffTerms: 0,
    numDiffEqs: 0,
    numDiffIneqs: 0,
    numNonLinear: 0,
  };
  let theoryMask = 0;
  let numTheories = 0;
  const markTheory = (family: number) => {
    const bit = 1 << family;
    if ((BUILTIN_FAMILY_MASK & bit) === 0 && (theoryMask & bit) === 0) {
      theoryMask |= bit;
      numTheories++;
    }
  };
  const isArithExpr = (expr: number) =>
    manager.isApp(expr) && manager.getFamily(expr) === FAMILY_ARITH;
  const isIte = (expr: number) => manager.getOp(expr) === OP_ITE;
  const isBinary = (expr: number, op: number) =>
    manager.getOp(expr) === op && manager.getNumArgs(expr) === 2;
  const isGate = (expr: number) => {
    if (!manager.isApp(expr) || manager.getFamily(expr) !== FAMILY_BASIC) return false;
    const op = manager.getOp(expr);
    return op >= 0 && op < 32 && (GATE_OP_MASK & (1 << op)) !== 0;
  };
  const accNum = (value: Rational) => {
    features.arithKSum = features.arithKSum.add(value.abs());
  };
  const accNumeral = (expr: number) => {
    if (manager.isNumeral(expr)) accNum(manager.getRationalValue(expr));
  };
  const getDiffTermConstant = (expr: number) => {
    if (!isArithExpr(expr)) return Rational.zero;
    if (manager.isNumeral(expr)) return manager.getRationalValue(expr);
    if (!isBinary(expr, OP_ADD)) return undefined;
    const constant = manager.getArg(expr, 0);
    const term = manager.getArg(expr, 1);
    return manager.isNumeral(constant) && !isArithExpr(term) && !isIte(term)
      ? manager.getRationalValue(constant)
      : undefined;
  };
  const isMinusOneTimes = (term: number, other: number) => {
    if (isArithExpr(other) || !isBinary(term, OP_MUL)) return false;
    const coefficient = manager.getArg(term, 0);
    const factor = manager.getArg(term, 1);
    return (
      manager.isNumeral(coefficient) &&
      manager.getRationalValue(coefficient).equals(MINUS_ONE) &&
      !isArithExpr(factor) &&
      !isIte(factor)
    );
  };
  const isDiffAtom = (expr: number) => {
    const lhs = manager.getArg(expr, 0);
    const rhs = manager.getArg(expr, 1);
    if (!isArithExpr(lhs) && !isArithExpr(rhs) && !isIte(lhs) && !isIte(rhs)) return true;
    if (!manager.isNumeral(rhs)) return false;
    if (!isArithExpr(lhs) && !isIte(lhs)) return true;
    if (!isBinary(lhs, OP_ADD)) return false;
    const first = manager.getArg(lhs, 0);
    const second = manager.getArg(lhs, 1);
    return isMinusOneTimes(second, first) || isMinusOneTimes(first, second);
  };
  const countArithTerm = (expr: number) => {
    features.numArithTerms++;
    const constant = getDiffTermConstant(expr);
    if (constant === undefined) return;
    features.numDiffTerms++;
    accNum(constant);
  };
  const updateSort = (sort: number) => {
    const family = manager.getSortFamily(sort);
    markTheory(family);
    features.hasInt ||= sort === SORT_INT;
    features.hasReal ||= sort === SORT_REAL;
    features.hasBv ||= family === FAMILY_BV;
    features.hasFpa ||= family === FAMILY_FPA;
    if (family !== FAMILY_ARRAY) return;
    features.hasArrays = true;
    const params = manager.getSortParameters(sort);
    for (let index = 0; index < params.length; index++) updateSort(params[index]);
  };
  const sorts = manager.sorts;
  const seenDecls = new Uint8Array(manager.funcDecls.length);
  const update = (expr: number) => {
    const sort = sorts[expr];
    updateSort(sort);
    const isApp = manager.isApp(expr);
    const op = manager.getOp(expr);
    const family = manager.getFamily(expr);
    const isBool = manager.isBool(expr);
    const isExprGate =
      isApp && family === FAMILY_BASIC && op >= 0 && op < 32 && (GATE_OP_MASK & (1 << op)) !== 0;
    if (isExprGate) features.isCnf = false;
    if (op === OP_ITE && !isBool) {
      features.numIteTerms++;
      const thenArg = manager.getArg(expr, 1);
      accNumeral(thenArg);
      if (manager.getSortFamily(sorts[thenArg]) === FAMILY_ARITH) countArithTerm(thenArg);
      const elseArg = manager.getArg(expr, 2);
      accNumeral(elseArg);
      if (manager.getSortFamily(sorts[elseArg]) === FAMILY_ARITH) countArithTerm(elseArg);
    }
    const numArgs = isApp ? manager.getNumArgs(expr) : 0;
    if (isBool && isApp && numArgs === 0) features.numBoolConstants++;
    features.hasExtArrays ||=
      manager.getSortFamily(sort) === FAMILY_ARRAY && op !== OP_SELECT && op !== OP_STORE;
    if (!isApp) {
      features.numQuantifiers++;
      if (manager.getQuantifier(expr).patterns.length > 0) features.numQuantifiersWithPatterns++;
      return;
    }
    if (family === FAMILY_ARITH && (op === OP_LE || op === OP_GE)) {
      features.numArithIneqs++;
      if (isDiffAtom(expr)) features.numDiffIneqs++;
      accNumeral(manager.getArg(expr, 1));
    }
    if (manager.isNumeral(expr) && !manager.getRationalValue(expr).isInt())
      features.hasRational = true;
    if (op === OP_EQ && manager.isNumeral(manager.getArg(expr, 1))) {
      accNumeral(manager.getArg(expr, 1));
      features.numArithEqs++;
      if (isDiffAtom(expr)) features.numDiffEqs++;
    }
    markTheory(family);
    if (
      family === FAMILY_ARITH &&
      op === OP_MUL &&
      (!manager.isNumeral(manager.getArg(expr, 0)) || numArgs > 2)
    )
      features.numNonLinear++;
    if (family === FAMILY_ARITH && isDivOp(op)) {
      const divisor = manager.getArg(expr, 1);
      if (!manager.isNumeral(divisor) || manager.getRationalValue(divisor).isZero()) {
        features.numUninterpretedFunctions++;
        features.numNonLinear++;
      }
    }
    if (family === FAMILY_USER && numArgs === 0) features.numUninterpretedConstants++;
    if (family === FAMILY_USER && numArgs > 0) {
      const decl = manager.decls[expr];
      if (seenDecls[decl] === 0) {
        seenDecls[decl] = 1;
        features.numUninterpretedFunctions++;
      }
    }
    if (isExprGate || family === FAMILY_ARITH) return;
    for (let index = 0; index < numArgs; index++) {
      const arg = manager.getArg(expr, index);
      if (manager.getSortFamily(sorts[arg]) === FAMILY_ARITH) countArithTerm(arg);
    }
  };
  const stripNot = (expr: number) =>
    manager.getOp(expr) === OP_NOT ? manager.getArg(expr, 0) : expr;
  const nodeStates = new Uint8Array(sorts.length);
  let iteDepths: Int32Array | undefined;
  const todo: number[] = [];
  const preProcess = (expr: number) => {
    const state = nodeStates[expr];
    if (state !== 0) return true;
    nodeStates[expr] = NODE_PRE_PROCESSED;
    if (manager.isVar(expr)) {
      nodeStates[expr] = NODE_PRE_PROCESSED | NODE_POST_PROCESSED;
      return true;
    }
    update(expr);
    if (!manager.isApp(expr)) {
      const body = manager.getQuantifier(expr).body;
      if ((nodeStates[body] & NODE_POST_PROCESSED) !== 0) return true;
      todo.push(body * 2);
      return false;
    }
    const iteBit = isIte(expr) ? 1 : 0;
    let isAllProcessed = true;
    const numArgs = manager.getNumArgs(expr);
    for (let index = 0; index < numArgs; index++) {
      const child = stripNot(manager.getArg(expr, index));
      if ((nodeStates[child] & NODE_POST_PROCESSED) !== 0) continue;
      todo.push(child * 2 + iteBit);
      isAllProcessed = false;
    }
    return isAllProcessed;
  };
  const postProcess = (expr: number, isIteContext: boolean) => {
    if ((nodeStates[expr] & NODE_POST_PROCESSED) !== 0) return;
    nodeStates[expr] |= NODE_POST_PROCESSED;
    if (!manager.isApp(expr) || !isIte(expr)) return;
    iteDepths ??= new Int32Array(sorts.length);
    let maxChild = 0;
    const numArgs = manager.getNumArgs(expr);
    for (let index = 0; index < numArgs; index++) {
      const childDepth = iteDepths[stripNot(manager.getArg(expr, index))];
      if (childDepth > maxChild) maxChild = childDepth;
    }
    const depth = maxChild + 1;
    if (!isIteContext && depth > features.maxIteTreeDepth) features.maxIteTreeDepth = depth;
    iteDepths[expr] = depth;
  };
  const processAll = () => {
    while (todo.length > 0) {
      const packed = todo[todo.length - 1];
      const expr = Math.floor(packed / 2);
      if ((nodeStates[expr] & NODE_POST_PROCESSED) !== 0) {
        todo.pop();
        continue;
      }
      if (!preProcess(expr)) continue;
      postProcess(expr, (packed & 1) !== 0);
      todo.pop();
    }
  };
  for (let rootIndex = 0; rootIndex < formulas.length; rootIndex++) {
    const root = formulas[rootIndex];
    if ((nodeStates[root] & NODE_POST_PROCESSED) !== 0) continue;
    if (manager.getOp(root) === OP_OR) {
      nodeStates[root] |= NODE_POST_PROCESSED;
      features.numClauses++;
      const numArgs = manager.getNumArgs(root);
      if (numArgs === 2) features.numBinClauses++;
      for (let index = 0; index < numArgs; index++) {
        todo.push(stripNot(manager.getArg(root, index)) * 2);
        processAll();
      }
      continue;
    }
    if (!isGate(root)) {
      features.numUnits++;
      features.numClauses++;
    }
    todo.push(root * 2);
    processAll();
  }
  return { ...features, numTheories };
};
