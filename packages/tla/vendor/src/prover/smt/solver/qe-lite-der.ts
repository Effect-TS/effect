import {
  KIND_VAR,
  OP_ADD,
  OP_AND,
  OP_EQ,
  OP_IDIV,
  OP_ITE,
  OP_MOD,
  OP_MUL,
  OP_SUB,
  OP_UMINUS,
  SORT_BOOL,
  SORT_INT,
  type AstManager,
} from "./ast";
import { flattenAndVector, mkNot } from "./ast-util";
import { isOccurring } from "./der";
import { RefVector } from "./ref-vector";
import { Rewriter } from "./rewriter";
import { TACTIC_REWRITER_OPTIONS } from "./rewriter-options";
import { BetaReducer } from "./rewriter-tpl";
import { assign, assignOwned, release } from "./expr-ref";

interface SignedExpr {
  isLeft: boolean;
  expr: number;
}

interface SolvedVar {
  variable: number;
  term: number;
}

export class EqDer {
  private subst: BetaReducer;
  private substMap: RefVector;
  private newExprs: RefVector;
  private rewriter: Rewriter;
  private map: number[] = [];
  private pos2var: number[] = [];
  private var2pos: number[] = [];
  private inx2var: number[] = [];
  private order: number[] = [];
  isVariableIndex: (index: number) => boolean = () => false;

  constructor(private manager: AstManager) {
    this.subst = new BetaReducer(manager);
    this.substMap = new RefVector(manager);
    this.newExprs = new RefVector(manager);
    this.rewriter = new Rewriter(manager, TACTIC_REWRITER_OPTIONS);
  }

  private isVariable(expr: number) {
    const manager = this.manager;
    return manager.kinds[expr] === KIND_VAR && this.isVariableIndex(manager.values[expr]);
  }

  apply(conjs: RefVector) {
    while (this.reduceVarSet(conjs));
    this.newExprs.reset();
  }

  release() {
    this.rewriter.release();
    this.newExprs.reset();
    this.substMap.reset();
    this.subst.release();
  }

  private reduceVarSet(conjs: RefVector) {
    const manager = this.manager;
    const falseConj = conjs.items.find((conj) => manager.isFalse(conj));
    if (falseConj !== undefined) {
      conjs.set(0, falseConj);
      conjs.shrink(1);
    }
    let isReduced = false;
    const found = this.findDefinitions(conjs.items);
    if (found.numDefs > 0) {
      this.sortVars();
      if (this.order.length > 0) {
        const conjunction = manager.mkApp(OP_AND, conjs.items, SORT_BOOL);
        manager.incRef(conjunction);
        this.createSubstitution(found.largestIndex + 1);
        let substituted = this.subst.rewriteWithBindings(conjunction, this.substMap.items);
        substituted = assignOwned(manager, substituted, this.rewriter.rewrite(substituted));
        conjs.reset();
        conjs.push(substituted);
        flattenAndVector(manager, conjs);
        isReduced = true;
        manager.decRef(substituted);
        manager.decRef(conjunction);
      }
    }
    return this.removeUnconstrained(conjs) || isReduced;
  }

  private findDefinitions(args: number[]) {
    const manager = this.manager;
    let numDefs = 0;
    let largestIndex = 0;
    this.map = [];
    this.pos2var = args.map(() => -1);
    this.var2pos = [];
    this.inx2var = [];
    for (let position = 0; position < args.length; position++) {
      const arg = args[position];

      manager.limit.checkpoint();
      const vars: number[] = [];
      const terms = new RefVector(manager);
      let term = -1;
      if (this.getVarEq(arg, vars, terms))
        for (let index = 0; index < vars.length; index++) {
          const variable = vars[index];

          term = assign(manager, term, terms.items[index]);
          term = assignOwned(manager, term, this.rewriter.rewrite(term));
          if (term !== terms.items[index]) this.newExprs.push(term);
          const varIndex = manager.values[variable];
          const old = this.map[varIndex] ?? -1;
          if (old === -1) {
            this.map[varIndex] = term;
            this.inx2var[varIndex] = variable;
            this.pos2var[position] = varIndex;
            this.var2pos[varIndex] = position;
            numDefs++;
            largestIndex = Math.max(varIndex, largestIndex);
          } else if (
            manager.isUniqueValue(old) ||
            !(
              manager.isUniqueValue(term) ||
              (manager.isGroundApp(term) && !manager.isGroundApp(old)) ||
              manager.isUninterpretedConst(term)
            )
          )
            continue;
          else {
            this.pos2var[this.var2pos[varIndex]] = -1;
            this.pos2var[position] = varIndex;
            this.var2pos[varIndex] = position;
            this.map[varIndex] = term;
          }
          this.newExprs.pushOwned(term);
          term = -1;
        }
      release(manager, term);
      terms.reset();
    }
    return { numDefs, largestIndex };
  }

  private getVarEq(expr: number, vars: number[], terms: RefVector) {
    const manager = this.manager;
    const isEq = manager.getOp(expr) === OP_EQ;
    if (isEq) {
      const lhs = manager.getArg(expr, 0);
      const rhs = manager.getArg(expr, 1);
      const isSwapped = !this.isVariable(lhs);
      if (this.isVariable(isSwapped ? rhs : lhs)) {
        vars.push(isSwapped ? rhs : lhs);
        terms.push(isSwapped ? lhs : rhs);
        return true;
      }
    }
    const sort = isEq ? manager.sorts[manager.getArg(expr, 0)] : manager.sorts[expr];
    if (sort !== SORT_BOOL && sort !== SORT_INT) return false;
    const isNegated = manager.isNot(expr);
    const solved =
      sort === SORT_INT
        ? this.solveArithEq(expr)
        : this.solveBasic(isNegated ? manager.getArg(expr, 0) : expr, !isNegated);
    const isFound =
      solved !== expr &&
      manager.getOp(solved) === OP_EQ &&
      this.isVariable(manager.getArg(solved, 0));
    if (isFound) {
      vars.push(manager.getArg(solved, 0));
      terms.push(manager.getArg(solved, 1));
    }
    manager.decRef(solved);
    return isFound;
  }

  private getInvertibleConst(expr: number): bigint | undefined {
    const manager = this.manager;
    if (manager.getOp(expr) === OP_UMINUS) {
      const inner = this.getInvertibleConst(manager.getArg(expr, 0));
      return inner === undefined ? undefined : -inner;
    }
    const value = manager.getNumeral(expr);
    return value === 1n || value === -1n ? value : undefined;
  }

  private getInvertibleMul(expr: number) {
    const manager = this.manager;
    if (this.isVariable(expr)) return { variable: expr, coefficient: 1n };
    if (manager.getOp(expr) !== OP_MUL || manager.getNumArgs(expr) !== 2) return undefined;
    const first = manager.getArg(expr, 0);
    const second = manager.getArg(expr, 1);
    const secondValue = this.getInvertibleConst(second);
    if (this.isVariable(first) && secondValue !== undefined)
      return { variable: first, coefficient: secondValue };
    const firstValue = this.getInvertibleConst(first);
    if (this.isVariable(second) && firstValue !== undefined)
      return { variable: second, coefficient: firstValue };
    return undefined;
  }

  private solveLinear(lhs: number, rhs: number): SolvedVar | undefined {
    const manager = this.manager;
    if (manager.sorts[lhs] !== SORT_INT) return undefined;
    const todo: SignedExpr[] = [
      { isLeft: true, expr: lhs },
      { isLeft: false, expr: rhs },
    ];
    const done: SignedExpr[] = [];
    for (let item = todo.pop(); item !== undefined; item = todo.pop()) {
      const op = manager.getOp(item.expr);
      if (op === OP_ADD)
        for (let index = 0; index < manager.getNumArgs(item.expr); index++)
          todo.push({ isLeft: item.isLeft, expr: manager.getArg(item.expr, index) });
      else if (op === OP_SUB) {
        todo.push({ isLeft: item.isLeft, expr: manager.getArg(item.expr, 0) });
        for (let index = 1; index < manager.getNumArgs(item.expr); index++)
          todo.push({ isLeft: !item.isLeft, expr: manager.getArg(item.expr, index) });
      } else if (op === OP_UMINUS)
        todo.push({ isLeft: !item.isLeft, expr: manager.getArg(item.expr, 0) });
      else {
        const mul = this.getInvertibleMul(item.expr);
        if (mul === undefined) {
          done.push(item);
          continue;
        }
        done.push(...todo);
        const coefficient = 1n / mul.coefficient;
        const isLeft = item.isLeft;
        const terms = new RefVector(manager);
        for (const summand of done) {
          const factor = summand.isLeft === isLeft ? -coefficient : coefficient;
          terms.push(
            factor === 1n
              ? summand.expr
              : manager.mkApp(OP_MUL, [manager.mkNumeral(factor), summand.expr], SORT_INT),
          );
        }
        const term =
          terms.size === 0
            ? manager.mkNumeral(0n)
            : terms.size === 1
              ? terms.items[0]
              : manager.mkApp(OP_ADD, terms.items, SORT_INT);
        manager.incRef(term);
        terms.reset();
        return { variable: mul.variable, term };
      }
    }
    return undefined;
  }

  private mkArithEqCore(inputLeft: number, inputRight: number) {
    const manager = this.manager;
    const solved = this.solveLinear(inputLeft, inputRight);
    if (solved !== undefined) {
      const result = manager.mkEq(solved.variable, solved.term);
      manager.incRef(result);
      manager.decRef(solved.term);
      return result;
    }
    const isLeftZero = manager.getNumeral(inputLeft) === 0n;
    const left = isLeftZero ? inputRight : inputLeft;
    const right = isLeftZero ? inputLeft : inputRight;
    const isBinarySum =
      manager.getNumeral(right) === 0n &&
      manager.getOp(left) === OP_ADD &&
      manager.getNumArgs(left) === 2;
    const negatedSecond = isBinarySum
      ? manager.getTimesMinusOneArg(manager.getArg(left, 1))
      : undefined;
    const negatedFirst = isBinarySum
      ? manager.getTimesMinusOneArg(manager.getArg(left, 0))
      : undefined;
    const result =
      negatedSecond !== undefined
        ? manager.mkEq(manager.getArg(left, 0), negatedSecond)
        : negatedFirst !== undefined
          ? manager.mkEq(manager.getArg(left, 1), negatedFirst)
          : manager.mkEq(left, right);
    manager.incRef(result);
    return result;
  }

  private tryIntMulSolve(atom: number) {
    const manager = this.manager;
    if (manager.sorts[manager.getArg(atom, 0)] !== SORT_INT) return -1;
    const isMulOnLeft = manager.getOp(manager.getArg(atom, 1)) !== OP_MUL;
    if (isMulOnLeft && manager.getOp(manager.getArg(atom, 0)) !== OP_MUL) return -1;
    const lhs = manager.getArg(atom, isMulOnLeft ? 1 : 0);
    const product = manager.getArg(atom, isMulOnLeft ? 0 : 1);
    if (manager.getNumArgs(product) !== 2) return -1;
    const isNumeralSecond = !manager.isNumeral(manager.getArg(product, 0));
    if (isNumeralSecond && !manager.isNumeral(manager.getArg(product, 1))) return -1;
    const first = manager.getArg(product, isNumeralSecond ? 1 : 0);
    const second = manager.getArg(product, isNumeralSecond ? 0 : 1);
    if (manager.getNumeralValue(first) === 0n) {
      const result = manager.mkEq(lhs, manager.mkNumeral(0n));
      manager.incRef(result);
      return result;
    }
    const held = new RefVector(manager);
    const quotientEq = manager.mkEq(second, manager.mkApp(OP_IDIV, [lhs, first], SORT_INT));
    held.push(quotientEq);
    const zero = manager.mkNumeral(0n);
    held.push(zero);
    const remainder = manager.mkApp(OP_MOD, [lhs, first], SORT_INT);
    held.push(remainder);
    const remainderEq = manager.mkEq(zero, remainder);
    held.push(remainderEq);
    const result = manager.mkApp(OP_AND, [quotientEq, remainderEq], SORT_BOOL);
    manager.incRef(result);
    held.items.reverse();
    held.reset();
    return result;
  }

  private solveArithEq(atom: number) {
    const manager = this.manager;
    const mulSolved = this.tryIntMulSolve(atom);
    if (mulSolved !== -1) return mulSolved;
    const lhs = manager.getArg(atom, 0);
    const rhs = manager.getArg(atom, 1);
    let variable = assign(manager, -1, lhs);
    let term = assign(manager, -1, rhs);
    const solved = this.solveLinear(lhs, rhs);
    if (solved !== undefined) {
      variable = assign(manager, variable, solved.variable);
      term = assignOwned(manager, term, solved.term);
    }
    const result = this.mkArithEqCore(variable, term);
    manager.decRef(term);
    manager.decRef(variable);
    return result;
  }

  private solveBasic(atom: number, isPositive: boolean): number {
    const manager = this.manager;
    let result = assign(manager, -1, atom);
    if (manager.getOp(atom) === OP_EQ) {
      const lhs = manager.getArg(atom, 0);
      const rhs = manager.getArg(atom, 1);
      if (manager.isNot(lhs) && this.isVariable(manager.getArg(lhs, 0)))
        result = assign(manager, result, manager.mkEq(manager.getArg(lhs, 0), mkNot(manager, rhs)));
      else if (manager.isNot(rhs) && this.isVariable(manager.getArg(rhs, 0)))
        result = assign(manager, result, manager.mkEq(manager.getArg(rhs, 0), mkNot(manager, lhs)));
      else if (this.isVariable(rhs) && !this.isVariable(lhs))
        result = assign(manager, result, manager.mkEq(rhs, lhs));
    }
    if (manager.getOp(atom) === OP_ITE) {
      const condition = manager.getArg(atom, 0);
      const thenExpr = manager.getArg(atom, 1);
      const elseExpr = manager.getArg(atom, 2);
      const thenSolved = this.solveBasic(thenExpr, true);
      const elseSolved = this.solveBasic(elseExpr, true);
      if (
        manager.getOp(thenSolved) === OP_EQ &&
        manager.getOp(elseSolved) === OP_EQ &&
        manager.getArg(thenSolved, 0) === manager.getArg(elseSolved, 0)
      ) {
        const thenTerm = manager.getArg(thenSolved, 1);
        const ite = manager.mkApp(
          OP_ITE,
          [condition, thenTerm, manager.getArg(elseSolved, 1)],
          manager.sorts[thenTerm],
        );
        result = assign(manager, result, manager.mkEq(manager.getArg(thenSolved, 0), ite));
      }
      manager.decRef(elseSolved);
      manager.decRef(thenSolved);
    }
    if (this.isVariable(atom) && manager.sorts[atom] === SORT_BOOL)
      return assign(
        manager,
        result,
        manager.mkEq(atom, isPositive ? manager.trueExpr : manager.falseExpr),
      );
    if (isPositive) return result;
    const negated = assign(manager, -1, mkNot(manager, result));
    manager.decRef(result);
    return negated;
  }

  private sortVars() {
    const manager = this.manager;
    const definitions = this.map;
    const getDefinition = (index: number) => definitions[index] ?? -1;
    this.order = [];
    let isFound = false;
    for (let index = 0; index < definitions.length; index++) {
      const definition = getDefinition(index);
      if (
        definition === -1 ||
        manager.hasQuantifierFlags[definition] ||
        isOccurring(manager, manager.values[this.inx2var[index]], definition)
      )
        definitions[index] = -1;
      else isFound = true;
    }
    if (!isFound) return;
    const visiting = new Set<number>();
    const done = new Set<number>();
    for (let index = 0; index < definitions.length; index++) {
      if (getDefinition(index) === -1) continue;
      const todo: [number, number][] = [[this.inx2var[index], 0]];
      while (todo.length > 0) {
        const frame = todo[todo.length - 1];
        const expr = frame[0];
        if (done.has(expr)) {
          todo.pop();
          continue;
        }
        if (manager.kinds[expr] === KIND_VAR) {
          const varIndex = manager.values[expr];
          if (frame[1] === 0 && getDefinition(varIndex) !== -1) {
            if (!visiting.has(expr)) {
              visiting.add(expr);
              frame[1] = 1;
              todo.push([getDefinition(varIndex), 0]);
              continue;
            }
            visiting.delete(expr);
            definitions[varIndex] = -1;
          } else if (frame[1] === 1) {
            visiting.delete(expr);
            if (getDefinition(varIndex) !== -1) this.order.push(varIndex);
          }
        } else {
          let isPushed = false;
          while (frame[1] < manager.getNumArgs(expr) && !isPushed) {
            const arg = manager.getArg(expr, frame[1]++);
            if (!done.has(arg)) {
              todo.push([arg, 0]);
              isPushed = true;
            }
          }
          if (isPushed) continue;
        }
        done.add(expr);
        todo.pop();
      }
    }
  }

  private createSubstitution(size: number) {
    const manager = this.manager;
    this.substMap.reset();
    this.substMap.resize(size);
    this.subst.reset();
    this.subst.setInvBindings(this.substMap.items);
    for (const index of this.order) {
      const definition = this.map[index];
      const result = manager.isGroundApp(definition)
        ? assign(manager, -1, definition)
        : this.subst.rewrite(definition);
      const position = size - index - 1;
      this.subst.updateInvBindingAt(position, result);
      this.substMap.setOwned(position, result);
    }
  }

  private isUnconstrained(variable: number, term: number, position: number, conjs: number[]) {
    const manager = this.manager;
    const index = manager.values[variable];
    return (
      manager.sorts[variable] === SORT_INT &&
      !isOccurring(manager, index, term) &&
      conjs.every((conj, other) => other === position || !isOccurring(manager, index, conj))
    );
  }

  private removeUnconstrained(conjs: RefVector) {
    const manager = this.manager;
    let isReduced = false;
    for (let isChanged = true; isChanged;) {
      isChanged = false;
      for (let position = 0; position < conjs.size; position++) {
        const conj = conjs.items[position];
        if (!manager.isNot(conj) || manager.getOp(manager.getArg(conj, 0)) !== OP_EQ) continue;
        const lhs = manager.getArg(manager.getArg(conj, 0), 0);
        const rhs = manager.getArg(manager.getArg(conj, 0), 1);
        if (
          (this.isVariable(lhs) && this.isUnconstrained(lhs, rhs, position, conjs.items)) ||
          (this.isVariable(rhs) && this.isUnconstrained(rhs, lhs, position, conjs.items))
        ) {
          conjs.set(position, manager.trueExpr);
          isReduced = true;
          isChanged = true;
        }
      }
    }
    return isReduced;
  }
}
