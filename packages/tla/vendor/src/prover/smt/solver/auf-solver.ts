import { SmtInvariantError } from "../../../errors";
import { KIND_APP, OP_ITE, OP_LT, SORT_BOOL, SORT_INT, isArithSort, type AstManager } from "./ast";
import { assign, release } from "./expr-ref";
import { combineHash } from "./hash";
import { ObjHashtable, ObjMap } from "./hashtable";
import type { ProtoModel } from "./proto-model";
import { FuncInterp } from "./func-interp";
import { RandomGen } from "./random-gen";
import { RefVector } from "./ref-vector";
import type { Rewriter } from "./rewriter";

export type Evaluate = (expr: number) => number | null;

export class InstantiationSet {
  readonly elems: ObjMap<number>;
  readonly inv: ObjMap<number>;

  constructor(private manager: AstManager) {
    const getHash = (expr: number) => manager.hashes[expr];
    this.elems = new ObjMap(getHash);
    this.inv = new ObjMap(getHash);
  }

  insert(expr: number, generation: number) {
    if (this.elems.has(expr) || this.manager.containsModelValue(expr)) return;
    this.manager.incRef(expr);
    this.elems.set(expr, generation);
  }

  remove(expr: number) {
    this.elems.delete(expr);
    this.manager.decRef(expr);
  }

  release() {
    for (const entry of this.elems) this.manager.decRef(entry[0]);
  }

  getInv(value: number) {
    return this.inv.get(value);
  }

  getGeneration(term: number) {
    return this.elems.get(term) ?? 0;
  }

  mkInverse(evaluate: Evaluate) {
    for (const entry of this.elems) {
      const value = evaluate(entry[0]);
      if (value === null) break;
      const old = this.inv.get(value);
      if (old === undefined || entry[1] < (this.elems.get(old) ?? 0)) this.inv.set(value, entry[0]);
    }
  }
}

export class Node {
  private find: Node | null = null;
  private eqcSize = 1;
  private isMono = false;
  private avoidSet: Node[] = [];
  private exceptions: number[] = [];
  private set: InstantiationSet | null = null;
  private elseExpr: number | null = null;
  private proj: number | null = null;

  constructor(readonly sort: number) {}

  isRoot() {
    return this.find === null;
  }

  getRoot(): Node {
    return this.find === null ? this : this.find.getRoot();
  }

  merge(other: Node) {
    let first = this.getRoot();
    let second = other.getRoot();
    if (first === second) return;
    if (first.eqcSize > second.eqcSize) [first, second] = [second, first];
    first.find = second;
    second.eqcSize += first.eqcSize;
    second.isMono = second.isMono || first.isMono;
    second.avoidSet = appendNew(second.avoidSet, first.avoidSet);
    second.exceptions = appendNew(second.exceptions, first.exceptions);
  }

  insertAvoid(node: Node) {
    const root = this.getRoot();
    if (!root.avoidSet.includes(node)) root.avoidSet.push(node);
  }

  insertException(expr: number) {
    const root = this.getRoot();
    if (!root.exceptions.includes(expr)) root.exceptions.push(expr);
  }

  setMonoProj() {
    this.getRoot().isMono = true;
  }

  isMonoProj() {
    return this.getRoot().isMono;
  }

  mkInstantiationSet(manager: AstManager) {
    this.set = new InstantiationSet(manager);
  }

  release() {
    this.set?.release();
  }

  insert(manager: AstManager, expr: number, generation: number) {
    if (manager.isGround(expr)) this.getRoot().set?.insert(expr, generation);
  }

  getInstantiationSet() {
    const set = this.getRoot().set;
    if (set === null) throw new SmtInvariantError("the instantiation set was not created");
    return set;
  }

  getExceptions() {
    return this.getRoot().exceptions;
  }

  getAvoidSet() {
    return this.getRoot().avoidSet;
  }

  setElse(expr: number) {
    this.getRoot().elseExpr = expr;
  }

  getElse() {
    return this.getRoot().elseExpr;
  }

  setProj(decl: number) {
    this.getRoot().proj = decl;
  }

  getProj() {
    return this.getRoot().proj;
  }
}

const appendNew = <T>(target: T[], source: T[]) => {
  if (source.length === 0) return target;
  if (target.length === 0) return source;
  for (const item of source) if (!target.includes(item)) target.push(item);
  return target;
};

interface AFINode {
  decl: number;
  node: Node;
}

const ARITY_BOUND = 2 ** 20;
const getAFIKey = (decl: number, index: number) => decl * ARITY_BOUND + index;

export class AufSolver {
  private nodes: Node[] = [];
  private uvars = new Map<string, Node>();
  private aFIs: ObjMap<AFINode>;
  private sort2k = new Map<number, number>();
  private ks: RefVector;
  private model: ProtoModel | null = null;
  private evalCache = [new Map<number, number | null>(), new Map<number, number | null>()];
  private evalCacheRange: RefVector;
  private rootNodes: Node[] = [];
  private newConstraints: number[] = [];
  private random: RandomGen;
  constructor(
    private manager: AstManager,
    readonly rewriter: Rewriter,
  ) {
    this.evalCacheRange = new RefVector(manager);
    this.ks = new RefVector(manager);
    this.random = new RandomGen(manager.limit.count >>> 0);
    manager.limit.inc();
    this.aFIs = new ObjMap((key) =>
      combineHash(manager.getDeclHash(Math.floor(key / ARITY_BOUND)), key % ARITY_BOUND),
    );
  }

  reset() {
    for (const node of this.nodes) node.release();
    this.nodes = [];
    this.uvars.clear();
    this.aFIs.clear();
    this.rootNodes = [];
    this.sort2k.clear();
    this.ks.reset();
  }

  release() {
    this.reset();
    this.resetEvalCache();
  }

  setModel(model: ProtoModel) {
    this.resetEvalCache();
    this.model = model;
  }

  private getModel() {
    if (this.model === null) throw new SmtInvariantError("the model finder has no model");
    return this.model;
  }

  private resetEvalCache() {
    this.evalCache[0].clear();
    this.evalCache[1].clear();
    this.evalCacheRange.reset();
  }

  private mkNode(key: string, map: Map<string, Node>, sort: number) {
    const existing = map.get(key);
    if (existing !== undefined) return existing;
    const node = new Node(sort);
    map.set(key, node);
    this.nodes.push(node);
    return node;
  }

  getUvar(quantifier: number, index: number) {
    const sorts = this.manager.getQuantifier(quantifier).sorts;
    return this.mkNode(`${quantifier}:${index}`, this.uvars, sorts[sorts.length - index - 1]);
  }

  getAFI(decl: number, index: number) {
    const key = getAFIKey(decl, index);
    const existing = this.aFIs.get(key);
    if (existing !== undefined) return existing.node;
    const node = new Node(this.manager.funcDecls[decl].domain[index]);
    this.nodes.push(node);
    this.aFIs.set(key, { decl, node });
    return node;
  }

  getUvarInstSet(quantifier: number, index: number) {
    return this.uvars.get(`${quantifier}:${index}`)?.getInstantiationSet() ?? null;
  }

  mkInstantiationSets() {
    for (const node of this.nodes) if (node.isRoot()) node.mkInstantiationSet(this.manager);
  }

  private cleanupInstantiationSets() {
    const manager = this.manager;
    const containsArray = (expr: number) => {
      const visited = new Set<number>();
      const todo = [expr];
      for (let term = todo.pop(); term !== undefined; term = todo.pop()) {
        if (visited.has(term)) continue;
        visited.add(term);
        if (manager.isArraySort(manager.sorts[term])) return true;
        manager.pushArgs(term, todo);
      }
      return false;
    };
    const shouldCleanup = (value: number | null) =>
      value === null ||
      (!manager.isValue(value) &&
        !manager.isArraySort(manager.sorts[value]) &&
        (manager.kinds[value] !== KIND_APP ||
          manager.getNumArgs(value) === 0 ||
          !containsArray(value)));
    for (const node of this.nodes) {
      if (!node.isRoot()) continue;
      const set = node.getInstantiationSet();
      const toDelete: number[] = [];
      for (const term of set.elems.keys())
        if (shouldCleanup(this.eval(term, true))) toDelete.push(term);
      for (const term of toDelete) set.remove(term);
      this.resetEvalCache();
    }
  }

  eval(expr: number, isModelCompletion: boolean) {
    const cache = this.evalCache[isModelCompletion ? 1 : 0];
    const cached = cache.get(expr);
    if (cached !== undefined) return cached;
    const result = this.getModel().tryEval(expr, isModelCompletion) ?? null;
    cache.set(expr, result);
    if (result !== null) this.evalCacheRange.pushOwned(result);
    return result;
  }

  private collectExceptionsValues(node: Node) {
    const result: number[] = [];
    for (const expr of node.getExceptions()) {
      const value = this.eval(expr, true);
      if (value !== null) result.push(value);
    }
    for (const avoid of node.getAvoidSet()) {
      const root = avoid.getRoot();
      const elseExpr = root.getElse();
      if (!root.isMonoProj() && elseExpr !== null) {
        const value = this.eval(elseExpr, true);
        if (value !== null) result.push(value);
      }
    }
    return result;
  }

  private pickInstanceDiffExceptions(node: Node, exceptionValues: number[]) {
    let result: number | null = null;
    let resultGeneration = Number.POSITIVE_INFINITY;
    for (const entry of node.getInstantiationSet().elems) {
      const value = this.eval(entry[0], true);
      if (value === null) return result;
      const isFound = exceptionValues.some((other) => !this.manager.areDistinct(value, other));
      if (!isFound && (result === null || entry[1] < resultGeneration)) {
        result = entry[0];
        resultGeneration = entry[1];
      }
    }
    return result;
  }

  private getKFor(sort: number) {
    const existing = this.sort2k.get(sort);
    if (existing !== undefined) return existing;
    const created = this.manager.mkFreshConst("k", sort);
    this.getModel().registerAuxDecl(this.manager.decls[created]);
    this.sort2k.set(sort, created);
    this.ks.push(created);
    return created;
  }

  private getKInterp(k: number) {
    const model = this.getModel();
    const decl = this.manager.decls[k];
    const existing = model.constInterps.get(decl);
    if (existing !== undefined) return existing;
    const fresh = model.getFreshValue(this.manager.sorts[k]);
    if (fresh === null) return null;
    model.registerConst(decl, fresh);
    return fresh;
  }

  private assertKDiseqExceptions(k: number, exceptions: number[]) {
    const kValue = this.getKInterp(k);
    if (kValue === null) return false;
    for (const exception of exceptions) {
      const value = this.eval(exception, true);
      if (value !== null && !this.manager.areDistinct(kValue, value))
        this.newConstraints.push(this.manager.mkNot(this.manager.mkEq(k, exception)));
    }
    return true;
  }

  private setProjectionElse(node: Node) {
    const set = node.getInstantiationSet();
    const exceptions = node.getExceptions();
    if (set.elems.size === 0) return;
    if (exceptions.length > 0 || node.getAvoidSet().length > 0) {
      const picked = this.pickInstanceDiffExceptions(node, this.collectExceptionsValues(node));
      if (picked !== null) {
        node.setElse(picked);
        return;
      }
      if (isArithSort(node.sort)) {
        const k = this.getKFor(node.sort);
        if (this.assertKDiseqExceptions(k, exceptions)) {
          node.insert(this.manager, k, 0);
          node.setElse(k);
          return;
        }
      }
    }
    node.setElse(set.elems.keys().next().value ?? 0);
  }

  private addMonoExceptions(node: Node) {
    if (node.sort !== SORT_INT) return;
    const manager = this.manager;
    const rewriter = this.rewriter;
    const one = assign(manager, -1, manager.mkNumeral(1n));
    let minusOne = -1;
    let plusOne = -1;
    for (const exception of node.getExceptions()) {
      minusOne = assign(manager, minusOne, rewriter.mkSub(exception, one));
      plusOne = assign(manager, plusOne, rewriter.mkAdd([exception, one]));
      node.insert(manager, plusOne, 0);
      node.insert(manager, minusOne, 0);
    }
    manager.decRef(one);
    release(manager, plusOne);
    release(manager, minusOne);
  }

  private getInstantiationSetValues(node: Node) {
    const manager = this.manager;
    const values: number[] = [];
    const found = new Set<number>();
    for (const term of node.getInstantiationSet().elems.keys()) {
      const value = this.eval(term, true);
      if (value === null) continue;
      const isFound = !manager.isUniqueValue(value) && values.includes(value);
      if (!isFound && !found.has(value)) {
        values.push(value);
        found.add(value);
      }
    }
    return values;
  }

  private mkMonoProj(node: Node) {
    const manager = this.manager;
    this.addMonoExceptions(node);
    const values = this.getInstantiationSetValues(node);
    if (values.length === 0) return;
    if (!isArithSort(node.sort) || !values.every((value) => manager.isNumeral(value))) return;
    values.sort((first, second) =>
      manager.getRationalValue(first).compare(manager.getRationalValue(second)),
    );
    const variable = manager.mkVar(0, node.sort);
    let projection = values[values.length - 1];
    for (let index = values.length - 1; index >= 1; index--)
      projection = manager.mkApp(
        OP_ITE,
        [manager.mkApp(OP_LT, [variable, values[index]], SORT_BOOL), values[index - 1], projection],
        node.sort,
      );
    const interp = new FuncInterp(manager, 1);
    interp.setElse(projection);
    const decl = manager.mkFreshFuncDecl(null, [node.sort], node.sort);
    this.getModel().registerAuxDecl(decl, interp);
    node.setProj(decl);
  }

  private mkSimpleProj(node: Node) {
    const manager = this.manager;
    this.setProjectionElse(node);
    const values = this.getInstantiationSetValues(node);
    const decl = manager.mkFreshFuncDecl(null, [node.sort], node.sort);
    const interp = new FuncInterp(manager, 1);
    this.getModel().registerAuxDecl(decl, interp);
    const elseExpr = node.getElse();
    if (elseExpr !== null) {
      const elseValue = this.eval(elseExpr, true);
      if (elseValue !== null) interp.setElse(elseValue);
    }
    for (const value of values) interp.insertNewEntry([value], value);
    node.setProj(decl);
  }

  private collectPartialFuncs() {
    const manager = this.manager;
    const model = this.getModel();
    const result = new ObjHashtable((decl) => manager.getDeclHash(decl));
    for (const entry of this.aFIs.entries()) {
      const decl = entry[1].decl;
      if (result.has(decl)) continue;
      let interp = model.funcInterps.get(decl);
      if (interp === undefined) {
        interp = new FuncInterp(manager, manager.funcDecls[decl].domain.length);
        model.registerFunc(decl, interp);
      }
      if (interp.isPartial()) result.add(decl);
    }
    return result;
  }

  private mkSortsFinite() {
    const model = this.getModel();
    for (const node of this.rootNodes)
      if (this.manager.isUninterpretedSort(node.sort) && !model.isFinite(node.sort))
        model.freezeUniverse(node.sort);
  }

  private addElemToEmptyInstSets() {
    const manager = this.manager;
    const sort2elems = new Map<number, number>();
    const needFresh: Node[] = [];
    for (const node of this.rootNodes) {
      const elems = node.getInstantiationSet().elems;
      if (elems.size === 0) {
        if (manager.isUninterpretedSort(node.sort)) needFresh.push(node);
        else node.insert(manager, this.getModel().getSomeValue(node.sort), 0);
      } else sort2elems.set(node.sort, elems.keys().next().value ?? 0);
    }
    for (const node of needFresh) {
      let elem = sort2elems.get(node.sort);
      if (elem === undefined) {
        elem = manager.mkFreshConst("elem", node.sort);
        sort2elems.set(node.sort, elem);
      }
      node.insert(manager, elem, 0);
    }
  }

  private collectRootNodes() {
    this.rootNodes = this.nodes.filter((node) => node.isRoot());
  }

  private getFIProj(decl: number, index: number) {
    return this.aFIs.get(getAFIKey(decl, index))?.node.getProj() ?? null;
  }

  private completePartialFuncs(partialFuncs: ObjHashtable) {
    const manager = this.manager;
    const model = this.getModel();
    for (const decl of partialFuncs) {
      model.completePartialFunc(decl, true);
      const interp = model.funcInterps.get(decl);
      if (interp === undefined || interp.isConstant()) continue;
      const data = manager.funcDecls[decl];
      let hasProj = false;
      const args = data.domain.map((sort, index) => {
        const variable = manager.mkVar(index, sort);
        const proj = this.getFIProj(decl, index);
        if (proj === null) return variable;
        hasProj = true;
        return manager.mkApp(proj, [variable], sort);
      });
      if (!hasProj) continue;
      const auxDecl = manager.mkFreshFuncDecl(data.name, data.domain, data.range);
      const newInterp = new FuncInterp(manager, data.domain.length);
      newInterp.setElse(manager.mkApp(auxDecl, args, data.range));
      model.reregisterDecl(decl, newInterp, auxDecl);
    }
  }

  private mkInverses() {
    const offset = this.random.next();
    const count = this.rootNodes.length;
    for (let index = count - 1; index >= 0; index--)
      this.rootNodes[(index + offset) % count]
        .getInstantiationSet()
        .mkInverse((expr) => this.eval(expr, true));
  }

  fixModel(newConstraints: number[]) {
    this.cleanupInstantiationSets();
    this.newConstraints = newConstraints;
    const partialFuncs = this.collectPartialFuncs();
    this.resetEvalCache();
    this.collectRootNodes();
    this.addElemToEmptyInstSets();
    this.mkSortsFinite();
    for (const node of this.rootNodes) {
      if (node.isMonoProj()) this.mkMonoProj(node);
      else this.mkSimpleProj(node);
    }
    this.mkInverses();
    this.completePartialFuncs(partialFuncs);
  }

  isDefaultRepresentative(term: number) {
    return this.sort2k.get(this.manager.sorts[term]) === term;
  }
}
