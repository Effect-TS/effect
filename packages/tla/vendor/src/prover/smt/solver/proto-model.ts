import { SmtRewriterCanceledError } from "../../../errors";
import { TermEnumeration } from "./term-enumeration";
import {
  type AstManager,
  FAMILY_ARRAY,
  FAMILY_BV,
  FAMILY_SEQ,
  KIND_APP,
  KIND_QUANTIFIER,
  OP_ARRAY_MAP,
  OP_AS_ARRAY,
  OP_BIT2BOOL,
  OP_EXTRACT,
  SORT_BOOL,
  isArithSort,
} from "./ast";
import {
  getDatatypeConstructors,
  getNonRecConstructor,
  isRecursiveDatatype,
} from "./datatype-decl-plugin";
import { mkAsArray } from "./array-decl-plugin";
import { mkFpNumeral } from "./fpa-decl-plugin";
import { mkZero } from "./mpf";
import { RandomGen } from "./random-gen";
import { Rational } from "./rational";
import { ObjHashtable, ObjMap } from "./hashtable";
import { ModelEvaluator } from "./model-evaluator";
import { ExprSafeReplace, VarSubst } from "./var-subst";
import { RefVector } from "./ref-vector";
import { CharFactory, SeqFactory } from "./seq-factory";
import { Rewriter } from "./rewriter";
import { TACTIC_REWRITER_OPTIONS } from "./rewriter-options";
import { mkBvApp } from "./bv-decl-plugin";
import { FuncInterp } from "./func-interp";
import { getManagerSomeValue } from "./some-value";
import { getPresent } from "../../../get-present";

export class ProtoModel {
  readonly constInterps: ObjMap<number>;
  private constDecls: number[] = [];
  readonly funcInterps: ObjMap<FuncInterp>;
  private funcDecls: number[] = [];
  private auxDecls: ObjHashtable;
  private values = new Map<number, ObjHashtable>();
  private userSortValues: RefVector;
  private arithValues: RefVector;
  private bvValues: RefVector;
  private datatypeValues: RefVector;
  private enumeratedTerms: RefVector;
  private freshEnumerations = new Map<number, TermEnumeration>();
  private nextValue = new Map<number, number>();
  private freshArrayRanges: number[] = [];
  private finiteSorts = new Set<number>();
  private universes: ObjMap<RefVector>;
  private universeSorts: number[] = [];
  private boolRandom: RandomGen;
  private evaluator: ModelEvaluator;
  private rewriter: Rewriter;
  private refCount = 0;
  private isFinal = false;
  private isCompact = false;
  private seqFactory: SeqFactory | undefined;
  private charFactory: CharFactory | undefined;

  constructor(
    readonly manager: AstManager,
    isProto = false,
  ) {
    this.boolRandom = new RandomGen(manager.getNumAsts());
    this.constInterps = new ObjMap((decl) => manager.getDeclHash(decl));
    this.funcInterps = new ObjMap((decl) => manager.getDeclHash(decl));
    this.universes = new ObjMap((sort) => manager.getSortHash(sort));
    this.userSortValues = new RefVector(manager);
    this.arithValues = new RefVector(manager);
    this.bvValues = new RefVector(manager);
    this.datatypeValues = new RefVector(manager);
    this.enumeratedTerms = new RefVector(manager);
    this.auxDecls = new ObjHashtable((decl) => manager.getDeclHash(decl));
    this.evaluator = new ModelEvaluator(manager, this);
    if (isProto) this.evaluator.setExpandArrayEqualities(false);
    this.rewriter = new Rewriter(manager, TACTIC_REWRITER_OPTIONS);
  }

  registerConst(decl: number, value: number) {
    const old = this.constInterps.get(decl);
    if (old === undefined) this.manager.incDeclRef(decl);
    this.manager.incRef(value);
    if (old === undefined) this.constDecls.push(decl);
    else this.manager.decRef(old);
    this.constInterps.set(decl, value);
  }

  registerFunc(decl: number, interp: FuncInterp) {
    this.updateFuncInterp(decl, interp)?.release();
  }

  updateFuncInterp(decl: number, interp: FuncInterp) {
    const old = this.funcInterps.get(decl);
    if (old === undefined) {
      this.funcDecls.push(decl);
      this.manager.incDeclRef(decl);
    }
    this.funcInterps.set(decl, interp);
    return old;
  }

  addRecFuns() {
    const manager = this.manager;
    for (const def of manager.recFunDefs.values()) {
      if (def.rhs === -1 || this.constInterps.has(def.decl) || this.funcInterps.has(def.decl))
        continue;
      const domain = manager.funcDecls[def.decl].domain;
      if (domain.length === 0) {
        this.registerConst(def.decl, def.rhs);
        continue;
      }
      const subst = new ExprSafeReplace(manager);
      for (let index = 0; index < domain.length; index++) {
        const sort = domain[index];
        subst.insert(manager.mkVar(domain.length - index - 1, sort), manager.mkVar(index, sort));
      }
      const body = subst.apply(def.rhs);
      subst.release();
      const interp = new FuncInterp(manager, domain.length);
      interp.setElse(body);
      manager.decRef(body);
      this.registerFunc(def.decl, interp);
    }
  }

  registerAuxDecl(decl: number, interp?: FuncInterp) {
    if (interp !== undefined) this.registerFunc(decl, interp);
    this.auxDecls.add(decl);
  }

  reregisterDecl(decl: number, interp: FuncInterp, auxDecl: number) {
    const old = this.funcInterps.get(decl);
    if (old === undefined) {
      this.registerFunc(decl, interp);
      return;
    }
    this.registerFunc(auxDecl, old);
    this.auxDecls.add(auxDecl);
    this.funcInterps.set(decl, interp);
  }

  eval(expr: number, isModelCompletion: boolean) {
    this.evaluator.setModelCompletion(isModelCompletion);
    return this.evaluator.rewrite(expr);
  }

  evalExpr(expr: number, isModelCompletion: boolean) {
    const isCompleting = this.evaluator.getModelCompletion();
    this.evaluator.setModelCompletion(isModelCompletion);
    const result = this.evaluator.rewrite(expr);
    this.evaluator.setModelCompletion(isCompleting);
    return result;
  }

  tryEval(expr: number, isModelCompletion: boolean) {
    try {
      return this.eval(expr, isModelCompletion);
    } catch (error) {
      if (error instanceof SmtRewriterCanceledError) return undefined;
      throw error;
    }
  }

  resetEvalCache() {
    this.evaluator.reset();
  }

  getModelCompletion() {
    return this.evaluator.getModelCompletion();
  }

  setModelCompletion(isModelCompletion: boolean) {
    this.evaluator.setModelCompletion(isModelCompletion);
  }

  unfoldAsArray(expr: number) {
    const manager = this.manager;
    if (!manager.isApp(expr) || !isAsArray(manager, manager.decls[expr])) return expr;
    const decl = manager.funcDecls[manager.decls[expr]].parameters[0];
    return this.funcInterps.get(decl)?.getArrayInterp(decl) ?? expr;
  }

  registerUsort(sort: number, universe: readonly number[]) {
    const values = new RefVector(this.manager);
    for (const value of universe) values.push(value);
    const old = this.universes.get(sort);
    if (old === undefined) this.universeSorts.push(sort);
    else old.reset();
    this.universes.set(sort, values);
  }

  // Z3 copies universes in the hash order of its sort map, not in registration order.
  copyUsortInterps(source: ProtoModel) {
    for (const entry of source.universes) this.registerUsort(entry[0], entry[1].items);
  }

  getUniverse(sort: number): readonly number[] | undefined {
    return this.universes.get(sort)?.items;
  }

  private getValueSet(sort: number) {
    const existing = this.values.get(sort);
    if (existing !== undefined) return existing;
    const created = new ObjHashtable((value) => this.manager.hashes[value]);
    this.values.set(sort, created);
    return created;
  }

  private mkIndexedValue(index: number, sort: number) {
    const manager = this.manager;
    return isArithSort(sort)
      ? manager.mkNumeralOfSort(Rational.of(BigInt(index)), sort)
      : manager.isBvSort(sort)
        ? manager.mkBvNumeral(BigInt(index), manager.getBvSize(sort))
        : manager.mkModelValue(index, sort);
  }

  private addValue(sort: number, value: number) {
    const set = this.getValueSet(sort);
    if (set.has(value)) return;
    (isArithSort(sort)
      ? this.arithValues
      : this.manager.isBvSort(sort)
        ? this.bvValues
        : this.manager.isDatatypeSort(sort)
          ? this.datatypeValues
          : this.userSortValues
    ).push(value);
    set.add(value);
  }

  private mkValue(index: number, sort: number) {
    const value = this.mkIndexedValue(index, sort);
    this.addValue(sort, value);
    return value;
  }

  getSeqFactory() {
    this.seqFactory ??= new SeqFactory(this.manager, this);
    return this.seqFactory;
  }

  getCharFactory() {
    this.charFactory ??= new CharFactory(this.manager);
    return this.charFactory;
  }

  registerValue(value: number) {
    const manager = this.manager;
    const sort = manager.sorts[value];
    if (this.charFactory !== undefined && manager.isCharSort(sort)) {
      this.charFactory.registerValue(manager.getChar(value));
      return;
    }
    if (this.seqFactory !== undefined && manager.getSortFamily(sort) === FAMILY_SEQ) {
      this.seqFactory.registerValue(value);
      return;
    }
    if (sort !== SORT_BOOL) this.addValue(sort, value);
  }

  getSomeValue(sort: number): number {
    const manager = this.manager;
    if (this.charFactory !== undefined && manager.isCharSort(sort))
      return manager.mkChar(this.charFactory.getSomeValue());
    if (manager.isFpSort(sort) && !this.isFinal)
      return mkFpNumeral(manager, mkZero(manager.getEbits(sort), manager.getSbits(sort), false));
    if (
      manager.isFpSort(sort) ||
      manager.isRmSort(sort) ||
      manager.getSortFamily(sort) === FAMILY_SEQ ||
      manager.isCharSort(sort)
    )
      return getManagerSomeValue(manager, sort);
    if (this.isFinal) {
      const first = manager.isUninterpretedSort(sort)
        ? (this.universes.get(sort)?.items[0] ??
          this.values.get(sort)?.[Symbol.iterator]().next().value)
        : undefined;
      return first ?? getManagerSomeValue(manager, sort);
    }
    if (sort === SORT_BOOL)
      return this.boolRandom.next() % 2 === 0 ? manager.falseExpr : manager.trueExpr;
    const set = this.values.get(sort);
    if (manager.isDatatypeSort(sort)) {
      if (set !== undefined && set.size > 0) {
        const first = set[Symbol.iterator]().next();
        if (first.done !== true) return first.value;
      }
      const constructor = getNonRecConstructor(manager, sort);
      const value = manager.mkApp(
        constructor,
        manager.funcDecls[constructor].domain.map((argSort) => this.getSomeValue(argSort)),
        sort,
      );
      this.addValue(sort, value);
      return value;
    }
    if (this.finiteSorts.has(sort) && set !== undefined) {
      const random = new RandomGen(manager.getNumAsts());
      let count = 1;
      let result = manager.falseExpr;
      for (const value of set) {
        if (random.next() % count++ === 0) result = value;
        if (count > 10) break;
      }
      return result;
    }
    if (set !== undefined && set.size > 0)
      return set[Symbol.iterator]().next().value ?? this.mkValue(0, sort);
    if (manager.isArraySort(sort)) {
      const array = this.mkArrayInterp(sort);
      array.interp.setElse(this.getSomeValue(manager.getArrayRange(sort)));
      return array.value;
    }
    return this.mkValue(0, sort);
  }

  private mkArrayInterp(sort: number) {
    const manager = this.manager;
    const domain = manager.getSortParameters(sort).slice(0, -1);
    const decl = manager.mkFreshFuncDecl(null, domain, manager.getArrayRange(sort));
    const interp = new FuncInterp(manager, domain.length);
    this.registerFunc(decl, interp);
    const value = mkAsArray(manager, decl);
    this.addValue(sort, value);
    return { value, interp };
  }

  private getFreshArrayValue(sort: number) {
    const manager = this.manager;
    if (this.getValueSet(sort).size === 0) return this.getSomeValue(sort);
    const range = manager.getArrayRange(sort);
    if (this.freshArrayRanges.includes(range)) return null;
    this.freshArrayRanges.push(range);
    const rangeValue = this.getFreshValue(range);
    this.freshArrayRanges.pop();
    if (rangeValue === null) return null;
    const array = this.mkArrayInterp(sort);
    array.interp.setElse(rangeValue);
    return array.value;
  }

  private getFreshRecursiveValue(sort: number) {
    const set = this.getValueSet(sort);
    const enumeration = this.freshEnumerations.get(sort) ?? this.mkTermEnumeration(sort);
    this.freshEnumerations.set(sort, enumeration);
    for (let term = enumeration.current; term !== null; term = enumeration.current) {
      enumeration.advance();
      if (!set.has(term)) {
        this.addValue(sort, term);
        return term;
      }
    }
    return null;
  }

  private mkTermEnumeration(sort: number) {
    const manager = this.manager;
    const constructors: number[] = [];
    const visited = new Set([sort]);
    const todo = [sort];
    for (let current = todo.pop(); current !== undefined; current = todo.pop()) {
      const nested = manager.isDatatypeSort(current)
        ? getDatatypeConstructors(manager, current).flatMap((constructor) => {
            constructors.push(constructor);
            return manager.funcDecls[constructor].domain;
          })
        : [];
      for (const next of [...nested, ...manager.getSortParameters(current)]) {
        if (visited.has(next)) continue;
        visited.add(next);
        todo.push(next);
      }
    }
    return new TermEnumeration(
      manager,
      [...new Set(constructors)],
      sort,
      (argSort) => this.getSomeValue(argSort),
      (term) => this.enumeratedTerms.push(term),
    );
  }

  private getFreshDatatypeValue(sort: number): number | null {
    const manager = this.manager;
    if (isRecursiveDatatype(manager, sort)) return this.getFreshRecursiveValue(sort);
    const set = this.getValueSet(sort);
    for (const constructor of getDatatypeConstructors(manager, sort)) {
      let isFreshArgFound = false;
      const args = manager.funcDecls[constructor].domain.map((argSort) => {
        const fresh = isFreshArgFound ? null : this.getFreshValue(argSort);
        if (fresh === null) return this.getSomeValue(argSort);
        isFreshArgFound = true;
        return fresh;
      });
      const value = manager.mkApp(constructor, args, sort);
      if (!set.has(value)) {
        this.addValue(sort, value);
        return value;
      }
    }
    return set.size === 0 ? this.getSomeValue(sort) : null;
  }

  getFreshValue(sort: number): number | null {
    if (sort === SORT_BOOL || this.finiteSorts.has(sort)) return null;
    if (this.charFactory !== undefined && this.manager.isCharSort(sort))
      return this.manager.mkChar(this.charFactory.getFreshValue());
    if (this.seqFactory !== undefined && this.manager.getSortFamily(sort) === FAMILY_SEQ)
      return this.seqFactory.getFreshValue(sort);
    if (this.manager.isFpSort(sort) || this.manager.isRmSort(sort))
      return getManagerSomeValue(this.manager, sort);
    if (this.manager.isDatatypeSort(sort)) return this.getFreshDatatypeValue(sort);
    if (this.manager.isArraySort(sort)) return this.getFreshArrayValue(sort);
    const set = this.getValueSet(sort);
    const start = this.nextValue.get(sort) ?? 0;
    const manager = this.manager;
    const maxSize =
      manager.isBvSort(sort) && manager.getBvSize(sort) < 32 ? 2 ** manager.getBvSize(sort) : -1;
    let next = start;
    for (;;) {
      const value = this.mkIndexedValue(next, sort);
      const isNew = !set.has(value);
      if (isNew) this.addValue(sort, value);
      next++;
      this.nextValue.set(sort, next);
      if (maxSize !== -1 && next > maxSize + start) return null;
      if (isNew) return value;
    }
  }

  freezeUniverse(sort: number) {
    if (this.finiteSorts.has(sort)) return;
    const set = this.values.get(sort);
    if (set === undefined || set.size === 0) this.getSomeValue(sort);
    this.finiteSorts.add(sort);
  }

  isFinite(sort: number) {
    return this.manager.isUninterpretedSort(sort) && this.finiteSorts.has(sort);
  }

  getConstDecls(): readonly number[] {
    return this.constDecls;
  }

  getFuncDecls(): readonly number[] {
    return this.funcDecls;
  }

  getUninterpretedSorts() {
    if (this.isFinal) return [...this.universeSorts];
    return [...this.values.keys()].filter((sort) => this.manager.isUninterpretedSort(sort));
  }

  getKnownUniverse(sort: number): number[] {
    return [...(this.universes.get(sort)?.items ?? this.values.get(sort) ?? [])];
  }

  compress() {
    for (const decl of this.funcDecls) this.funcInterps.get(decl)?.compress();
  }

  compact() {
    if (this.isCompact) return;
    const manager = this.manager;
    const getHash = (decl: number) => manager.getDeclHash(decl);
    for (;;) {
      const sort = new DeclTopSort();
      const occurCounts = new Map<number, number>();
      const collectDeps = (decl: number, exprs: number[]) => {
        const deps = new ObjHashtable(getHash);
        for (const expr of exprs)
          forEachExpr(manager, expr, (term) => {
            if (manager.kinds[term] !== KIND_APP) return;
            const termDecl = manager.decls[term];
            const used = isAsArray(manager, termDecl)
              ? manager.funcDecls[termDecl].parameters[0]
              : termDecl;
            if (!this.constInterps.has(used) && !this.funcInterps.has(used)) return;
            deps.add(used);
            occurCounts.set(used, (occurCounts.get(used) ?? 0) + 1);
          });
        sort.insert(decl, deps);
      };
      for (const [decl, interp] of this.funcInterps) {
        if (manager.recFunDefs.has(decl)) continue;
        interp.compress();
        collectDeps(decl, [
          ...(interp.elseExpr === null ? [] : [interp.elseExpr]),
          ...interp.entries.flatMap((entry) => [...entry.args, entry.result]),
        ]);
      }
      for (const [decl, value] of this.constInterps)
        if (!manager.recFunDefs.has(decl)) collectDeps(decl, [value]);
      sort.sort();
      const rewriter = new Rewriter(manager, {
        ...TACTIC_REWRITER_OPTIONS,
        isEliminatingIte: false,
      });
      for (const decl of sort.sorted) {
        const partition = getPresent(sort.partitions.get(decl));
        const cleanup = (expr: number) =>
          this.compactExpr(rewriter, expr, partition, sort.partitions, occurCounts);
        const value = this.constInterps.get(decl);
        if (value !== undefined) {
          const cleaned = cleanup(value);
          if (cleaned !== value) this.registerConst(decl, cleaned);
          manager.decRef(cleaned);
          continue;
        }
        const interp = this.funcInterps.get(decl);
        if (interp === undefined) continue;
        if (interp.elseExpr !== null) {
          const cleaned = cleanup(interp.elseExpr);
          interp.setElse(cleaned);
          manager.decRef(cleaned);
        }
        for (const entry of interp.entries) {
          const cleaned = cleanup(entry.result);
          if (cleaned !== entry.result) interp.insertEntry(entry.args, cleaned);
          manager.decRef(cleaned);
        }
      }
      const occurrences = new Map<number, number>();
      const collectOccs = (expr: number) => {
        const decls = new Set<number>();
        forEachExpr(manager, expr, (term) => {
          if (manager.kinds[term] !== KIND_APP) return;
          const termDecl = manager.decls[term];
          decls.add(termDecl);
          if (isAsArray(manager, termDecl) || isArrayMap(manager, termDecl))
            decls.add(manager.funcDecls[termDecl].parameters[0]);
        });
        for (const decl of decls) occurrences.set(decl, (occurrences.get(decl) ?? 0) + 1);
      };
      for (const decl of sort.sorted) {
        const value = this.constInterps.get(decl);
        const interp = this.funcInterps.get(decl);
        if (value !== undefined) collectOccs(value);
        else if (interp !== undefined) {
          if (interp.elseExpr !== null) collectOccs(interp.elseExpr);
          for (const entry of interp.entries) {
            collectOccs(entry.result);
            for (const arg of entry.args) collectOccs(arg);
          }
        }
      }
      const removed = sort.sorted.filter(
        (decl) => manager.funcDecls[decl].isSkolem && !occurrences.has(decl),
      );
      for (const decl of removed) this.unregisterDecl(decl);
      rewriter.release();
      if (removed.length === 0) break;
    }
    this.isCompact = true;
  }

  private canInlineDef(decl: number, occurCounts: Map<number, number>) {
    if ((occurCounts.get(decl) ?? 0) <= 1) return true;
    const interp = this.funcInterps.get(decl);
    if (interp === undefined || interp.elseExpr === null) return false;
    const subterms = new Set<number>();
    const todo = [interp.elseExpr];
    while (todo.length > 0) {
      if (interp.entries.length + subterms.size > 8) return false;
      const expr = getPresent(todo.pop());
      if (subterms.has(expr)) continue;
      subterms.add(expr);
      if (this.manager.kinds[expr] === KIND_APP) todo.push(...this.manager.getArgs(expr));
      else if (this.manager.kinds[expr] === KIND_QUANTIFIER)
        todo.push(this.manager.getQuantifier(expr).body);
    }
    return true;
  }

  private compactExpr(
    rewriter: Rewriter,
    expr: number,
    partition: number,
    partitions: Map<number, number>,
    occurCounts: Map<number, number>,
  ) {
    const manager = this.manager;
    const trail = new RefVector(manager);
    const cache = new Map<number, number>();
    const todo = [expr];
    while (todo.length > 0) {
      const current = todo[todo.length - 1];
      if (
        manager.kinds[current] !== KIND_APP ||
        (manager.getNumArgs(current) === 0 && !isAsArray(manager, manager.decls[current]))
      ) {
        todo.pop();
        cache.set(current, current);
        continue;
      }
      const numTodo = todo.length;
      for (let index = 0; index < manager.getNumArgs(current); index++) {
        const arg = manager.getArg(current, index);
        if (!cache.has(arg)) todo.push(arg);
      }
      if (todo.length > numTodo) continue;
      todo.pop();
      const decl = manager.decls[current];
      const funcDecl = manager.funcDecls[decl];
      const args = manager.mapArgs(current, (arg) => getPresent(cache.get(arg)));
      const arrayDecl = isAsArray(manager, decl) ? funcDecl.parameters[0] : -1;
      const interp = this.funcInterps.get(arrayDecl === -1 ? decl : arrayDecl);
      const result = manager.withTemporary(() => {
        if (arrayDecl !== -1 && interp !== undefined && this.canInlineDef(arrayDecl, occurCounts)) {
          const arrayInterp = interp.getArrayInterp(arrayDecl);
          if (arrayInterp !== undefined) return arrayInterp;
        }
        if (
          arrayDecl === -1 &&
          funcDecl.isSkolem &&
          interp !== undefined &&
          this.canInlineDef(decl, occurCounts) &&
          interp.getInterp() !== null &&
          partitions.get(decl) !== partition
        ) {
          const subst = new VarSubst(manager, false);
          const substituted = subst.apply(getPresent(interp.getInterp()), args);
          subst.release();
          manager.releaseLater(substituted);
          return substituted;
        }
        if (funcDecl.family === FAMILY_BV && funcDecl.op === OP_BIT2BOOL) {
          const index = funcDecl.parameters[0];
          return manager.mkEq(
            mkBvApp(manager, OP_EXTRACT, [args[0]], [index, index]),
            manager.mkBvNumeral(1n, 1),
          );
        }
        return rewriter.mkApp(decl, args, manager.sorts[current]);
      });
      // Z3 trails only the terms that change, so the rewriter caches no other subterm.
      if (result === current) manager.decRef(result);
      else trail.pushOwned(result);
      cache.set(current, result);
    }
    const result = rewriter.rewrite(getPresent(cache.get(expr)));
    trail.reset();
    return result;
  }

  completePartialFunc(decl: number, isUsingFresh: boolean) {
    const interp = this.funcInterps.get(decl);
    if (interp === undefined || !interp.isPartial()) return;
    const range = this.manager.funcDecls[decl].range;
    const fresh = isUsingFresh ? this.getFreshValue(range) : null;
    interp.setElse(fresh ?? interp.getMaxOccResult() ?? this.getSomeValue(range));
  }

  completePartialFuncs(isUsingFresh: boolean) {
    for (let index = 0; index < this.funcDecls.length; index++)
      this.completePartialFunc(this.funcDecls[index], isUsingFresh);
  }

  private cleanupExpr(trail: RefVector, expr: number, foundAuxDecls: ObjHashtable) {
    const manager = this.manager;
    trail.reset();
    const cache = new Map<number, number>();
    const todo = [expr];
    while (todo.length > 0) {
      const current = todo[todo.length - 1];
      if (manager.isUninterpretedConst(current)) {
        todo.pop();
        const decl = manager.decls[current];
        const existing = this.constInterps.get(decl);
        const value = existing ?? this.getSomeValue(manager.sorts[current]);
        if (existing === undefined) this.registerConst(decl, value);
        cache.set(current, value);
        continue;
      }
      if (manager.kinds[current] !== KIND_APP || manager.getNumArgs(current) === 0) {
        todo.pop();
        cache.set(current, current);
        continue;
      }
      const numTodo = todo.length;
      for (let index = 0; index < manager.getNumArgs(current); index++) {
        const arg = manager.getArg(current, index);
        if (!cache.has(arg)) todo.push(arg);
      }
      if (todo.length > numTodo) continue;
      todo.pop();
      const decl = manager.decls[current];
      if (this.auxDecls.has(decl)) foundAuxDecls.add(decl);
      const rewritten = manager.withTemporary(() =>
        this.rewriter.mkApp(
          decl,
          manager.mapArgs(current, (arg) => cache.get(arg) ?? arg),
          manager.sorts[current],
        ),
      );
      if (rewritten === current) manager.decRef(rewritten);
      else trail.pushOwned(rewritten);
      cache.set(current, rewritten);
    }
    return cache.get(expr) ?? expr;
  }

  cleanup() {
    const manager = this.manager;
    const foundAuxDecls = new ObjHashtable((decl) => manager.getDeclHash(decl));
    const trail = new RefVector(manager);
    const interps = Array.from(this.funcInterps, (entry) => entry[1]);
    for (const interp of interps)
      if (interp.elseExpr !== null)
        interp.setElse(this.cleanupExpr(trail, interp.elseExpr, foundAuxDecls));
    for (let index = 0; index < this.constDecls.length; index++) {
      const decl = this.constDecls[index];
      const value = getPresent(this.constInterps.get(decl));
      const cleaned = this.cleanupExpr(trail, value, foundAuxDecls);
      if (cleaned !== value) this.registerConst(decl, cleaned);
    }
    if (foundAuxDecls.size !== this.auxDecls.size) {
      this.funcDecls = this.funcDecls.filter(
        (decl) => !this.auxDecls.has(decl) || foundAuxDecls.has(decl),
      );
      for (const decl of this.auxDecls) if (!foundAuxDecls.has(decl)) this.unregisterDecl(decl);
      this.auxDecls = foundAuxDecls;
    }
    trail.reset();
  }

  unregisterDecl(decl: number) {
    const value = this.constInterps.get(decl);
    if (value !== undefined) {
      const index = this.constDecls.indexOf(decl);
      this.constDecls[index] = this.constDecls[this.constDecls.length - 1];
      this.constDecls.pop();
      this.constInterps.delete(decl);
      this.manager.decDeclRef(decl);
      this.manager.decRef(value);
      return;
    }
    const interp = this.funcInterps.get(decl);
    if (interp === undefined) return;
    this.funcInterps.delete(decl);
    const index = this.funcDecls.indexOf(decl);
    if (index !== -1) this.funcDecls.splice(index, 1);
    this.manager.decDeclRef(decl);
    interp.release();
  }

  incRef() {
    this.refCount++;
  }

  decRef() {
    this.refCount--;
    if (this.refCount === 0) this.release();
  }

  private release() {
    this.rewriter.release();
    this.evaluator.release();
    for (const universe of this.universes.values()) universe.reset();
    this.userSortValues.reset();
    this.arithValues.reset();
    this.bvValues.reset();
    this.datatypeValues.reset();
    for (const enumeration of this.freshEnumerations.values()) enumeration.release();
    this.enumeratedTerms.reset();
    for (const entry of this.constInterps) {
      this.manager.decDeclRef(entry[0]);
      this.manager.decRef(entry[1]);
    }
    for (const entry of this.funcInterps) {
      this.manager.decDeclRef(entry[0]);
      entry[1].release();
    }
  }

  copy() {
    const model = new ProtoModel(this.manager);
    model.isFinal = this.isFinal;
    for (const entry of this.constInterps) model.registerConst(entry[0], entry[1]);
    for (const entry of this.funcInterps) model.registerFunc(entry[0], entry[1].copy());
    for (const sort of this.getUninterpretedSorts())
      for (const value of this.getKnownUniverse(sort)) model.registerValue(value);
    model.copyUsortInterps(this);
    return model;
  }

  mkModel() {
    const model = new ProtoModel(this.manager);
    model.isFinal = true;
    for (const entry of this.constInterps) model.registerConst(entry[0], entry[1]);
    for (const entry of this.funcInterps) {
      model.registerFunc(entry[0], entry[1]);
      this.manager.decDeclRef(entry[0]);
    }
    this.funcInterps.clear();
    this.funcDecls = [];
    for (const entry of this.values)
      if (this.manager.isUninterpretedSort(entry[0]))
        for (const value of entry[1]) model.registerValue(value);
    for (const sort of this.getUninterpretedSorts())
      model.registerUsort(sort, this.getKnownUniverse(sort));
    return model;
  }

  getSomeConstInterp(decl: number) {
    return this.constInterps.get(decl) ?? this.getSomeValue(this.manager.funcDecls[decl].range);
  }
}

const isAsArray = (manager: AstManager, decl: number) =>
  manager.funcDecls[decl].family === FAMILY_ARRAY && manager.funcDecls[decl].op === OP_AS_ARRAY;

const isArrayMap = (manager: AstManager, decl: number) =>
  manager.funcDecls[decl].family === FAMILY_ARRAY && manager.funcDecls[decl].op === OP_ARRAY_MAP;

const forEachExpr = (manager: AstManager, expr: number, visit: (term: number) => void) => {
  const visited = new Set<number>();
  const walk = (term: number) => {
    if (visited.has(term)) return;
    visited.add(term);
    if (manager.kinds[term] === KIND_APP) for (const arg of manager.getArgs(term)) walk(arg);
    else if (manager.kinds[term] === KIND_QUANTIFIER) walk(manager.getQuantifier(term).body);
    visit(term);
  };
  walk(expr);
};

// Z3 never pops the path stack, so a cycle's declarations get partitions of their own.
class DeclTopSort {
  readonly sorted: number[] = [];
  readonly partitions = new Map<number, number>();
  private deps = new Map<number, ObjHashtable>();
  private dfsNums = new Map<number, number>();
  private stackS: number[] = [];
  private stackP: number[] = [];

  insert(decl: number, deps: ObjHashtable) {
    this.deps.set(decl, deps);
  }

  sort() {
    for (const decl of this.deps.keys()) this.traverse(decl);
  }

  private traverse(decl: number) {
    const dfsNum = this.dfsNums.get(decl);
    if (dfsNum !== undefined) {
      if (this.partitions.has(decl)) return;
      for (
        let top = this.stackP.at(-1);
        top !== undefined && (this.partitions.get(top) ?? -1) > dfsNum;
        top = this.stackP.at(-1)
      )
        this.stackP.pop();
      return;
    }
    const deps = this.deps.get(decl);
    if (deps === undefined) return;
    this.dfsNums.set(decl, this.dfsNums.size);
    this.stackS.push(decl);
    this.stackP.push(decl);
    for (const dep of deps) this.traverse(dep);
    if (decl !== this.stackP.at(-1)) return;
    const partition = this.sorted.length;
    for (let top = this.stackS.pop(); top !== undefined; top = this.stackS.pop()) {
      this.sorted.push(top);
      this.partitions.set(top, partition);
      if (top === decl) break;
    }
    this.stackP.pop();
  }
}
