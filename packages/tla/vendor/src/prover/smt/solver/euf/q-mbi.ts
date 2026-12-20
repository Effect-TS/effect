import { SmtInvariantError } from "../../../../errors";
import {
  type AstManager,
  FAMILY_ARITH,
  FAMILY_ARRAY,
  FAMILY_DATATYPE,
  OP_EQ,
  OP_NOT,
  QUANTIFIER_EXISTS,
  QUANTIFIER_FORALL,
  SORT_BOOL,
} from "../ast";
import { flattenAndVector, flattenOrVector, mkNot } from "../ast-util";
import { ExprSafeReplace, VarSubst } from "../var-subst";
import { L_FALSE, L_TRUE, L_UNDEF } from "../lbool";
import { ArithProjectPlugin } from "../mbp/mbp-arith";
import { MbpContext, ProjectPlugin } from "../mbp/mbp-plugin";
import { ProtoModel } from "../proto-model";
import { RefVector } from "../ref-vector";
import type { SatParams } from "../sat/config";
import type { IncSatSolver } from "../sat/inc-sat-solver";
import { MBQI_MAX_ITERATIONS } from "../context";
import { getGlobalSmtParams, SmtKernel } from "../smt-kernel";
import { getSatParams } from "../tactic-params";
import { type Enode, getClass } from "./egraph";
import type { EufSolver } from "./euf-solver";
import { getSubterms, isUninterpretedApp, ModelFixer } from "./q-model-fixer";
import type { QSolver } from "./q-solver";
import { getPresent } from "../../../../get-present";

export type SatSolverFactory = (params: SatParams) => IncSatSolver;

const UINT_MAX = 4294967295;
const MAX_QUICK_CHECK_ROUNDS = 100;
const MAX_UNBOUNDED_EQUALITIES = 10;
const MAX_CHOOSE_CANDIDATES = 10;

const PLUGIN_FAMILIES = new Set([FAMILY_ARITH, FAMILY_DATATYPE, FAMILY_ARRAY]);

interface QBody {
  readonly vars: RefVector;
  readonly freeVars: Set<number>;
  mbody: number;
  readonly vbody: RefVector;
  readonly domainEqs: RefVector;
  readonly varArgs: (readonly [number, number])[];
}

interface Instantiation {
  readonly qlit: number;
  readonly fml: number;
  readonly generation: number;
}

export class Mbqi {
  private readonly manager: AstManager;
  private readonly modelFixer: ModelFixer;
  private model: ProtoModel | null = null;
  private solver: IncSatSolver | SmtKernel | null = null;
  private q2body = new Map<number, QBody>();
  private maxCex = 1;
  private generationBound = UINT_MAX;
  private generationMax = UINT_MAX;
  private instantiations: Instantiation[] = [];
  private readonly pinned: RefVector;
  private readonly mbqiMaxCexs: number;

  constructor(
    private readonly ctx: EufSolver,
    private readonly qs: QSolver,
    private readonly parameters: ReadonlyMap<string, string>,
    private readonly mkSatSolver: SatSolverFactory,
  ) {
    this.manager = ctx.manager;
    this.modelFixer = new ModelFixer(
      ctx,
      qs,
      Number(parameters.get("smt.mbqi.force_template") ?? "10"),
    );
    this.pinned = new RefVector(ctx.manager);
    this.mbqiMaxCexs = Number(parameters.get("smt.mbqi.max_cexs") ?? "1");
  }

  private pin(expr: number) {
    this.pinned.push(expr);
    return expr;
  }

  private pinOwned(expr: number) {
    this.pinned.pushOwned(expr);
    return expr;
  }

  private setModel(model: ProtoModel | null) {
    model?.incRef();
    this.model?.decRef();
    this.model = model;
  }

  private getModel() {
    if (this.model === null) throw new SmtInvariantError("mbqi needs a model");
    return this.model;
  }

  private eval(model: ProtoModel, expr: number, isModelCompletion: boolean) {
    return this.pinOwned(model.eval(expr, isModelCompletion));
  }

  private isTrue(expr: number) {
    return this.manager.isTrue(this.eval(this.getModel(), expr, false));
  }

  run() {
    const ctx = this.ctx;
    const manager = this.manager;
    let result = L_TRUE;
    this.setModel(null);
    ctx.saveModel(null);
    this.instantiations = [];
    for (const lit of this.qs.universal) {
      this.initModel();
      const checked = this.checkForall(getPresent(ctx.boolVar2expr(lit >> 1)));
      this.pinned.reset();
      if (checked === L_FALSE) result = L_FALSE;
      else if (checked === L_UNDEF && result === L_TRUE) result = L_UNDEF;
    }
    this.maxCex += this.mbqiMaxCexs;
    for (const instantiation of this.instantiations) {
      const generation = ctx.generation;
      ctx.generation = instantiation.generation + 1;
      const lit = ctx.mkLiteral(instantiation.fml) ^ 1;
      this.qs.addClause([instantiation.qlit ^ 1, lit]);
      ctx.generation = generation;
      manager.decRef(instantiation.fml);
    }
    this.instantiations = [];
    if (result !== L_TRUE) this.setModel(null);
    ctx.saveModel(this.model);
    return result;
  }

  private restrictToUniverse(sk: number, universe: readonly number[]) {
    const manager = this.manager;
    const values2root = this.ctx.values2root();
    const eqs: number[] = [];
    let generationMin = UINT_MAX;
    for (const value of universe) {
      const root = values2root.get(value);
      if (root !== undefined) {
        const generation = root.classGeneration();
        generationMin = Math.min(generationMin, generation);
        this.generationMax = Math.max(this.generationMax, generation);
        if (generation > this.generationBound) continue;
      }
      eqs.push(manager.mkEq(sk, value));
    }
    if (eqs.length === 0)
      for (const value of universe) {
        const root = values2root.get(value);
        if (root !== undefined && root.classGeneration() <= generationMin)
          eqs.push(manager.mkEq(sk, value));
      }
    this.assertExpr(manager.mkOr(eqs));
  }

  private replaceModelValue(expr: number): number {
    const manager = this.manager;
    if (manager.isBool(expr)) return expr;
    const root = this.ctx.values2root().get(expr);
    if (root !== undefined) return this.chooseTerm(root);
    if (manager.isApp(expr) && manager.getNumArgs(expr) > 0)
      return this.pin(
        manager.mkApp(
          manager.decls[expr],
          manager.getArgs(expr).map((arg) => this.replaceModelValue(arg)),
          manager.sorts[expr],
        ),
      );
    if (manager.isModelValue(expr)) return manager.mkModelValue(0, manager.sorts[expr]);
    const unfolded = this.getModel().unfoldAsArray(expr);
    return unfolded === expr ? unfolded : this.replaceModelValue(this.pinOwned(unfolded));
  }

  private chooseTerm(root: Enode) {
    const generation = root.generation + 1;
    let count = 0;
    let chosen = root;
    for (const node of getClass(root)) {
      if (node.generation < generation) {
        count = 0;
        chosen = node;
      } else if (node.generation === generation) {
        if (this.qs.random() % ++count === 0 && this.manager.hasQuantifierFlags[node.owner])
          chosen = node;
      }
      if (count > MAX_CHOOSE_CANDIDATES) break;
    }
    return chosen.owner;
  }

  private checkForall(quantifier: number) {
    const flat = this.qs.flatten(quantifier);
    const solver = this.initSolver();
    const qb = this.specialize(flat);
    if (this.manager.isFalse(qb.mbody)) return L_TRUE;
    if (this.quickCheck(quantifier, flat, qb)) return L_FALSE;
    this.generationBound = 0;
    this.generationMax = 0;
    let inc = 1;
    for (;;) {
      solver.push();
      this.addUniverseRestriction(qb);
      this.assertExpr(qb.mbody);
      const result = solver.check();
      if (result === L_UNDEF) {
        solver.pop(1);
        return result;
      }
      if (result === L_TRUE) {
        const model = solver.getModel();
        if (model === null) throw new SmtInvariantError("a satisfiable check has a model");
        const isFound =
          this.checkForallSubst(quantifier, qb) || this.checkForallDefault(quantifier, qb, model);
        model.decRef();
        solver.pop(1);
        return isFound ? L_FALSE : L_UNDEF;
      }
      solver.pop(1);
      if (this.generationBound >= this.generationMax) return L_TRUE;
      this.generationBound += inc;
      inc += 1;
    }
  }

  private checkForallDefault(quantifier: number, qb: QBody, model: ProtoModel) {
    this.addDomainBounds(model, qb);
    const projection = this.solverProject(model, qb, [], false);
    if (projection === null) return false;
    this.addInstantiation(quantifier, projection);
    return true;
  }

  private checkForallSubst(quantifier: number, qb: QBody) {
    if (qb.varArgs.length === 0) return false;
    const solver = this.initSolver();
    const eqs: number[] = [];
    let index = 0;
    let cex: ProtoModel | null = null;
    solver.push();
    this.addDomainEqs(qb);
    for (; index < this.maxCex; index++) {
      if (solver.check() !== L_TRUE) break;
      cex?.decRef();
      cex = solver.getModel();
      if (cex === null) throw new SmtInvariantError("a satisfiable check has a model");
      const projection = this.solverProject(cex, qb, eqs, true);
      if (projection === null) break;
      this.addInstantiation(quantifier, projection);
      this.assertExpr(this.manager.mkApp(OP_NOT, [this.manager.mkAnd(eqs)], SORT_BOOL));
    }
    solver.pop(1);
    cex?.decRef();
    return index > 0;
  }

  private addInstantiation(quantifier: number, projection: number) {
    const ctx = this.ctx;
    const isExists = this.manager.getQuantifier(quantifier).kind === QUANTIFIER_EXISTS;
    const qlit = ctx.expr2literal(quantifier) ^ (isExists ? 1 : 0);
    const fml = ctx.rewrite(projection);
    this.instantiations.push({ qlit, fml, generation: ctx.getMaxGeneration(fml) });
  }

  private addUniverseRestriction(qb: QBody) {
    const manager = this.manager;
    const model = this.getModel();
    for (const sk of qb.vars.items) {
      const universe = model.getUniverse(manager.sorts[sk]);
      if (universe !== undefined) this.restrictToUniverse(sk, universe);
    }
  }

  private substitute(expr: number, qb: QBody) {
    const subst = new VarSubst(this.manager, true);
    const result = subst.apply(expr, qb.vars.items);
    subst.release();
    return this.pinOwned(result);
  }

  private specialize(quantifier: number) {
    const manager = this.manager;
    const qb = this.getBody(quantifier);
    const data = manager.getQuantifier(quantifier);
    const evaluated = this.pinOwned(this.getModel().evalExpr(data.body, true));
    const substituted = this.substitute(evaluated, qb);
    const mbody = data.kind === QUANTIFIER_FORALL ? mkNot(manager, substituted) : substituted;
    manager.incRef(mbody);
    if (qb.mbody !== -1) manager.decRef(qb.mbody);
    qb.mbody = mbody;
    return qb;
  }

  private getBody(quantifier: number) {
    const existing = this.q2body.get(quantifier);
    if (existing !== undefined) return existing;
    const manager = this.manager;
    const data = manager.getQuantifier(quantifier);
    const qb: QBody = {
      vars: new RefVector(manager),
      freeVars: new Set(),
      mbody: -1,
      vbody: new RefVector(manager),
      domainEqs: new RefVector(manager),
      varArgs: [],
    };
    for (const [index, sort] of data.sorts.entries())
      qb.vars.push(
        manager.mkApp(manager.mkFreshFuncDecl(data.names[index], [], sort, false), [], sort),
      );
    const fml = this.substitute(data.body, qb);
    qb.vbody.push(data.kind === QUANTIFIER_FORALL ? manager.mkApp(OP_NOT, [fml], SORT_BOOL) : fml);
    flattenAndVector(manager, qb.vbody);
    this.extractFreeVars(quantifier, qb);
    this.extractVarArgs(data.body, qb);
    this.q2body.set(quantifier, qb);
    manager.incRef(quantifier);
    this.ctx.trail.push(() => {
      this.q2body.delete(quantifier);
      qb.vars.reset();
      qb.vbody.reset();
      qb.domainEqs.reset();
      if (qb.mbody !== -1) manager.decRef(qb.mbody);
      manager.decRef(quantifier);
    });
    return qb;
  }

  private solverProject(model: ProtoModel, qb: QBody, eqs: number[], isUsingInst: boolean) {
    const manager = this.manager;
    const qmodel = this.getModel();
    eqs.length = 0;
    const isCompleting = model.getModelCompletion();
    model.setModelCompletion(true);
    qmodel.resetEvalCache();
    for (const sk of qb.vars.items)
      qmodel.registerConst(manager.decls[sk], this.eval(model, sk, true));
    const fmls = new RefVector(manager);
    for (const fml of qb.vbody.items) fmls.push(fml);
    const vars = [...qb.vars.items];
    const context = new MbpContext(manager, qmodel);
    let isExtracted = false;
    for (let index = 0; !isUsingInst && index < vars.length; index++) {
      const family = manager.getSortFamily(manager.sorts[vars[index]]);
      if (!PLUGIN_FAMILIES.has(family)) continue;
      if (!isExtracted) {
        for (const eq of qb.domainEqs.items) fmls.push(eq);
        this.eliminateNestedVars(fmls, qb);
        if (!fmls.items.every((fml) => this.isTrue(fml))) {
          fmls.reset();
          context.release();
          model.setModelCompletion(isCompleting);
          return null;
        }
        new ProjectPlugin(context).extractLiterals(fmls);
        isExtracted = true;
      }
      if (family !== FAMILY_ARITH) continue;
      const arith = new ArithProjectPlugin(context);
      arith.isCheckPurified = false;
      arith.isApplyProjection = true;
      arith.project(vars, fmls);
    }
    const replace = new ExprSafeReplace(manager);
    for (const sk of vars) {
      const value = this.eval(qmodel, sk, false);
      replace.insert(sk, this.replaceModelValue(value));
      eqs.push(this.pin(manager.mkEq(sk, value)));
    }
    const replaced = fmls.items.map((fml) => this.pinOwned(replace.apply(fml)));
    replace.release();
    fmls.reset();
    context.release();
    const result = this.pin(manager.mkAnd(replaced));
    model.setModelCompletion(isCompleting);
    return result;
  }

  private addDomainEqs(qb: QBody) {
    const manager = this.manager;
    qb.domainEqs.reset();
    for (const varArg of qb.varArgs) {
      const bounds = this.pin(this.modelFixer.restrictArg(varArg[0], varArg[1]));
      if (manager.isTrue(bounds)) continue;
      const vbounds = this.substitute(bounds, qb);
      this.assertExpr(this.substitute(this.pinOwned(this.getModel().evalExpr(bounds, true)), qb));
      qb.domainEqs.push(vbounds);
    }
    const vars = qb.vars.items;
    for (let index = 0; index < vars.length; index++) {
      if (!qb.freeVars.has(index)) continue;
      const sk = vars[vars.length - index - 1];
      const sort = manager.sorts[sk];
      const veqs: number[] = [];
      const meqs: number[] = [];
      const visited = new Set<number>();
      const nodes = this.ctx.egraph.nodes;
      let bound = MAX_UNBOUNDED_EQUALITIES;
      for (let nodeIndex = 0; nodeIndex < nodes.length && bound > 0; nodeIndex++) {
        const node = nodes[nodeIndex];
        const expr = node.owner;
        const value = this.ctx.node2value(node);
        if (
          value === undefined ||
          manager.sorts[expr] !== sort ||
          manager.isValue(expr) ||
          visited.has(value)
        )
          continue;
        visited.add(value);
        const replaced = this.replaceModelValue(value);
        veqs.push(this.pin(manager.mkEq(sk, expr)));
        meqs.push(this.pin(manager.mkEq(sk, replaced)));
        bound--;
      }
      if (veqs.length === 0) continue;
      const meq = manager.mkOr(meqs);
      qb.domainEqs.push(manager.mkOr(veqs));
      this.assertExpr(meq);
    }
  }

  private assertExpr(expr: number) {
    this.manager.incRef(expr);
    this.initSolver().assertExpr(expr);
    this.manager.decRef(expr);
  }

  private addDomainBounds(model: ProtoModel, qb: QBody) {
    const manager = this.manager;
    const qmodel = this.getModel();
    qb.domainEqs.reset();
    qmodel.resetEvalCache();
    const isCompleting = model.getModelCompletion();
    model.setModelCompletion(true);
    for (const sk of qb.vars.items)
      qmodel.registerConst(manager.decls[sk], this.eval(model, sk, true));
    model.setModelCompletion(isCompleting);
    this.ctx.modelUpdated(qmodel);
    for (const varArg of qb.varArgs) {
      const term = this.substitute(varArg[0], qb);
      const value = this.eval(qmodel, manager.getArg(term, varArg[1]), false);
      if (manager.isValue(value)) this.modelFixer.invertArg(term, varArg[1], value, qb.domainEqs);
    }
  }

  private eliminateNestedVars(fmls: RefVector, qb: QBody) {
    if (qb.varArgs.length === 0) return;
    const manager = this.manager;
    const replace = new ExprSafeReplace(manager);
    const eqs: number[] = [];
    const visited = new Set<number>();
    for (const varArg of qb.varArgs) {
      const expr = varArg[0];
      if (visited.has(expr)) continue;
      visited.add(expr);
      const term = this.substitute(expr, qb);
      const value = this.replaceModelValue(this.eval(this.getModel(), term, false));
      const inverse = this.modelFixer.invertApp(value);
      replace.insert(term, inverse);
      eqs.push(this.pin(manager.mkEq(term, inverse)));
    }
    for (let index = 0; index < fmls.size; index++)
      fmls.setOwned(index, replace.apply(fmls.items[index]));
    replace.release();
    for (const eq of eqs) fmls.push(eq);
  }

  private extractVarArgs(expr: number, qb: QBody) {
    const manager = this.manager;
    for (const subterm of getSubterms(manager, expr)) {
      if (manager.isGroundApp(subterm) || !manager.isApp(subterm)) continue;
      if (manager.getNumArgs(subterm) === 0 || !manager.isUninterpreted(subterm)) continue;
      for (const [index, arg] of manager.getArgs(subterm).entries()) {
        if (
          !manager.isGroundApp(arg) &&
          !isUninterpretedApp(manager, arg) &&
          !(manager.isVar(arg) && qb.freeVars.has(manager.values[arg]))
        )
          qb.varArgs.push([subterm, index]);
      }
    }
  }

  private extractFreeVars(quantifier: number, qb: QBody) {
    const manager = this.manager;
    const data = manager.getQuantifier(quantifier);
    const fmls = new RefVector(manager);
    fmls.push(
      data.kind === QUANTIFIER_EXISTS ? manager.mkApp(OP_NOT, [data.body], SORT_BOOL) : data.body,
    );
    flattenOrVector(manager, fmls);
    for (const fml of fmls.items) {
      if (!manager.isApp(fml) || manager.getOp(fml) !== OP_EQ) continue;
      const lhs = manager.getArg(fml, 0);
      const rhs = manager.getArg(fml, 1);
      if (manager.isVar(lhs) && !manager.isVar(rhs)) qb.freeVars.add(manager.values[lhs]);
      if (manager.isVar(rhs) && !manager.isVar(lhs)) qb.freeVars.add(manager.values[rhs]);
    }
    fmls.reset();
  }

  private quickCheck(quantifier: number, flat: number, qb: QBody) {
    const manager = this.manager;
    const vars = qb.vars.items;
    const offsets = vars.map(() => 0);
    if (!vars.every((_sk, index) => this.nextOffsetAt(offsets, vars, index, 0))) return false;
    let numBindings = 0;
    for (let round = 0; round < MAX_QUICK_CHECK_ROUNDS && numBindings < this.maxCex; round++) {
      const binding = this.setBinding(offsets, vars);
      if (qb.vbody.items.every((fml) => this.isTrue(fml))) {
        const subst = new VarSubst(manager, true);
        const body = this.pinOwned(subst.apply(manager.getQuantifier(flat).body, binding));
        subst.release();
        const isForall = manager.getQuantifier(quantifier).kind === QUANTIFIER_FORALL;
        this.addInstantiation(quantifier, isForall ? mkNot(manager, body) : body);
        numBindings++;
      }
      if (!this.nextOffset(offsets, vars)) break;
    }
    return numBindings > 0;
  }

  private nextOffsetAt(offsets: number[], vars: readonly number[], index: number, start: number) {
    const manager = this.manager;
    const sort = manager.sorts[vars[index]];
    const nodes = this.ctx.egraph.nodes;
    for (let nodeIndex = start; nodeIndex < nodes.length; nodeIndex++) {
      const node = nodes[nodeIndex];
      if (node.generation > 0) return false;
      const expr = node.owner;
      if (manager.sorts[expr] === sort && !manager.isValue(expr)) {
        offsets[index] = nodeIndex;
        return true;
      }
    }
    return false;
  }

  private setBinding(offsets: readonly number[], vars: readonly number[]) {
    const manager = this.manager;
    const nodes = this.ctx.egraph.nodes;
    const model = this.getModel();
    model.resetEvalCache();
    const isCompleting = model.getModelCompletion();
    model.setModelCompletion(true);
    const binding = offsets.map((offset, index) => {
      const expr = nodes[offset].owner;
      model.registerConst(manager.decls[vars[index]], this.eval(model, expr, true));
      return expr;
    });
    model.setModelCompletion(isCompleting);
    return binding;
  }

  private nextOffset(offsets: number[], vars: readonly number[]) {
    for (let index = 0; index < vars.length; index++) {
      if (this.nextOffsetAt(offsets, vars, index, offsets[index] + 1)) return true;
      for (let other = 0; other <= index; other++)
        if (!this.nextOffsetAt(offsets, vars, other, 0)) return false;
    }
    return false;
  }

  private initModel() {
    if (this.model !== null) return;
    const model = new ProtoModel(this.manager).mkModel();
    this.setModel(model);
    this.ctx.updateModel(model, false);
  }

  private initSolver() {
    this.solver ??= this.mkSmt2Solver();
    return this.solver;
  }

  // Z3 picks the sub-solver by the global sat parameters, not by the outer solver's.
  private mkSmt2Solver() {
    const ctx = this.ctx;
    const parameters = this.parameters;
    const satParams = getSatParams(parameters);
    if (satParams.get("smt") === true) return this.mkSatSolver(ctx.s.params);
    if (satParams.get("euf") === true) return this.mkSatSolver(satParams);
    return new SmtKernel(ctx.manager, {
      isMbqi: true,
      mbqiMaxIterations: MBQI_MAX_ITERATIONS,
      isFindingMacros: false,
      ...getGlobalSmtParams(parameters),
    });
  }

  initSearch() {
    this.maxCex = this.mbqiMaxCexs;
  }

  finalizeModel(model: ProtoModel) {
    this.modelFixer.fix(model);
  }
}
