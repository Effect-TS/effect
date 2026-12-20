import { KIND_APP, OP_AND, OP_EQ, OP_ITE, OP_OR, type AstManager } from "./ast";
import type { Goal } from "./goal";
import { RefVector } from "./ref-vector";
import { Rewriter } from "./rewriter";
import { TACTIC_REWRITER_OPTIONS } from "./rewriter-options";
import { shrink } from "./array";
import { getPresent } from "../../../get-present";

interface CachedResult {
  to: number;
  level: number;
}

export class CtxSimplifier {
  private occs = new Map<number, number>();
  private pinned: RefVector;
  private assertions = new Map<number, number>();
  private trail: RefVector;
  private scopes: number[] = [];
  private cache = new Map<number, CachedResult[]>();
  private cacheUndo: number[][] = [];
  private depth = 0;
  private numSteps = 0;
  private rewriter: Rewriter;

  constructor(
    private manager: AstManager,
    private maxDepth: number,
    private maxSteps: number,
  ) {
    this.pinned = new RefVector(manager);
    this.trail = new RefVector(manager);
    this.rewriter = new Rewriter(manager, TACTIC_REWRITER_OPTIONS);
  }

  apply(goal: Goal) {
    if (goal.isInconsistent) return;
    // Deviation from Z3: a run drops the facts that a canceled run left, from which Z3 answers sat on unsat goals.
    this.pop(this.scopes.length);
    this.occs.clear();
    this.pinned.reset();
    this.countOccurrences(goal);
    this.numSteps = 0;
    const size = goal.forms.size;
    if (goal.isProofsEnabled) {
      for (let index = 0; !goal.isInconsistent && index < size; index++)
        this.simplifyForm(goal, index, false);
      return;
    }
    for (let index = 0; !goal.isInconsistent && index < size; index++)
      this.simplifyForm(goal, index, index < size - 1);
    this.pop(this.scopes.length);
    this.countOccurrences(goal);
    for (let index = goal.forms.size; !goal.isInconsistent && index > 0;) {
      index--;
      this.simplifyForm(goal, index, index > 0);
    }
    this.pop(this.scopes.length);
  }

  private simplifyForm(goal: Goal, index: number, isAsserted: boolean) {
    const manager = this.manager;
    this.depth = 0;
    const result = this.simplify(goal.forms.get(index));
    const dependency = goal.getDependency(index);
    if (
      isAsserted &&
      !manager.isTrue(result) &&
      !manager.isFalse(result) &&
      dependency === undefined
    )
      this.assertExpr(result, false);
    goal.update(index, result, dependency);
    manager.decRef(result);
  }

  release() {
    this.pop(this.scopes.length);
    this.restoreCache(0);
    this.pinned.reset();
  }

  private countOccurrences(goal: Goal) {
    const manager = this.manager;
    const visited = new Set<number>();
    const stack: number[] = [];
    const visit = (expr: number) => {
      if (manager.getRefCount(expr) > 1) this.occs.set(expr, (this.occs.get(expr) ?? 0) + 1);
      if (visited.has(expr)) return;
      visited.add(expr);
      stack.push(expr);
    };
    for (const form of goal.forms.items) {
      this.pinned.push(form);
      visit(form);
      for (let expr = stack.pop(); expr !== undefined; expr = stack.pop()) {
        if (manager.kinds[expr] !== KIND_APP) continue;
        for (let index = manager.getNumArgs(expr) - 1; index >= 0; index--)
          visit(manager.getArg(expr, index));
      }
    }
  }

  private isShared(expr: number) {
    return this.manager.getRefCount(expr) > 1 && (this.occs.get(expr) ?? 0) > 1;
  }

  private assertExpr(expr: number, isNegated: boolean) {
    const manager = this.manager;
    let atom = expr;
    let isFalse = isNegated;
    while (manager.isNot(atom)) {
      atom = manager.getArg(atom, 0);
      isFalse = !isFalse;
    }
    let isMakingScope = true;
    if (this.isShared(atom) || this.isShared(expr)) {
      this.scopes.push(this.trail.size);
      isMakingScope = false;
      this.assertEqCore(atom, isFalse ? manager.falseExpr : manager.trueExpr);
    }
    if (isFalse || manager.getOp(atom) !== OP_EQ) return;
    const lhs = manager.getArg(atom, 0);
    const rhs = manager.getArg(atom, 1);
    const isRhsValue = manager.isValue(rhs);
    if (!isRhsValue && !manager.isValue(lhs)) return;
    const term = isRhsValue ? lhs : rhs;
    if (!this.isShared(term)) return;
    if (isMakingScope) this.scopes.push(this.trail.size);
    this.assertEqCore(term, isRhsValue ? rhs : lhs);
  }

  private assertEqCore(term: number, value: number) {
    if (this.assertions.has(term)) return;
    this.assertions.set(term, value);
    this.trail.push(term);
  }

  private pop(numScopes: number) {
    if (numScopes === 0) return;
    let level = this.scopes.length;
    const size = this.scopes[level - numScopes];
    while (this.trail.size > size) {
      this.assertions.delete(this.trail.items[this.trail.size - 1]);
      this.trail.pop();
    }
    shrink(this.scopes, this.scopes.length - numScopes);
    for (let index = 0; index < numScopes; index++) this.restoreCache(level--);
  }

  private restoreCache(level: number) {
    const manager = this.manager;
    const keys = this.cacheUndo[level];
    if (keys === undefined) return;
    for (let index = keys.length - 1; index >= 0; index--) {
      const results = getPresent(this.cache.get(keys[index]));
      manager.decRef(getPresent(results.pop()).to);
      if (results.length > 0) continue;
      this.cache.delete(keys[index]);
      manager.decRef(keys[index]);
    }
    keys.length = 0;
  }

  private cacheResult(from: number, to: number) {
    const manager = this.manager;
    if (!this.isShared(from)) return;
    const level = this.scopes.length;
    const results = this.cache.get(from);
    if (results === undefined) {
      this.cache.set(from, [{ to, level }]);
      manager.incRef(from);
    } else results.push({ to, level });
    manager.incRef(to);
    (this.cacheUndo[level] ??= []).push(from);
  }

  private getCached(expr: number) {
    const top = this.cache.get(expr)?.at(-1);
    return top !== undefined && top.level === this.scopes.length ? top.to : undefined;
  }

  private mkApp(decl: number, args: number[], sort: number) {
    return this.manager.withTemporary(() => this.rewriter.mkApp(decl, args, sort));
  }

  private simplify(expr: number): number {
    const manager = this.manager;
    if (
      this.depth >= this.maxDepth ||
      this.numSteps >= this.maxSteps ||
      manager.kinds[expr] !== KIND_APP
    ) {
      manager.incRef(expr);
      return expr;
    }
    manager.limit.checkpoint();
    const known = this.getCached(expr) ?? this.assertions.get(expr);
    if (known !== undefined) {
      manager.incRef(known);
      return known;
    }
    this.numSteps++;
    this.depth++;
    const op = manager.getOp(expr);
    const result =
      op === OP_OR || op === OP_AND
        ? this.simplifyOrAnd(expr, op === OP_OR)
        : op === OP_ITE
          ? this.simplifyIte(expr)
          : this.simplifyApp(expr);
    this.depth--;
    return result;
  }

  private simplifyOrAnd(expr: number, isOr: boolean) {
    const manager = this.manager;
    const level = this.scopes.length;
    const isNeutral = (arg: number) => (isOr ? manager.isFalse(arg) : manager.isTrue(arg));
    const isAbsorbing = (arg: number) => (isOr ? manager.isTrue(arg) : manager.isFalse(arg));
    let isModified = false;
    const passes = [new RefVector(manager), new RefVector(manager)];
    const releasePasses = () => {
      passes[1].reset();
      passes[0].reset();
    };
    for (const [pass, newArgs] of passes.entries()) {
      const args = pass === 0 ? manager.getArgs(expr) : [...passes[0].items].reverse();
      for (const [index, arg] of args.entries()) {
        const newArg = this.simplify(arg);
        if (newArg !== arg) isModified = true;
        if (index < args.length - 1 && !manager.isTrue(newArg) && !manager.isFalse(newArg))
          this.assertExpr(newArg, isOr);
        if (isNeutral(newArg)) {
          isModified = true;
          manager.decRef(newArg);
          continue;
        }
        if (isAbsorbing(newArg)) {
          this.pop(this.scopes.length - level);
          this.cacheResult(expr, newArg);
          releasePasses();
          return newArg;
        }
        newArgs.pushOwned(newArg);
      }
      this.pop(this.scopes.length - level);
    }
    const newArgs = passes[1].items;
    const result = !isModified
      ? expr
      : newArgs.length === 0
        ? isOr
          ? manager.falseExpr
          : manager.trueExpr
        : newArgs.length === 1
          ? newArgs[0]
          : -1;
    if (result !== -1) manager.incRef(result);
    const simplified =
      result === -1
        ? this.mkApp(manager.decls[expr], [...newArgs].reverse(), manager.sorts[expr])
        : result;
    this.cacheResult(expr, simplified);
    releasePasses();
    return simplified;
  }

  private simplifyIte(expr: number) {
    const manager = this.manager;
    const condition = manager.getArg(expr, 0);
    const thenBranch = manager.getArg(expr, 1);
    const elseBranch = manager.getArg(expr, 2);
    const level = this.scopes.length;
    const newCondition = this.simplify(condition);
    let result: number;
    if (manager.isTrue(newCondition)) result = this.simplify(thenBranch);
    else if (manager.isFalse(newCondition)) result = this.simplify(elseBranch);
    else {
      this.assertExpr(newCondition, false);
      const newThen = this.simplify(thenBranch);
      this.pop(this.scopes.length - level);
      this.assertExpr(newCondition, true);
      const newElse = this.simplify(elseBranch);
      this.pop(this.scopes.length - level);
      if (condition === newCondition && thenBranch === newThen && elseBranch === newElse) {
        manager.incRef(expr);
        result = expr;
      } else if (newThen === newElse) {
        manager.incRef(newThen);
        result = newThen;
      } else
        result = this.mkApp(
          manager.decls[expr],
          [newCondition, newThen, newElse],
          manager.sorts[expr],
        );
      manager.decRef(newElse);
      manager.decRef(newThen);
    }
    this.cacheResult(expr, result);
    manager.decRef(newCondition);
    return result;
  }

  private simplifyApp(expr: number) {
    const manager = this.manager;
    const newArgs = new RefVector(manager);
    let isModified = false;
    for (let index = 0; index < manager.getNumArgs(expr); index++) {
      const arg = manager.getArg(expr, index);
      const newArg = this.simplify(arg);
      if (newArg !== arg) isModified = true;
      newArgs.pushOwned(newArg);
    }
    if (!isModified) manager.incRef(expr);
    const result = isModified
      ? this.mkApp(manager.decls[expr], newArgs.items, manager.sorts[expr])
      : expr;
    newArgs.reset();
    return result;
  }
}

export const ctxSimplify = (
  manager: AstManager,
  goal: Goal,
  maxDepth: number,
  maxSteps: number,
) => {
  const simplifier = new CtxSimplifier(manager, maxDepth, maxSteps);
  simplifier.apply(goal);
  simplifier.release();
  goal.depth++;
};
