import {
  FAMILY_BASIC,
  FAMILY_USER,
  KIND_APP,
  KIND_QUANTIFIER,
  KIND_VAR,
  OP_ADD,
  OP_AND,
  OP_EQ,
  OP_GE,
  OP_ITE,
  OP_LE,
  OP_NOT,
  OP_OR,
  SORT_BOOL,
  type AstManager,
  QUANTIFIER_FORALL,
} from "./ast";
import { assign, release } from "./expr-ref";
import type { ProtoModel } from "./proto-model";
import { FuncInterp } from "./func-interp";
import { Rational } from "./rational";
import type { Rewriter } from "./rewriter";
import { VarSubst } from "./var-subst";

export interface CondMacro {
  decl: number;
  def: number;
  cond: number | null;
  isSatisfyAtom: boolean;
  isHint: boolean;
  weight: number;
}

interface QuantifierMacroInfo {
  readonly condMacros: CondMacro[];
  readonly ngDecls: Set<number>;
  readonly isAuf: boolean;
  theOne: number | null;
}

type GetInfo = (quantifier: number) => QuantifierMacroInfo;

const isUserApp = (manager: AstManager, expr: number) =>
  manager.kinds[expr] === KIND_APP && manager.funcDecls[manager.decls[expr]].family === FAMILY_USER;

const isAtom = (manager: AstManager, expr: number) => {
  if (manager.kinds[expr] === KIND_QUANTIFIER || manager.sorts[expr] !== SORT_BOOL) return false;
  if (
    manager.kinds[expr] === KIND_VAR ||
    manager.funcDecls[manager.decls[expr]].family !== FAMILY_BASIC
  )
    return true;
  return (
    (manager.getOp(expr) === OP_EQ && !manager.isBool(manager.getArg(expr, 0))) ||
    manager.isTrue(expr) ||
    manager.isFalse(expr)
  );
};

const isLiteral = (manager: AstManager, expr: number) =>
  isAtom(manager, expr) || (manager.isNot(expr) && isAtom(manager, manager.getArg(expr, 0)));

const getPolyArgs = (manager: AstManager, expr: number) =>
  manager.getOp(expr) === OP_ADD ? manager.getArgs(expr) : [expr];

export const isMacroHead = (manager: AstManager, expr: number, numDecls: number) => {
  if (!isUserApp(manager, expr) || manager.getNumArgs(expr) !== numDecls) return false;
  const seen = new Set<number>();
  for (let argIndex = 0; argIndex < manager.getNumArgs(expr); argIndex++) {
    const arg = manager.getArg(expr, argIndex);
    if (manager.kinds[arg] !== KIND_VAR) return false;
    const index = manager.values[arg];
    if (index >= numDecls || seen.has(index)) return false;
    seen.add(index);
  }
  return true;
};

const isQuasiMacroHead = (manager: AstManager, expr: number, numDecls: number) => {
  if (!isUserApp(manager, expr) || manager.getNumArgs(expr) < numDecls) return false;
  const found = new Set<number>();
  for (let argIndex = 0; argIndex < manager.getNumArgs(expr); argIndex++) {
    const arg = manager.getArg(expr, argIndex);
    if (manager.kinds[arg] === KIND_VAR) {
      const index = manager.values[arg];
      if (index >= numDecls) return false;
      found.add(index);
    } else if (manager.isOccurring(manager.decls[expr], arg)) return false;
  }
  return found.size === numDecls;
};

export const normalizeMacroDef = (
  manager: AstManager,
  head: number,
  numDecls: number,
  expr: number,
) => {
  const args = manager.getArgs(head);
  if (args.every((arg, index) => manager.values[arg] === index)) return assign(manager, -1, expr);
  const mapping = Array.from({ length: numDecls }, () => -1);
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];

    const varIndex = manager.values[arg];
    mapping[numDecls - varIndex - 1] = assign(
      manager,
      -1,
      varIndex === index ? arg : manager.mkVar(index, manager.sorts[arg]),
    );
  }
  const subst = new VarSubst(manager, true);
  const result = subst.apply(expr, mapping);
  subst.release();
  for (const entry of mapping) release(manager, entry);
  return result;
};

const getHintHeadVars = (manager: AstManager, expr: number) => {
  const vars: number[] = [];
  if (!isUserApp(manager, expr)) return vars;
  for (let index = 0; index < manager.getNumArgs(expr); index++) {
    const arg = manager.getArg(expr, index);
    if (manager.kinds[arg] === KIND_VAR) vars.push(arg);
  }
  return vars;
};

const isVarsOfSubset = (manager: AstManager, expr: number, vars: number[]) => {
  const visited = new Set<number>();
  const visit = (current: number): boolean => {
    if (manager.isGroundApp(current) || visited.has(current)) return true;
    visited.add(current);
    const kind = manager.kinds[current];
    if (kind === KIND_VAR) return vars.includes(current);
    if (kind === KIND_QUANTIFIER) return false;
    return manager.everyArg(current, (arg) => visit(arg));
  };
  return visit(expr);
};

const isHintAtom = (manager: AstManager, lhs: number, rhs: number) => {
  const vars = getHintHeadVars(manager, lhs);
  return (
    vars.length > 0 &&
    !manager.isOccurring(manager.decls[lhs], rhs) &&
    isVarsOfSubset(manager, rhs, vars)
  );
};

const isPolyHint = (manager: AstManager, poly: number, head: number, exception: number | null) => {
  const vars = getHintHeadVars(manager, head);
  if (vars.length === 0) return false;
  const decl = manager.decls[head];
  return getPolyArgs(manager, poly).every(
    (arg) =>
      arg === exception || (!manager.isOccurring(decl, arg) && isVarsOfSubset(manager, arg, vars)),
  );
};

export const collectMacroCandidates = (
  manager: AstManager,
  rewriter: Rewriter,
  quantifier: number,
) => {
  const data = manager.getQuantifier(quantifier);
  const qa =
    data.kind === QUANTIFIER_FORALL
      ? quantifier
      : manager.withTemporary(() =>
          manager.mkQuantifier({
            ...data,
            kind: QUANTIFIER_FORALL,
            body: manager.mkNot(data.body),
          }),
        );
  const candidates = manager.hasQuantifierFlags[manager.getQuantifier(qa).body]
    ? []
    : collectCandidates(manager, rewriter, qa);
  if (qa !== quantifier) manager.decRef(qa);
  return candidates;
};

export const releaseCondMacros = (manager: AstManager, candidates: CondMacro[]) => {
  for (const candidate of candidates) {
    if (candidate.cond !== null) manager.decRef(candidate.cond);
    manager.decRef(candidate.def);
  }
};

const collectCandidates = (manager: AstManager, rewriter: Rewriter, quantifier: number) => {
  const data = manager.getQuantifier(quantifier);
  const body = data.body;
  const candidates: CondMacro[] = [];
  const scope = (step: () => void) => manager.withTemporaries(step, () => []);
  const mkNot = (expr: number) => rewriter.mkAppCore(OP_NOT, [expr], SORT_BOOL);
  const mkAnd = (args: number[]) =>
    args.length === 0
      ? manager.trueExpr
      : args.length === 1
        ? args[0]
        : rewriter.mkAppCore(OP_AND, args, SORT_BOOL);
  const mkAdd = (args: number[], sort: number) =>
    args.length === 0
      ? manager.mkNumeralOfSort(Rational.zero, sort)
      : args.length === 1
        ? args[0]
        : manager.mkApp(OP_ADD, args, sort);
  const isClause =
    isLiteral(manager, body) ||
    (manager.getOp(body) === OP_OR && manager.everyArg(body, (arg) => isLiteral(manager, arg)));
  const clause = isClause ? (manager.getOp(body) === OP_OR ? manager.getArgs(body) : [body]) : null;

  const isRestContainingDecl = (decl: number, exceptLiteral: number) =>
    clause !== null &&
    clause.some((literal) => literal !== exceptLiteral && manager.isOccurring(decl, literal));

  const getRestClauseAsCond = (exceptLiteral: number) =>
    clause === null
      ? null
      : manager.withTemporaries(
          () => {
            const negated = clause
              .filter((literal) => literal !== exceptLiteral)
              .map((literal) => mkNot(literal));
            return negated.length === 0 ? null : mkAnd(negated);
          },
          (cond) => (cond === null ? [] : [cond]),
        );

  const withRestClauseAsCond = (exceptLiteral: number, step: (cond: number | null) => void) => {
    const cond = getRestClauseAsCond(exceptLiteral);
    step(cond);
    if (cond !== null) manager.decRef(cond);
  };

  const insertMacro = (
    head: number,
    numDecls: number,
    def: number,
    cond: number | null,
    isHint: boolean,
  ) =>
    scope(() => {
      const normDef = normalizeMacroDef(manager, head, numDecls, def);
      const normCond =
        cond !== null
          ? normalizeMacroDef(manager, head, numDecls, cond)
          : isHint
            ? null
            : assign(manager, -1, manager.trueExpr);
      candidates.push({
        decl: manager.decls[head],
        def: normDef,
        cond: normCond,
        isSatisfyAtom: true,
        isHint,
        weight: data.weight,
      });
    });

  const insertQuasiMacro = (
    head: number,
    numDecls: number,
    def: number,
    cond: number | null,
    isHint: boolean,
  ) => {
    if (isMacroHead(manager, head, manager.getNumArgs(head))) {
      insertMacro(head, numDecls, def, cond, isHint);
      return;
    }
    const converted = manager.withTemporaries(
      () => {
        const seen = new Set<number>();
        const newArgs: number[] = [];
        const newConds: number[] = [];
        let nextVarIndex = numDecls;
        for (let index = 0; index < manager.getNumArgs(head); index++) {
          const arg = manager.getArg(head, index);
          if (manager.kinds[arg] === KIND_VAR && !seen.has(manager.values[arg])) {
            seen.add(manager.values[arg]);
            newArgs.push(arg);
            continue;
          }
          const newVar = manager.mkVar(nextVarIndex, manager.sorts[arg]);
          nextVarIndex++;
          newArgs.push(newVar);
          if (!isHint) newConds.push(manager.mkEq(newVar, arg));
        }
        const extraCond = isHint ? null : mkAnd(newConds);
        return {
          extraCond,
          newHead: manager.mkApp(manager.decls[head], newArgs, manager.sorts[head]),
          numDecls: nextVarIndex,
        };
      },
      (result) =>
        result.extraCond === null ? [result.newHead] : [result.extraCond, result.newHead],
    );
    const extraCond = converted.extraCond;
    const newCond =
      extraCond === null
        ? null
        : cond === null
          ? extraCond
          : manager.withTemporary(() => mkAnd([cond, extraCond]));
    if (newCond === extraCond && extraCond !== null) manager.incRef(extraCond);
    insertMacro(converted.newHead, converted.numDecls, def, newCond, isHint);
    if (newCond !== null) manager.decRef(newCond);
    if (extraCond !== null) manager.decRef(extraCond);
    manager.decRef(converted.newHead);
  };

  const collectArith = (lhs: number, rhs: number, atom: number, numDecls: number) => {
    if (manager.getOp(lhs) !== OP_ADD && manager.getOp(atom) === OP_EQ) return;
    const lhsArgs = getPolyArgs(manager, lhs);
    const tryHead = (head: number, monomial: number, isNegated: boolean) => {
      const decl = manager.decls[head];
      const isArithMacro =
        isQuasiMacroHead(manager, head, numDecls) &&
        !lhsArgs.some((arg) => arg !== monomial && manager.isOccurring(decl, arg)) &&
        !manager.isOccurring(decl, rhs) &&
        !isRestContainingDecl(decl, atom);
      const isHint = !isArithMacro && isPolyHint(manager, lhs, head, monomial);
      if (!isArithMacro && !isHint) return false;
      scope(() => {
        const rest = mkAdd(
          lhsArgs.filter((arg) => arg !== monomial),
          manager.sorts[lhs],
        );
        const def = isNegated ? rewriter.mkSub(rest, rhs) : rewriter.mkSub(rhs, rest);
        if (isHint && !isPolyHint(manager, def, head, null)) return;
        if (isHint) insertQuasiMacro(head, numDecls, def, null, true);
        else
          withRestClauseAsCond(atom, (cond) => insertQuasiMacro(head, numDecls, def, cond, false));
      });
      return true;
    };
    for (const arg of lhsArgs) {
      if (manager.kinds[arg] !== KIND_APP) continue;
      if (tryHead(arg, arg, false)) continue;
      const negated = manager.getTimesMinusOneArg(arg);
      if (negated !== undefined && manager.kinds[negated] === KIND_APP) tryHead(negated, arg, true);
    }
  };

  const collectCore = (atom: number, numDecls: number) => {
    const insertQuasi = (lhs: number, rhs: number) => {
      if (
        !isQuasiMacroHead(manager, lhs, numDecls) ||
        manager.isOccurring(manager.decls[lhs], rhs) ||
        isRestContainingDecl(manager.decls[lhs], atom)
      )
        return false;
      withRestClauseAsCond(atom, (cond) => insertQuasiMacro(lhs, numDecls, rhs, cond, false));
      return true;
    };
    const insertHint = (lhs: number, rhs: number) => {
      if (isHintAtom(manager, lhs, rhs)) insertQuasiMacro(lhs, numDecls, rhs, null, true);
    };
    const op = manager.getOp(atom);
    if (op === OP_EQ) {
      const lhs = manager.getArg(atom, 0);
      const rhs = manager.getArg(atom, 1);
      if (!insertQuasi(lhs, rhs)) insertHint(lhs, rhs);
      if (!insertQuasi(rhs, lhs)) insertHint(rhs, lhs);
    }
    if (op === OP_NOT) {
      const inner = manager.getArg(atom, 0);
      if (manager.getOp(inner) === OP_EQ && manager.isBool(manager.getArg(inner, 0)))
        scope(() => {
          const lhs = manager.getArg(inner, 0);
          const rhs = manager.getArg(inner, 1);
          const negatedLhs = manager.mkNot(lhs);
          const negatedRhs = manager.mkNot(rhs);
          if (!insertQuasi(lhs, negatedRhs)) insertHint(lhs, negatedRhs);
          if (!insertQuasi(rhs, negatedLhs)) insertHint(rhs, negatedLhs);
        });
    }
    if (op === OP_EQ || op === OP_LE || op === OP_GE) {
      const lhs = manager.getArg(atom, 0);
      const rhs = manager.getArg(atom, 1);
      collectArith(lhs, rhs, atom, numDecls);
      collectArith(rhs, lhs, atom, numDecls);
    }
  };

  for (const literal of clause ?? [body]) scope(() => collectCore(literal, data.sorts.length));
  return candidates;
};

export const setElseInterp = (
  manager: AstManager,
  model: ProtoModel,
  decl: number,
  elseExpr: number,
) => {
  let interp = model.funcInterps.get(decl);
  if (interp === undefined) {
    interp = new FuncInterp(manager, manager.funcDecls[decl].domain.length);
    model.registerFunc(decl, interp);
  }
  interp.setElse(elseExpr);
};

type Process = (qs: number[], newQs: number[], residue: number[]) => boolean;

const runMacroSolver = (qs: number[], residue: number[], process: Process) => {
  let current = qs;
  let next: number[] = [];
  while (process(current, next, residue)) {
    current = next;
    next = [];
  }
  return next;
};

const simpleMacroSolver =
  (manager: AstManager, model: ProtoModel, getInfo: GetInfo): Process =>
  (qs, newQs) => {
    let isRemoved = false;
    for (const quantifier of qs) {
      const info = getInfo(quantifier);
      const macro = info.condMacros.find(
        (candidate) =>
          candidate.isSatisfyAtom &&
          !qs.some((other) => other !== quantifier && getInfo(other).ngDecls.has(candidate.decl)),
      );
      if (macro === undefined) {
        newQs.push(quantifier);
        continue;
      }
      info.theOne = macro.decl;
      setElseInterp(manager, model, macro.decl, macro.def);
      isRemoved = true;
    }
    return isRemoved;
  };

const GREEDY_MAX_DEPTH = 10;

const hintMacroSolver =
  (manager: AstManager, model: ProtoModel, getInfo: GetInfo): Process =>
  (qs, newQs) => {
    const forbidden = new Set<number>();
    const isCandidate = (quantifier: number) =>
      getInfo(quantifier).condMacros.some(
        (macro) => macro.isSatisfyAtom && !forbidden.has(macro.decl),
      );
    let current = qs;
    let qcandidates: number[] = [];
    for (;;) {
      for (const quantifier of current) {
        if (isCandidate(quantifier)) qcandidates.push(quantifier);
        else {
          for (const decl of getInfo(quantifier).ngDecls) forbidden.add(decl);
          newQs.push(quantifier);
        }
      }
      if (current.length === qcandidates.length) break;
      current = qcandidates;
      qcandidates = [];
    }
    if (qcandidates.length === 0) return false;
    const qF = new Map<number, Set<number>>();
    const qFDef = new Map<number, Map<number, Set<number>>>();
    const candidateDecls = new Set<number>();
    for (const quantifier of qcandidates) {
      const info = getInfo(quantifier);
      for (const decl of info.ngDecls) {
        if (forbidden.has(decl)) continue;
        const set = qF.get(decl) ?? new Set<number>();
        qF.set(decl, set);
        set.add(quantifier);
      }
      for (const macro of info.condMacros) {
        if (!macro.isSatisfyAtom || forbidden.has(macro.decl)) continue;
        const defs = qFDef.get(macro.decl) ?? new Map<number, Set<number>>();
        qFDef.set(macro.decl, defs);
        const set = defs.get(macro.def) ?? new Set<number>();
        defs.set(macro.def, set);
        set.add(quantifier);
        candidateDecls.add(macro.decl);
      }
    }
    const satisfied = new Set<number>();
    const residue = new Set<number>();
    const fs = new Map<number, number>();

    const isCyclic = () => {
      const acyclic = new Set<number>();
      const isAcyclic = (def: number) => {
        const visited = new Set<number>();
        const visit = (innerCurrent: number): boolean => {
          if (visited.has(innerCurrent)) return true;
          visited.add(innerCurrent);
          const kind = manager.kinds[innerCurrent];
          if (kind === KIND_VAR) return true;
          if (kind === KIND_QUANTIFIER) return visit(manager.getQuantifier(innerCurrent).body);
          const decl = manager.decls[innerCurrent];
          if (fs.has(decl) && !acyclic.has(decl)) return false;
          return manager.everyArg(innerCurrent, (arg) => visit(arg));
        };
        return visit(def);
      };
      for (;;) {
        const size = acyclic.size;
        if (size === fs.size) return false;
        for (const entry of fs)
          if (!acyclic.has(entry[0]) && isAcyclic(entry[1])) acyclic.add(entry[0]);
        if (size === acyclic.size) return true;
      }
    };

    const greedy = (depth: number): boolean => {
      if (residue.size === 0) return !isCyclic();
      const candidates = new Set<number>();
      for (const quantifier of residue)
        for (const macro of getInfo(quantifier).condMacros)
          if (macro.isSatisfyAtom && !forbidden.has(macro.decl) && !fs.has(macro.decl))
            candidates.add(macro.decl);
      for (const decl of candidates) if (greedyOn(decl, depth)) return true;
      return false;
    };

    const greedyOn = (decl: number, depth: number): boolean => {
      if (depth >= GREEDY_MAX_DEPTH) return false;
      for (const entry of qFDef.get(decl) ?? []) {
        const savedSatisfied = [...satisfied];
        const savedResidue = [...residue];
        fs.set(decl, entry[0]);
        let isUseful = false;
        for (const quantifier of entry[1]) {
          if (satisfied.has(quantifier)) continue;
          isUseful = true;
          residue.delete(quantifier);
          satisfied.add(quantifier);
          getInfo(quantifier).theOne = decl;
        }
        if (isUseful) {
          for (const quantifier of qF.get(decl) ?? [])
            if (!satisfied.has(quantifier)) residue.add(quantifier);
          if (greedy(depth + 1)) return true;
        }
        for (const quantifier of satisfied)
          if (!savedSatisfied.includes(quantifier)) getInfo(quantifier).theOne = null;
        satisfied.clear();
        for (const quantifier of savedSatisfied) satisfied.add(quantifier);
        residue.clear();
        for (const quantifier of savedResidue) residue.add(quantifier);
        fs.delete(decl);
      }
      return false;
    };

    for (const decl of candidateDecls) {
      if (!greedyOn(decl, 0)) continue;
      for (const entry of fs) setElseInterp(manager, model, entry[0], entry[1]);
      for (const quantifier of qcandidates) if (!satisfied.has(quantifier)) newQs.push(quantifier);
      return true;
    }
    newQs.push(...qcandidates);
    return false;
  };

const collectNgFuncDecls = (manager: AstManager, expr: number) => {
  const decls = new Set<number>();
  const visited = new Set<number>();
  const visit = (current: number) => {
    if (visited.has(current)) return;
    visited.add(current);
    const kind = manager.kinds[current];
    if (kind === KIND_VAR || kind === KIND_QUANTIFIER) return;
    for (let index = 0; index < manager.getNumArgs(current); index++)
      visit(manager.getArg(current, index));
    if (
      manager.getNumArgs(current) > 0 &&
      !manager.isGroundApp(current) &&
      isUserApp(manager, current)
    )
      decls.add(manager.decls[current]);
  };
  visit(expr);
  return decls;
};

const nonAufMacroSolver = (
  manager: AstManager,
  model: ProtoModel,
  getInfo: GetInfo,
  forceTemplate: number,
): Process => {
  const dependencies = new Map<number, Set<number>>();
  return (qs, newQs, residue) => {
    const addMacro = (decl: number, elseExpr: number) => {
      if (dependencies.has(decl)) return false;
      dependencies.set(decl, collectNgFuncDecls(manager, elseExpr));
      const colors = new Map<number, "progress" | "closed">();
      const isCycle = (current: number): boolean => {
        const color = colors.get(current);
        if (color === "closed") return false;
        if (color === "progress") return true;
        colors.set(current, "progress");
        for (const child of dependencies.get(current) ?? []) if (isCycle(child)) return true;
        colors.set(current, "closed");
        return false;
      };
      if (isCycle(decl)) {
        dependencies.delete(decl);
        return false;
      }
      setElseInterp(manager, model, decl, elseExpr);
      return true;
    };
    const isBetterMacro = (first: CondMacro, second: CondMacro | null) => {
      if (second === null || !first.isHint) return true;
      if (!second.isHint) return false;
      return manager.isGroundApp(first.def) && !manager.isGroundApp(second.def);
    };
    const getMacroFor = (decl: number, quantifier: number) => {
      let result: CondMacro | null = null;
      for (const macro of getInfo(quantifier).condMacros)
        if (macro.decl === decl && !macro.isHint && isBetterMacro(macro, result)) result = macro;
      return result;
    };
    const isUnconditional = (macro: CondMacro) => macro.cond === null || manager.isTrue(macro.cond);

    const fullMacros = new Map<number, { macro: CondMacro; quantifier: number }>();
    const condMacros = new Set<number>();
    for (const quantifier of qs) {
      const info = getInfo(quantifier);
      for (const macro of info.condMacros) {
        if (macro.isHint) continue;
        if (isUnconditional(macro) && (!info.isAuf || macro.weight >= forceTemplate)) {
          fullMacros.set(macro.decl, { macro, quantifier });
          condMacros.delete(macro.decl);
        } else if (!fullMacros.has(macro.decl) && !info.isAuf) condMacros.add(macro.decl);
      }
    }
    const removed = new Set<number>();
    for (const entry of fullMacros)
      if (addMacro(entry[0], entry[1].macro.def)) {
        getInfo(entry[1].quantifier).theOne = entry[0];
        removed.add(entry[1].quantifier);
      }
    for (const decl of condMacros) {
      let elseExpr: number | null = null;
      const toRemove: number[] = [];
      let isFullMacro = false;
      for (const quantifier of qs) {
        if (removed.has(quantifier)) continue;
        const macro = getMacroFor(decl, quantifier);
        if (macro === null) continue;
        if (isUnconditional(macro)) {
          isFullMacro = true;
          break;
        }
        toRemove.push(quantifier);
        elseExpr =
          elseExpr === null
            ? macro.def
            : manager.mkApp(
                OP_ITE,
                [macro.cond ?? manager.trueExpr, macro.def, elseExpr],
                manager.sorts[elseExpr],
              );
      }
      if (isFullMacro || elseExpr === null || !addMacro(decl, elseExpr)) continue;
      for (const quantifier of toRemove) {
        getInfo(quantifier).theOne = decl;
        removed.add(quantifier);
      }
    }
    for (const quantifier of qs) {
      if (removed.has(quantifier)) continue;
      newQs.push(quantifier);
      residue.push(quantifier);
    }
    return removed.size > 0;
  };
};

export const solveMacros = (
  manager: AstManager,
  model: ProtoModel,
  qs: number[],
  getInfo: GetInfo,
  forceTemplate: number,
) => {
  const residue: number[] = [];
  const afterSimple = runMacroSolver(qs, residue, simpleMacroSolver(manager, model, getInfo));
  const afterHint = runMacroSolver(afterSimple, residue, hintMacroSolver(manager, model, getInfo));
  const afterNonAuf = runMacroSolver(
    afterHint,
    residue,
    nonAufMacroSolver(manager, model, getInfo, forceTemplate),
  );
  return [...afterNonAuf, ...residue];
};
