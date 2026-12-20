import {
  KIND_QUANTIFIER,
  KIND_VAR,
  OP_AND,
  OP_EQ,
  OP_GE,
  OP_GT,
  OP_LE,
  OP_LT,
  OP_NOT,
  OP_OR,
  SORT_BOOL,
  SORT_INT,
  type AstManager,
  QUANTIFIER_FORALL,
  QUANTIFIER_LAMBDA,
} from "./ast";
import { flattenAndVector, flattenOrVector, pushNotOwned } from "./ast-util";
import { finishSimplifier } from "./dependent-expr-state";
import { isOccurring } from "./der";
import { ExprSafeReplace, collectUsedVars, VarSubst } from "./var-subst";
import type { Goal } from "./goal";
import { ObjHashtable } from "./hashtable";
import { RefVector } from "./ref-vector";
import { Rewriter } from "./rewriter";
import { TACTIC_REWRITER_OPTIONS } from "./rewriter-options";
import { InvVarShifter, RewriterTpl } from "./rewriter-tpl";
import { assign, assignOwned, release } from "./expr-ref";
import { EqDer } from "./qe-lite-der";
import { Fm } from "./qe-lite-fm";

const EXPAND_BOUND_LIMIT = 10000;

class ElimStar extends RewriterTpl {
  constructor(
    manager: AstManager,
    private reduce: (expr: number, body: number, patterns: number[]) => number,
  ) {
    super(manager);
  }

  reduceQuantifier(expr: number, body: number, patterns: number[]) {
    return this.reduce(expr, body, patterns);
  }
}

export class QeLite {
  private der: EqDer;
  private fm: Fm;
  private elimStar: ElimStar;
  private rewriter: Rewriter;

  constructor(
    private manager: AstManager,
    private isUsingArrayDer: boolean,
  ) {
    this.der = new EqDer(manager);
    this.fm = new Fm(manager);
    this.elimStar = new ElimStar(manager, (expr, body, patterns) =>
      this.reduceQuantifier(expr, body, patterns),
    );
    this.rewriter = new Rewriter(manager, TACTIC_REWRITER_OPTIONS);
  }

  apply(formula: number) {
    return this.elimStar.rewrite(formula);
  }

  release() {
    this.rewriter.release();
    this.elimStar.release();
    this.fm.release();
    this.der.release();
  }

  private mkAnd(args: number[]) {
    return this.manager.withTemporary(() => this.rewriter.mkAnd(args));
  }

  private mkOr(args: number[]) {
    return this.manager.withTemporary(() => this.rewriter.mkOr(args));
  }

  private reduceQuantifier(expr: number, body: number, patterns: number[]) {
    const manager = this.manager;
    const data = manager.getQuantifier(expr);
    let result = assign(manager, -1, body);
    if (data.kind === QUANTIFIER_FORALL)
      result = assign(manager, result, manager.mkApp(OP_NOT, [result], SORT_BOOL));
    const numVars = data.sorts.length;
    if (data.kind !== QUANTIFIER_LAMBDA) {
      result = this.reduceFormula((index) => index < numVars, result);
      result = this.eliminateDiseqVars(data.sorts, result);
      let expanded = this.tryExpandBoundedQuantifier(data.sorts, result);
      if (expanded !== -1) {
        if (data.kind === QUANTIFIER_FORALL)
          expanded = assignOwned(manager, expanded, pushNotOwned(manager, expanded));
        result = assignOwned(manager, result, this.rewriter.rewrite(expanded));
        manager.decRef(expanded);
        return result;
      }
    }
    if (data.kind === QUANTIFIER_FORALL)
      result = assignOwned(manager, result, pushNotOwned(manager, result));
    const updated = assign(manager, -1, manager.mkQuantifier({ ...data, body: result, patterns }));
    result = assignOwned(manager, result, this.rewriter.rewrite(updated));
    manager.decRef(updated);
    return result;
  }

  private reduceFormula(isVariableIndex: (index: number) => boolean, formula: number) {
    const manager = this.manager;
    const disjs = new RefVector(manager);
    const conjs = new RefVector(manager);
    disjs.push(formula);
    flattenOrVector(manager, disjs);
    let result = formula;
    const size = disjs.size;
    for (let index = 0; index < size; index++) {
      conjs.reset();
      conjs.push(disjs.items[index]);
      this.reduceConjs(isVariableIndex, conjs);
      result = assignOwned(manager, result, this.mkAnd(conjs.items));
      disjs.setOwned(index, result);
      result = -1;
    }
    result = assignOwned(manager, result, this.mkOr(disjs.items));
    conjs.reset();
    disjs.reset();
    return result;
  }

  reduceConjs(isVariableIndex: (index: number) => boolean, fmls: RefVector) {
    const manager = this.manager;
    flattenAndVector(manager, fmls);
    const nonGround = fmls.items.flatMap((fml, index) => (manager.isGroundApp(fml) ? [] : [index]));
    if (fmls.size > 1 && nonGround.length === 1) {
      const index = nonGround[0];
      const reduced = this.reduceFormula(isVariableIndex, assign(manager, -1, fmls.items[index]));
      fmls.set(index, reduced);
      manager.decRef(reduced);
      return;
    }
    this.der.isVariableIndex = isVariableIndex;
    this.fm.isVariableIndex = isVariableIndex;
    this.der.apply(fmls);
    this.fm.apply(fmls);
    // Z3's ar_der checks the limit for each formula, though tlapm's formulas have no arrays for it to solve.
    if (this.isUsingArrayDer)
      for (let index = 0; index < fmls.size; index++) manager.limit.checkpoint();
  }

  private collectNegativeEqualities(
    expr: number,
    index: number,
    isPositive: boolean,
    equalities: ObjHashtable,
  ): boolean {
    const manager = this.manager;
    if (manager.isGroundApp(expr)) return true;
    const kind = manager.kinds[expr];
    if (kind === KIND_VAR) return manager.values[expr] !== index;
    if (kind === KIND_QUANTIFIER) {
      const data = manager.getQuantifier(expr);
      return !isOccurring(manager, index + data.sorts.length, data.body);
    }
    const op = manager.getOp(expr);
    if (manager.isNot(expr))
      return this.collectNegativeEqualities(
        manager.getArg(expr, 0),
        index,
        !isPositive,
        equalities,
      );
    if (op === OP_AND || op === OP_OR)
      return manager.everyArg(expr, (arg) =>
        this.collectNegativeEqualities(arg, index, isPositive, equalities),
      );
    if (op === OP_EQ) {
      const isVarAt = (term: number) =>
        manager.kinds[term] === KIND_VAR && manager.values[term] === index;
      const isLeftVar = isVarAt(manager.getArg(expr, 0));
      if (isLeftVar !== isVarAt(manager.getArg(expr, 1))) {
        const value = isLeftVar ? manager.getArg(expr, 1) : manager.getArg(expr, 0);
        if (!isPositive && !isOccurring(manager, index, value)) {
          equalities.add(expr);
          return true;
        }
      }
    }
    return !isOccurring(manager, index, expr);
  }

  private eliminateDiseqVars(sorts: number[], body: number) {
    const manager = this.manager;
    const replace = new ExprSafeReplace(manager);
    let isChanged = false;
    for (let index = 0; index < sorts.length; index++) {
      const equalities = new ObjHashtable((key) => manager.hashes[key]);
      if (
        this.collectNegativeEqualities(body, index, true, equalities) &&
        equalities.size > 0 &&
        sorts[sorts.length - index - 1] === SORT_INT
      ) {
        for (const equality of equalities) replace.insert(equality, manager.falseExpr);
        isChanged = true;
      }
    }
    if (!isChanged) {
      replace.release();
      return body;
    }
    const replaced = replace.apply(body);
    const result = assignOwned(manager, body, this.rewriter.rewrite(replaced));
    manager.decRef(replaced);
    replace.release();
    return result;
  }

  private getBound(expr: number, index: number) {
    const manager = this.manager;
    const isNegated = manager.isNot(expr);
    const atom = isNegated ? manager.getArg(expr, 0) : expr;
    const op = manager.getOp(atom);
    if (op !== OP_LE && op !== OP_GE && op !== OP_LT && op !== OP_GT) return undefined;
    const isSwapped = op === OP_GE || op === OP_GT;
    const isStrict = op === OP_LT || op === OP_GT;
    const lhs = manager.getArg(atom, isSwapped ? 1 : 0);
    const rhs = manager.getArg(atom, isSwapped ? 0 : 1);
    if (manager.sorts[lhs] !== SORT_INT) return undefined;
    const isIndex = (term: number) =>
      manager.kinds[term] === KIND_VAR && manager.values[term] === index;
    const isVarOnLeft = isIndex(lhs) && manager.isNumeral(rhs);
    if (!isVarOnLeft && !(isIndex(rhs) && manager.isNumeral(lhs))) return undefined;
    const numeral = manager.getNumeralValue(isVarOnLeft ? rhs : lhs);
    const value = isVarOnLeft
      ? isStrict
        ? numeral - 1n
        : numeral
      : isStrict
        ? numeral + 1n
        : numeral;
    if (!isNegated) return { isLower: !isVarOnLeft, value };
    return { isLower: isVarOnLeft, value: isVarOnLeft ? value + 1n : value - 1n };
  }

  private tryExpandBoundedQuantifier(sorts: number[], body: number) {
    const manager = this.manager;
    const numDecls = sorts.length;
    if (numDecls === 0) return -1;
    const used = collectUsedVars(manager, body, numDecls);
    const remaining = used.flatMap((isUsed, index) => (isUsed ? [index] : []));
    if (remaining.length === 0) return -1;
    // Z3 checks the declaration at position i for the variable with de Bruijn index i, where this checks the variable's own sort.
    if (remaining.some((index) => sorts[numDecls - 1 - index] !== SORT_INT)) return -1;
    const conjs = new RefVector(manager);
    conjs.push(body);
    flattenAndVector(manager, conjs);
    const lowers: (bigint | undefined)[] = [];
    const uppers: (bigint | undefined)[] = [];
    const isBoundConj = conjs.items.map((conj) => {
      let isBound = false;
      for (const index of remaining) {
        const bound = this.getBound(conj, index);
        if (bound === undefined) continue;
        const bounds = bound.isLower ? lowers : uppers;
        const old = bounds[index];
        if (old === undefined || (bound.isLower ? bound.value > old : bound.value < old))
          bounds[index] = bound.value;
        isBound = true;
      }
      return isBound;
    });
    let domainSize = 1n;
    for (const index of remaining) {
      const lower = lowers[index];
      const upper = uppers[index];
      if (lower === undefined || upper === undefined) {
        conjs.reset();
        return -1;
      }
      const size = upper - lower + 1n;
      if (size <= 0n) {
        conjs.reset();
        return assign(manager, -1, manager.falseExpr);
      }
      domainSize *= size;
      if (domainSize > EXPAND_BOUND_LIMIT) {
        conjs.reset();
        return -1;
      }
    }
    const payload = new RefVector(manager);
    for (let position = 0; position < conjs.items.length; position++)
      if (!isBoundConj[position]) payload.push(conjs.items[position]);
    const substMap = new RefVector(manager);
    substMap.resize(numDecls);
    // Like Z3, an unused variable keeps the sort of the declaration at its index.
    for (let index = 0; index < numDecls; index++)
      if (!used[index]) substMap.set(index, manager.mkVar(index, sorts[index]));
    const values = remaining.map((index) => lowers[index] ?? 0n);
    const subst = new VarSubst(manager, false);
    const shifter = new InvVarShifter(manager);
    const disjuncts = new RefVector(manager);
    for (;;) {
      for (let position = 0; position < remaining.length; position++) {
        const index = remaining[position];

        substMap.set(index, manager.mkNumeral(values[position]));
      }
      const instConjs = new RefVector(manager);
      for (const conj of payload.items) {
        let instance = subst.apply(conj, substMap.items);
        instance = assignOwned(manager, instance, shifter.shift(instance, numDecls));
        instConjs.push(instance);
        manager.decRef(instance);
      }
      const instBody = this.mkAnd(instConjs.items);
      disjuncts.push(instBody);
      manager.decRef(instBody);
      instConjs.reset();
      let position = remaining.length - 1;
      for (; position >= 0; position--) {
        values[position]++;
        if (values[position] <= (uppers[remaining[position]] ?? 0n)) break;
        values[position] = lowers[remaining[position]] ?? 0n;
      }
      if (position < 0) break;
    }
    const result = this.mkOr(disjuncts.items);
    disjuncts.reset();
    shifter.release();
    subst.release();
    substMap.reset();
    payload.reset();
    conjs.reset();
    return result;
  }
}

export const applyQeLite = (manager: AstManager, goal: Goal) => {
  const qe = new QeLite(manager, true);
  let dep = -1;
  for (const form of goal.forms.items) dep = assign(manager, dep, form);
  if (goal.forms.items.some((form) => manager.hasQuantifierFlags[form])) {
    let formula = -1;
    const size = goal.forms.size;
    for (let index = 0; index < size && !goal.isInconsistent; index++) {
      const form = goal.forms.get(index);
      dep = assign(manager, dep, form);
      if (manager.hasQuantifierFlags[form]) {
        formula = assign(manager, formula, form);
        formula = assignOwned(manager, formula, qe.apply(formula));
        if (formula !== form) goal.update(index, formula);
      }
      if (!manager.limit.inc()) break;
    }
    release(manager, formula);
  }
  finishSimplifier(goal);
  qe.release();
  release(manager, dep);
};
