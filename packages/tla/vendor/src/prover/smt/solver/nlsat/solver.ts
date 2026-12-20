import { SmtInvariantError } from "../../../../errors";
import { L_FALSE, L_TRUE, L_UNDEF } from "../lbool";
import { type Dependency, linearize, mkJoin, mkLeaf } from "../lp/dependency";
import { RandomGen } from "../random-gen";
import { Rational } from "../rational";
import type { ResourceLimit } from "../rlimit";
import { AlgebraicManager, Anum } from "./algebraic";
import { AtomTable, FALSE_LITERAL, ScopedLiterals, TRUE_LITERAL } from "./atoms";
import { Evaluator } from "./evaluator";
import { Explain } from "./explain";
import type { IntervalSet, IntervalSetManager } from "./interval-set";
import {
  NULL_VAR,
  type Polynomial,
  PolynomialCache,
  PolynomialManager,
  PolynomialRef,
} from "./polynomial";
import { NlsatTranscendentals } from "./transcendentals";
import { type Clause, type IneqAtom, type IneqKind, isIneqAtom, type RootKind } from "./types";
import { getPresent } from "../../../../get-present";

const NULL_BOOL_VAR = Infinity;

const RESTART_THRESHOLD = 10000;

type Justification =
  | { kind: "decision" }
  | { kind: "clause"; clause: Clause }
  | { kind: "lazy"; literals: number[]; clauses: Clause[] };

const DECISION: Justification = { kind: "decision" };

type Trail =
  | { kind: "assignment"; boolVar: number }
  | { kind: "infeasible"; old: IntervalSet | null }
  | { kind: "level" }
  | { kind: "stage" }
  | { kind: "eq"; old: IneqAtom | null };

export class NlsatSolver {
  readonly pm: PolynomialManager;
  readonly am: AlgebraicManager;
  private cache: PolynomialCache;
  private bvalues: number[] = [];
  private levels: number[] = [];
  private justifications: (Justification | null)[] = [];
  private bwatches: Clause[][] = [];
  private isDead: boolean[] = [];
  readonly atoms: AtomTable;
  private assignment: (Anum | undefined)[] = [];
  private evaluator: Evaluator;
  private ism: IntervalSetManager;
  private clauses: Clause[] = [];
  private learned: Clause[] = [];
  private nextClauseId = 0;
  private isInt: boolean[] = [];
  private watches: Clause[][] = [];
  private infeasible: (IntervalSet | null)[] = [];
  private var2eq: (IneqAtom | null)[] = [];
  private perm: number[] = [];
  private invPerm: number[] = [];
  readonly explain: Explain;
  readonly transcendentals: NlsatTranscendentals;
  private bk = 0;
  private xk = NULL_VAR;
  private scopeLevel = 0;
  private trail: Trail[] = [];
  private marks: boolean[] = [];
  private markCount = 0;
  private lemma: ScopedLiterals;
  private lazyClause: ScopedLiterals;
  private lemmaAssumptions: Dependency = null;
  private randomSeed = 0;
  private isReordered = false;
  private maxVar = NULL_VAR;
  private nextTag = 0;
  maxConflicts = Infinity;
  isReordering = true;
  readonly stats = {
    conflicts: 0,
    restarts: 0,
    propagations: 0,
    decisions: 0,
    stages: 0,
    irrationalAssignments: 0,
  };

  constructor(private limit: ResourceLimit) {
    this.pm = new PolynomialManager(limit);
    this.am = new AlgebraicManager(limit);
    this.cache = new PolynomialCache(this.pm);
    this.atoms = new AtomTable(this.pm, this.cache, {
      onMk: (boolVar) => {
        this.bvalues[boolVar] = L_UNDEF;
        this.levels[boolVar] = Infinity;
        this.justifications[boolVar] = null;
        this.bwatches[boolVar] = [];
        this.isDead[boolVar] = false;
      },
      onDelete: (boolVar) => {
        this.isDead[boolVar] = true;
        this.bvalues[boolVar] = L_UNDEF;
      },
    });
    this.evaluator = new Evaluator(this.pm, this.am, this.assignment);
    this.ism = this.evaluator.ism;
    this.explain = new Explain(this.pm, this.am, this.cache, {
      atoms: this.atoms,
      sample: this.assignment,
      getValue: (literal) => this.value(literal),
      var2eq: this.var2eq,
      getNumVars: () => this.isInt.length,
      reorder: (permutation) => this.reorder(permutation),
      restoreOrder: () => this.restoreOrder(),
    });
    this.transcendentals = new NlsatTranscendentals(this);
    this.lemma = new ScopedLiterals(this.atoms);
    this.lazyClause = new ScopedLiterals(this.atoms);
    this.mkClause([TRUE_LITERAL], false, null);
  }

  updtParams(seed: number, isFactoring: boolean) {
    this.randomSeed = seed;
    this.ism.setSeed(seed);
    this.explain.isFactoring = isFactoring;
  }

  mkVar(isInt: boolean) {
    const variable = this.isInt.length;
    this.isInt.push(isInt);
    this.watches.push([]);
    this.infeasible.push(null);
    this.var2eq.push(null);
    this.perm.push(variable);
    this.invPerm.push(variable);
    return variable;
  }

  mkIneqLiteral(kind: IneqKind, polynomials: readonly Polynomial[], isEven: readonly boolean[]) {
    return this.atoms.mkIneqLiteral(kind, polynomials, isEven);
  }

  getAtom(literal: number) {
    return this.atoms.getAtom(literal);
  }

  mkBoolVar() {
    return this.atoms.mkBoolVar();
  }

  mkRootAtom(kind: RootKind, variable: number, index: number, polynomial: Polynomial) {
    return this.atoms.mkRootAtom(kind, variable, index, polynomial);
  }

  getBoolValue(boolVar: number) {
    return this.bvalues[boolVar];
  }

  vars(literal: number) {
    const atom = this.atoms.getAtom(literal);
    if (atom === null) return [];
    if (isIneqAtom(atom))
      return atom.polynomials.flatMap((polynomial) => this.pm.getVars(polynomial));
    return [...this.pm.getVars(atom.polynomial), atom.maxVar];
  }

  getRvalues() {
    return this.assignment.map((value) => (value === undefined ? undefined : this.am.copy(value)));
  }

  setRvalues(values: readonly (Anum | undefined)[]) {
    this.setAssignment(values);
  }

  getBvalues(boolVars: Iterable<number>) {
    const values: number[] = [];
    for (const boolVar of boolVars) {
      while (values.length <= boolVar) values.push(L_UNDEF);
      if (this.atoms.atoms[boolVar] === null) values[boolVar] = this.bvalues[boolVar];
    }
    return values;
  }

  setBvalues(values: readonly number[]) {
    for (const [boolVar, value] of values.entries())
      if (value !== L_UNDEF) this.bvalues[boolVar] = value;
  }

  setMaxVar(variable: number) {
    this.maxVar = variable;
  }

  getMaxVarSup() {
    if (this.maxVar === NULL_VAR || this.assignment[this.maxVar] === undefined) return null;
    return this.ism.queryMaxInComplement(this.infeasible[this.maxVar]);
  }

  mkExternalClause(literals: readonly number[], assumption: number | null) {
    this.mkClause(literals, false, assumption === null ? null : mkLeaf(assumption));
  }

  getValue(variable: number) {
    return this.assignment[variable] ?? new Anum(Rational.zero);
  }

  getCore() {
    return linearize([this.lemmaAssumptions]);
  }

  private getClauseDegree(clause: Clause) {
    if (this.atoms.getMaxVarOfLiterals(clause.literals) === NULL_VAR) return 0;
    let max = 0;
    for (const literal of clause.literals) {
      const atom = this.atoms.getAtom(literal);
      if (atom !== null) max = Math.max(max, this.atoms.getDegree(atom));
    }
    return max;
  }

  private compareLiterals(first: number, second: number) {
    const firstAtom = this.atoms.getAtom(first);
    const secondAtom = this.atoms.getAtom(second);
    if (firstAtom === null || secondAtom === null) {
      if (firstAtom === null && secondAtom === null) return first - second;
      return firstAtom === null ? -1 : 1;
    }
    if (firstAtom.maxVar !== secondAtom.maxVar) return firstAtom.maxVar - secondAtom.maxVar;
    const firstDegree = this.atoms.getDegree(firstAtom);
    const secondDegree = this.atoms.getDegree(secondAtom);
    if (firstDegree !== secondDegree) return firstDegree - secondDegree;
    const isFirstEq = firstAtom.kind === "EQ" || firstAtom.kind === "ROOT_EQ";
    const isSecondEq = secondAtom.kind === "EQ" || secondAtom.kind === "ROOT_EQ";
    if (isFirstEq !== isSecondEq) return isFirstEq ? 1 : -1;
    return first - second;
  }

  private mkClause(literals: readonly number[], isLearned: boolean, assumptions: Dependency) {
    const clause = {
      id: this.nextClauseId++,
      literals: literals.length === 0 ? [FALSE_LITERAL] : [...literals],
      isLearned,
      assumptions,
      isActive: false,
    };
    for (const literal of clause.literals) this.atoms.incRef(literal);
    clause.literals.sort((first, second) => this.compareLiterals(first, second));
    (isLearned ? this.learned : this.clauses).push(clause);
    this.addClauseToWatches(clause);
    return clause;
  }

  private addClauseToWatches(clause: Clause) {
    const variable = this.atoms.getMaxVarOfLiterals(clause.literals);
    if (variable !== NULL_VAR) this.watches[variable].push(clause);
    else this.bwatches[Math.max(...clause.literals.map((literal) => literal >> 1))].push(clause);
  }

  private delClause(clause: Clause) {
    const variable = this.atoms.getMaxVarOfLiterals(clause.literals);
    const watches =
      variable !== NULL_VAR
        ? this.watches[variable]
        : this.bwatches[Math.max(...clause.literals.map((literal) => literal >> 1))];
    const index = watches.indexOf(clause);
    if (index !== -1) watches.splice(index, 1);
    for (const literal of clause.literals) this.atoms.decRef(literal);
  }

  private unassignBoolVar(boolVar: number) {
    this.bvalues[boolVar] = L_UNDEF;
    this.levels[boolVar] = Infinity;
    this.justifications[boolVar] = null;
    if (this.atoms.atoms[boolVar] === null && boolVar < this.bk) this.bk = boolVar;
  }

  private undoUntil(predicate: () => boolean) {
    while (predicate() && this.trail.length > 0) {
      const entry = this.trail[this.trail.length - 1];
      switch (entry.kind) {
        case "assignment":
          this.unassignBoolVar(entry.boolVar);
          break;
        case "infeasible":
          if (this.xk !== NULL_VAR && this.xk < this.infeasible.length)
            this.infeasible[this.xk] = entry.old;
          break;
        case "stage":
          if (this.xk === 0) this.xk = NULL_VAR;
          else if (this.xk !== NULL_VAR) this.assignment[--this.xk] = undefined;
          break;
        case "level":
          this.scopeLevel--;
          break;
        case "eq":
          if (this.xk !== NULL_VAR && this.var2eq.length > this.xk)
            this.var2eq[this.xk] = entry.old;
          break;
      }
      this.trail.pop();
    }
  }

  private undoUntilLevel(level: number) {
    this.undoUntil(() => this.scopeLevel > level);
  }

  private undoUntilStage(variable: number) {
    this.undoUntil(() => this.xk !== variable);
  }

  private newLevel() {
    this.scopeLevel++;
    this.trail.push({ kind: "level" });
  }

  private getAssignedValue(literal: number) {
    const value = this.bvalues[literal >> 1];
    return (literal & 1) === 1 ? -value : value;
  }

  private setLiteralToTrue(literal: number, justification: Justification) {
    if (justification.kind === "decision") this.stats.decisions++;
    else this.stats.propagations++;
    const boolVar = literal >> 1;
    this.bvalues[boolVar] = (literal & 1) === 1 ? L_FALSE : L_TRUE;
    this.levels[boolVar] = this.scopeLevel;
    this.justifications[boolVar] = justification;
    this.trail.push({ kind: "assignment", boolVar });
    this.updateEq(boolVar, justification);
  }

  private decideLiteral(literal: number) {
    this.newLevel();
    this.setLiteralToTrue(literal, DECISION);
  }

  value(literal: number) {
    const assigned = this.getAssignedValue(literal);
    if (assigned !== L_UNDEF) return assigned;
    const atom = this.atoms.getAtom(literal);
    if (atom === null || this.assignment[atom.maxVar] === undefined) return L_UNDEF;
    return this.evaluator.eval(atom, (literal & 1) === 1) ? L_TRUE : L_FALSE;
  }

  private isClauseSatisfied(clause: Clause) {
    return clause.literals.some((literal) => this.value(literal) === L_TRUE);
  }

  private processBooleanClause(clause: Clause) {
    let undefCount = 0;
    let selected = -1;
    for (const [index, literal] of clause.literals.entries()) {
      if (this.value(literal) === L_FALSE) continue;
      undefCount++;
      if (selected === -1) selected = index;
    }
    if (undefCount === 0) return false;
    if (undefCount === 1)
      this.setLiteralToTrue(clause.literals[selected], { kind: "clause", clause });
    else this.decideLiteral(clause.literals[selected]);
    return true;
  }

  private propagate(literal: number, set: IntervalSet | null, isLiteralIncluded = true) {
    const justifications = this.ism.getJustifications(set);
    const literals = [...justifications.literals];
    if (isLiteralIncluded) literals.push(literal ^ 1);
    this.setLiteralToTrue(literal, { kind: "lazy", literals, clauses: justifications.clauses });
  }

  private updateInfeasible(set: IntervalSet | null) {
    const old = this.infeasible[this.xk];
    this.trail.push({ kind: "infeasible", old });
    this.infeasible[this.xk] = this.ism.mkUnion(set, old);
  }

  private updateEq(boolVar: number, justification: Justification) {
    if (this.bvalues[boolVar] !== L_TRUE) return;
    const atom = this.atoms.atoms[boolVar];
    if (
      atom === null ||
      !isIneqAtom(atom) ||
      atom.kind !== "EQ" ||
      atom.polynomials.length > 1 ||
      atom.isEven[0]
    )
      return;
    if (justification.kind === "clause" && justification.clause.assumptions !== null) return;
    if (
      justification.kind === "lazy" &&
      (justification.clauses.length > 0 || justification.literals.length > 0)
    )
      return;
    const old = this.var2eq[this.xk];
    if (old !== null && this.atoms.getDegree(old) <= this.atoms.getDegree(atom)) return;
    this.trail.push({ kind: "eq", old });
    this.var2eq[this.xk] = atom;
  }

  private processArithClause(clause: Clause) {
    let undefCount = 0;
    let selected = -1;
    let selectedSet: IntervalSet | null = null;
    const xkSet = this.infeasible[this.xk];
    for (const [index, literal] of clause.literals.entries()) {
      this.limit.checkpoint();
      if (this.value(literal) === L_FALSE) continue;
      if (this.value(literal) === L_TRUE) return true;
      const atom = this.atoms.getAtom(literal);
      if (atom === null)
        throw new SmtInvariantError("a literal of an arithmetic clause has no atom");
      const set = this.evaluator.infeasibleIntervals(atom, (literal & 1) === 1, clause);
      if (set === null) {
        this.propagate(literal, null);
        return true;
      }
      if (this.ism.isFull(set)) {
        this.propagate(literal ^ 1, null);
        continue;
      }
      if (this.ism.subset(set, xkSet)) {
        this.propagate(literal, xkSet);
        return true;
      }
      const union = this.ism.mkUnion(set, xkSet);
      if (this.ism.isFull(union)) {
        this.propagate(literal ^ 1, union, false);
        continue;
      }
      undefCount++;
      if (selected === -1) {
        selected = index;
        selectedSet = set;
      }
    }
    if (undefCount === 0) return false;
    if (undefCount === 1)
      this.setLiteralToTrue(clause.literals[selected], { kind: "clause", clause });
    else this.decideLiteral(clause.literals[selected]);
    this.updateInfeasible(selectedSet);
    return true;
  }

  private processClause(clause: Clause) {
    if (this.isClauseSatisfied(clause)) return true;
    return this.xk === NULL_VAR
      ? this.processBooleanClause(clause)
      : this.processArithClause(clause);
  }

  private processClauses(clauses: readonly Clause[]) {
    for (const clause of clauses) if (!this.processClause(clause)) return clause;
    return null;
  }

  private peekNextBoolVar() {
    for (; this.bk < this.atoms.atoms.length; this.bk++)
      if (
        !this.isDead[this.bk] &&
        this.atoms.atoms[this.bk] === null &&
        this.bvalues[this.bk] === L_UNDEF
      )
        return;
    this.bk = NULL_BOOL_VAR;
  }

  private newStage() {
    this.stats.stages++;
    this.trail.push({ kind: "stage" });
    this.xk = this.xk === NULL_VAR ? 0 : this.xk + 1;
  }

  private selectWitness() {
    const set = this.infeasible[this.xk];
    const witness =
      (this.xk === this.maxVar ? this.ism.pickMaxInComplement(set) : null) ??
      this.ism.pickInComplement(set, true);
    if (!this.am.isRational(witness)) this.stats.irrationalAssignments++;
    this.assignment[this.xk] = witness;
  }

  private search() {
    this.bk = 0;
    this.xk = NULL_VAR;
    while (true) {
      if (this.stats.conflicts > 0 && this.stats.conflicts % RESTART_THRESHOLD === 0)
        this.reorderAtRestart();
      if (this.xk === NULL_VAR) {
        this.peekNextBoolVar();
        if (this.bk === NULL_BOOL_VAR) this.newStage();
      } else this.newStage();
      if (this.bk === NULL_BOOL_VAR && this.xk >= this.isInt.length) return L_TRUE;
      while (true) {
        this.limit.checkpoint();
        const conflict = this.processClauses(
          this.xk === NULL_VAR ? this.bwatches[this.bk] : this.watches[this.xk],
        );
        if (conflict === null) break;
        if (!this.resolve(conflict)) return L_FALSE;
        if (this.stats.conflicts >= this.maxConflicts) return L_UNDEF;
      }
      if (this.xk === NULL_VAR) {
        if (this.bvalues[this.bk] === L_UNDEF) {
          this.decideLiteral(2 * this.bk + 1);
          this.bk++;
        }
      } else this.selectWitness();
    }
  }

  private gc() {
    if (this.learned.length <= 4 * this.clauses.length) return;
    this.resetWatches();
    this.atoms.reinitCache(this.clauses, this.learned);
    let kept = 0;
    for (const [index, clause] of this.learned.entries()) {
      if (index - kept < this.clauses.length && clause.literals.length > 1 && !clause.isActive)
        this.delClause(clause);
      else {
        this.learned[kept++] = clause;
        clause.isActive = false;
      }
    }
    this.learned.length = kept;
    this.reattachArithClauses(this.clauses);
    this.reattachArithClauses(this.learned);
  }

  private undoToBase() {
    this.initSearch();
    this.bk = 0;
    this.xk = NULL_VAR;
  }

  private reorderAtRestart() {
    this.undoToBase();
    this.stats.restarts++;
    this.stats.conflicts++;
    if (this.isReordered) this.restoreOrder();
    this.applyReorder();
  }

  private tryReorder() {
    this.gc();
    if (this.stats.restarts % 10 !== 0) return;
    if (this.isReordered) this.restoreOrder();
    this.applyReorder();
  }

  private searchCheck() {
    this.stats.conflicts = 0;
    this.stats.restarts = 0;
    while (true) {
      const result = this.search();
      if (result !== L_TRUE) return result;
      this.stats.restarts++;
      this.tryReorder();
      const bounds: [number, Rational][] = [];
      for (let variable = 0; variable < this.isInt.length; variable++) {
        const value = this.assignment[variable];
        if (!this.isInt[variable] || value === undefined || this.am.isInt(value)) continue;
        const below = this.am.intLt(value).value;
        if (!(below instanceof Rational)) continue;
        let lower = below;
        while (true) {
          lower = lower.add(Rational.one);
          if (this.am.compare(value, new Anum(lower)) <= 0) {
            lower = lower.sub(Rational.one);
            break;
          }
        }
        bounds.push([variable, lower]);
      }
      if (bounds.length === 0) {
        if (this.transcendentals.isEmpty || !this.transcendentals.refine()) return result;
        this.initSearch();
        continue;
      }
      this.initSearch();
      for (const bound of bounds) {
        const p = new PolynomialRef(this.pm);
        this.lemma.reset();
        p.set(this.pm.mkLinear([1n], [bound[0]], -bound[1].num));
        this.lemma.push(this.mkIneqLiteral("GT", [p.get()], [false]) ^ 1);
        p.set(this.pm.mkLinear([1n], [bound[0]], -bound[1].num - 1n));
        this.lemma.push(this.mkIneqLiteral("LT", [p.get()], [false]) ^ 1);
        this.mkClause(this.lemma.literals, true, null);
        p.reset();
      }
    }
  }

  private initSearch() {
    this.undoUntil(() => true);
    while (this.scopeLevel > 0) this.scopeLevel--;
    this.xk = NULL_VAR;
    this.bvalues.fill(L_UNDEF);
    this.assignment.length = 0;
  }

  check() {
    this.initSearch();
    this.explain.isFullDimensional = this.clauses.every((clause) =>
      clause.literals.every((literal) => this.isFullDimensional(literal)),
    );
    const isReordered = this.canReorder();
    if (isReordered) this.reorderHeuristically();
    for (const watches of this.watches) this.sortClausesByDegree(watches);
    const result = this.searchCheck();
    if (isReordered) this.restoreOrder();
    return result;
  }

  checkAssumptions(assumptions: number[]) {
    const tags = assumptions.map((literal) => {
      const tag = --this.nextTag;
      this.mkExternalClause([literal], tag);
      return tag;
    });
    const result = this.check();
    const core: number[] = [];
    if (result === L_FALSE)
      for (const tag of this.getCore()) {
        const index = tags.indexOf(tag);
        if (index !== -1) core.push(assumptions[index]);
      }
    const isKept = (clause: Clause) => {
      const isFound = linearize([clause.assumptions]).some((tag) => tags.includes(tag));
      if (isFound) this.delClause(clause);
      return !isFound;
    };
    this.clauses = this.clauses.filter(isKept);
    this.learned = this.learned.filter(isKept);
    assumptions.length = 0;
    assumptions.push(...core);
    return result;
  }

  private isFullDimensional(literal: number) {
    const atom = this.atoms.getAtom(literal);
    if (atom === null) return true;
    const isNeg = (literal & 1) === 1;
    switch (atom.kind) {
      case "EQ":
      case "ROOT_EQ":
      case "ROOT_LE":
      case "ROOT_GE":
        return isNeg;
      default:
        return !isNeg;
    }
  }

  private sortClausesByDegree(clauses: Clause[]) {
    if (clauses.length <= 1) return;
    const degrees = clauses.map((clause) => this.getClauseDegree(clause));
    const order = clauses
      .map((_clause, index) => index)
      .sort((first, second) => degrees[first] - degrees[second] || first - second);
    const sorted = order.map((index) => clauses[index]);
    for (let index = 0; index < sorted.length; index++) clauses[index] = sorted[index];
  }

  private projectModel(cube: ScopedLiterals) {
    const seen = new Set<number>();
    for (const clause of this.clauses) {
      this.limit.checkpoint();
      const witness = clause.literals.find((literal) => this.value(literal) === L_TRUE);
      if (witness === undefined) throw new SmtInvariantError("nlsat's model falsifies a clause");
      if (this.atoms.getAtom(witness) === null || seen.has(witness >> 1)) continue;
      seen.add(witness >> 1);
      cube.push(witness);
    }
    this.explain.isFullDimensional = false;
    const projected = new ScopedLiterals(this.atoms);
    try {
      for (let variable = this.isInt.length - 1; variable >= 1 && cube.size > 0; variable--) {
        this.limit.checkpoint();
        projected.reset();
        this.explain.projectVariable(variable, cube.literals, projected);
        [cube.literals, projected.literals] = [projected.literals, cube.literals];
      }
    } finally {
      projected.reset();
    }
  }

  private getCubeSup(cube: ScopedLiterals) {
    let infeasible: IntervalSet | null = null;
    for (const literal of cube.literals) {
      const excluded = this.evaluator.infeasibleIntervals(
        getPresent(this.atoms.getAtom(literal)),
        (literal & 1) === 1,
        null,
      );
      infeasible = this.ism.mkUnion(infeasible, excluded);
    }
    if (this.ism.isFull(infeasible))
      throw new SmtInvariantError("nlsat's model projection is inconsistent");
    return this.ism.queryMaxInComplement(infeasible);
  }

  checkLimit(variable: number, bound: Anum | null) {
    if (variable !== 0 || this.invPerm[0] !== 0)
      throw new SmtInvariantError("nlsat checks the limit of the first variable");
    if (this.isInt.some(Boolean)) return L_UNDEF;
    const limit = bound === null ? null : this.am.copy(bound);
    const savedMaxVar = this.maxVar;
    this.maxVar = variable;
    const tag = --this.nextTag;
    try {
      if (limit !== null) {
        const isRational = this.am.isRational(limit);
        const p = new PolynomialRef(this.pm);
        p.set(this.pm.toPolynomial(this.am.getPolynomial(limit), variable));
        const upper = isRational
          ? this.mkIneqLiteral("LT", [p.get()], [false])
          : 2 * this.mkRootAtom("ROOT_LT", variable, this.am.getRootIndex(limit), p.get());
        this.mkExternalClause([upper], tag);
        p.reset();
      }
      while (true) {
        this.limit.checkpoint();
        const status = this.check();
        if (status !== L_TRUE) return status;
        const cube = new ScopedLiterals(this.atoms);
        try {
          this.projectModel(cube);
          const sup = this.getCubeSup(cube);
          if (
            limit === null
              ? sup === null
              : sup !== null && !sup.isAttained && this.am.compare(sup.sup, limit) === 0
          )
            return L_TRUE;
          this.mkExternalClause(
            cube.literals.map((literal) => literal ^ 1),
            tag,
          );
        } finally {
          cube.reset();
        }
      }
    } finally {
      this.retract(tag);
      this.maxVar = savedMaxVar;
    }
  }

  retract(tag: number, maxLemmas = Infinity) {
    this.initSearch();
    this.explain.reset();
    this.lemma.reset();
    this.lazyClause.reset();
    this.lemmaAssumptions = null;
    const isKept = (clause: Clause) => {
      const isFound = linearize([clause.assumptions]).includes(tag);
      if (isFound) this.delClause(clause);
      return !isFound;
    };
    this.clauses = this.clauses.filter(isKept);
    this.learned = this.learned.filter(isKept);
    if (this.learned.length <= maxLemmas) return;
    this.learned.sort((first, second) => first.literals.length - second.literals.length);
    for (const clause of this.learned.splice(maxLemmas).reverse()) this.delClause(clause);
  }

  // Like Z3, only a falsified clause restores the assignment.
  checkAssignment(values: readonly (Anum | undefined)[]) {
    const saved = this.assignment.map((value) =>
      value === undefined ? undefined : this.am.copy(value),
    );
    this.setAssignment(values);
    let best: number | null = null;
    let result = L_TRUE;
    for (const clause of this.clauses) {
      const literals = clause.literals;
      // Z3 evaluates the literals again for each test, and each evaluation counts steps.
      let isFalse = true;
      for (let index = 0; isFalse && index < literals.length; index++)
        isFalse = this.value(literals[index]) === L_FALSE;
      let isTrue = false;
      for (let index = 0; !isTrue && index < literals.length; index++)
        isTrue = this.value(literals[index]) === L_TRUE;
      if (isTrue) continue;
      if (!isFalse) {
        result = L_UNDEF;
        continue;
      }
      for (const literal of clause.literals)
        if (
          best === null ||
          this.atoms.getDegree(getPresent(this.atoms.getAtom(literal))) <
            this.atoms.getDegree(getPresent(this.atoms.getAtom(best)))
        )
          best = literal;
    }
    if (best === null) return { result, clause: [] };
    this.lazyClause.reset();
    this.explain.computeLinearExplanation([best], this.lazyClause);
    const clause = [...this.lazyClause.literals, best ^ 1];
    this.setAssignment(saved);
    return { result: L_FALSE, clause };
  }

  private setAssignment(values: readonly (Anum | undefined)[]) {
    this.assignment.length = 0;
    for (const [variable, value] of values.entries())
      this.assignment[variable] = value === undefined ? undefined : this.am.copy(value);
  }

  private processAntecedent(antecedent: number) {
    this.limit.checkpoint();
    const boolVar = antecedent >> 1;
    if (this.getAssignedValue(antecedent) === L_UNDEF) {
      this.limit.checkpoint();
      if (!this.marks[boolVar]) {
        this.marks[boolVar] = true;
        this.lemma.push(antecedent);
      }
      return;
    }
    if (this.marks[boolVar]) return;
    this.marks[boolVar] = true;
    if (this.levels[boolVar] === this.scopeLevel && this.atoms.getMaxVar(antecedent) === this.xk)
      this.markCount++;
    else this.lemma.push(antecedent);
  }

  private resolveLiterals(boolVar: number, literals: readonly number[]) {
    for (const literal of literals) if (literal >> 1 !== boolVar) this.processAntecedent(literal);
  }

  private resolveClause(boolVar: number, clause: Clause) {
    clause.isActive = true;
    this.resolveLiterals(boolVar, clause.literals);
    this.lemmaAssumptions = mkJoin(clause.assumptions, this.lemmaAssumptions);
  }

  private resolveLazyJustification(boolVar: number, literals: number[], clauses: Clause[]) {
    this.lazyClause.reset();
    this.explain.computeConflictExplanation(literals, this.lazyClause);
    for (const literal of literals) this.lazyClause.push(literal ^ 1);
    this.limit.checkpoint();
    this.resolveLiterals(boolVar, this.lazyClause.literals);
    for (const clause of clauses)
      this.lemmaAssumptions = mkJoin(clause.assumptions, this.lemmaAssumptions);
  }

  private resetMarks() {
    for (const literal of this.lemma.literals) this.marks[literal >> 1] = false;
  }

  private releaseMarks() {
    if (this.markCount > 0) {
      this.markCount = 0;
      this.marks.fill(false);
    } else this.resetMarks();
  }

  private resolve(conflict: Clause) {
    let conflictClause = conflict;
    while (true) {
      this.stats.conflicts++;
      this.markCount = 0;
      this.lemma.reset();
      this.lemmaAssumptions = null;
      try {
        const lemma = this.learn(conflictClause);
        if (lemma === null) return false;
        if (lemma === true || this.processClause(lemma)) return true;
        conflictClause = lemma;
      } finally {
        this.releaseMarks();
      }
    }
  }

  private learn(conflict: Clause): Clause | true | null {
    this.resolveClause(-1, conflict);
    let top = this.trail.length;
    let isDecision = false;
    while (true) {
      while (this.markCount > 0) {
        this.limit.checkpoint();
        const entry = this.trail[top - 1];
        if (entry.kind === "assignment" && this.marks[entry.boolVar]) {
          const boolVar = entry.boolVar;
          this.markCount--;
          this.marks[boolVar] = false;
          const justification = getPresent(this.justifications[boolVar]);
          if (justification.kind === "clause") this.resolveClause(boolVar, justification.clause);
          else if (justification.kind === "lazy")
            this.resolveLazyJustification(boolVar, justification.literals, justification.clauses);
          else {
            isDecision = true;
            this.lemma.push(2 * boolVar + (this.bvalues[boolVar] === L_TRUE ? 1 : 0));
          }
        }
        top--;
      }
      if (isDecision) break;
      const literals = this.lemma.literals;
      if (literals.every((literal) => this.atoms.getMaxVar(literal) !== this.xk)) break;
      let maxLevel = 0;
      for (const literal of literals)
        if (this.getAssignedValue(literal) === L_FALSE)
          maxLevel = Math.max(maxLevel, this.levels[literal >> 1]);
      let kept = 0;
      for (const literal of literals) {
        const boolVar = literal >> 1;
        if (
          this.getAssignedValue(literal) === L_FALSE &&
          this.levels[boolVar] === maxLevel &&
          this.atoms.getMaxVar(literal) === this.xk
        ) {
          this.markCount++;
          continue;
        }
        this.lemma.set(kept++, literal);
      }
      this.lemma.shrink(kept);
      this.undoUntilLevel(maxLevel);
      top = this.trail.length;
    }
    if (this.lemma.size === 0) return null;
    this.resetMarks();
    const literals = this.lemma.literals;
    if (!isDecision) {
      this.undoUntilStage(this.atoms.getMaxVarOfLiterals(literals));
      return this.mkClause(literals, true, this.lemmaAssumptions);
    }
    if (literals.every((literal) => this.atoms.getAtom(literal) === null)) {
      const boolVar = literals[literals.length - 1] >> 1;
      this.undoUntil(() => this.bvalues[boolVar] !== L_UNDEF);
    } else this.undoUntilLevel(this.findNewLevelArithLemma(literals));
    if (
      literals.length === conflict.literals.length &&
      literals.every((literal, index) => literal === conflict.literals[index])
    ) {
      this.processClause(conflict);
      return true;
    }
    return this.mkClause(literals, true, this.lemmaAssumptions);
  }

  private findNewLevelArithLemma(literals: readonly number[]) {
    let level = -1;
    for (const literal of literals.slice(0, -1))
      if (this.atoms.getMaxVar(literal) === this.xk)
        level = Math.max(level, this.levels[literal >> 1]);
    return level === -1 ? this.scopeLevel - 1 : level;
  }

  private isRootLiteral(literal: number) {
    const atom = this.atoms.getAtom(literal);
    return atom !== null && !isIneqAtom(atom);
  }

  private canReorder() {
    return (
      this.isReordering &&
      this.maxVar === NULL_VAR &&
      [...this.learned, ...this.clauses].every((clause) =>
        clause.literals.every((literal) => !this.isRootLiteral(literal)),
      )
    );
  }

  private applyReorder() {
    this.isReordered = false;
    if (!this.canReorder()) return;
    this.reorderHeuristically();
    this.isReordered = true;
  }

  private reorderHeuristically() {
    const count = this.isInt.length;
    const maxDegrees = Array.from({ length: count }, () => 0);
    const occurrences = Array.from({ length: count }, () => 0);
    const collect = (polynomial: Polynomial) => {
      const variables = new Set(polynomial.ms.flatMap((monomial) => [...monomial.vars]));
      for (const variable of variables) {
        occurrences[variable]++;
        maxDegrees[variable] = Math.max(maxDegrees[variable], this.pm.degree(polynomial, variable));
      }
    };
    for (const clause of [...this.clauses, ...this.learned])
      for (const literal of clause.literals) {
        const atom = this.atoms.getAtom(literal);
        if (atom === null) continue;
        if (isIneqAtom(atom)) for (const item of atom.polynomials) collect(item);
        else collect(atom.polynomial);
      }
    const shuffle = Array.from({ length: count }, (_value, index) => index);
    const random = new RandomGen(++this.randomSeed);
    for (let index = count; index-- > 0;) {
      const other = random.next() % (index + 1);
      [shuffle[index], shuffle[other]] = [shuffle[other], shuffle[index]];
    }
    const order = Array.from({ length: count }, (_value, index) => index).sort(
      (first, second) =>
        maxDegrees[second] - maxDegrees[first] ||
        occurrences[second] - occurrences[first] ||
        shuffle[first] - shuffle[second],
    );
    const permutation: number[] = [];
    for (const [position, variable] of order.entries()) permutation[variable] = position;
    this.reorder(permutation);
  }

  reorder(permutation: readonly number[]) {
    let kept = 0;
    for (const clause of this.learned) {
      if (clause.literals.some((literal) => this.isRootLiteral(literal))) this.delClause(clause);
      else this.learned[kept++] = clause;
    }
    this.learned.length = kept;
    this.atoms.reinitCache(this.clauses, this.learned);
    this.resetWatches();
    const assignment: (Anum | undefined)[] = [];
    for (const [variable, value] of this.assignment.entries())
      if (value !== undefined) assignment[permutation[variable]] = value;
    this.undoUntilStage(NULL_VAR);
    this.cache.reset();
    const invPerm = this.invPerm.map((variable) => permutation[variable]);
    for (const [external, internal] of invPerm.entries()) this.perm[internal] = external;
    const isInt = [...this.isInt];
    for (const [variable, isIntVariable] of isInt.entries())
      this.isInt[permutation[variable]] = isIntVariable;
    this.invPerm = invPerm;
    this.pm.rename(permutation);
    this.transcendentals.rename(permutation);
    this.atoms.reinitCache(this.clauses, this.learned);
    this.setAssignment(assignment);
    this.reattachArithClauses(this.clauses);
    this.reattachArithClauses(this.learned);
  }

  restoreOrder() {
    this.reorder([...this.perm]);
  }

  private resetWatches() {
    for (const watches of this.watches) watches.length = 0;
  }

  private reattachArithClauses(clauses: readonly Clause[]) {
    for (const clause of clauses) {
      const variable = this.atoms.getMaxVarOfLiterals(clause.literals);
      if (variable !== NULL_VAR) this.watches[variable].push(clause);
    }
  }
}
