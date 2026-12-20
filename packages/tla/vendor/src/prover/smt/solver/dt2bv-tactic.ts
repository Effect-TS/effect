import { SmtTacticError } from "../../../errors";
import {
  type AstManager,
  KIND_APP,
  KIND_VAR,
  OP_DISTINCT,
  OP_DT_CONSTRUCTOR,
  OP_DT_IS,
  OP_DT_RECOGNISER,
  OP_EQ,
  OP_IMPLIES,
  OP_ITE,
  OP_ULEQ,
  SORT_BOOL,
  QUANTIFIER_FORALL,
} from "./ast";
import { mkBvApp } from "./bv-decl-plugin";
import {
  getConstructorIndex,
  getDatatypeConstructors,
  getNumConstructors,
  getRecognizerConstructor,
} from "./datatype-decl-plugin";
import { release } from "./expr-ref";
import type { Definition, Goal } from "./goal";
import { ObjMap } from "./hashtable";
import { RefVector } from "./ref-vector";
import { RewriterTpl } from "./rewriter-tpl";

// Deviation from Z3: Z3 5.3.2 takes a failed datatype for an empty enumeration and crashes.
const isEnumSort = (manager: AstManager, sort: number) => {
  if (!manager.isDatatypeSort(sort)) return false;
  const constructors = getDatatypeConstructors(manager, sort);
  return (
    constructors.length > 0 &&
    constructors.every((constructor) => manager.funcDecls[constructor].domain.length === 0)
  );
};

const getEnumBvSize = (manager: AstManager, sort: number) => {
  const numConstructors = getNumConstructors(manager, sort);
  let size = 1;
  while (2 ** size < numConstructors) size++;
  return size;
};

const mkEnumValue = (manager: AstManager, index: number, sort: number) =>
  manager.mkBvNumeral(BigInt(index), getEnumBvSize(manager, sort));

const constrainDomain = (manager: AstManager, bounds: RefVector, expr: number, sort: number) => {
  const domainSize = getNumConstructors(manager, sort);
  if ((domainSize & (domainSize - 1)) !== 0 || domainSize === 1)
    bounds.push(mkBvApp(manager, OP_ULEQ, [expr, mkEnumValue(manager, domainSize - 1, sort)]));
};

export class Enum2BvRewriter extends RewriterTpl {
  readonly enumIndexes: ObjMap<number>;
  readonly enumConsts: number[] = [];
  readonly enumBvs: number[] = [];
  readonly enumDefs: RefVector;
  readonly bounds: RefVector;
  private readonly enumConstsLimits: number[] = [];

  constructor(
    manager: AstManager,
    private fdSorts: Set<number> | undefined,
  ) {
    super(manager);
    this.enumIndexes = new ObjMap((decl) => manager.getDeclHash(decl));
    this.enumDefs = new RefVector(manager);
    this.bounds = new RefVector(manager);
  }

  private isFd(sort: number) {
    return isEnumSort(this.manager, sort) && (this.fdSorts?.has(sort) ?? true);
  }

  private throwNonFd(expr: number): never {
    throw new SmtTacticError(
      `unable to handle nested data-type expression ${this.manager.toString(expr)}`,
    );
  }

  private reduceArg(arg: number) {
    const manager = this.manager;
    const sort = manager.sorts[arg];
    if (!this.isFd(sort)) return -1;
    const bvSort = manager.mkBvSort(getEnumBvSize(manager, sort));
    if (manager.kinds[arg] === KIND_VAR) return manager.mkVar(manager.values[arg], bvSort);
    const decl = manager.decls[arg];
    if (manager.funcDecls[decl].op === OP_DT_CONSTRUCTOR)
      return mkEnumValue(manager, getConstructorIndex(manager, decl), sort);
    if (!manager.isUninterpretedConst(arg)) this.throwNonFd(arg);
    const existing = this.enumIndexes.get(decl);
    if (existing !== undefined) return manager.mkApp(this.enumBvs[existing], [], bvSort);
    const fresh = manager.mkFreshConst(manager.funcDecls[decl].name, bvSort);
    constrainDomain(manager, this.bounds, fresh, sort);
    const constructors = getDatatypeConstructors(manager, sort);
    let def = manager.mkApp(constructors[constructors.length - 1], [], sort);
    for (let index = constructors.length - 2; index >= 0; index--)
      def = manager.mkApp(
        OP_ITE,
        [
          manager.mkEq(fresh, mkEnumValue(manager, index, sort)),
          manager.mkApp(constructors[index], [], sort),
          def,
        ],
        sort,
      );
    this.enumIndexes.set(decl, this.enumConsts.length);
    manager.incDeclRef(decl);
    this.enumConsts.push(decl);
    manager.incDeclRef(manager.decls[fresh]);
    this.enumBvs.push(manager.decls[fresh]);
    this.enumDefs.push(def);
    return fresh;
  }

  reduceApp(decl: number, args: number[]) {
    const manager = this.manager;
    const op = manager.funcDecls[decl].op;
    if (op === OP_EQ) {
      const first = this.reduceArg(args[0]);
      const second = first === -1 ? -1 : this.reduceArg(args[1]);
      if (second !== -1) {
        const result = manager.mkEq(first, second);
        manager.incRef(result);
        return result;
      }
    } else if (op === OP_DISTINCT) {
      const reduced: number[] = [];
      for (const arg of args) {
        const reducedArg = this.reduceArg(arg);
        if (reducedArg === -1) break;
        reduced.push(reducedArg);
      }
      if (reduced.length === args.length) {
        const result = manager.mkApp(OP_DISTINCT, reduced, SORT_BOOL);
        manager.incRef(result);
        return result;
      }
    } else if (op === OP_DT_RECOGNISER || op === OP_DT_IS) {
      const reduced = this.reduceArg(args[0]);
      if (reduced !== -1) {
        const constructor = getRecognizerConstructor(manager, decl);
        const result = manager.mkEq(
          reduced,
          mkEnumValue(manager, getConstructorIndex(manager, constructor), manager.sorts[args[0]]),
        );
        manager.incRef(result);
        return result;
      }
    }
    for (const arg of args) if (this.isFd(manager.sorts[arg])) this.throwNonFd(arg);
    return -1;
  }

  reduceQuantifier(expr: number, body: number, patterns: number[]) {
    const manager = this.manager;
    const data = manager.getQuantifier(expr);
    const numDecls = data.sorts.length;
    const bounds = new RefVector(manager);
    let isFound = false;
    const sorts = data.sorts.map((sort, index) => {
      if (!this.isFd(sort)) return sort;
      const bvSort = manager.mkBvSort(getEnumBvSize(manager, sort));
      constrainDomain(manager, bounds, manager.mkVar(numDecls - index - 1, bvSort), sort);
      isFound = true;
      return bvSort;
    });
    if (!isFound) return -1;
    if (bounds.size > 0 && data.kind !== QUANTIFIER_FORALL) bounds.push(body);
    const newBody =
      bounds.size === 0
        ? body
        : data.kind === QUANTIFIER_FORALL
          ? manager.mkApp(OP_IMPLIES, [manager.mkAnd(bounds.items), body], SORT_BOOL)
          : manager.mkAnd(bounds.items);
    // Z3 reads the no-patterns from a vector its rewriter has shrunk: they are the quantifier's own.
    const result = manager.mkQuantifier({ ...data, sorts, body: newBody, patterns });
    manager.incRef(result);
    bounds.reset();
    return result;
  }

  push() {
    this.enumConstsLimits.push(this.enumConsts.length);
  }

  pop(numScopes: number) {
    const manager = this.manager;
    if (numScopes > 0) {
      const size = this.enumConstsLimits.length - numScopes;
      const limit = this.enumConstsLimits[size];
      for (let index = this.enumConsts.length - 1; index >= limit; index--)
        this.enumIndexes.delete(this.enumConsts[index]);
      this.enumConstsLimits.length = size;
      for (const decl of this.enumConsts.splice(limit)) manager.decDeclRef(decl);
      this.enumDefs.shrink(limit);
      for (const decl of this.enumBvs.splice(limit)) manager.decDeclRef(decl);
    }
    this.reset();
  }

  release() {
    const manager = this.manager;
    super.release();
    this.enumDefs.reset();
    for (const decl of this.enumBvs) manager.decDeclRef(decl);
    for (const decl of this.enumConsts) manager.decDeclRef(decl);
    this.bounds.reset();
  }
}

export const createDt2BvTactic = (manager: AstManager) => {
  const fdSorts = new Set<number>();
  const nonFdSorts = new Set<number>();
  const isFd = (expr: number) => isEnumSort(manager, manager.sorts[expr]);
  const argsCannotBeFd = (expr: number) => {
    for (const arg of manager.getArgs(expr)) if (isFd(arg)) nonFdSorts.add(manager.sorts[arg]);
  };
  const run = (goal: Goal) => {
    const visited = new Set<number>();
    const todo = [...goal.forms.items];
    for (let expr = todo.pop(); expr !== undefined; expr = todo.pop()) {
      if (visited.has(expr)) continue;
      visited.add(expr);
      const kind = manager.kinds[expr];
      if (kind === KIND_VAR) {
        if (isFd(expr)) fdSorts.add(manager.sorts[expr]);
        continue;
      }
      if (kind !== KIND_APP) {
        const data = manager.getQuantifier(expr);
        todo.push(data.body, ...data.patterns, ...data.noPatterns);
        continue;
      }
      manager.pushArgs(expr, todo);
      const op = manager.funcDecls[manager.decls[expr]].op;
      if (op === OP_EQ || op === OP_DISTINCT) continue;
      if ((op === OP_DT_RECOGNISER || op === OP_DT_IS) && isFd(manager.getArg(expr, 0)))
        fdSorts.add(manager.sorts[manager.getArg(expr, 0)]);
      else if (isFd(expr) && manager.getNumArgs(expr) > 0) {
        nonFdSorts.add(manager.sorts[expr]);
        argsCannotBeFd(expr);
      } else if (isFd(expr)) fdSorts.add(manager.sorts[expr]);
      else argsCannotBeFd(expr);
    }
    for (const sort of nonFdSorts) fdSorts.delete(sort);
    if (fdSorts.size > 0)
      runEnum2Bv(
        manager,
        goal,
        (visit) => {
          const size = goal.forms.size;
          for (let index = 0; index < size && !goal.isInconsistent; index++) visit(index);
        },
        fdSorts,
      );
    goal.depth++;
    return [goal];
  };
  return {
    run,
    cleanup: () => {
      fdSorts.clear();
      nonFdSorts.clear();
    },
  };
};

const runEnum2Bv = (
  manager: AstManager,
  goal: Goal,
  forEachIndex: (visit: (index: number) => void) => void,
  fdSorts?: Set<number>,
) => {
  const rewriter = new Enum2BvRewriter(manager, fdSorts);
  let rewritten = -1;
  try {
    forEachIndex((index) => {
      const next = rewriter.rewrite(goal.forms.get(index));
      release(manager, rewritten);
      rewritten = next;
      goal.update(index, rewritten, goal.getDependency(index));
    });
    const bounds = new RefVector(manager);
    for (const bound of rewriter.bounds.items) bounds.push(bound);
    rewriter.bounds.reset();
    for (const bound of bounds.items) goal.assert(bound);
    const definitions: Definition[] = [];
    for (const entry of rewriter.enumIndexes)
      definitions.push({ decl: rewriter.enumBvs[entry[1]], def: -1 });
    for (const entry of rewriter.enumIndexes)
      definitions.push({ decl: entry[0], def: rewriter.enumDefs.items[entry[1]] });
    if (definitions.length > 0) goal.addDefinitions(definitions);
    bounds.reset();
  } finally {
    release(manager, rewritten);
    rewriter.release();
  }
};
