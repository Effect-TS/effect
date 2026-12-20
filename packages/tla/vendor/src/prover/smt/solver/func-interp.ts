import { mkArrayApp } from "./array-decl-plugin";
import {
  type AstManager,
  OP_ITE,
  OP_EQ,
  OP_AND,
  KIND_VAR,
  SORT_BOOL,
  QUANTIFIER_LAMBDA,
  OP_STORE,
  OP_CONST_ARRAY,
} from "./ast";
import { VarSubst } from "./var-subst";

interface FuncEntry {
  args: number[];
  result: number;
}

export class FuncInterp {
  entries: FuncEntry[] = [];
  private entryTable = new Map<string, FuncEntry>();
  elseExpr: number | null = null;
  private interp: number | null = null;
  private arrayInterp: number | null = null;

  constructor(
    private manager: AstManager,
    readonly arity: number,
  ) {}

  isPartial() {
    return this.elseExpr === null;
  }

  getEntry(args: number[]) {
    return this.entryTable.get(args.join(","));
  }

  insertNewEntry(args: number[], result: number) {
    const manager = this.manager;
    this.resetInterpCache();
    manager.incRef(result);
    for (const arg of args) manager.incRef(arg);
    const entry = { args: [...args], result };
    this.entries.push(entry);
    this.entryTable.set(args.join(","), entry);
  }

  delEntry(index: number) {
    this.resetInterpCache();
    const entry = this.entries[index];
    this.entries[index] = this.entries[this.entries.length - 1];
    this.entries.pop();
    this.entryTable.delete(entry.args.join(","));
    this.releaseEntry(entry);
  }

  insertEntry(args: number[], result: number) {
    this.resetInterpCache();
    const entry = this.getEntry(args);
    if (entry === undefined) {
      this.insertNewEntry(args, result);
      return;
    }
    this.manager.incRef(result);
    this.manager.decRef(entry.result);
    entry.result = result;
  }

  private resetInterpCache() {
    if (this.interp !== null) this.manager.decRef(this.interp);
    if (this.arrayInterp !== null) this.manager.decRef(this.arrayInterp);
    this.interp = null;
    this.arrayInterp = null;
  }

  private releaseEntry(entry: FuncEntry) {
    for (const arg of entry.args) this.manager.decRef(arg);
    this.manager.decRef(entry.result);
  }

  release() {
    for (const entry of this.entries) this.releaseEntry(entry);
    if (this.elseExpr !== null) this.manager.decRef(this.elseExpr);
    this.resetInterpCache();
  }

  private getEntryArgs(expr: number) {
    const manager = this.manager;
    if (manager.getOp(expr) !== OP_ITE) return undefined;
    const condition = manager.getArg(expr, 0);
    if (!manager.isGroundApp(manager.getArg(expr, 1)) || this.arity === 0) return undefined;
    if (this.arity === 1 && manager.getOp(condition) !== OP_EQ) return undefined;
    if (
      this.arity > 1 &&
      (manager.getOp(condition) !== OP_AND || manager.getNumArgs(condition) !== this.arity)
    )
      return undefined;
    const args: number[] = [];
    for (let index = 0; index < this.arity; index++) {
      const eq = this.arity === 1 ? condition : manager.getArg(condition, index);
      if (manager.getOp(eq) !== OP_EQ) return undefined;
      const left = manager.getArg(eq, 0);
      const right = manager.getArg(eq, 1);
      if (manager.kinds[left] === KIND_VAR && manager.values[left] === index) args.push(right);
      else if (manager.kinds[right] === KIND_VAR && manager.values[right] === index)
        args.push(left);
      else return undefined;
    }
    return args;
  }

  setElse(expr: number) {
    if (expr === this.elseExpr) return;
    this.resetInterpCache();
    let current = expr;
    for (let args = this.getEntryArgs(current); args !== undefined;) {
      if (this.getEntry(args) === undefined)
        this.insertEntry(args, this.manager.getArg(current, 1));
      current = this.manager.getArg(current, 2);
      args = this.getEntryArgs(current);
    }
    this.manager.incRef(current);
    if (this.elseExpr !== null) this.manager.decRef(this.elseExpr);
    this.elseExpr = current;
  }

  copy() {
    const copied = new FuncInterp(this.manager, this.arity);
    for (const entry of this.entries) copied.insertNewEntry(entry.args, entry.result);
    if (this.elseExpr !== null) copied.setElse(this.elseExpr);
    return copied;
  }

  isConstant() {
    const elseExpr = this.elseExpr;
    if (elseExpr === null || !this.manager.isGroundApp(elseExpr)) return false;
    return this.entries.every((entry) => entry.result === elseExpr);
  }

  getMaxOccResult() {
    const counts = new Map<number, number>();
    let best: number | null = null;
    let max = 0;
    for (const entry of this.entries) {
      const count = (counts.get(entry.result) ?? 0) + 1;
      counts.set(entry.result, count);
      if (count > max) {
        max = count;
        best = entry.result;
      }
    }
    return best;
  }

  compress() {
    const manager = this.manager;
    const elseExpr = this.elseExpr;
    if (elseExpr === null || this.entries.length === 0 || !manager.isGroundApp(elseExpr)) return;
    const kept = this.entries.filter((entry) => {
      if (entry.result !== elseExpr) return true;
      this.releaseEntry(entry);
      return false;
    });
    if (kept.length < this.entries.length) {
      this.resetInterpCache();
      this.entries = kept;
      this.entryTable = new Map(kept.map((entry) => [entry.args.join(","), entry]));
    }
    if (this.entries.length > 0 && this.isIdentity()) {
      for (const entry of this.entries) this.releaseEntry(entry);
      this.entries = [];
      this.entryTable.clear();
      this.resetInterpCache();
      const identity = manager.mkVar(0, manager.sorts[elseExpr]);
      manager.incRef(identity);
      manager.decRef(elseExpr);
      this.elseExpr = identity;
    }
  }

  private isIdentity() {
    const manager = this.manager;
    const elseExpr = this.elseExpr;
    if (this.arity !== 1 || elseExpr === null) return false;
    for (const entry of this.entries)
      if (entry.args[0] !== entry.result || entry.result === elseExpr) return false;
    if (manager.kinds[elseExpr] === KIND_VAR) return true;
    if (!manager.isUniqueValue(elseExpr) || manager.sorts[elseExpr] !== SORT_BOOL) return false;
    return this.entries.length + 1 === 2;
  }

  // Z3 keeps the array, so the subterms it shares with other values stay shared.
  getArrayInterp(decl: number) {
    if (this.arrayInterp !== null) return this.arrayInterp;
    const arrayInterp = this.mkArrayInterp(decl);
    if (arrayInterp === undefined) return undefined;
    this.manager.incRef(arrayInterp);
    this.arrayInterp = arrayInterp;
    return arrayInterp;
  }

  private mkArrayInterp(decl: number) {
    const manager = this.manager;
    const elseExpr = this.elseExpr;
    if (elseExpr === null) return undefined;
    const domain = manager.funcDecls[decl].domain;
    const isGround =
      manager.isGroundApp(elseExpr) &&
      this.entries.every(
        (entry) =>
          manager.isGroundApp(entry.result) && entry.args.every((arg) => manager.isGroundApp(arg)),
      );
    if (!isGround) {
      const interp = this.getInterp();
      if (interp === null) return undefined;
      const subst = new VarSubst(manager, false);
      const body = subst.apply(
        interp,
        domain.map((sort, index) => manager.mkVar(this.arity - index - 1, sort)),
      );
      const lambda = manager.mkQuantifier({
        kind: QUANTIFIER_LAMBDA,
        sorts: [...domain],
        names: domain.map((_value, index) => index),
        body,
        patterns: [],
        noPatterns: [],
        weight: 1,
        qid: "",
      });
      manager.decRef(body);
      return lambda;
    }
    const sort = manager.mkArraySort([...domain, manager.sorts[elseExpr]]);
    return this.entries.reduce(
      (array, entry) =>
        entry.result === elseExpr
          ? array
          : mkArrayApp(manager, OP_STORE, [array, ...entry.args, entry.result]),
      mkArrayApp(manager, OP_CONST_ARRAY, [elseExpr], [sort]),
    );
  }

  getInterp() {
    if (this.interp !== null) return this.interp;
    const manager = this.manager;
    const elseExpr = this.elseExpr;
    if (elseExpr === null) return null;
    let result = elseExpr;
    const vars: number[] = [];
    for (const entry of this.entries) {
      if (entry.result === elseExpr) continue;
      if (vars.length === 0)
        for (const [index, arg] of entry.args.entries())
          vars.push(manager.mkVar(index, manager.sorts[arg]));
      const condition = manager.mkAnd(
        entry.args.map((arg, index) => manager.mkEq(vars[index], arg)),
      );
      if (manager.isTrue(entry.result))
        result = manager.isFalse(result) ? condition : manager.mkOr([condition, result]);
      else if (manager.isFalse(entry.result)) {
        const negated = manager.mkNot(condition);
        result = manager.isTrue(result) ? negated : manager.mkAnd([negated, result]);
      } else if (entry.result !== result)
        result = manager.mkApp(OP_ITE, [condition, entry.result, result], manager.sorts[result]);
    }
    manager.incRef(result);
    this.interp = result;
    return result;
  }
}
