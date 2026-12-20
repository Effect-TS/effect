import type { AstManager } from "./ast";
import {
  FAMILY_ARITH,
  FAMILY_BASIC,
  KIND_APP,
  KIND_QUANTIFIER,
  KIND_VAR,
  OP_FALSE,
  OP_IDIV,
  OP_MOD,
  OP_REM,
  OP_MUL,
  OP_TRUE,
} from "./ast";
import { RefVector } from "./ref-vector";
import { InvVarShifter } from "./rewriter-tpl";

interface CandidateInfo {
  freeVars: Set<number>;
  boundVars: Set<number>;
  size: number;
}

interface PrePattern {
  exprs: number[];
  freeVars: Set<number>;
  index: number;
}

const PI_ARITH_WEIGHT = 5;
const PI_NON_NESTED_ARITH_WEIGHT = 10;
const MAX_SPLITS = 32;

const isSameSet = (left: Set<number>, right: Set<number>) =>
  left.size === right.size && [...left].every((element) => right.has(element));

const isSubset = (left: Set<number>, right: Set<number>) =>
  [...left].every((element) => right.has(element));

export class PatternInference {
  private candidates: RefVector;
  private candidateInfos = new Map<number, CandidateInfo>();
  private numBindings = 0;
  private noPatterns: number[] = [];
  private isArithForbidden = true;
  private isNestedArithOnly = true;
  private isBlockingLoopPatterns = true;

  constructor(private manager: AstManager) {
    this.candidates = new RefVector(manager);
  }

  private isForbidden(expr: number) {
    const manager = this.manager;
    if (manager.isGroundApp(expr)) return false;
    const decl = manager.funcDecls[manager.decls[expr]];
    if (decl.isSkolem) return true;
    if (decl.family === FAMILY_BASIC) return decl.op !== OP_TRUE && decl.op !== OP_FALSE;
    return decl.family === FAMILY_ARITH && this.isArithForbidden;
  }

  private collect(body: number) {
    const manager = this.manager;
    const cache = new Map<string, CandidateInfo | null>();
    const visit = (expr: number, delta: number): CandidateInfo | null => {
      const key = `${expr}:${delta}`;
      if (cache.has(key)) return cache.get(key) ?? null;
      let info: CandidateInfo | null = null;
      const kind = manager.kinds[expr];
      if (kind === KIND_VAR) {
        const index = manager.values[expr];
        const freeVars = new Set<number>();
        const boundVars = new Set<number>();
        if (delta <= index && index < this.numBindings + delta) freeVars.add(index - delta);
        else if (index < delta) boundVars.add(index);
        info = { freeVars, boundVars, size: 1 };
      } else if (kind === KIND_APP) {
        const childInfos = manager.mapArgs(expr, (innerArg) => visit(innerArg, delta));
        if (this.isForbidden(expr)) info = null;
        else if (manager.getNumArgs(expr) === 0)
          info = { freeVars: new Set(), boundVars: new Set(), size: 1 };
        else if (childInfos.every((childInfo) => childInfo !== null)) {
          const freeVars = new Set<number>();
          const boundVars = new Set<number>();
          let size = 1;
          for (const childInfo of childInfos) {
            if (childInfo === null) continue;
            for (const element of childInfo.freeVars) freeVars.add(element);
            for (const element of childInfo.boundVars) boundVars.add(element);
            size += childInfo.size;
          }
          info = { freeVars, boundVars, size };
          const decl = manager.funcDecls[manager.decls[expr]];
          const isArithCandidate =
            !this.isNestedArithOnly &&
            (decl.op === OP_IDIV || decl.op === OP_MOD || decl.op === OP_REM || decl.op === OP_MUL);
          if (
            freeVars.size > 0 &&
            boundVars.size === 0 &&
            (decl.family !== FAMILY_ARITH || isArithCandidate)
          ) {
            const shifter = new InvVarShifter(manager);
            const candidate = manager.withoutTemporaries(() => shifter.shift(expr, delta));
            this.addCandidate(candidate, freeVars, size);
            manager.decRef(candidate);
            shifter.release();
          }
        }
      } else if (kind === KIND_QUANTIFIER) {
        const data = manager.getQuantifier(expr);
        const count = data.sorts.length;
        const bodyInfo = visit(data.body, delta + count);
        if (bodyInfo !== null) {
          const boundVars = new Set<number>();
          for (const element of bodyInfo.boundVars) {
            if (element >= count) boundVars.add(element - count);
          }
          info = { freeVars: bodyInfo.freeVars, boundVars, size: bodyInfo.size + 1 };
        }
      }
      cache.set(key, info);
      return info;
    };
    visit(body, 0);
  }

  private addCandidate(expr: number, freeVars: Set<number>, size: number) {
    if (this.noPatterns.includes(expr) || this.candidateInfos.has(expr)) return;
    this.candidateInfos.set(expr, { freeVars, boundVars: new Set(), size });
    this.candidates.push(expr);
  }

  private isSmaller(first: number, second: number) {
    const manager = this.manager;
    const bindings = Array.from({ length: this.numBindings }, () => -1);
    const todo: [number, number][] = [[first, second]];
    while (todo.length > 0) {
      const pair = todo.pop();
      if (pair === undefined) break;
      const left = pair[0];
      const right = pair[1];
      const kind = manager.kinds[left];
      if (kind === KIND_APP) {
        if (
          manager.kinds[right] !== KIND_APP ||
          manager.decls[left] !== manager.decls[right] ||
          manager.getNumArgs(left) !== manager.getNumArgs(right) ||
          manager.values[left] !== manager.values[right]
        )
          return false;
        for (let index = 0; index < manager.getNumArgs(left); index++)
          todo.push([manager.getArg(left, index), manager.getArg(right, index)]);
      } else if (kind === KIND_VAR && manager.values[left] < this.numBindings) {
        const index = manager.values[left];
        if (bindings[index] === -1) bindings[index] = right;
        else if (bindings[index] !== right) return false;
      } else if (left !== right) return false;
    }
    return true;
  }

  private filterLoopingPatterns() {
    const result: number[] = [];
    for (const first of this.candidates.items) {
      const firstInfo = this.candidateInfos.get(first);
      if (firstInfo === undefined) continue;
      const isLooping =
        this.isBlockingLoopPatterns &&
        this.candidates.items.some((second) => {
          if (second === first) return false;
          const secondInfo = this.candidateInfos.get(second);
          return (
            secondInfo !== undefined &&
            isSameSet(firstInfo.freeVars, secondInfo.freeVars) &&
            this.isSmaller(first, second) &&
            !this.isSmaller(second, first)
          );
        });
      if (isLooping) this.candidateInfos.delete(first);
      else result.push(first);
    }
    return result;
  }

  private containsSubpattern(expr: number) {
    const manager = this.manager;
    const info = this.candidateInfos.get(expr);
    if (info === undefined) return false;
    const visited = new Set<number>([expr]);
    const todo = [expr];
    while (todo.length > 0) {
      const current = todo.pop();
      if (current === undefined) break;
      if (manager.kinds[current] !== KIND_APP) continue;
      if (current !== expr) {
        const currentInfo = this.candidateInfos.get(current);
        if (currentInfo !== undefined && isSameSet(currentInfo.freeVars, info.freeVars))
          return true;
      }
      for (let index = 0; index < manager.getNumArgs(current); index++) {
        const arg = manager.getArg(current, index);
        if (!visited.has(arg)) {
          visited.add(arg);
          todo.push(arg);
        }
      }
    }
    return false;
  }

  private mkPattern(candidate: number) {
    const manager = this.manager;
    const hasVarArg = (expr: number) =>
      manager.kinds[expr] === KIND_APP &&
      manager.someArg(expr, (innerArg) => manager.isVar(innerArg));
    if (hasVarArg(candidate)) return manager.mkPattern([candidate]);
    const args: number[] = [];
    for (let index = 0; index < manager.getNumArgs(candidate); index++) {
      const arg = manager.getArg(candidate, index);
      if (manager.kinds[arg] !== KIND_APP) return manager.mkPattern([candidate]);
      args.push(arg);
    }
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (hasVarArg(arg)) continue;
      args[index] = args[args.length - 1];
      index--;
      args.pop();
      if (manager.isGroundApp(arg)) continue;
      for (let argIndex = 0; argIndex < manager.getNumArgs(arg); argIndex++) {
        const innerArg = manager.getArg(arg, argIndex);
        if (manager.kinds[innerArg] !== KIND_APP) return manager.mkPattern([candidate]);
        args.push(innerArg);
      }
    }
    return manager.mkPattern(args);
  }

  private candidatesToMultiPatterns(maxPatterns: number, candidates: number[], result: number[]) {
    const prePatterns: (PrePattern | null)[] = [{ exprs: [], freeVars: new Set(), index: 0 }];
    let numSplits = 0;
    for (let index = 0; index < prePatterns.length; index++) {
      const current = prePatterns[index];
      if (current === null) continue;
      if (current.freeVars.size === this.numBindings) {
        result.push(this.manager.mkPattern(current.exprs));
        if (result.length >= maxPatterns) return;
      } else if (current.index < candidates.length) {
        const candidate = candidates[current.index];
        const candidateFreeVars = this.candidateInfos.get(candidate)?.freeVars ?? new Set<number>();
        if (!isSubset(candidateFreeVars, current.freeVars)) {
          prePatterns.push({
            exprs: [...current.exprs, candidate],
            freeVars: new Set([...current.freeVars, ...candidateFreeVars]),
            index: current.index + 1,
          });
          if (numSplits < MAX_SPLITS) {
            prePatterns[index] = null;
            current.index++;
            prePatterns.push(current);
            numSplits++;
          }
        } else {
          prePatterns[index] = null;
          current.index++;
          prePatterns.push(current);
        }
      }
    }
  }

  private mkPatterns(numBindings: number, body: number, noPatterns: number[]) {
    this.numBindings = numBindings;
    this.noPatterns = noPatterns;
    this.collect(body);
    const result: number[] = [];
    if (this.candidates.size > 0) {
      const looseCandidates = this.filterLoopingPatterns().filter(
        (candidate) => !this.containsSubpattern(candidate),
      );
      const partialCandidates: number[] = [];
      for (const candidate of looseCandidates) {
        const info = this.candidateInfos.get(candidate);
        if (info !== undefined && info.freeVars.size === numBindings)
          result.push(this.mkPattern(candidate));
        else partialCandidates.push(candidate);
      }
      const numExtraMultiPatterns = result.length === 0 ? 1 : 0;
      if (numExtraMultiPatterns > 0 && partialCandidates.length > 0) {
        const sorted = partialCandidates
          .map((candidate, index) => ({ candidate, index }))
          .sort((left, right) => {
            const leftInfo = this.candidateInfos.get(left.candidate);
            const rightInfo = this.candidateInfos.get(right.candidate);
            if (leftInfo === undefined || rightInfo === undefined) return left.index - right.index;
            if (leftInfo.freeVars.size !== rightInfo.freeVars.size)
              return rightInfo.freeVars.size - leftInfo.freeVars.size;
            if (leftInfo.size !== rightInfo.size) return leftInfo.size - rightInfo.size;
            return left.index - right.index;
          })
          .map((entry) => entry.candidate);
        this.candidatesToMultiPatterns(numExtraMultiPatterns, sorted, result);
      }
    }
    this.candidateInfos = new Map();
    this.candidates.reset();
    return result;
  }

  infer(numBindings: number, body: number, weight: number, noPatterns: number[]): InferredPatterns {
    this.isArithForbidden = true;
    this.isNestedArithOnly = true;
    this.isBlockingLoopPatterns = true;
    const patterns = this.mkPatterns(numBindings, body, noPatterns);
    if (patterns.length > 0) return { patterns, weight };
    if (noPatterns.length > 0) {
      const ignoringPatterns = this.mkPatterns(numBindings, body, []);
      if (ignoringPatterns.length > 0) return { patterns: ignoringPatterns, weight };
    }
    this.isArithForbidden = false;
    this.isBlockingLoopPatterns = false;
    const arithPatterns = this.mkPatterns(numBindings, body, noPatterns);
    if (arithPatterns.length > 0)
      return { patterns: arithPatterns, weight: Math.max(weight, PI_ARITH_WEIGHT) };
    this.isNestedArithOnly = false;
    const nonNestedPatterns = this.mkPatterns(numBindings, body, noPatterns);
    return {
      patterns: nonNestedPatterns,
      weight: nonNestedPatterns.length > 0 ? Math.max(weight, PI_NON_NESTED_ARITH_WEIGHT) : weight,
    };
  }

  inferPulled(numBindings: number, body: number) {
    this.isArithForbidden = false;
    this.isNestedArithOnly = true;
    this.isBlockingLoopPatterns = true;
    return this.mkPatterns(numBindings, body, []);
  }
}

interface InferredPatterns {
  patterns: number[];
  weight: number;
}
