import { SmtInvariantError, SmtUnsupportedError } from "../../../errors";
import {
  type AstManager,
  FAMILY_ARRAY,
  FAMILY_BASIC,
  FAMILY_BV,
  FAMILY_DATATYPE,
  KIND_APP,
  KIND_QUANTIFIER,
  OP_AND,
  OP_BSDIV0,
  OP_BSMOD_I,
  OP_EQ,
  OP_IMPLIES,
  OP_ITE,
  OP_OR,
  OP_ULEQ,
  OP_XOR,
  SORT_BOOL,
  QUANTIFIER_EXISTS,
  QUANTIFIER_FORALL,
} from "./ast";
import { flattenAndVector, hasUninterpreted, isAppOf, mkNot } from "./ast-util";
import { mkBvApp } from "./bv-decl-plugin";
import { MBQI_MAX_ITERATIONS } from "./context";
import { ExprSafeReplace, VarSubst } from "./var-subst";
import type { Goal } from "./goal";
import { ObjHashtable } from "./hashtable";
import { L_TRUE, L_UNDEF } from "./lbool";
import type { ProtoModel } from "./proto-model";
import { ArithPlugin } from "./qe-arith-plugin";
import { hasSubterm } from "./recfun-decl-plugin";
import { RefVector } from "./ref-vector";
import { Rewriter } from "./rewriter";
import { TACTIC_REWRITER_OPTIONS } from "./rewriter-options";
import { InvVarShifter, RewriterTpl, VarShifter } from "./rewriter-tpl";
import { getGlobalSmtParams, SmtKernel } from "./smt-kernel";
import type { TacticEnvironment } from "./tactic";
import { getPresent } from "../../../get-present";

export class ContainsApp {
  private visited = new Set<number>();
  private holds = new Set<number>();

  constructor(
    private manager: AstManager,
    readonly x: number,
  ) {}

  has(expr: number) {
    const manager = this.manager;
    const todo = [expr];
    while (todo.length > 0) {
      const current = todo[todo.length - 1];
      if (current === this.x) this.holds.add(current);
      if (this.visited.has(current)) {
        todo.pop();
        continue;
      }
      const kind = manager.kinds[current];
      if (kind === KIND_APP) {
        let isAllVisited = true;
        for (const arg of manager.getArgs(current)) {
          if (!this.visited.has(arg)) {
            todo.push(arg);
            isAllVisited = false;
          } else if (this.holds.has(arg)) this.holds.add(current);
        }
        if (isAllVisited) {
          this.visited.add(current);
          todo.pop();
        }
      } else if (kind === KIND_QUANTIFIER) {
        const body = manager.getQuantifier(current).body;
        if (this.visited.has(body)) {
          todo.pop();
          if (this.holds.has(body)) this.holds.add(current);
          this.visited.add(current);
        } else todo.push(body);
      } else {
        todo.pop();
        this.visited.add(current);
      }
    }
    return this.holds.has(expr);
  }
}

export interface QeSolverPlugin {
  readonly family: number;
  getNumBranches(x: ContainsApp, formula: number): bigint | undefined;
  assign(x: ContainsApp, formula: number, value: bigint): void;
  subst(x: ContainsApp, value: bigint, formula: number): number;
  solve(conjs: readonly number[], formula: number): boolean;
  mkAtom(expr: number, isPositive: boolean): number | undefined;
  isUninterpreted(app: number): boolean;
}

export interface QeSolverContext {
  readonly manager: AstManager;
  pin(expr: number): number;
  pinOwned(expr: number): number;
  posAtoms(): ObjHashtable;
  negAtoms(): ObjHashtable;
  getNumVars(): number;
  getVar(index: number): number;
  getVars(): readonly number[];
  getVarIndex(expr: number): number;
  contains(index: number): ContainsApp;
  elimVar(index: number, formula: number): void;
  addVar(x: number): void;
  addConstraint(isUsingCurrent: boolean, ...literals: number[]): void;
  blastOr(variable: number, formula: number): number;
}

const getFlatConjuncts = (manager: AstManager, formula: number) => {
  const conjs = new RefVector(manager);
  conjs.push(formula);
  flattenAndVector(manager, conjs);
  const result = [...conjs.items];
  conjs.reset();
  return result;
};

const applySubstitution = (
  context: QeSolverContext,
  source: number,
  target: number,
  formula: number,
) => {
  const replace = new ExprSafeReplace(context.manager);
  replace.insert(source, target);
  const result = context.pinOwned(replace.apply(formula));
  replace.release();
  return result;
};

class BoolPlugin implements QeSolverPlugin {
  readonly family = FAMILY_BASIC;

  constructor(private context: QeSolverContext) {}

  assign() {}

  getNumBranches() {
    return 2n;
  }

  subst(x: ContainsApp, value: bigint, formula: number) {
    const manager = this.context.manager;
    return applySubstitution(
      this.context,
      x.x,
      value === 1n ? manager.trueExpr : manager.falseExpr,
      formula,
    );
  }

  solve(conjs: readonly number[], formula: number) {
    return this.solveUnits(conjs, formula) || this.solvePolarized(formula);
  }

  mkAtom() {
    return undefined;
  }

  isUninterpreted() {
    return false;
  }

  private solveUnits(conjs: readonly number[], formula: number) {
    const context = this.context;
    const manager = context.manager;
    for (const conj of conjs) {
      if (manager.kinds[conj] !== KIND_APP) continue;
      const index = context.getVarIndex(conj);
      if (index !== -1) {
        context.elimVar(index, applySubstitution(context, conj, manager.trueExpr, formula));
        return true;
      }
      const negatedIndex = manager.isNot(conj) ? context.getVarIndex(manager.getArg(conj, 0)) : -1;
      if (negatedIndex !== -1) {
        const replaced = applySubstitution(
          context,
          manager.getArg(conj, 0),
          manager.falseExpr,
          formula,
        );
        context.elimVar(negatedIndex, replaced);
        return true;
      }
    }
    return false;
  }

  private solvePolarized(formula: number) {
    const context = this.context;
    const manager = context.manager;
    for (let index = 0; index < context.getNumVars(); index++) {
      if (manager.sorts[context.getVar(index)] !== SORT_BOOL) continue;
      const solved = this.solvePolarizedVar(context.contains(index), formula);
      if (solved !== undefined) {
        context.elimVar(index, solved);
        return true;
      }
    }
    return false;
  }

  private solvePolarizedVar(contains: ContainsApp, formula: number) {
    const context = this.context;
    const manager = context.manager;
    const x = contains.x;
    const isPositive = context.posAtoms().has(x);
    const isNegative = context.negAtoms().has(x);
    if (isPositive && isNegative) return undefined;
    if (isPositive || isNegative) {
      for (const atom of context.posAtoms())
        if ((isNegative || atom !== x) && contains.has(atom)) return undefined;
      for (const atom of context.negAtoms())
        if ((isPositive || atom !== x) && contains.has(atom)) return undefined;
      return applySubstitution(
        context,
        x,
        isPositive ? manager.trueExpr : manager.falseExpr,
        formula,
      );
    }
    return contains.has(formula) ? undefined : formula;
  }
}

class BvPlugin implements QeSolverPlugin {
  readonly family = FAMILY_BV;

  constructor(private context: QeSolverContext) {}

  assign() {}

  getNumBranches(x: ContainsApp) {
    const manager = this.context.manager;
    return 1n << BigInt(manager.getBvSize(manager.sorts[x.x]));
  }

  subst(x: ContainsApp, value: bigint, formula: number) {
    const manager = this.context.manager;
    const numeral = this.context.pin(
      manager.mkBvNumeral(value, manager.getBvSize(manager.sorts[x.x])),
    );
    return applySubstitution(this.context, x.x, numeral, formula);
  }

  solve() {
    return false;
  }

  mkAtom() {
    return undefined;
  }

  isUninterpreted(app: number) {
    const op = this.context.manager.getOp(app);
    return op >= OP_BSDIV0 && op <= OP_BSMOD_I;
  }
}

class SearchTree {
  vars: number[] = [];
  variable = -1;
  formula = -1;
  numBranches = 0n;
  children: SearchTree[] = [];
  branchIndex = new Map<bigint, number>();
  pos: ObjHashtable;
  neg: ObjHashtable;

  constructor(
    private manager: AstManager,
    readonly parent: SearchTree | undefined,
    readonly assignment: number,
  ) {
    this.pos = new ObjHashtable((expr) => manager.hashes[expr]);
    this.neg = new ObjHashtable((expr) => manager.hashes[expr]);
  }

  getLeaves() {
    const result: number[] = [];
    const todo: SearchTree[] = [this];
    for (let node = todo.pop(); node !== undefined; node = todo.pop()) {
      if (
        node.children.length === 0 &&
        node.formula !== -1 &&
        node.vars.length === 0 &&
        node.variable === -1
      )
        result.push(node.formula);
      for (const child of node.children) todo.push(child);
    }
    return result;
  }

  reset() {
    this.pos = new ObjHashtable((expr) => this.manager.hashes[expr]);
    this.neg = new ObjHashtable((expr) => this.manager.hashes[expr]);
    this.children = [];
    this.vars = [];
    this.branchIndex.clear();
    this.variable = -1;
    this.numBranches = 0n;
  }

  setVar(x: number, numBranches: bigint) {
    this.variable = x;
    this.vars.splice(this.vars.indexOf(x), 1);
    this.numBranches = numBranches;
  }

  consumeVars(vars: number[]) {
    for (let variable = vars.pop(); variable !== undefined; variable = vars.pop())
      this.vars.push(variable);
  }

  isUnit() {
    return this.children.length === 1 && this.branchIndex.size === 0;
  }

  delVar(x: number) {
    this.vars.splice(this.vars.indexOf(x), 1);
  }

  addChild(formula: number) {
    this.numBranches = 1n;
    const child = new SearchTree(this.manager, this, this.manager.trueExpr);
    this.children.push(child);
    child.formula = formula;
    child.vars.push(...this.vars);
    return child;
  }

  addBranch(branch: bigint, assignment: number) {
    const child = new SearchTree(this.manager, this, assignment);
    this.branchIndex.set(branch, this.children.length);
    this.children.push(child);
    child.vars.push(...this.vars);
    return child;
  }

  getChild(branch: bigint) {
    return this.children[getPresent(this.branchIndex.get(branch))];
  }
}

const getPartition = (
  plugins: readonly QeSolverPlugin[],
  manager: AstManager,
  rewriter: Rewriter,
  formula: number,
  vars: readonly number[],
) => {
  const conjs = getFlatConjuncts(manager, formula);
  const visited = new Set<number>();
  const containsVar = new Set<number>();
  const containsUf = new Set<number>();
  const isUninterpretedApp = (app: number) => {
    const family = manager.getFamily(app);
    const plugin = plugins.find((candidate) => candidate.family === family);
    return manager.isUninterpreted(app) || plugin === undefined || plugin.isUninterpreted(app);
  };
  const todo = [...conjs];
  while (todo.length > 0) {
    const expr = todo[todo.length - 1];
    if (visited.has(expr)) {
      todo.pop();
      continue;
    }
    if (vars.includes(expr)) {
      containsVar.add(expr);
      visited.add(expr);
      todo.pop();
      continue;
    }
    if (manager.kinds[expr] !== KIND_APP) {
      visited.add(expr);
      todo.pop();
      continue;
    }
    let isAllVisited = true;
    if (isUninterpretedApp(expr)) containsUf.add(expr);
    for (const arg of manager.getArgs(expr)) {
      if (!visited.has(arg)) {
        isAllVisited = false;
        todo.push(arg);
        continue;
      }
      if (containsVar.has(arg)) containsVar.add(expr);
      if (containsUf.has(arg)) containsUf.add(expr);
    }
    if (isAllVisited) {
      todo.pop();
      visited.add(expr);
    }
  }
  const closed: number[] = [];
  const mixed: number[] = [];
  const open: number[] = [];
  for (const conj of conjs) {
    if (containsVar.has(conj) && containsUf.has(conj)) {
      mixed.push(conj);
      open.push(conj);
    } else if (containsVar.has(conj)) open.push(conj);
    else closed.push(conj);
  }
  const mkAnd = (args: number[]) => manager.withTemporary(() => rewriter.mkAnd(args));
  return { closed: mkAnd(closed), mixed: mkAnd(mixed), open: mkAnd(open) };
};

const partitionVars = (contains: readonly ContainsApp[], args: readonly number[]) => {
  const partition: number[][] = [];
  const parents: number[] = [];
  const find = (index: number): number => (parents[index] === index ? index : find(parents[index]));
  const nonShared: number[] = [];
  const nonSharedVars: number[] = [];
  for (const [variable, containsX] of contains.entries()) {
    const indices = args.flatMap((arg, index) => (containsX.has(arg) ? [index] : []));
    if (2 * indices.length > args.length) {
      if (partition.length === 0) partition.push([]);
      partition[partition.length - 1].push(variable);
      continue;
    }
    const varX = parents.length;
    parents.push(varX);
    nonSharedVars.push(variable);
    for (const index of indices) {
      const varY = nonShared[index];
      if (varY === undefined) nonShared[index] = varX;
      else {
        const rootX = find(varX);
        const rootY = find(varY);
        if (rootX !== rootY) parents[rootX] = rootY;
      }
    }
  }
  if (nonSharedVars.length === 0) return undefined;
  const root0 = find(0);
  if (!nonSharedVars.some((_value, index) => index > 0 && find(index) !== root0)) return undefined;
  const roots: number[] = partition.length > 0 ? [-1] : [];
  for (const [index, x] of nonSharedVars.entries()) {
    const root = nonSharedVars[find(index)];
    const found = roots.indexOf(root);
    if (found !== -1) partition[found].push(x);
    else {
      roots.push(root);
      partition.push([x]);
    }
  }
  return partition;
};

class Nnf {
  private pos = new Map<number, number>();
  private neg = new Map<number, number>();
  private todo: number[] = [];
  private pols: boolean[] = [];

  constructor(
    private context: QeSolverContext,
    private rewriter: Rewriter,
    private isRelevant: (expr: number) => boolean,
  ) {}

  apply(formula: number) {
    this.reset();
    return getPresent(this.getNnf(formula, true));
  }

  reset() {
    this.todo = [];
    this.pols = [];
    this.pos.clear();
    this.neg.clear();
  }

  private lookup(expr: number, isPositive: boolean) {
    const result = (isPositive ? this.pos : this.neg).get(expr);
    if (result !== undefined) return result;
    this.todo.push(expr);
    this.pols.push(isPositive);
    return undefined;
  }

  private insert(expr: number, isPositive: boolean, result: number) {
    (isPositive ? this.pos : this.neg).set(expr, this.context.pin(result));
  }

  private pop() {
    this.todo.pop();
    this.pols.pop();
  }

  private mkAnd(args: number[]) {
    const manager = this.context.manager;
    return this.context.pinOwned(manager.withTemporary(() => this.rewriter.mkAnd(args)));
  }

  private mkOr(args: number[]) {
    const manager = this.context.manager;
    return this.context.pinOwned(manager.withTemporary(() => this.rewriter.mkOr(args)));
  }

  private nnfIff(app: number, isPositive: boolean) {
    const manager = this.context.manager;
    const [first, second] = manager.getArgs(app);
    const r1 = this.lookup(first, true);
    const r2 = this.lookup(first, false);
    const p1 = this.lookup(second, true);
    const p2 = this.lookup(second, false);
    if (r1 === undefined || r2 === undefined || p1 === undefined || p2 === undefined) return;
    this.pop();
    this.insert(
      app,
      isPositive,
      isPositive
        ? this.mkOr([this.mkAnd([r1, p1]), this.mkAnd([r2, p2])])
        : this.mkAnd([this.mkOr([r1, p1]), this.mkOr([r2, p2])]),
    );
  }

  private nnfIte(app: number, isPositive: boolean) {
    const manager = this.context.manager;
    const [condition, thenExpr, elseExpr] = manager.getArgs(app);
    const r1 = this.lookup(condition, true);
    const r2 = this.lookup(condition, false);
    const th = this.lookup(thenExpr, isPositive);
    const el = this.lookup(elseExpr, isPositive);
    if (r1 === undefined || r2 === undefined || th === undefined || el === undefined) return;
    this.pop();
    this.insert(app, isPositive, this.mkOr([this.mkAnd([r1, th]), this.mkAnd([r2, el])]));
  }

  private nnfImplies(app: number, isPositive: boolean) {
    const manager = this.context.manager;
    const r1 = this.lookup(manager.getArg(app, 0), !isPositive);
    const r2 = this.lookup(manager.getArg(app, 1), isPositive);
    if (r1 === undefined || r2 === undefined) return;
    this.insert(app, isPositive, isPositive ? this.mkOr([r1, r2]) : this.mkAnd([r1, r2]));
  }

  private nnfNot(app: number, isPositive: boolean) {
    const result = this.lookup(this.context.manager.getArg(app, 0), !isPositive);
    if (result !== undefined) this.insert(app, isPositive, result);
  }

  private nnfAndOr(isAnd: boolean, app: number, isPositive: boolean) {
    const manager = this.context.manager;
    const args: number[] = [];
    let isVisited = true;
    for (const arg of manager.getArgs(app)) {
      const result = this.lookup(arg, isPositive);
      if (result !== undefined) args.push(result);
      else isVisited = false;
    }
    if (!isVisited) return;
    this.pop();
    this.insert(app, isPositive, isPositive === isAnd ? manager.mkAnd(args) : manager.mkOr(args));
  }

  private getNnf(formula: number, isPositive0: boolean): number | undefined {
    const manager = this.context.manager;
    const size = this.todo.length;
    const found = this.lookup(formula, isPositive0);
    if (found !== undefined) return found;
    while (size < this.todo.length) {
      const expr = this.todo[this.todo.length - 1];
      const isPositive = this.pols[this.pols.length - 1];
      if (!this.isRelevant(expr)) {
        this.pop();
        this.insert(expr, isPositive, isPositive ? expr : mkNot(manager, expr));
        continue;
      }
      if (manager.kinds[expr] !== KIND_APP) return undefined;
      if ((isPositive ? this.pos : this.neg).has(expr)) {
        this.pop();
        continue;
      }
      if (isAppOf(manager, expr, OP_AND) || isAppOf(manager, expr, OP_OR))
        this.nnfAndOr(isAppOf(manager, expr, OP_AND), expr, isPositive);
      else if (manager.isNot(expr)) this.nnfNot(expr, isPositive);
      else if (isAppOf(manager, expr, OP_ITE)) this.nnfIte(expr, isPositive);
      else if (
        isAppOf(manager, expr, OP_EQ) &&
        manager.sorts[manager.getArg(expr, 0)] === SORT_BOOL
      )
        this.nnfIff(expr, isPositive);
      else if (isAppOf(manager, expr, OP_XOR)) this.nnfIff(expr, !isPositive);
      else if (isAppOf(manager, expr, OP_IMPLIES)) this.nnfImplies(expr, isPositive);
      else {
        const lifted = this.liftIte(expr);
        if (lifted !== undefined) {
          const result = this.getNnf(lifted, isPositive);
          if (result === undefined) return undefined;
          this.pop();
          this.insert(expr, isPositive, result);
        } else {
          this.pop();
          this.insert(expr, isPositive, isPositive ? expr : mkNot(manager, expr));
        }
      }
    }
    return this.lookup(formula, isPositive0);
  }

  private liftIte(formula: number) {
    const manager = this.context.manager;
    if (isAppOf(manager, formula, OP_ITE)) return formula;
    const ite = this.findIte(formula);
    if (ite === undefined) return undefined;
    const [condition, thenExpr, elseExpr] = manager.getArgs(ite);
    const thenFormula = applySubstitution(this.context, ite, thenExpr, formula);
    const elseFormula = applySubstitution(this.context, ite, elseExpr, formula);
    const result = this.context.pin(
      manager.mkApp(OP_ITE, [condition, thenFormula, elseFormula], SORT_BOOL),
    );
    const rewritten = this.context.pinOwned(this.rewriter.rewrite(result));
    return rewritten !== formula ? rewritten : undefined;
  }

  private findIte(root: number) {
    const manager = this.context.manager;
    const visited = new Set<number>();
    const todo = [root];
    for (let expr = todo.pop(); expr !== undefined; expr = todo.pop()) {
      if (visited.has(expr)) continue;
      visited.add(expr);
      if (!this.isRelevant(expr)) continue;
      if (isAppOf(manager, expr, OP_ITE)) return expr;
      if (manager.kinds[expr] === KIND_APP) for (const arg of manager.getArgs(expr)) todo.push(arg);
    }
    return undefined;
  }
}

class QuantElimPlugin implements QeSolverContext {
  readonly manager: AstManager;
  private rewriter: Rewriter;
  private solver: SmtKernel;
  private freeVars: number[] = [];
  private formula = -1;
  private subFormula = -1;
  private var2Branch = new Map<number, number>();
  private var2Contains = new Map<number, ContainsApp>();
  private root: SearchTree;
  private current: SearchTree;
  private partition: number[][] = [];
  private newVars: number[] = [];
  private isGetFirst = false;
  private nnf: Nnf;
  private arith: ArithPlugin;
  readonly plugins: QeSolverPlugin[];
  private model: ProtoModel | undefined;

  constructor(private quantElim: QuantElim) {
    const manager = quantElim.manager;
    this.manager = manager;
    this.rewriter = new Rewriter(manager, {
      ...TACTIC_REWRITER_OPTIONS,
      arith: { ...TACTIC_REWRITER_OPTIONS.arith, isGcdRounding: true },
    });
    this.solver = new SmtKernel(manager, {
      isMbqi: true,
      mbqiMaxIterations: MBQI_MAX_ITERATIONS,
      isFindingMacros: false,
      ...getGlobalSmtParams(quantElim.parameters, 0),
    });
    this.root = new SearchTree(manager, undefined, manager.trueExpr);
    this.current = this.root;
    this.nnf = new Nnf(this, quantElim.rewriter, (expr) => this.isRelevant(expr));
    this.arith = new ArithPlugin(this);
    this.plugins = [new BoolPlugin(this), this.arith, new BvPlugin(this)];
  }

  pin(expr: number) {
    return this.quantElim.pin(expr);
  }

  pinOwned(expr: number) {
    return this.quantElim.pinOwned(expr);
  }

  reset() {
    this.freeVars = [];
    this.var2Contains.clear();
    this.var2Branch.clear();
    this.root.reset();
    this.newVars = [];
    this.formula = -1;
    this.nnf.reset();
    this.setModel(undefined);
  }

  release() {
    this.reset();
    this.rewriter.release();
    this.arith.release();
  }

  private setModel(model: ProtoModel | undefined) {
    model?.incRef();
    this.model?.decRef();
    this.model = model;
  }

  private getPlugin(x: number) {
    const family = this.manager.getSortFamily(this.manager.sorts[x]);
    return this.plugins.find((plugin) => plugin.family === family);
  }

  private isRelevant(expr: number) {
    for (let index = 0; index < this.getNumVars(); index++)
      if (this.contains(index).has(expr)) return true;
    return false;
  }

  check(
    vars: readonly number[],
    assumption: number,
    inputFormula: number,
    isGetFirst: boolean,
    freeVars: number[],
  ) {
    const manager = this.manager;
    this.reset();
    this.solver.push();
    this.isGetFirst = isGetFirst;
    for (const x of vars) {
      if (this.getPlugin(x) !== undefined) this.addVar(x);
      else this.freeVars.push(x);
    }
    this.root.consumeVars(this.newVars);
    this.current = this.root;
    this.formula = this.normalize(inputFormula, this.root.pos, this.root.neg);
    let formula = this.formula;
    const relevant = this.getMaxRelevant(formula);
    this.subFormula = relevant.subFormula;
    formula = relevant.formula;
    if (formula !== this.subFormula) {
      this.formula = formula;
      formula = this.subFormula;
      this.solver.assertExpr(formula);
    }
    this.root.formula = formula;
    this.solver.assertExpr(this.formula);
    this.solver.assertExpr(assumption);
    let isSat = false;
    let result = L_TRUE;
    while (result === L_TRUE) {
      result = this.solver.check();
      if (result === L_TRUE && hasUninterpreted(manager, this.formula)) result = L_UNDEF;
      if (result === L_TRUE) result = this.finalCheck();
      if (result !== L_TRUE) break;
      isSat = true;
    }
    const finish = (output: number) => {
      const innerResult =
        this.formula !== this.subFormula
          ? applySubstitution(this, this.subFormula, output, this.formula)
          : output;
      this.reset();
      this.solver.pop(1);
      return innerResult;
    };
    if (result === L_UNDEF) {
      freeVars.push(...vars);
      this.reset();
      this.solver.pop(1);
      return inputFormula;
    }
    if (!isSat) return finish(manager.falseExpr);
    const leaves = this.root.getLeaves();
    const output = isGetFirst
      ? inputFormula
      : this.pinOwned(manager.withTemporary(() => this.quantElim.rewriter.mkOr(leaves)));
    freeVars.push(...this.freeVars);
    return finish(output);
  }

  private finalCheck() {
    const manager = this.manager;
    const model = this.solver.context.getModel();
    this.setModel(model);
    for (;;) {
      manager.limit.checkpoint();
      while (this.formula !== -1 && this.updateCurrent(false) === NEED_PROPAGATION)
        this.updateCurrent(true);
      this.updateCurrent(true);
      if (this.solver.check() !== L_TRUE) return L_TRUE;
      this.setModel(this.solver.context.getModel());
      const node = this.current;
      this.updateCurrent(false);
      if (node === this.current) break;
    }
    this.pop();
    return L_TRUE;
  }

  posAtoms() {
    return this.current.pos;
  }

  negAtoms() {
    return this.current.neg;
  }

  getNumVars() {
    return this.current.vars.length;
  }

  getVar(index: number) {
    return this.current.vars[index];
  }

  getVars() {
    return this.current.vars;
  }

  getVarIndex(expr: number) {
    return this.current.vars.indexOf(expr);
  }

  contains(index: number) {
    return getPresent(this.var2Contains.get(this.getVar(index)));
  }

  private containsOf(x: number) {
    return getPresent(this.var2Contains.get(x));
  }

  elimVar(index: number, formula: number) {
    const x = this.getVar(index);
    this.current.setVar(x, 1n);
    this.current = this.current.addChild(formula);
    this.current.consumeVars(this.newVars);
    this.normalizeNode(this.current);
  }

  addVar(x: number) {
    const manager = this.manager;
    this.newVars.push(x);
    if (this.var2Branch.has(x)) return;
    this.var2Contains.set(x, new ContainsApp(manager, x));
    const isBranchSelf = manager.sorts[x] === SORT_BOOL || manager.isBvSort(manager.sorts[x]);
    this.var2Branch.set(
      x,
      isBranchSelf ? x : this.pin(manager.mkFreshConst("b", manager.mkBvSort(20))),
    );
  }

  addConstraint(isUsingCurrent: boolean, ...literals: number[]) {
    const manager = this.manager;
    const all: number[] = [];
    for (
      let node = isUsingCurrent ? this.current : this.current.parent;
      node !== undefined;
      node = node.parent
    )
      all.push(this.pin(mkNot(manager, node.assignment)));
    all.push(...literals);
    this.solver.assertExpr(this.pin(manager.mkOr(all)));
  }

  blastOr(variable: number, formula: number) {
    return this.quantElim.eliminateExists([variable], formula, this.freeVars, false);
  }

  private getMaxRelevant(formula: number): { formula: number; subFormula: number } {
    const manager = this.manager;
    if (!isAppOf(manager, formula, OP_AND) && !isAppOf(manager, formula, OP_OR))
      return { formula, subFormula: formula };
    const relevant: number[] = [];
    const irrelevant: number[] = [];
    for (const arg of manager.getArgs(formula))
      (this.isRelevant(arg) ? relevant : irrelevant).push(arg);
    if (relevant.length === 0 || irrelevant.length === 0) return { formula, subFormula: formula };
    const decl = manager.decls[formula];
    if (relevant.length === 1) {
      const inner = this.getMaxRelevant(relevant[0]);
      irrelevant.push(inner.formula);
      return {
        formula: this.pin(manager.mkApp(decl, irrelevant, SORT_BOOL)),
        subFormula: inner.subFormula,
      };
    }
    const subFormula = this.pin(manager.mkApp(decl, relevant, SORT_BOOL));
    irrelevant.push(subFormula);
    return { formula: this.pin(manager.mkApp(decl, irrelevant, SORT_BOOL)), subFormula };
  }

  private updateCurrent(isApplying: boolean) {
    this.current = this.root;
    for (;;) {
      if (this.current.isUnit()) {
        this.current = this.current.children[0];
        continue;
      }
      if (this.current.variable === -1) return CHOOSE_VAR;
      const x = this.current.variable;
      const branchVar = getPresent(this.var2Branch.get(x));
      const numBranches = this.current.numBranches;
      const formula = this.current.formula;
      const evaluated = this.eval(branchVar);
      const branch = evaluated === undefined || evaluated >= numBranches ? 0n : evaluated;
      if (!this.current.branchIndex.has(branch)) {
        if (isApplying) {
          this.current = this.current.addBranch(branch, this.mkEqValue(branchVar, branch));
          getPresent(this.getPlugin(x)).assign(this.containsOf(x), formula, branch);
          this.current.consumeVars(this.newVars);
        }
        return NEED_PROPAGATION;
      }
      this.current = this.current.getChild(branch);
      if (this.current.formula === -1) {
        if (isApplying) {
          const substituted = getPresent(this.getPlugin(x)).subst(
            this.containsOf(x),
            branch,
            formula,
          );
          this.current.consumeVars(this.newVars);
          this.current.formula = substituted;
          this.normalizeNode(this.current);
        }
        return CHOOSE_VAR;
      }
    }
  }

  private pop() {
    const manager = this.manager;
    this.solveVars();
    const formula = this.current.formula;
    if (this.current.vars.length === 0) {
      this.addConstraint(true);
      return;
    }
    const vars = [...this.current.vars];
    const contains = vars.map((x) => this.containsOf(x));
    const parts = getPartition(this.plugins, manager, this.quantElim.rewriter, formula, vars);
    this.pinOwned(parts.closed);
    this.pinOwned(parts.mixed);
    this.pinOwned(parts.open);
    if (isAppOf(manager, parts.open, OP_AND)) {
      const partition = partitionVars(contains, manager.getArgs(parts.open));
      if (partition !== undefined) {
        this.partition = partition;
        this.processPartition();
        return;
      }
    }
    if (manager.isTrue(parts.mixed)) {
      this.current = this.current.addChild(parts.closed);
      this.current.vars = [];
      this.addConstraint(true);
      return;
    }
    this.constrainAssignment();
  }

  private normalizeNode(node: SearchTree) {
    node.formula = this.normalize(node.formula, node.pos, node.neg);
  }

  private normalize(formula: number, pos: ObjHashtable, neg: ObjHashtable) {
    const manager = this.manager;
    const rewritten = this.pinOwned(this.rewriter.rewrite(formula));
    const nnf = this.nnf.apply(rewritten);
    const normalized = this.normalizeLiterals(nnf);
    collectAtoms(manager, normalized, (expr) => this.isRelevant(expr), pos, neg);
    return normalized;
  }

  private mkAtom(expr: number, isPositive: boolean) {
    for (const plugin of this.plugins) {
      const result = plugin.mkAtom(expr, isPositive);
      if (result !== undefined) return result;
    }
    return isPositive ? expr : this.pin(mkNot(this.manager, expr));
  }

  private normalizeLiterals(formula: number) {
    const manager = this.manager;
    const cache = new Map<number, number>();
    const todo = [formula];
    while (todo.length > 0) {
      const expr = todo[todo.length - 1];
      if (cache.has(expr)) {
        todo.pop();
        continue;
      }
      if (manager.kinds[expr] !== KIND_APP || !this.isRelevant(expr)) {
        todo.pop();
        cache.set(expr, expr);
        continue;
      }
      if (isAppOf(manager, expr, OP_AND) || isAppOf(manager, expr, OP_OR)) {
        const args: number[] = [];
        let isAllVisited = true;
        for (const arg of manager.getArgs(expr)) {
          const cached = cache.get(arg);
          if (cached !== undefined) args.push(cached);
          else {
            isAllVisited = false;
            todo.push(arg);
          }
        }
        if (isAllVisited) {
          todo.pop();
          cache.set(expr, this.pin(manager.mkApp(manager.decls[expr], args, SORT_BOOL)));
        }
        continue;
      }
      todo.pop();
      cache.set(
        expr,
        manager.isNot(expr) ? this.mkAtom(manager.getArg(expr, 0), false) : this.mkAtom(expr, true),
      );
    }
    return getPresent(cache.get(formula));
  }

  private eval(branchVar: number) {
    const manager = this.manager;
    const model = getPresent(this.model);
    const value = model.eval(branchVar, false);
    const result = manager.isTrue(value)
      ? 1n
      : manager.isFalse(value)
        ? 0n
        : manager.isBvNumeral(value)
          ? manager.getBvNumeralValue(value)
          : undefined;
    manager.decRef(value);
    return result;
  }

  private mkEqValue(branchVar: number, value: bigint) {
    const manager = this.manager;
    if (manager.sorts[branchVar] === SORT_BOOL)
      return value === 0n ? this.pin(mkNot(manager, branchVar)) : branchVar;
    const numeral = manager.mkBvNumeral(value, manager.getBvSize(manager.sorts[branchVar]));
    return this.pin(manager.mkEq(branchVar, numeral));
  }

  private constrainAssignment() {
    const manager = this.manager;
    const chosen = this.findMinWeight();
    if (chosen === undefined) return;
    this.current.setVar(chosen.x, chosen.numBranches);
    if (manager.isBvSort(manager.sorts[chosen.x])) return;
    const branchVar = getPresent(this.var2Branch.get(chosen.x));
    if (manager.sorts[branchVar] === SORT_BOOL) return;
    const maxValue = manager.mkBvNumeral(
      chosen.numBranches - 1n,
      manager.getBvSize(manager.sorts[branchVar]),
    );
    this.addConstraint(true, this.pin(mkBvApp(manager, OP_ULEQ, [branchVar, maxValue])));
  }

  private processPartition() {
    let formula = this.current.formula;
    for (let vars = this.partition.pop(); vars !== undefined; vars = this.partition.pop())
      formula = this.quantElim.eliminateExists(
        vars.map((index) => this.current.vars[index]),
        formula,
        this.freeVars,
        this.isGetFirst,
      );
    this.current.addChild(formula).vars = [];
    this.addConstraint(true);
  }

  private findMinWeight() {
    while (this.current.vars.length > 0) {
      const formula = this.current.formula;
      // Z3 never lowers UINT_MAX, so it picks the last variable before the first without a plugin.
      const firstWithout = this.current.vars.findIndex((x) => this.getPlugin(x) === undefined);
      const index =
        firstWithout === -1 ? this.current.vars.length - 1 : Math.max(firstWithout - 1, 0);
      const x = this.getVar(index);
      const numBranches = this.getPlugin(x)?.getNumBranches(this.containsOf(x), formula);
      if (numBranches !== undefined) return { x, numBranches };
      this.freeVars.push(x);
      this.current.delVar(x);
    }
    return undefined;
  }

  private solveVars() {
    for (let isSolved = true; isSolved;) {
      const formula = this.current.formula;
      const conjs = getFlatConjuncts(this.manager, formula);
      isSolved = this.plugins.some((plugin) => plugin.solve(conjs, formula));
    }
  }
}

const CHOOSE_VAR = 0;
const NEED_PROPAGATION = 1;

const collectAtoms = (
  manager: AstManager,
  formula: number,
  isRelevant: (expr: number) => boolean,
  pos: ObjHashtable,
  neg: ObjHashtable,
) => {
  const visited = new Set<number>();
  const todo = [formula];
  for (let expr = todo.pop(); expr !== undefined; expr = todo.pop()) {
    if (visited.has(expr)) continue;
    visited.add(expr);
    if (manager.kinds[expr] !== KIND_APP || !isRelevant(expr)) continue;
    if (isAppOf(manager, expr, OP_AND) || isAppOf(manager, expr, OP_OR))
      for (const arg of manager.getArgs(expr)) todo.push(arg);
    else if (manager.isNot(expr) && manager.kinds[manager.getArg(expr, 0)] === KIND_APP)
      neg.add(manager.getArg(expr, 0));
    else pos.add(expr);
  }
};

class QuantElim {
  readonly rewriter: Rewriter;
  private trail: RefVector;
  private pool: QuantElimPlugin[] = [];
  private all: QuantElimPlugin[] = [];
  assumption: number;

  constructor(
    readonly manager: AstManager,
    readonly parameters: ReadonlyMap<string, string>,
  ) {
    this.rewriter = new Rewriter(manager, TACTIC_REWRITER_OPTIONS);
    this.trail = new RefVector(manager);
    this.assumption = manager.trueExpr;
  }

  pin(expr: number) {
    this.trail.push(expr);
    return expr;
  }

  pinOwned(expr: number) {
    this.trail.pushOwned(expr);
    return expr;
  }

  release() {
    for (const plugin of this.all) plugin.release();
    this.rewriter.release();
    this.trail.reset();
  }

  eliminate(isForall: boolean, vars: readonly number[], formula: number) {
    const manager = this.manager;
    if (!isForall) return this.eliminateExistsBind(vars, formula);
    const negated = this.pin(mkNot(manager, formula));
    return this.pin(mkNot(manager, this.eliminateExistsBind(vars, negated)));
  }

  eliminateExists(
    vars: readonly number[],
    formula: number,
    freeVars: number[],
    isGetFirst: boolean,
  ) {
    const manager = this.manager;
    manager.limit.checkpoint();
    if (manager.hasQuantifierFlags[formula]) {
      freeVars.push(...vars);
      return formula;
    }
    const plugin = this.pool.pop() ?? this.mkPlugin();
    const result = plugin.check(vars, this.assumption, formula, isGetFirst, freeVars);
    this.pool.push(plugin);
    plugin.reset();
    return result;
  }

  private mkPlugin() {
    const plugin = new QuantElimPlugin(this);
    this.all.push(plugin);
    return plugin;
  }

  private eliminateExistsBind(vars: readonly number[], formula: number) {
    const manager = this.manager;
    const freeVars: number[] = [];
    const result = this.eliminateExists(vars, formula, freeVars, false);
    const bound = freeVars.filter((x) => new ContainsApp(manager, x).has(result));
    if (bound.length === 0) return result;
    return this.pin(mkQuantifierOver(manager, QUANTIFIER_EXISTS, bound, result, this));
  }
}

export const mkQuantifierOfConsts = (
  manager: AstManager,
  kind: number,
  vars: readonly number[],
  body: number,
  weight: number,
) =>
  manager.mkQuantifier({
    kind,
    sorts: vars.map((x) => manager.sorts[x]),
    names: vars.map((x) => manager.getDeclName(x)),
    body,
    patterns: [],
    noPatterns: [],
    weight,
    qid: "",
  });

interface Pins {
  pin(expr: number): number;
  pinOwned(expr: number): number;
}

const mkQuantifierOver = (
  manager: AstManager,
  kind: number,
  vars: readonly number[],
  formula: number,
  pins: Pins,
) => {
  const replace = new ExprSafeReplace(manager);
  for (let index = 0; index < vars.length; index++) {
    const x = vars[index];
    replace.insert(x, pins.pin(manager.mkVar(vars.length - 1 - index, manager.sorts[x])));
  }
  const body = pins.pinOwned(replace.apply(formula));
  replace.release();
  return mkQuantifierOfConsts(manager, kind, vars, body, 1);
};

export const extractVars = (manager: AstManager, quantifier: number, vars: RefVector) => {
  const data = manager.getQuantifier(quantifier);
  const fresh = data.sorts.map((sort) => manager.mkFreshConst("x", sort));
  for (const expr of fresh) vars.push(expr);
  const subst = new VarSubst(manager, true);
  const substituted = subst.apply(data.body, fresh);
  subst.release();
  const shifter = new InvVarShifter(manager);
  const result = shifter.shift(substituted, fresh.length);
  shifter.release();
  manager.decRef(substituted);
  return result;
};

const eliminateQuantifiers = (quantElim: QuantElim, formula: number) => {
  const manager = quantElim.manager;
  const visited = new Map<number, number>();
  const elim = (root: number): number => {
    const todo = [root];
    while (todo.length > 0) {
      const expr = todo[todo.length - 1];
      if (visited.has(expr)) {
        todo.pop();
        continue;
      }
      if (manager.kinds[expr] === KIND_APP) {
        const args: number[] = [];
        let isAllVisited = true;
        for (const arg of manager.getArgs(expr)) {
          const result = visited.get(arg);
          if (result !== undefined) args.push(result);
          else {
            todo.push(arg);
            isAllVisited = false;
          }
        }
        if (isAllVisited) {
          const isChanged = args.some((arg, index) => arg !== manager.getArg(expr, index));
          visited.set(
            expr,
            isChanged
              ? quantElim.pin(manager.mkApp(manager.decls[expr], args, manager.sorts[expr]))
              : expr,
          );
          todo.pop();
        }
        continue;
      }
      const data = manager.getQuantifier(expr);
      const vars = new RefVector(manager);
      const body = elim(quantElim.pinOwned(extractVars(manager, expr, vars)));
      for (const x of vars.items) quantElim.pin(x);
      visited.set(expr, quantElim.eliminate(data.kind === QUANTIFIER_FORALL, vars.items, body));
      vars.reset();
      todo.pop();
    }
    return getPresent(visited.get(root));
  };
  return elim(formula);
};

class SimplifySolverContext implements QeSolverContext {
  private trail: RefVector;
  private pos: ObjHashtable;
  private neg: ObjHashtable;
  private vars: number[] = [];
  private containsApps: ContainsApp[] = [];
  private formula = -1;
  private arith: ArithPlugin;
  private plugins: QeSolverPlugin[];

  constructor(readonly manager: AstManager) {
    this.trail = new RefVector(manager);
    this.pos = new ObjHashtable((expr) => manager.hashes[expr]);
    this.neg = new ObjHashtable((expr) => manager.hashes[expr]);
    this.arith = new ArithPlugin(this);
    this.plugins = [new BoolPlugin(this), this.arith];
  }

  release() {
    this.arith.release();
    this.trail.reset();
  }

  pin(expr: number) {
    this.trail.push(expr);
    return expr;
  }

  pinOwned(expr: number) {
    this.trail.pushOwned(expr);
    return expr;
  }

  posAtoms() {
    return this.pos;
  }

  negAtoms() {
    return this.neg;
  }

  getNumVars() {
    return this.vars.length;
  }

  getVar(index: number) {
    return this.vars[index];
  }

  getVars() {
    return this.vars;
  }

  getVarIndex(expr: number) {
    return this.vars.indexOf(expr);
  }

  contains(index: number) {
    return this.containsApps[index];
  }

  elimVar(index: number, formula: number) {
    this.formula = this.pin(formula);
    this.vars[index] = this.vars[this.vars.length - 1];
    this.vars.pop();
    this.containsApps[index] = this.containsApps[this.containsApps.length - 1];
    this.containsApps.pop();
  }

  addVar(x: number) {
    this.vars.push(this.pin(x));
    this.containsApps.push(new ContainsApp(this.manager, x));
  }

  addConstraint(): void {
    throw new SmtInvariantError("simplify_solver_context adds no constraints");
  }

  blastOr(): number {
    throw new SmtInvariantError("simplify_solver_context blasts no variables");
  }

  solve(formula: number, vars: readonly number[]) {
    const manager = this.manager;
    this.vars = [...vars];
    this.containsApps = vars.map((x) => new ContainsApp(manager, x));
    this.formula = formula;
    let isSolved = true;
    while (isSolved) {
      const conjs = getFlatConjuncts(manager, this.formula);
      isSolved = this.plugins.some((plugin) => plugin.solve(conjs, this.formula));
    }
    return { formula: this.formula, vars: this.vars };
  }
}

class SimplifyRewriter extends RewriterTpl {
  private context: SimplifySolverContext;

  constructor(manager: AstManager) {
    super(manager);
    this.context = new SimplifySolverContext(manager);
  }

  reduceQuantifier(expr: number, body: number) {
    const manager = this.manager;
    const context = this.context;
    const data = manager.getQuantifier(expr);
    const fresh = data.sorts.map((sort) => context.pin(manager.mkFreshConst("x", sort)));
    const subst = new VarSubst(manager, true);
    const substituted = context.pinOwned(subst.apply(body, fresh));
    subst.release();
    const invShifter = new InvVarShifter(manager);
    let result = context.pinOwned(invShifter.shift(substituted, fresh.length));
    invShifter.release();
    if (data.kind === QUANTIFIER_FORALL) result = context.pin(mkNot(manager, result));
    const solved = context.solve(result, fresh);
    result = solved.formula;
    if (data.kind === QUANTIFIER_FORALL)
      result = context.pin(
        manager.isNot(result) ? manager.getArg(result, 0) : mkNot(manager, result),
      );
    const vars = solved.vars;
    const shifter = new VarShifter(manager);
    result = context.pinOwned(shifter.shift(result, 0, vars.length, 0));
    shifter.release();
    if (vars.length === 0) {
      manager.incRef(result);
      return result;
    }
    const quantifier = mkQuantifierOver(manager, data.kind, vars, result, context);
    manager.incRef(quantifier);
    return quantifier;
  }

  release() {
    super.release();
    this.context.release();
  }
}

export const simplifyQuantifiers = (manager: AstManager, formula: number) => {
  const rewriter = new SimplifyRewriter(manager);
  const result = rewriter.rewrite(formula);
  rewriter.release();
  return result;
};

export const runQe = (environment: TacticEnvironment) => (goal: Goal) => {
  const manager = environment.manager;
  const quantElim = new QuantElim(manager, environment.parameters);
  try {
    for (let index = 0; index < goal.forms.size; index++) {
      manager.limit.checkpoint();
      if (goal.isInconsistent) break;
      const formula = goal.forms.get(index);
      if (!manager.hasQuantifierFlags[formula]) continue;
      if (hasUnsupportedSort(manager, formula))
        throw new SmtUnsupportedError("quantifier elimination over arrays or datatypes");
      goal.update(index, eliminateQuantifiers(quantElim, formula));
    }
    goal.depth++;
    goal.elimTrue();
    return [goal];
  } finally {
    quantElim.release();
  }
};

const isArrayOrDatatype = (manager: AstManager, sort: number) =>
  manager.getSortFamily(sort) === FAMILY_ARRAY || manager.getSortFamily(sort) === FAMILY_DATATYPE;

const hasUnsupportedSort = (manager: AstManager, formula: number) =>
  hasSubterm(
    manager,
    [formula],
    (expr) =>
      isArrayOrDatatype(manager, manager.sorts[expr]) ||
      (manager.kinds[expr] === KIND_QUANTIFIER &&
        manager.getQuantifier(expr).sorts.some((sort) => isArrayOrDatatype(manager, sort))),
  );
