import { SmtUnsupportedError } from "../../../errors";
import { mkArrayApp } from "./array-decl-plugin";
import {
  type AstManager,
  OP_AND,
  OP_ARRAY_MAP,
  OP_AS_ARRAY,
  OP_CONST_ARRAY,
  OP_EQ,
  OP_ITE,
  OP_OR,
  OP_SELECT,
  OP_STORE,
  QUANTIFIER_FORALL,
  SORT_SIZE_INFINITE,
  SORT_SIZE_VERY_BIG,
  SORT_BOOL,
} from "./ast";
import { isAstLess } from "./ast-lt";
import { mkNot } from "./ast-util";
import { L_FALSE, L_TRUE, L_UNDEF } from "./lbool";
import type { ProtoModel } from "./proto-model";
import { InvVarShifter, type Rewrite, VarShifter } from "./rewriter-tpl";
import { getFreeVarSorts, VarSubst } from "./var-subst";

const MAX_SQUASH_ROUNDS = 10;

const addStore = (
  manager: AstManager,
  numIndices: number,
  condition: number,
  value: number,
  stores: number[][],
) => {
  const store = Array.from({ length: numIndices + 1 }, () => -1);
  const isNegated = manager.isBool(value) && manager.isNot(condition);
  const eqs = [isNegated ? manager.getArg(condition, 0) : condition];
  for (let index = 0; index < eqs.length; index++) {
    const eq = eqs[index];
    if (manager.getOp(eq) === OP_AND) {
      manager.pushArgs(eq, eqs);
      continue;
    }
    if (manager.getOp(eq) !== OP_EQ) return false;
    const isSwapped = manager.isVar(manager.getArg(eq, 1));
    const left = manager.getArg(eq, isSwapped ? 1 : 0);
    const right = manager.getArg(eq, isSwapped ? 0 : 1);
    if (!manager.isVar(left) || !manager.isGroundApp(right)) return false;
    if (manager.values[left] >= numIndices) return false;
    const position = numIndices - manager.values[left] - 1;
    if (store[position] !== -1 && store[position] !== right) return false;
    store[position] = right;
  }
  if (store.indexOf(-1) < numIndices) return false;
  store[numIndices] = isNegated ? mkNot(manager, value) : value;
  stores.push(store);
  return true;
};

const isSameIndex = (first: number[], second: number[], numIndices: number) => {
  for (let index = 0; index < numIndices; index++) if (first[index] !== second[index]) return false;
  return true;
};

const getFirstStore = (stores: number[][], store: number, numIndices: number) => {
  let first = 0;
  while (!isSameIndex(stores[first], stores[store], numIndices)) first++;
  return first;
};

const isIndexSetExact = (
  manager: AstManager,
  sorts: number[],
  stores: number[][],
  start: number,
  elseExpr: number,
  model: ProtoModel,
) => {
  const numIndices = sorts.length;
  let hasMisread = false;
  for (let store = start; store < stores.length; store++)
    if (stores[store][numIndices] === elseExpr) hasMisread = true;
  if (!hasMisread) return true;
  let numPoints = 1n;
  for (let index = 0; index < numIndices; index++) {
    const universe = model.getUniverse(sorts[index]);
    const size =
      universe === undefined ? manager.getSortSize(sorts[index]) : BigInt(universe.length);
    if (size < 0n) return false;
    numPoints *= size;
  }
  let numCovered = 0n;
  for (let store = 0; store < stores.length; store++) {
    for (let index = 0; index < numIndices; index++)
      if (!manager.isUniqueValue(stores[store][index])) return false;
    if (getFirstStore(stores, store, numIndices) === store) numCovered++;
  }
  if (numCovered < numPoints) return false;
  for (let point = start; point < stores.length; point++) {
    if (getFirstStore(stores, point, numIndices) !== point) continue;
    let numHolding = 0;
    for (let store = start; store < stores.length; store++)
      if (
        (stores[store][numIndices] === manager.trueExpr) ===
        isSameIndex(stores[store], stores[point], numIndices)
      )
        numHolding++;
    const isTrue =
      elseExpr === manager.trueExpr ? numHolding === stores.length - start : numHolding > 0;
    if (isTrue !== (stores[point][numIndices] === manager.trueExpr)) return false;
  }
  return true;
};

export const hasIndexSet = (
  manager: AstManager,
  lambda: number,
  stores: number[][],
  model: ProtoModel,
) => {
  const sorts = manager.getQuantifier(lambda).sorts;
  const body = manager.getQuantifier(lambda).body;
  const op = manager.getOp(body);
  if (!manager.isGroundApp(body) && (op === OP_OR || op === OP_AND)) {
    const start = stores.length;
    for (let index = 0; index < manager.getNumArgs(body); index++)
      if (!addStore(manager, sorts.length, manager.getArg(body, index), manager.trueExpr, stores))
        return undefined;
    const elseValue = op === OP_OR ? manager.falseExpr : manager.trueExpr;
    // Deviation from Z3: has_index_set misreads a negated equality in an or and an equality in an and, so the port keeps such a lambda unless the stores give its value at every index.
    return isIndexSetExact(manager, sorts, stores, start, elseValue, model) ? elseValue : undefined;
  }
  let elseExpr = body;
  while (
    !manager.isGroundApp(elseExpr) &&
    manager.getOp(elseExpr) === OP_ITE &&
    manager.isGroundApp(manager.getArg(elseExpr, 1))
  ) {
    const [condition, value, rest] = manager.getArgs(elseExpr);
    if (!addStore(manager, sorts.length, condition, value, stores)) return undefined;
    elseExpr = rest;
  }
  return manager.isGroundApp(elseExpr) ? elseExpr : undefined;
};

export class ArrayRewriter {
  constructor(
    private manager: AstManager,
    private isSortingStore = false,
    private isExpandingSelectStores = false,
    private isExpandingSelectItes = false,
  ) {}

  private isOp(expr: number, op: number) {
    return this.manager.getOp(expr) === op;
  }

  private mkApp(op: number, args: number[], parameters: number[] = []) {
    return mkArrayApp(this.manager, op, args, parameters);
  }

  private compareArgs(count: number, first: number, firstStart: number, second: number[]) {
    const manager = this.manager;
    for (let index = 0; index < count; index++) {
      const left = manager.getArg(first, firstStart + index);
      const right = second[index];
      if (left === right) continue;
      return manager.areDistinct(left, right) ? L_FALSE : L_UNDEF;
    }
    return L_TRUE;
  }

  mkAppCore(op: number, args: number[]): number | Rewrite | undefined {
    if (op === OP_SELECT) return this.mkSelectCore(args);
    if (op === OP_STORE) return this.mkStoreCore(args);
    return undefined;
  }

  private mkStoreCore(args: number[]): number | Rewrite | undefined {
    const manager = this.manager;
    const array = args[0];
    const indices = args.slice(1, -1);
    if (this.isOp(array, OP_STORE)) {
      const comparison = this.compareArgs(indices.length, array, 1, indices);
      if (comparison === L_TRUE)
        return this.mkApp(OP_STORE, [manager.getArg(array, 0), ...args.slice(1)]);
      if (comparison === L_FALSE) {
        if (this.isSortingStore && this.isLexLess(indices, manager.getArgs(array).slice(1))) {
          const nested = this.mkApp(OP_STORE, [manager.getArg(array, 0), ...args.slice(1)]);
          return {
            expr: this.mkApp(OP_STORE, [nested, ...manager.getArgs(array).slice(1)]),
            depth: 2,
          };
        }
        const squashed = this.squashStore(args);
        if (squashed !== undefined) return { expr: squashed, depth: 2 };
      }
    }
    const value = args[args.length - 1];
    if (this.isOp(array, OP_CONST_ARRAY) && manager.getArg(array, 0) === value) return array;
    if (this.isOp(value, OP_SELECT) && this.compareArgs(args.length - 1, value, 0, args) === L_TRUE)
      return array;
    return undefined;
  }

  private isLexLess(first: number[], second: number[]) {
    const index = first.findIndex((arg, position) => arg !== second[position]);
    return index !== -1 && isAstLess(this.manager, first[index], second[index]);
  }

  private squashStore(args: number[]) {
    const manager = this.manager;
    const parents: number[] = [];
    const indices = args.slice(1, -1);
    let array = args[0];
    for (let rounds = 0; this.isOp(array, OP_STORE) && rounds < MAX_SQUASH_ROUNDS; rounds++) {
      const comparison = this.compareArgs(indices.length, array, 1, indices);
      if (comparison === L_UNDEF) return undefined;
      if (comparison === L_FALSE) {
        parents.push(array);
        array = manager.getArg(array, 0);
        continue;
      }
      let result = manager.getArg(array, 0);
      for (let index = parents.length - 1; index >= 0; index--)
        result = this.mkApp(OP_STORE, [result, ...manager.getArgs(parents[index]).slice(1)]);
      return this.mkApp(OP_STORE, [result, ...args.slice(1)]);
    }
    return undefined;
  }

  private mkSelectSameStore(args: number[]): number | Rewrite | undefined {
    const manager = this.manager;
    const indices = args.slice(1);
    let array = args[0];
    for (;;) {
      if (this.isOp(array, OP_STORE)) {
        const comparison = this.compareArgs(indices.length, array, 1, indices);
        if (comparison === L_TRUE) return manager.getArg(array, indices.length + 1);
        if (comparison === L_UNDEF) return undefined;
        array = manager.getArg(array, 0);
        continue;
      }
      if (this.isOp(array, OP_CONST_ARRAY)) return manager.getArg(array, 0);
      if (manager.isLambda(array))
        return { expr: this.betaReduce(array, indices), depth: Infinity };
      if (this.isOp(array, OP_ARRAY_MAP)) {
        const decl = manager.funcDecls[manager.decls[array]].parameters[0];
        const selects = manager.mapArgs(array, (arg) => this.mkApp(OP_SELECT, [arg, ...indices]));
        const range = manager.getArrayRange(manager.sorts[array]);
        return { expr: manager.mkApp(decl, selects, range), depth: 2 };
      }
      if (this.isOp(array, OP_AS_ARRAY)) {
        const decl = manager.funcDecls[manager.decls[array]].parameters[0];
        return { expr: manager.mkApp(decl, indices, manager.funcDecls[decl].range), depth: 1 };
      }
      return undefined;
    }
  }

  private betaReduce(lambda: number, indices: number[]) {
    const manager = this.manager;
    const count = indices.length;
    const shifter = new VarShifter(manager);
    const shifted = indices.map((index) => shifter.shift(index, 0, count, 0));
    shifter.release();
    const subst = new VarSubst(manager, true);
    const substituted = subst.apply(manager.getQuantifier(lambda).body, shifted);
    subst.release();
    for (const index of shifted) manager.decRef(index);
    const invShifter = new InvVarShifter(manager);
    const result = invShifter.shift(substituted, count);
    invShifter.release();
    manager.decRef(substituted);
    manager.releaseLater(result);
    return result;
  }

  mkLambdaCore(lambda: number, body: number) {
    const manager = this.manager;
    const count = manager.getQuantifier(lambda).sorts.length;
    if (!this.isOp(body, OP_SELECT) || manager.getNumArgs(body) !== count + 1) return -1;
    for (let index = 0; index < count; index++) {
      const arg = manager.getArg(body, index + 1);
      if (!manager.isVar(arg) || manager.values[arg] !== count - 1 - index) return -1;
    }
    const array = manager.getArg(body, 0);
    if (getFreeVarSorts(manager, array, count).some((sort) => sort !== undefined)) return -1;
    const shifter = new InvVarShifter(manager);
    const result = shifter.shift(array, count);
    shifter.release();
    manager.releaseLater(result);
    return result;
  }

  private mkSelectCore(args: number[]): number | Rewrite | undefined {
    const manager = this.manager;
    const sameStore = this.mkSelectSameStore(args);
    if (sameStore !== undefined) return sameStore;
    const indices = args.slice(1);
    const array = args[0];
    if (this.isOp(array, OP_STORE)) {
      const comparison = this.compareArgs(indices.length, array, 1, indices);
      if (comparison === L_FALSE) {
        let base = manager.getArg(array, 0);
        while (
          this.isOp(base, OP_STORE) &&
          this.compareArgs(indices.length, base, 1, indices) === L_FALSE
        )
          base = manager.getArg(base, 0);
        return { expr: this.mkApp(OP_SELECT, [base, ...indices]), depth: 1 };
      }
      const base = manager.getArg(array, 0);
      const areValues = indices.every(
        (index, position) =>
          manager.isValue(index) && manager.isValue(manager.getArg(array, position + 1)),
      );
      if (
        !this.isOp(base, OP_CONST_ARRAY) &&
        !areValues &&
        !(this.isExpandingSelectStores && manager.getRefCount(base) === 1)
      )
        return undefined;
      const selectBase = this.mkApp(OP_SELECT, [base, ...indices]);
      const value = manager.getArg(array, indices.length + 1);
      const eqs = indices.map((index, position) =>
        manager.mkEq(manager.getArg(array, position + 1), index),
      );
      const condition = eqs.length === 1 ? eqs[0] : manager.mkApp(OP_AND, eqs, SORT_BOOL);
      return {
        expr: manager.mkApp(OP_ITE, [condition, value, selectBase], manager.sorts[value]),
        depth: eqs.length === 1 ? 2 : 3,
      };
    }
    if (this.isOp(array, OP_ITE)) {
      const thenArray = manager.getArg(array, 1);
      const elseArray = manager.getArg(array, 2);
      if (
        !this.isExpandingSelectItes &&
        manager.getRefCount(thenArray) !== 1 &&
        manager.getRefCount(elseArray) !== 1
      )
        return undefined;
      const thenSelect = this.mkApp(OP_SELECT, [thenArray, ...indices]);
      const elseSelect = this.mkApp(OP_SELECT, [elseArray, ...indices]);
      return {
        expr: manager.mkApp(
          OP_ITE,
          [manager.getArg(array, 0), thenSelect, elseSelect],
          manager.sorts[thenSelect],
        ),
        depth: 2,
      };
    }
    return undefined;
  }

  private getStoreBase(expr: number) {
    let base = expr;
    let count = 0;
    while (this.isOp(base, OP_STORE)) {
      base = this.manager.getArg(base, 0);
      count++;
    }
    return { base, count };
  }

  private isDomainLargerThan(sort: number, numStores: number) {
    const manager = this.manager;
    let size = 1n;
    for (let index = 0; index < manager.getArrayArity(sort); index++) {
      const domain = manager.getSortParameters(sort)[index];
      if (manager.isUninterpretedSort(domain)) continue;
      const domainSize = manager.getSortSize(domain);
      if (domainSize === SORT_SIZE_INFINITE) return true;
      if (domainSize === SORT_SIZE_VERY_BIG) return false;
      size *= domainSize;
      if (size > BigInt(numStores)) return true;
    }
    return false;
  }

  private pushStoreEqs(store: number, lhs: number, rhs: number, eqs: number[]) {
    const manager = this.manager;
    for (let current = store; this.isOp(current, OP_STORE); current = manager.getArg(current, 0)) {
      const indices = manager.getArgs(current).slice(1, -1);
      const left = this.mkSelect([lhs, ...indices]);
      const right = this.mkSelect([rhs, ...indices]);
      eqs.push(manager.mkEq(left, right));
    }
  }

  private mkSelect(args: number[]) {
    const result = this.mkSelectCore(args);
    if (result === undefined) return this.mkApp(OP_SELECT, args);
    return typeof result === "number" ? result : result.expr;
  }

  private hasValueIndices(expr: number) {
    const manager = this.manager;
    for (let current = expr; this.isOp(current, OP_STORE); current = manager.getArg(current, 0))
      for (let index = 1; index + 1 < manager.getNumArgs(current); index++)
        if (!manager.isValue(manager.getArg(current, index))) return false;
    return true;
  }

  mkEqCore(inputLhs: number, inputRhs: number): Rewrite | undefined {
    const manager = this.manager;
    const isSwapped =
      this.isOp(inputRhs, OP_CONST_ARRAY) &&
      (manager.isLambda(inputLhs) || this.isOp(inputLhs, OP_STORE));
    const lhs = isSwapped ? inputRhs : inputLhs;
    const rhs = isSwapped ? inputLhs : inputRhs;
    if (this.isOp(lhs, OP_CONST_ARRAY) && this.isOp(rhs, OP_CONST_ARRAY))
      return { expr: manager.mkEq(manager.getArg(lhs, 0), manager.getArg(rhs, 0)), depth: 1 };
    if (this.isOp(lhs, OP_CONST_ARRAY) && manager.isLambda(rhs)) {
      const lambda = manager.getQuantifier(rhs);
      const shifter = new VarShifter(manager);
      const value = shifter.shift(manager.getArg(lhs, 0), 0, lambda.sorts.length, 0);
      shifter.release();
      manager.releaseLater(value);
      const body = manager.mkEq(lambda.body, value);
      return { expr: manager.mkQuantifier({ ...lambda, kind: QUANTIFIER_FORALL, body }), depth: 2 };
    }
    if (manager.isLambda(lhs) && manager.isLambda(rhs)) {
      const first = manager.getQuantifier(lhs);
      const second = manager.getQuantifier(rhs);
      let isSame = first.sorts.length === second.sorts.length;
      for (let index = 0; isSame && index < first.sorts.length; index++)
        isSame = first.sorts[index] === second.sorts[index];
      if (isSame) {
        const body = manager.mkEq(first.body, second.body);
        return {
          expr: manager.mkQuantifier({ ...first, kind: QUANTIFIER_FORALL, body }),
          depth: 2,
        };
      }
    }
    const left = this.getStoreBase(lhs);
    const right = this.getStoreBase(rhs);
    const sort = manager.sorts[lhs];
    if (
      this.isOp(left.base, OP_CONST_ARRAY) &&
      this.isOp(right.base, OP_CONST_ARRAY) &&
      this.isDomainLargerThan(sort, left.count + right.count)
    ) {
      const eqs: number[] = [];
      this.pushStoreEqs(lhs, lhs, rhs, eqs);
      this.pushStoreEqs(rhs, lhs, rhs, eqs);
      eqs.push(manager.mkEq(manager.getArg(left.base, 0), manager.getArg(right.base, 0)));
      return { expr: manager.mkAnd(eqs), depth: Infinity };
    }
    if (
      this.isOp(left.base, OP_CONST_ARRAY) &&
      this.isOp(right.base, OP_CONST_ARRAY) &&
      !(this.hasValueIndices(lhs) && this.hasValueIndices(rhs)) &&
      manager
        .getSortParameters(sort)
        .slice(0, -1)
        .some((domain) => manager.isUninterpretedSort(domain))
    )
      throw new SmtUnsupportedError("lambdas");
    return undefined;
  }
}
