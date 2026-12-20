import { SmtTacticError } from "../../../../errors";
import {
  type AstManager,
  getSymbolName,
  KIND_APP,
  KIND_QUANTIFIER,
  KIND_VAR,
  OP_AND,
  OP_IMPLIES,
  SORT_BOOL,
  QUANTIFIER_FORALL,
} from "../ast";
import { flattenAndVector, forEachExpr, mkForall, mkExists } from "../ast-util";
import { assign, assignOwned, release } from "../expr-ref";
import { LabelRewriter } from "../label-rewriter";
import { RefVector } from "../ref-vector";
import { DEFAULT_PRINT_ENVIRONMENT, printExpr } from "../smt2-printer";
import { getUsedVars, VarSubst } from "../var-subst";
import { simplifyQuantifiers } from "../qe";
import { QuantifierHoister } from "../quant-hoist";
import type { DatalogContext } from "./dl-context";
import { Hnf } from "./hnf";
import type { RuleSet } from "./dl-rule-set";
import { getPresent } from "../../../../get-present";

export const mkPp = (manager: AstManager, expr: number) =>
  printExpr(manager, DEFAULT_PRINT_ENVIRONMENT, expr);

const outputPredicate = (manager: AstManager, predicate: number) =>
  `${getSymbolName(manager.funcDecls[manager.decls[predicate]].name)}(${manager
    .getArgs(predicate)
    .map((arg) =>
      manager.kinds[arg] === KIND_VAR ? `#${manager.values[arg]}` : mkPp(manager, arg),
    )
    .join(",")})`;

export class Rule {
  refCount = 0;
  parent: Rule | undefined;

  constructor(
    public head: number,
    readonly tail: number[],
    readonly isNegated: boolean[],
    readonly uninterpretedSize: number,
    readonly positiveSize: number,
    readonly name: string | undefined,
  ) {}

  getDecl(manager: AstManager) {
    return manager.decls[this.head];
  }

  getTailDecl(manager: AstManager, index: number) {
    return manager.decls[this.tail[index]];
  }

  hasNegation() {
    for (let index = 0; index < this.uninterpretedSize; index++)
      if (this.isNegated[index]) return true;
    return false;
  }

  getNameText() {
    return this.name ?? "<null>";
  }

  // Z3 quirk: rule::get_vars gives an unused variable index the Bool sort.
  getVars(manager: AstManager) {
    return getRuleVars(manager, this).map((innerSort) => innerSort ?? SORT_BOOL);
  }

  display(context: DatalogContext) {
    const manager = context.manager;
    const head = `${this.getNameText()}:\n${outputPredicate(manager, this.head)}`;
    if (this.tail.length === 0) return `${head}.\n`;
    const tail = this.tail.map(
      (literal, index) =>
        `\n ${this.isNegated[index] ? "not " : ""}${
          context.isPredicate(literal) ? outputPredicate(manager, literal) : mkPp(manager, literal)
        }`,
    );
    return `${head} :- ${tail.join(",")}.\n`;
  }
}

export const getRuleVars = (manager: AstManager, rule: Rule) =>
  getUsedVars(manager, [rule.head, ...rule.tail]);

export class BindVariables {
  private vars: number[] = [];

  constructor(private manager: AstManager) {}

  addVar(variable: number) {
    this.manager.incRef(variable);
    this.vars.push(variable);
  }

  release() {
    for (const variable of this.vars) this.manager.decRef(variable);
  }

  apply(fml: number, isForall: boolean) {
    const manager = this.manager;
    if (this.vars.length === 0) return fml;
    const bound = new Map<number, number>();
    const names: string[] = [];
    const sorts: number[] = [];
    const todo: number[] = [];
    // The arguments of an application are abstracted last to first, as Z3's stack pops them.
    const abstract = (term: number, scope: number, cache: Map<number, number>): number => {
      const size = todo.length;
      todo.push(term);
      while (todo.length > size) {
        const current = todo[todo.length - 1];
        if (cache.has(current)) {
          todo.pop();
          continue;
        }
        const kind = manager.kinds[current];
        if (kind === KIND_VAR) cache.set(current, current);
        else if (kind === KIND_QUANTIFIER) {
          const data = manager.getQuantifier(current);
          const innerScope = scope + data.sorts.length;
          const innerCache = new Map<number, number>();
          const patterns = data.patterns.map((pattern) =>
            abstract(pattern, innerScope, innerCache),
          );
          cache.set(
            current,
            manager.mkQuantifier({
              ...data,
              patterns,
              body: abstract(data.body, innerScope, innerCache),
            }),
          );
        } else if (this.vars.includes(current)) {
          const existing =
            bound.get(current) ??
            (() => {
              const variable = manager.mkVar(names.length, manager.sorts[current]);
              names.push(manager.getDeclName(current));
              sorts.push(manager.sorts[current]);
              bound.set(current, variable);
              return variable;
            })();
          cache.set(
            current,
            scope === 0
              ? existing
              : manager.mkVar(scope + manager.values[existing], manager.sorts[existing]),
          );
        } else {
          const args: number[] = [];
          let isAllVisited = true;
          for (const arg of manager.getArgs(current)) {
            const abstracted = cache.get(arg);
            if (abstracted === undefined) {
              todo.push(arg);
              isAllVisited = false;
            } else if (isAllVisited) args.push(abstracted);
          }
          if (!isAllVisited) continue;
          cache.set(
            current,
            args.every((arg, index) => arg === manager.getArg(current, index))
              ? current
              : manager.mkApp(manager.decls[current], args, manager.sorts[current]),
          );
        }
        todo.pop();
      }
      return cache.get(term) ?? term;
    };
    const body = abstract(fml, 0, new Map());
    if (names.length === 0) return body;
    sorts.reverse();
    names.reverse();
    return isForall ? mkForall(manager, sorts, names, body) : mkExists(manager, sorts, names, body);
  }
}

export class RuleManager {
  private hnf: Hnf;
  private labelRewriter: LabelRewriter;
  private head = -1;
  private body: RefVector;
  private args: RefVector;

  constructor(
    readonly manager: AstManager,
    private context: DatalogContext,
  ) {
    this.hnf = new Hnf(manager);
    this.labelRewriter = new LabelRewriter(manager);
    this.body = new RefVector(manager);
    this.args = new RefVector(manager);
  }

  release() {
    this.labelRewriter.release();
    this.context.qe.release();
    this.args.reset();
    release(this.manager, this.head);
    this.body.reset();
  }

  private pin(expr: number) {
    this.manager.incRef(expr);
    return expr;
  }

  incRef(rule: Rule) {
    rule.refCount++;
  }

  decRef(rule: Rule) {
    const manager = this.manager;
    let current: Rule | undefined = rule;
    while (current !== undefined && --current.refCount === 0) {
      manager.decRef(current.head);
      for (const literal of current.tail) manager.decRef(literal);
      current = current.parent;
    }
  }

  setAccountingParent(rule: Rule, parent: Rule) {
    if (rule.parent !== undefined) this.decRef(rule.parent);
    rule.parent = parent;
    parent.refCount++;
  }

  assignRule(old: Rule | undefined, value: Rule) {
    value.refCount++;
    if (old !== undefined) this.decRef(old);
    return value;
  }

  mkRule(fml: number, rules: RuleSet, name?: string) {
    const manager = this.manager;
    const bound = assign(manager, -1, this.context.bindVars(fml, true));
    const unlabeled = assignOwned(manager, bound, this.labelRewriter.rewrite(bound));
    this.mkRuleCore(unlabeled, rules, name);
    release(manager, unlabeled);
  }

  private mkRuleCore(fml: number, rules: RuleSet, name: string | undefined) {
    this.hnf.setName(name);
    const fmls = this.hnf.apply(fml);
    for (const predicate of this.hnf.freshPredicates) this.context.registerPredicate(predicate);
    for (const horn of fmls) this.mkHornRule(horn, rules, name);
    for (const horn of fmls) this.manager.decRef(horn);
  }

  private mkHornRule(fml: number, rules: RuleSet, name: string | undefined) {
    const manager = this.manager;
    const body = this.body;
    body.reset();
    const index = { value: this.extractHorn(fml, body) };
    this.head = this.hoistCompound(index, this.head, body);
    const size = body.size;
    for (let position = 0; position < size; position++) {
      const hoisted = this.hoistCompound(index, assign(manager, -1, body.items[position]), body);
      body.set(position, hoisted);
      release(manager, hoisted);
    }
    const isNegated = body.items.map((literal, position) => {
      if (!manager.isNot(literal) || !this.context.isPredicate(manager.getArg(literal, 0)))
        return false;
      body.set(position, manager.getArg(literal, 0));
      return true;
    });
    this.checkValidHead(this.head);
    const created = this.assignRule(undefined, this.mk(this.head, body.items, isNegated, name));
    const rule = this.context.isFixingUnboundVars() ? this.fixUnboundVars(created, true) : created;
    rules.addRule(rule);
    this.decRef(rule);
  }

  private extractHorn(fml: number, body: RefVector) {
    const manager = this.manager;
    const matrix =
      manager.kinds[fml] === KIND_QUANTIFIER &&
      manager.getQuantifier(fml).kind === QUANTIFIER_FORALL
        ? manager.getQuantifier(fml).body
        : fml;
    const index = manager.freeVarBounds[matrix];
    if (manager.getOp(matrix) !== OP_IMPLIES) {
      this.head = assign(manager, this.head, this.ensureApp(matrix));
      return index;
    }
    const args = this.args;
    args.reset();
    this.head = assign(manager, this.head, this.ensureApp(manager.getArg(matrix, 1)));
    args.push(manager.getArg(matrix, 0));
    flattenAndVector(manager, args);
    for (const arg of args.items) body.push(this.ensureApp(arg));
    return index;
  }

  private hoistCompound(index: { value: number }, fml: number, body: RefVector): number {
    const manager = this.manager;
    if (manager.isNot(fml)) {
      const hoisted = this.hoistCompound(
        index,
        assign(manager, fml, this.ensureApp(manager.getArg(fml, 0))),
        body,
      );
      return assign(manager, hoisted, manager.mkNot(hoisted));
    }
    if (!this.context.isPredicate(fml)) return fml;
    const args = this.args;
    args.reset();
    for (let position = 0; position < manager.getNumArgs(fml); position++) {
      const arg = manager.getArg(fml, position);
      if (manager.kinds[arg] !== KIND_APP || manager.isValue(arg)) {
        args.push(arg);
        continue;
      }
      const variable = manager.mkVar(index.value++, manager.sorts[arg]);
      args.push(variable);
      body.push(manager.mkEq(variable, arg));
    }
    return assign(manager, fml, manager.mkApp(manager.decls[fml], args.items, SORT_BOOL));
  }

  ensureApp(expr: number) {
    const manager = this.manager;
    return manager.kinds[expr] === KIND_APP ? expr : manager.mkEq(expr, manager.trueExpr);
  }

  private checkValidHead(head: number) {
    const manager = this.manager;
    if (!this.context.isPredicate(head))
      throw new SmtTacticError(`Illegal head. The head predicate needs to be uninterpreted`);
    for (const arg of manager.getArgs(head))
      if (manager.kinds[arg] !== KIND_VAR && !manager.isValue(arg))
        throw new SmtTacticError("Illegal argument to predicate in head");
  }

  mk(
    head: number,
    tail: readonly number[],
    isNegated: readonly boolean[],
    name?: string,
    isNormalizing = true,
  ) {
    const manager = this.manager;
    const size = tail.length;
    const entries: number[] = Array.from({ length: size }, () => -1);
    const negated: boolean[] = Array.from({ length: size }, () => false);
    let uninterpreted = 0;
    let interpreted = size;
    for (let index = 0; index < size; index++) {
      let current = tail[index];
      let isNeg = isNegated[index] ?? false;
      if (isNeg && !this.context.isPredicate(current)) {
        current = manager.mkNot(current);
        isNeg = false;
      }
      this.pin(current);
      if (this.context.isPredicate(current)) {
        entries[uninterpreted] = current;
        negated[uninterpreted++] = isNeg;
      } else {
        entries[--interpreted] = current;
        negated[interpreted] = false;
      }
    }
    let positive = 0;
    let end = uninterpreted;
    while (positive !== end) {
      if (!negated[positive]) {
        positive++;
        continue;
      }
      end--;
      [entries[positive], entries[end]] = [entries[end], entries[positive]];
      [negated[positive], negated[end]] = [negated[end], negated[positive]];
    }
    const rule = new Rule(this.pin(head), entries, negated, uninterpreted, positive, name);
    if (isNormalizing) this.normVars(rule);
    return rule;
  }

  normVars(rule: Rule) {
    const manager = this.manager;
    const used = getRuleVars(manager, rule);
    if (used.every((sort) => sort !== undefined)) return;
    let next = 0;
    const substitution = used.map((sort) =>
      sort === undefined ? -1 : assign(manager, -1, manager.mkVar(next++, sort)),
    );
    const subst = new VarSubst(manager, false);
    const substitute = (literal: number) => {
      const applied = subst.apply(literal, substitution);
      const result = assign(manager, -1, this.ensureApp(applied));
      release(manager, applied);
      manager.decRef(literal);
      return result;
    };
    rule.head = substitute(rule.head);
    for (let index = 0; index < rule.tail.length; index++)
      rule.tail[index] = substitute(rule.tail[index]);
    subst.release();
    for (const variable of substitution) release(manager, variable);
  }

  toFormula(rule: Rule) {
    const manager = this.manager;
    const body = rule.tail.map((literal, index) =>
      rule.isNegated[index] ? manager.mkNot(literal) : literal,
    );
    const matrix =
      body.length === 0
        ? rule.head
        : manager.mkApp(
            OP_IMPLIES,
            [body.length === 1 ? body[0] : manager.mkApp(OP_AND, body, SORT_BOOL), rule.head],
            SORT_BOOL,
          );
    const used = getUsedVars(manager, [matrix]);
    if (used.length === 0) return matrix;
    const sorts = used.map((sort) => sort ?? SORT_BOOL).reverse();
    return mkForall(
      manager,
      sorts,
      sorts.map((_value, index) => getVarName(index)),
      matrix,
    );
  }

  hasQuantifiers(rule: Rule) {
    const manager = this.manager;
    for (let index = rule.uninterpretedSize; index < rule.tail.length; index++)
      if (manager.hasQuantifierFlags[rule.tail[index]]) return true;
    return false;
  }

  substitute(rule: Rule, values: number[]) {
    const subst = new VarSubst(this.manager, false);
    const head = subst.apply(rule.head, values);
    const tail = rule.tail.map((literal) => subst.apply(literal, values));
    subst.release();
    const result = this.mk(head, tail, rule.isNegated, rule.name, false);
    for (const literal of tail) this.manager.decRef(literal);
    this.manager.decRef(head);
    return result;
  }

  isFiniteDomain(rule: Rule) {
    const manager = this.manager;
    const visited = new Set<number>();
    const visit = (expr: number) =>
      manager.kinds[expr] === KIND_QUANTIFIER ||
      (manager.sorts[expr] !== SORT_BOOL && !manager.isBvSort(manager.sorts[expr]))
        ? false
        : undefined;
    for (let index = rule.uninterpretedSize; index < rule.tail.length; index++)
      if (forEachExpr(manager, rule.tail[index], visit, visited) === false) return false;
    for (let index = 0; index < rule.uninterpretedSize; index++)
      for (const arg of manager.getArgs(rule.tail[index]))
        if (forEachExpr(manager, arg, visit, visited) === false) return false;
    for (const arg of manager.getArgs(rule.head))
      if (forEachExpr(manager, arg, visit, visited) === false) return false;
    return true;
  }

  mkQuery(query: number, rules: RuleSet) {
    const manager = this.manager;
    const names: string[] = [];
    const sorts: number[] = [];
    const hoister = new QuantifierHoister(manager);
    let body = hoister.pullQuantifierBound(
      false,
      this.context.bindVars(query, false),
      sorts,
      names,
    );
    hoister.release();
    let vars = getUsedVars(manager, [body]);
    while (vars.includes(undefined)) {
      let next = 0;
      const args = vars.map((sort) =>
        sort === undefined ? manager.mkVar(0, SORT_BOOL) : manager.mkVar(next++, sort),
      );
      const subst = new VarSubst(manager, false);
      body = assignOwned(manager, body, subst.apply(body, args));
      subst.release();
      vars = getUsedVars(manager, [body]);
    }
    if (manager.kinds[body] !== KIND_APP) throw new SmtTacticError("Query body is not well-formed");
    while (vars.length > names.length) names.push(String(names.length));
    const domain = vars.map(getPresent).reverse();
    names.reverse();
    const queryPredicate = this.context.mkFreshHeadPredicate("query", "", domain);
    rules.setOutputPredicate(queryPredicate);
    this.context.addGenericModelConverter([{ decl: queryPredicate, def: -1 }]);
    const head = assign(
      manager,
      -1,
      manager.mkApp(
        queryPredicate,
        domain.map((sort, index) => manager.mkVar(domain.length - index - 1, sort)),
        SORT_BOOL,
      ),
    );
    const implication = assign(manager, -1, manager.mkApp(OP_IMPLIES, [body, head], SORT_BOOL));
    const ruleExpr = assign(
      manager,
      -1,
      domain.length === 0 ? implication : mkForall(manager, domain, names, implication),
    );
    this.mkRule(ruleExpr, rules);
    release(manager, ruleExpr);
    release(manager, implication);
    release(manager, head);
    release(manager, body);
    return queryPredicate;
  }

  fixUnboundVars(rule: Rule, isTryingQe: boolean) {
    const reduced = this.context.reduceUnboundVars(rule);
    const manager = this.manager;
    if (!this.context.isFixingUnboundVars()) return reduced;
    if (reduced.uninterpretedSize === reduced.tail.length) return reduced;
    const counted = getUsedVars(manager, [
      reduced.head,
      ...reduced.tail.slice(0, reduced.uninterpretedSize),
    ]);
    const tail = reduced.tail.slice(0, reduced.uninterpretedSize);
    const isNegated = reduced.isNegated.slice(0, reduced.uninterpretedSize);
    const unbound = new Set<number>();
    const withUnbound: number[] = [];
    for (let index = reduced.uninterpretedSize; index < reduced.tail.length; index++) {
      const literal = reduced.tail[index];
      let hasUnbound = false;
      for (const [varIndex, sort] of getUsedVars(manager, [literal]).entries()) {
        if (sort !== undefined && counted[varIndex] === undefined) {
          hasUnbound = true;
          unbound.add(varIndex);
        }
      }
      if (hasUnbound) withUnbound.push(literal);
      else {
        tail.push(literal);
        isNegated.push(false);
      }
    }
    if (withUnbound.length === 0) return reduced;
    const unboundTail = this.pin(manager.mkAnd(withUnbound));
    // Z3 numbers the substitution by the used variables only, so a gap in the indexes shifts it.
    const subst: number[] = [];
    const sorts: number[] = [];
    let quantifiedIndex = 0;
    for (const [index, sort] of getRuleVars(manager, reduced).entries()) {
      if (sort === undefined) continue;
      if (unbound.has(index)) sorts.push(sort);
      subst.push(
        manager.mkVar(unbound.has(index) ? quantifiedIndex++ : index + unbound.size, sort),
      );
    }
    const varSubst = new VarSubst(manager, false);
    const preQuant = this.pin(varSubst.apply(unboundTail, subst));
    varSubst.release();
    sorts.reverse();
    const names = sorts.map((_value, index) => String(sorts.length - 1 - index));
    const quantified = this.pin(mkExists(manager, sorts, names, preQuant));
    let fixed = isTryingQe ? this.pin(simplifyQuantifiers(manager, quantified)) : quantified;
    if (manager.kinds[fixed] !== KIND_APP) fixed = this.pin(manager.mkEq(fixed, manager.trueExpr));
    if (!manager.isTrue(fixed)) {
      tail.push(fixed);
      isNegated.push(false);
    }
    const result = this.assignRule(undefined, this.mk(reduced.head, tail, isNegated, reduced.name));
    this.setAccountingParent(result, reduced);
    this.decRef(reduced);
    return result;
  }
}

const getVarName = (index: number) =>
  `${String.fromCharCode(65 + (index % 26))}${index < 26 ? "" : Math.floor(index / 26)}`;
