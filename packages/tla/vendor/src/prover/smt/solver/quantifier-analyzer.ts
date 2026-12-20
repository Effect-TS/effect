import { SmtTacticError } from "../../../errors";
import {
  KIND_APP,
  KIND_VAR,
  OP_ADD,
  OP_AND,
  OP_AS_ARRAY,
  OP_EQ,
  OP_GE,
  OP_IMPLIES,
  OP_ITE,
  OP_LE,
  OP_NOT,
  OP_OR,
  OP_SELECT,
  OP_XOR,
  FAMILY_BASIC,
  FAMILY_USER,
  type AstManager,
} from "./ast";
import type { Context } from "./context";
import type { Enode } from "./enode";
import { assign, release } from "./expr-ref";
import { collectMacroCandidates, releaseCondMacros } from "./model-macro-solver";
import { pullQuant } from "./pull-quant";
import { Rational } from "./rational";
import { isRecFunWithGroundRecursionArgs } from "./recfun-rewriter";
import type { Rewriter } from "./rewriter";
import type { AufSolver, Node } from "./auf-solver";
import { type Evaluate, InstantiationSet } from "./auf-solver";

type QInfo =
  | { kind: "f_var"; decl: number; argIndex: number; varIndex: number }
  | { kind: "f_var_plus_offset"; decl: number; argIndex: number; varIndex: number; offset: number }
  | { kind: "x_eq_y" | "x_neq_y" | "x_leq_y"; first: number; second: number }
  | { kind: "x_eq_t" | "x_neq_t" | "x_gle_t"; varIndex: number; term: number }
  | { kind: "select_var"; select: number; argIndex: number; varIndex: number };

const isSameQInfo = (first: QInfo, second: QInfo) =>
  JSON.stringify(first) === JSON.stringify(second);

const getQInfoExpr = (info: QInfo) =>
  "term" in info ? info.term : "offset" in info ? info.offset : -1;

const getArrayFuncDecl = (manager: AstManager, solver: AufSolver, array: number) => {
  const value = solver.eval(array, false);
  return value !== null && manager.getOp(value) === OP_AS_ARRAY
    ? manager.funcDecls[manager.decls[value]].parameters[0]
    : undefined;
};

const mkVarPair = (kind: "x_eq_y" | "x_neq_y" | "x_leq_y", first: number, second: number): QInfo =>
  first > second ? { kind, first: second, second: first } : { kind, first, second };

export class QuantifierInfo {
  private manager: AstManager;
  readonly flatQ: number;
  qinfos: QInfo[] = [];
  isAuf = true;
  readonly ngDecls = new Set<number>();
  theOne: number | null = null;
  private uvarInstSets: (InstantiationSet | null)[] | null = null;
  readonly condMacros;

  constructor(
    private context: Context,
    readonly quantifier: number,
    macroRewriter: Rewriter,
  ) {
    const manager = context.manager;
    this.manager = manager;
    const isNested = manager.hasQuantifierFlags[manager.getQuantifier(quantifier).body];
    this.flatQ = isNested ? pullQuant(manager, quantifier) : quantifier;
    if (!isNested) manager.incRef(quantifier);
    this.condMacros = collectMacroCandidates(manager, macroRewriter, this.flatQ);
  }

  release() {
    for (const info of this.qinfos) release(this.manager, getQInfoExpr(info));
    this.resetTheOne();
    releaseCondMacros(this.manager, this.condMacros);
    this.manager.decRef(this.flatQ);
  }

  checkpoint() {
    if (this.context.checkCanceled())
      throw new SmtTacticError(this.manager.limit.getCancelMessage());
  }

  insertQInfo(info: QInfo) {
    for (const other of this.qinfos) {
      this.checkpoint();
      if (isSameQInfo(other, info)) return;
    }
    assign(this.manager, -1, getQInfoExpr(info));
    this.qinfos.push(info);
  }

  processAuf(solver: AufSolver) {
    const flatQ = this.flatQ;
    const numDecls = this.manager.getQuantifier(flatQ).sorts.length;
    for (let index = 0; index < numDecls; index++) solver.getUvar(flatQ, index);
    for (const info of this.qinfos) {
      switch (info.kind) {
        case "f_var":
          solver.getAFI(info.decl, info.argIndex).merge(solver.getUvar(flatQ, info.varIndex));
          break;
        case "f_var_plus_offset":
          solver.getAFI(info.decl, info.argIndex);
          solver.getUvar(flatQ, info.varIndex);
          break;
        case "x_eq_y": {
          const first = solver.getUvar(flatQ, info.first);
          const second = solver.getUvar(flatQ, info.second);
          first.insertAvoid(second);
          if (first !== second) second.insertAvoid(first);
          break;
        }
        case "x_neq_y":
          solver.getUvar(flatQ, info.first).merge(solver.getUvar(flatQ, info.second));
          break;
        case "x_leq_y": {
          const first = solver.getUvar(flatQ, info.first);
          first.merge(solver.getUvar(flatQ, info.second));
          first.setMonoProj();
          break;
        }
        case "x_eq_t":
          solver.getUvar(flatQ, info.varIndex).insertException(info.term);
          break;
        case "x_neq_t":
          solver.getUvar(flatQ, info.varIndex);
          break;
        case "x_gle_t":
          solver.getUvar(flatQ, info.varIndex).setMonoProj();
          break;
        case "select_var": {
          const arrays: Enode[] = [];
          this.getAufArrays(this.manager.getArg(info.select, 0), arrays);
          const node = solver.getUvar(flatQ, info.varIndex);
          for (let index = 0; index < arrays.length; index++) {
            const decl = getArrayFuncDecl(this.manager, solver, arrays[index].owner);
            if (decl !== undefined) node.merge(solver.getAFI(decl, info.argIndex - 1));
          }
          break;
        }
      }
    }
  }

  private getAufArrays(array: number, arrays: Enode[]) {
    const manager = this.manager;
    const context = this.context;
    if (manager.isGroundApp(array)) {
      const enode = context.getEnode(array);
      if (enode !== undefined && context.isRelevant(enode.owner)) arrays.push(enode);
      return;
    }
    if (manager.kinds[array] !== KIND_APP) return;
    const nestedArrays: Enode[] = [];
    this.getAufArrays(manager.getArg(array, 0), nestedArrays);
    const decl = manager.decls[array];
    for (let index = 0; index < nestedArrays.length; index++) {
      const parents = nestedArrays[index].parents;
      for (let parentIndex = 0; parentIndex < parents.length; parentIndex++) {
        const parent = parents[parentIndex];
        if (context.isRelevant(parent.owner) && manager.decls[parent.owner] === decl)
          arrays.push(parent);
      }
    }
  }

  private populateFVar(node: Node, decl: number, argIndex: number) {
    const context = this.context;
    for (const enode of context.enodesOf(decl))
      if (context.isRelevant(enode.owner)) {
        const arg = enode.getArg(argIndex);
        node.insert(this.manager, arg.owner, context.getGeneration(arg));
      }
  }

  populateInstSets(solver: AufSolver) {
    const manager = this.manager;
    const context = this.context;
    const flatQ = this.flatQ;
    const sorts = manager.getQuantifier(flatQ).sorts;
    for (const info of this.qinfos) {
      switch (info.kind) {
        case "f_var":
          this.populateFVar(solver.getAFI(info.decl, info.argIndex), info.decl, info.argIndex);
          break;
        case "f_var_plus_offset": {
          const aFI = solver.getAFI(info.decl, info.argIndex).getRoot();
          const sJ = solver.getUvar(flatQ, info.varIndex).getRoot();
          if (aFI === sJ) {
            for (const enode of context.enodesOf(info.decl))
              if (context.isRelevant(enode.owner)) {
                const arg = enode.getArg(info.argIndex);
                const shifted = assign(manager, -1, solver.rewriter.mkSub(arg.owner, info.offset));
                sJ.insert(manager, shifted, context.getGeneration(arg));
                manager.decRef(shifted);
              }
          } else {
            this.populateFVar(aFI, info.decl, info.argIndex);
            if (aFI.isMonoProj()) sJ.setMonoProj();
            if (sJ.isMonoProj()) aFI.setMonoProj();
          }
          break;
        }
        case "x_eq_t": {
          const sort = sorts[sorts.length - info.varIndex - 1];
          if (manager.isUninterpretedSort(sort)) {
            const node = solver.getUvar(flatQ, info.varIndex);
            for (const enode of context.enodes)
              if (context.isRelevant(enode.owner) && manager.sorts[enode.owner] === sort)
                node.insert(manager, enode.owner, context.getGeneration(enode));
          }
          break;
        }
        case "x_neq_t":
        case "x_gle_t":
          solver.getUvar(flatQ, info.varIndex).insert(manager, info.term, 0);
          break;
        case "select_var": {
          const arrays: Enode[] = [];
          this.getAufArrays(manager.getArg(info.select, 0), arrays);
          const selectDecl = manager.decls[info.select];
          for (let index = 0; index < arrays.length; index++) {
            const decl = getArrayFuncDecl(manager, solver, arrays[index].owner);
            if (decl === undefined) continue;
            const aFI = solver.getAFI(decl, info.argIndex - 1);
            const parents = arrays[index].parents;
            for (let parentIndex = 0; parentIndex < parents.length; parentIndex++) {
              const parent = parents[parentIndex];
              if (context.isRelevant(parent.owner) && manager.decls[parent.owner] === selectDecl) {
                const arg = parent.getArg(info.argIndex);
                aFI.insert(manager, arg.owner, context.getGeneration(arg));
              }
            }
          }
          break;
        }
        default:
          break;
      }
    }
    for (const info of this.qinfos) {
      this.checkpoint();
      if (info.kind !== "f_var_plus_offset") continue;
      const aFI = solver.getAFI(info.decl, info.argIndex).getRoot();
      const sJ = solver.getUvar(flatQ, info.varIndex).getRoot();
      if (aFI === sJ) continue;
      this.copyInstances(solver.rewriter, aFI, sJ, info.offset, false);
      this.copyInstances(solver.rewriter, sJ, aFI, info.offset, true);
    }
  }

  private copyInstances(rewriter: Rewriter, from: Node, to: Node, offset: number, isPlus: boolean) {
    const manager = this.manager;
    for (const entry of from.getInstantiationSet().elems) {
      const shifted = assign(
        manager,
        -1,
        isPlus ? rewriter.mkAdd([entry[0], offset]) : rewriter.mkSub(entry[0], offset),
      );
      to.insert(manager, shifted, entry[1]);
      manager.decRef(shifted);
    }
  }

  getMacroBasedInstSet(varIndex: number, evaluate: Evaluate) {
    const theOne = this.theOne;
    if (theOne === null) return null;
    if (this.uvarInstSets === null) {
      const sets: (InstantiationSet | null)[] = [];
      for (const info of this.qinfos) {
        if (info.kind !== "f_var" || info.decl !== theOne) continue;
        const set = sets[info.varIndex] ?? new InstantiationSet(this.manager);
        sets[info.varIndex] = set;
        for (const enode of this.context.enodesOf(info.decl))
          if (this.context.isRelevant(enode.owner)) {
            const arg = enode.getArg(info.argIndex);
            set.insert(arg.owner, this.context.getGeneration(arg));
          }
      }
      for (const set of sets) set?.mkInverse(evaluate);
      this.uvarInstSets = sets;
    }
    return this.uvarInstSets[varIndex] ?? null;
  }

  resetTheOne() {
    this.theOne = null;
    for (const set of this.uvarInstSets ?? []) set?.release();
    this.uvarInstSets = null;
  }
}

type Polarity = "pos" | "neg";

export class QuantifierAnalyzer {
  private posCache = new Set<number>();
  private negCache = new Set<number>();
  private ftodo: [number, Polarity][] = [];
  private ttodo: number[] = [];

  constructor(
    private manager: AstManager,
    private rewriter: Rewriter,
    private info: QuantifierInfo,
  ) {}

  private isVar(expr: number) {
    return this.manager.kinds[expr] === KIND_VAR;
  }

  private isVarPlusGround(expr: number) {
    const manager = this.manager;
    if (manager.getOp(expr) !== OP_ADD || manager.isGroundApp(expr)) return undefined;
    const args: number[] = [];
    let variable: number | undefined;
    let isInverted = false;
    let current = expr;
    for (let isStopped = false; !isStopped;) {
      let arg: number;
      if (manager.getOp(current) === OP_ADD) {
        arg = manager.getArg(current, 0);
        current = manager.getArg(current, 1);
      } else {
        arg = current;
        isStopped = true;
      }
      const negated = this.manager.getTimesMinusOneArg(arg);
      if (this.manager.isGroundApp(arg)) args.push(arg);
      else if (this.isVar(arg)) {
        if (variable !== undefined) return undefined;
        variable = arg;
      } else if (negated !== undefined && this.isVar(negated)) {
        if (variable !== undefined) return undefined;
        variable = negated;
        isInverted = true;
      } else return undefined;
    }
    if (variable === undefined) return undefined;
    const term = assign(manager, -1, args.length === 1 ? args[0] : this.rewriter.mkAdd(args));
    return { variable, term, isInverted };
  }

  private isVarAndGround(lhs: number, rhs: number) {
    const manager = this.manager;
    if (this.isVar(lhs) && manager.isGroundApp(rhs))
      return { variable: lhs, term: assign(manager, -1, rhs), isInverted: false };
    if (this.isVar(rhs) && manager.isGroundApp(lhs))
      return { variable: rhs, term: assign(manager, -1, lhs), isInverted: false };
    const left = this.isVarPlusGround(lhs);
    if (left !== undefined && manager.isGroundApp(rhs)) {
      const term = assign(
        manager,
        -1,
        left.isInverted ? this.rewriter.mkSub(left.term, rhs) : this.rewriter.mkSub(rhs, left.term),
      );
      manager.decRef(left.term);
      return { variable: left.variable, term, isInverted: left.isInverted };
    }
    const right = this.isVarPlusGround(rhs);
    if (left !== undefined) manager.decRef(left.term);
    if (right === undefined) return undefined;
    if (!manager.isGroundApp(lhs)) {
      manager.decRef(right.term);
      return undefined;
    }
    const term = assign(
      manager,
      -1,
      right.isInverted
        ? this.rewriter.mkSub(right.term, lhs)
        : this.rewriter.mkSub(lhs, right.term),
    );
    manager.decRef(right.term);
    return { variable: right.variable, term, isInverted: right.isInverted };
  }

  private isVarMinusVar(expr: number) {
    const manager = this.manager;
    if (manager.getOp(expr) !== OP_ADD) return undefined;
    let first = manager.getArg(expr, 0);
    let second = manager.getArg(expr, 1);
    if (!this.isVar(first)) [first, second] = [second, first];
    if (!this.isVar(first)) return undefined;
    const negated = this.manager.getTimesMinusOneArg(second);
    if (negated === undefined || !this.isVar(negated)) return undefined;
    return [first, negated];
  }

  private isZero(expr: number) {
    return this.manager.getNumeral(expr) === 0n;
  }

  private isVarAndVar(lhs: number, rhs: number) {
    if (this.isVar(lhs) && this.isVar(rhs)) return [lhs, rhs];
    const left = this.isVarMinusVar(lhs);
    if (left !== undefined && this.isZero(rhs)) return left;
    const right = this.isVarMinusVar(rhs);
    if (right !== undefined && this.isZero(lhs)) return right;
    return undefined;
  }

  private isLeGe(expr: number) {
    const op = this.manager.getOp(expr);
    return op === OP_LE || op === OP_GE;
  }

  private isXGleTAtom(atom: number, isNegated: boolean) {
    const manager = this.manager;
    if (manager.kinds[atom] !== KIND_APP || !this.isLeGe(atom)) return undefined;
    const found = this.isVarAndGround(manager.getArg(atom, 0), manager.getArg(atom, 1));
    if (found === undefined) return undefined;
    if (isNegated) return { variable: found.variable, term: found.term };
    const isLe = (manager.getOp(atom) === OP_LE) !== found.isInverted;
    const one = assign(
      manager,
      -1,
      manager.mkNumeralOfSort(Rational.one, manager.sorts[found.term]),
    );
    const term = assign(
      manager,
      -1,
      isLe ? this.rewriter.mkAdd([found.term, one]) : this.rewriter.mkSub(found.term, one),
    );
    manager.decRef(one);
    manager.decRef(found.term);
    return { variable: found.variable, term };
  }

  private visitFormula(expr: number, polarity: Polarity) {
    if (this.manager.isGroundApp(expr)) return;
    const cache = polarity === "pos" ? this.posCache : this.negCache;
    if (cache.has(expr)) return;
    this.ftodo.push([expr, polarity]);
    cache.add(expr);
  }

  private visitTerm(expr: number) {
    if (this.manager.isGroundApp(expr) || this.posCache.has(expr)) return;
    this.ttodo.push(expr);
    this.posCache.add(expr);
  }

  private processUApp(expr: number) {
    const manager = this.manager;
    const info = this.info;
    const decl = manager.decls[expr];
    for (let index = 0; index < manager.getNumArgs(expr); index++) {
      const arg = manager.getArg(expr, index);
      if (this.isVar(arg)) {
        info.insertQInfo({ kind: "f_var", decl, argIndex: index, varIndex: manager.values[arg] });
        continue;
      }
      const found = this.isVarPlusGround(arg);
      if (found !== undefined && !found.isInverted)
        info.insertQInfo({
          kind: "f_var_plus_offset",
          decl,
          argIndex: index,
          varIndex: manager.values[found.variable],
          offset: found.term,
        });
      else this.visitTerm(arg);
      if (found !== undefined) manager.decRef(found.term);
    }
  }

  // As in Z3, the array must be ground too, so a select of a select over a variable never passes.
  private isAufSelect(expr: number): boolean {
    const manager = this.manager;
    if (manager.getOp(expr) !== OP_SELECT) return false;
    const array = manager.getArg(expr, 0);
    if (!manager.isGroundApp(array) && !this.isAufSelect(array)) return false;
    return manager.everyArg(expr, (arg) => manager.isGroundApp(arg) || this.isVar(arg));
  }

  private processIApp(expr: number) {
    const manager = this.manager;
    if (!this.isAufSelect(expr)) {
      for (let index = 0; index < manager.getNumArgs(expr); index++)
        this.visitTerm(manager.getArg(expr, index));
      return;
    }
    this.visitTerm(manager.getArg(expr, 0));
    for (let index = 1; index < manager.getNumArgs(expr); index++) {
      const arg = manager.getArg(expr, index);
      if (this.isVar(arg))
        this.info.insertQInfo({
          kind: "select_var",
          select: expr,
          argIndex: index,
          varIndex: manager.values[arg],
        });
    }
  }

  private processApp(expr: number) {
    const manager = this.manager;
    const decl = manager.decls[expr];
    if (manager.funcDecls[decl].family !== FAMILY_BASIC) this.info.ngDecls.add(decl);
    if (
      manager.funcDecls[decl].family === FAMILY_USER ||
      isRecFunWithGroundRecursionArgs(manager, expr)
    )
      this.processUApp(expr);
    else this.processIApp(expr);
  }

  private processTermsOnStack() {
    const manager = this.manager;
    for (let current = this.ttodo.pop(); current !== undefined; current = this.ttodo.pop()) {
      if (manager.isBool(current)) {
        this.visitFormula(current, "pos");
        this.visitFormula(current, "neg");
        continue;
      }
      if (manager.kinds[current] === KIND_APP) this.processApp(current);
      else if (this.isVar(current)) this.info.isAuf = false;
    }
  }

  private processLiteral(atom: number, isNegated: boolean) {
    const manager = this.manager;
    const info = this.info;
    if (this.isVar(atom)) {
      info.insertQInfo({
        kind: "x_neq_t",
        varIndex: manager.values[atom],
        term: isNegated ? manager.trueExpr : manager.falseExpr,
      });
      return;
    }
    if (manager.kinds[atom] !== KIND_APP) return;
    const isEq = manager.getOp(atom) === OP_EQ;
    const xEqT = isEq
      ? this.isVarAndGround(manager.getArg(atom, 0), manager.getArg(atom, 1))
      : undefined;
    if (xEqT !== undefined) {
      info.insertQInfo({
        kind: isNegated ? "x_neq_t" : "x_eq_t",
        varIndex: manager.values[xEqT.variable],
        term: xEqT.term,
      });
      manager.decRef(xEqT.term);
      return;
    }
    const xEqY = isEq
      ? this.isVarAndVar(manager.getArg(atom, 0), manager.getArg(atom, 1))
      : undefined;
    if (xEqY !== undefined) {
      info.insertQInfo(
        mkVarPair(
          isNegated ? "x_neq_y" : "x_eq_y",
          manager.values[xEqY[0]],
          manager.values[xEqY[1]],
        ),
      );
      return;
    }
    const xLeY =
      isNegated && this.isLeGe(atom)
        ? this.isVarAndVar(manager.getArg(atom, 0), manager.getArg(atom, 1))
        : undefined;
    if (xLeY !== undefined) {
      info.insertQInfo(mkVarPair("x_leq_y", manager.values[xLeY[0]], manager.values[xLeY[1]]));
      return;
    }
    const xGleT = this.isXGleTAtom(atom, isNegated);
    if (xGleT !== undefined) {
      info.insertQInfo({
        kind: "x_gle_t",
        varIndex: manager.values[xGleT.variable],
        term: xGleT.term,
      });
      manager.decRef(xGleT.term);
      return;
    }
    this.processApp(atom);
  }

  private processFormulasOnStack() {
    const manager = this.manager;
    for (let entry = this.ftodo.pop(); entry !== undefined; entry = this.ftodo.pop()) {
      this.info.checkpoint();
      const current = entry[0];
      const polarity = entry[1];
      const negated: Polarity = polarity === "pos" ? "neg" : "pos";
      if (manager.kinds[current] === KIND_VAR) {
        this.processLiteral(current, polarity === "neg");
        continue;
      }
      if (manager.kinds[current] !== KIND_APP) continue;
      if (manager.getFamily(current) !== FAMILY_BASIC || !manager.isBool(current)) {
        this.processLiteral(current, polarity === "neg");
        continue;
      }
      switch (manager.getOp(current)) {
        case OP_IMPLIES:
          this.processLiteral(manager.getArg(current, 0), negated === "neg");
          this.processLiteral(manager.getArg(current, 1), polarity === "neg");
          break;
        case OP_XOR:
          for (let index = 0; index < manager.getNumArgs(current); index++) {
            const arg = manager.getArg(current, index);
            this.visitFormula(arg, polarity);
            this.visitFormula(arg, negated);
          }
          break;
        case OP_OR:
        case OP_AND:
          for (let index = 0; index < manager.getNumArgs(current); index++) {
            const arg = manager.getArg(current, index);
            this.visitFormula(arg, polarity);
          }
          break;
        case OP_NOT:
          this.visitFormula(manager.getArg(current, 0), negated);
          break;
        case OP_ITE:
          this.visitFormula(manager.getArg(current, 0), polarity);
          this.visitFormula(manager.getArg(current, 0), negated);
          this.visitFormula(manager.getArg(current, 1), polarity);
          this.visitFormula(manager.getArg(current, 2), polarity);
          break;
        case OP_EQ:
          if (manager.isBool(manager.getArg(current, 0)))
            for (let index = 0; index < manager.getNumArgs(current); index++) {
              const arg = manager.getArg(current, index);
              this.visitFormula(arg, "pos");
              this.visitFormula(arg, "neg");
            }
          else this.processLiteral(current, polarity === "neg");
          break;
        default:
          this.processLiteral(current, polarity === "neg");
      }
    }
  }

  private isLiteral(expr: number) {
    const manager = this.manager;
    const atom = manager.isNot(expr) ? manager.getArg(expr, 0) : expr;
    if (manager.kinds[atom] !== KIND_APP) return manager.kinds[atom] === KIND_VAR;
    if (manager.getFamily(atom) !== FAMILY_BASIC) return true;
    const op = manager.getOp(atom);
    if (op === OP_EQ) return !manager.isBool(manager.getArg(atom, 0));
    return manager.getNumArgs(atom) === 0;
  }

  analyze() {
    const manager = this.manager;
    if (!manager.limit.inc()) return;
    const body = manager.getQuantifier(this.info.flatQ).body;
    const literals = manager.getOp(body) === OP_OR ? manager.getArgs(body) : [body];
    if (literals.every((literal) => this.isLiteral(literal))) {
      for (const literal of literals) {
        const isNegated = manager.isNot(literal);
        const atom = isNegated ? manager.getArg(literal, 0) : literal;
        if (!this.manager.isGroundApp(atom)) this.processLiteral(atom, isNegated);
      }
    } else this.visitFormula(body, "pos");
    while (this.ftodo.length > 0 || this.ttodo.length > 0) {
      this.processFormulasOnStack();
      this.processTermsOnStack();
    }
  }
}
