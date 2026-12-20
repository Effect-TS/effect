import { SmtUnsupportedError } from "../../../errors";
import { KIND_APP, KIND_VAR, OP_AND, OP_EQ, OP_FALSE, OP_ITE, OP_NOT, OP_OR, OP_TRUE } from "./ast";
import type { Context } from "./context";
import type { Enode } from "./enode";
import { Rational } from "./rational";
import { RefVector } from "./ref-vector";
import { VarSubst } from "./var-subst";
import { setAt, shrink } from "./array";

const EAGER_COST_THRESHOLD = 10;

const getConstantCost = (text: string | undefined) => {
  if (text === undefined || text === "(+ weight generation)") return undefined;
  if (!/^[0-9]+(\.[0-9]+)?$/.test(text)) throw new SmtUnsupportedError(`the qi.cost ${text}`);
  return Rational.fromDecimal(text);
};

// Z3 costs a numeral as the float quotient of its int64 numerator and denominator.
const getFloat = (value: bigint) => Math.fround(Number(BigInt.asIntN(64, value)));

interface Entry {
  quantifier: number;
  bindings: Enode[];
  cost: number;
  generation: number;
  isInstantiated: boolean;
}

const grow = (array: Int32Array, index: number) => {
  const grown = new Int32Array(Math.max(2 * array.length, index + 1));
  grown.set(array);
  return grown;
};

class Checker {
  private bindings: Enode[] = [];
  private stamp = 0;
  private checkStamps = new Int32Array(1024);
  private checkResults = new Int32Array(1024);
  private enodeStamps = new Int32Array(1024);
  private enodeResults: (Enode | null | undefined)[] = [];
  private argBuffers: Enode[][] = [];
  private argDepth = 0;

  constructor(private context: Context) {}

  isSat(body: number, bindings: Enode[]) {
    return this.run(body, bindings, true);
  }

  isUnsat(body: number, bindings: Enode[]) {
    return this.run(body, bindings, false);
  }

  private run(body: number, bindings: Enode[], isTrue: boolean) {
    this.bindings = bindings;
    this.stamp++;
    return this.check(body, 0, isTrue);
  }

  private check(expr: number, depth: number, isTrue: boolean): boolean {
    const key = expr * 2 + (isTrue ? 1 : 0);
    if (key >= this.checkStamps.length) {
      this.checkStamps = grow(this.checkStamps, key);
      this.checkResults = grow(this.checkResults, key);
    }
    if (this.checkStamps[key] === this.stamp) return this.checkResults[key] === 1;
    const result = this.checkCore(expr, depth, isTrue);
    this.checkStamps[key] = this.stamp;
    this.checkResults[key] = result ? 1 : 0;
    return result;
  }

  private isAssigned(expr: number, isTrue: boolean) {
    const context = this.context;
    const value = context.isBInternalized(expr)
      ? context.getBoolVarAssignment(context.getBoolVar(expr))
      : 0;
    return value !== 0 && isTrue === value > 0;
  }

  private checkAny(expr: number, depth: number, isTrue: boolean) {
    const manager = this.context.manager;
    const numArgs = manager.getNumArgs(expr);
    for (let index = 0; index < numArgs; index++)
      if (this.check(manager.getArg(expr, index), depth, isTrue)) return true;
    return false;
  }

  private checkAll(expr: number, depth: number, isTrue: boolean) {
    const manager = this.context.manager;
    const numArgs = manager.getNumArgs(expr);
    for (let index = 0; index < numArgs; index++)
      if (!this.check(manager.getArg(expr, index), depth, isTrue)) return false;
    return true;
  }

  private checkCore(expr: number, depth: number, isTrue: boolean): boolean {
    if (depth > 600) return false;
    const context = this.context;
    const manager = context.manager;
    if (context.isBInternalized(expr) && context.isRelevant(expr))
      return this.isAssigned(expr, isTrue);
    if (manager.kinds[expr] !== KIND_APP) return false;
    const next = depth + 1;
    switch (manager.getOp(expr)) {
      case OP_TRUE:
        return isTrue;
      case OP_FALSE:
        return !isTrue;
      case OP_NOT:
        return this.check(manager.getArg(expr, 0), next, !isTrue);
      case OP_OR:
        return isTrue ? this.checkAny(expr, next, true) : this.checkAll(expr, next, false);
      case OP_AND:
        return isTrue ? this.checkAll(expr, next, true) : this.checkAny(expr, next, false);
      case OP_EQ: {
        if (!manager.isBool(manager.getArg(expr, 0))) {
          const lhs = this.getEnodeEqTo(manager.getArg(expr, 0));
          const rhs = this.getEnodeEqTo(manager.getArg(expr, 1));
          if (
            lhs === null ||
            rhs === null ||
            !context.isRelevant(lhs.owner) ||
            !context.isRelevant(rhs.owner)
          )
            return false;
          return isTrue ? lhs.root === rhs.root : context.isDiseq(lhs, rhs);
        }
        return (
          (this.check(manager.getArg(expr, 0), next, true) &&
            this.check(manager.getArg(expr, 1), next, isTrue)) ||
          (this.check(manager.getArg(expr, 0), next, false) &&
            this.check(manager.getArg(expr, 1), next, !isTrue))
        );
      }
      case OP_ITE: {
        const condition = manager.getArg(expr, 0);
        const atom = manager.isNot(condition) ? manager.getArg(condition, 0) : condition;
        if (
          condition !== manager.falseExpr &&
          (!context.isBInternalized(atom) || !context.isRelevant(condition))
        )
          return (
            this.check(manager.getArg(expr, 1), next, isTrue) &&
            this.check(manager.getArg(expr, 2), next, isTrue)
          );
        const value = context.getAssignment(context.getLiteral(condition));
        if (value === 0) return false;
        return this.check(
          value > 0 ? manager.getArg(expr, 1) : manager.getArg(expr, 2),
          next,
          isTrue,
        );
      }
      default:
        break;
    }
    const node = this.getEnodeEqTo(expr);
    if (node === null || !manager.isBool(node.owner) || !context.isRelevant(node.owner))
      return false;
    return this.isAssigned(node.owner, isTrue);
  }

  private getEnodeEqTo(expr: number): Enode | null {
    const context = this.context;
    const manager = context.manager;
    if (manager.kinds[expr] === KIND_VAR) {
      const index = manager.values[expr];
      return index < this.bindings.length ? this.bindings[this.bindings.length - index - 1] : null;
    }
    const existing = context.getEnode(expr);
    if (existing !== undefined && context.isRelevant(expr)) return existing;
    if (manager.kinds[expr] !== KIND_APP || manager.getNumArgs(expr) === 0) return null;
    if (expr >= this.enodeStamps.length) this.enodeStamps = grow(this.enodeStamps, expr);
    if (this.enodeStamps[expr] === this.stamp) return this.enodeResults[expr] ?? null;
    const depth = this.argDepth;
    if (depth === this.argBuffers.length) this.argBuffers.push([]);
    const argNodes = this.argBuffers[depth];
    shrink(argNodes, 0);
    this.argDepth = depth + 1;
    for (let index = 0; index < manager.getNumArgs(expr); index++) {
      const arg = manager.getArg(expr, index);
      const node = this.getEnodeEqTo(arg);
      if (node === null) {
        this.argDepth = depth;
        this.enodeStamps[expr] = this.stamp;
        setAt(this.enodeResults, expr, null);
        return null;
      }
      argNodes.push(node);
    }
    this.argDepth = depth;
    const found = context.findCongruent(manager.decls[expr], argNodes);
    const result = found !== undefined && context.isRelevant(found.owner) ? found : null;
    this.enodeStamps[expr] = this.stamp;
    setAt(this.enodeResults, expr, result);
    return result;
  }
}

export class QiQueue {
  private newEntries: Entry[] = [];
  private delayedEntries: Entry[] = [];
  private instantiatedTrail: number[] = [];
  private scopes: number[] = [];
  private checker: Checker;
  private subst: VarSubst;
  private instances = new Map<number, number>();
  private instanceRefs: number[] = [];
  private instanceStarts: number[] = [];
  private instanceNext: number[] = [];
  private bindingOwners: number[] = [];
  private lemmas: RefVector;
  private costExprs: number[];
  private constantCost: number | undefined;
  private eagerCostThreshold: number;
  numInstances = 0;

  constructor(private context: Context) {
    const manager = context.manager;
    this.eagerCostThreshold = context.params.qiEagerThreshold ?? EAGER_COST_THRESHOLD;
    this.checker = new Checker(context);
    const constantCost = getConstantCost(context.params.qiCost);
    this.costExprs = manager.mkQiCostExprs(constantCost);
    this.constantCost =
      constantCost === undefined
        ? undefined
        : Math.fround(getFloat(constantCost.num) / getFloat(constantCost.den));
    for (const expr of this.costExprs) manager.incRef(expr);
    // Z3's smt.qi.new_gen is the variable cost, so the queue holds that variable twice.
    manager.incRef(this.costExprs[0]);
    this.subst = new VarSubst(manager, true);
    this.lemmas = new RefVector(manager);
  }

  private getInstance(quantifier: number, bindings: number[]) {
    const manager = this.context.manager;
    const refs = this.instanceRefs;
    let hash = quantifier;
    for (const binding of bindings) hash = (Math.imul(hash, 0x9e3779b1) + binding) | 0;
    const last = this.instances.get(hash) ?? -1;
    for (let entry = last; entry !== -1; entry = this.instanceNext[entry]) {
      const start = this.instanceStarts[entry];
      let isSame = refs[start] === quantifier;
      for (let index = 0; index < bindings.length && isSame; index++)
        isSame = refs[start + 1 + index] === bindings[index];
      if (isSame) return refs[start + 1 + bindings.length];
    }
    const instance = this.subst.apply(manager.getQuantifier(quantifier).body, bindings);
    this.instances.set(hash, this.instanceStarts.length);
    this.instanceStarts.push(refs.length);
    this.instanceNext.push(last);
    manager.incRef(quantifier);
    refs.push(quantifier);
    for (const binding of bindings) {
      manager.incRef(binding);
      refs.push(binding);
    }
    refs.push(instance);
    return instance;
  }

  hasWork() {
    return this.newEntries.length > 0;
  }

  insert(quantifier: number, bindings: Enode[], generation: number) {
    const weight = this.context.manager.getQuantifier(quantifier).weight;
    this.newEntries.push({
      quantifier,
      bindings,
      cost: this.constantCost ?? weight + generation,
      generation,
      isInstantiated: false,
    });
  }

  instantiate() {
    const context = this.context;
    const entries = this.newEntries;
    this.newEntries = [];
    let sinceLastCheck = 0;
    for (const entry of entries) {
      if (context.checkCanceled()) break;
      if (this.numInstances > context.config.qiMaxInstances) {
        context.reasonUnknown = "maximum number of quantifier instances was reached";
        context.setInternalCompleted();
        break;
      }
      if (entry.cost <= this.eagerCostThreshold) this.instantiateEntry(entry);
      else if (
        this.checker.isUnsat(context.manager.getQuantifier(entry.quantifier).body, entry.bindings)
      )
        this.instantiateEntry(entry);
      else this.delayedEntries.push(entry);
      if (sinceLastCheck++ > 100) {
        if (context.isResourceLimitExceeded()) break;
        sinceLastCheck = 0;
      }
    }
  }

  private instantiateEntry(entry: Entry) {
    const context = this.context;
    if (context.isInconsistent()) return;
    entry.isInstantiated = true;
    const manager = context.manager;
    const data = manager.getQuantifier(entry.quantifier);
    if (this.checker.isSat(data.body, entry.bindings)) return;
    const owners = this.bindingOwners;
    shrink(owners, 0);
    for (const binding of entry.bindings) owners.push(binding.owner);
    const substituted = this.getInstance(entry.quantifier, owners);
    manager.incRef(substituted);
    const instance = context.rewriter.rewrite(substituted);
    if (instance !== manager.trueExpr) {
      const negated = manager.mkNot(entry.quantifier);
      const disjuncts = [negated];
      if (manager.getOp(instance) === OP_OR) manager.pushArgs(instance, disjuncts);
      else if (instance !== manager.falseExpr) disjuncts.push(instance);
      const lemma = manager.mkOr(disjuncts);
      this.lemmas.push(lemma);
      this.numInstances++;
      const newGeneration =
        data.weight > 0 || entry.cost > 0
          ? Math.trunc(entry.cost)
          : Math.max(entry.generation + 1, Math.trunc(entry.cost));
      context.internalizeAssertion(lemma, newGeneration);
    }
    manager.decRef(instance);
    manager.decRef(substituted);
  }

  finalCheckEh() {
    let isResult = true;
    for (let index = 0; index < this.delayedEntries.length; index++) {
      const entry = this.delayedEntries[index];
      if (entry.isInstantiated || entry.cost > this.context.config.qiLazyThreshold) continue;
      isResult = false;
      this.instantiatedTrail.push(index);
      this.instantiateEntry(entry);
    }
    return isResult;
  }

  push() {
    this.scopes.push(this.delayedEntries.length, this.instantiatedTrail.length, this.lemmas.size);
  }

  pop(numScopes: number) {
    const offset = this.scopes.length - numScopes * 3;
    const delayedLimit = this.scopes[offset];
    const trailLimit = this.scopes[offset + 1];
    for (let index = trailLimit; index < this.instantiatedTrail.length; index++)
      this.delayedEntries[this.instantiatedTrail[index]].isInstantiated = false;
    shrink(this.instantiatedTrail, trailLimit);
    shrink(this.delayedEntries, delayedLimit);
    this.lemmas.shrink(this.scopes[offset + 2]);
    this.newEntries = [];
    shrink(this.scopes, offset);
  }

  release() {
    const manager = this.context.manager;
    const costExprs = this.costExprs;
    this.lemmas.reset();
    this.initSearchEh();
    this.subst.release();
    for (let index = 0; index < costExprs.length - 1; index++) manager.decRef(costExprs[index]);
    manager.decRef(costExprs[0]);
    manager.decRef(costExprs[costExprs.length - 1]);
  }

  initSearchEh() {
    const manager = this.context.manager;
    for (const expr of this.instanceRefs) manager.decRef(expr);
    this.instanceRefs = [];
    this.instanceStarts = [];
    this.instanceNext = [];
    this.instances.clear();
    this.newEntries = [];
  }
}
