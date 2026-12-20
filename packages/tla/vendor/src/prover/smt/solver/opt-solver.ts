import { SmtCanceledError, SmtDefaultError, SmtInvariantError } from "../../../errors";
import { type AstManager, FAMILY_ARITH, FAMILY_PB } from "./ast";
import { CS_ACTIVITY_DELAY_NEW } from "./case-split-queue";
import { InfEps } from "./inf-eps";
import { L_FALSE, L_TRUE, L_UNDEF } from "./lbool";
import type { AlgebraicManager } from "./nlsat/algebraic";
import type { ParetoSolver } from "./opt-pareto";
import type { ProtoModel } from "./proto-model";
import { Rational } from "./rational";
import { RefVector } from "./ref-vector";
import { getGlobalSmtParams, SmtKernel } from "./smt-kernel";
import type { TacticEnvironment } from "./tactic";

const MODEL_BOUND_SCALE = Rational.of(10n ** 12n);

export interface MaximizeResult {
  isBoundValid: boolean;
  hint: InfEps;
  hintStatus: number;
  upperBound: Rational | null;
}

export const getModelValueBound = (
  manager: AstManager,
  am: AlgebraicManager,
  value: number,
  isLower: boolean,
) => {
  if (manager.isNumeral(value)) return manager.getRationalValue(value);
  if (!manager.isAlgebraicNumeral(value)) return undefined;
  const interval = am.getInterval(manager.getAlgebraicValue(value), 40);
  return isLower
    ? interval[0].mul(MODEL_BOUND_SCALE).floor().div(MODEL_BOUND_SCALE)
    : interval[1].mul(MODEL_BOUND_SCALE).ceil().div(MODEL_BOUND_SCALE);
};

export class OptSolver {
  private readonly kernel: SmtKernel;
  private model: ProtoModel | null = null;
  private objectiveVars: number[] = [];
  private objectiveValues: InfEps[] = [];
  private objectiveModels: (ProtoModel | null)[] = [];
  private objectiveTerms: number[] = [];
  private models: ProtoModel[] = [];
  private pinned: RefVector;
  private isFirst = true;
  private numScopes = 0;
  private readonly dualBoundRlimit: number;
  wasUnknown = false;

  constructor(
    private readonly manager: AstManager,
    params: TacticEnvironment,
  ) {
    this.dualBoundRlimit = Number(params.parameters.get("opt.optsmt_dual_bound_rlimit") ?? 100);
    const smtParams = getGlobalSmtParams(params.parameters);
    this.kernel = new SmtKernel(manager, {
      ...params,
      ...smtParams,
      relevancyLevel:
        smtParams.caseSplitStrategy === CS_ACTIVITY_DELAY_NEW ? 0 : smtParams.relevancyLevel,
      setup: params.setup && { ...params.setup, isArithAutoConfigSimplex: true },
    });
    this.kernel.context.registerFamily(FAMILY_PB);
    this.pinned = new RefVector(manager);
  }

  private hold(model: ProtoModel) {
    model.incRef();
    this.models.push(model);
    return model;
  }

  private getContextModel() {
    return this.hold(this.kernel.context.getSatModel());
  }

  private get arith() {
    const context = this.kernel.context;
    context.registerFamily(FAMILY_ARITH);
    if (context.arith === undefined)
      throw new SmtInvariantError("get_optimizer found no arithmetic theory");
    return context.arith;
  }

  assertExpr(expr: number) {
    this.model = null;
    if (this.manager.hasQuantifierFlags[expr]) this.kernel.context.params.relevancyLevel = 2;
    this.pinned.push(expr);
    this.kernel.assertExpr(expr);
  }

  push() {
    this.kernel.push();
    this.numScopes++;
  }

  pop(numScopes: number) {
    this.kernel.pop(numScopes);
    this.numScopes -= numScopes;
  }

  private adjustResult(result: number) {
    if (result !== L_UNDEF || !this.kernel.context.isQuantifierIncomplete()) return result;
    this.wasUnknown = true;
    return L_TRUE;
  }

  check(assumptions: readonly number[] = []) {
    this.model = null;
    const result = this.adjustResult(
      this.isFirst && assumptions.length === 0 && this.numScopes === 0
        ? this.kernel.setupAndCheck()
        : this.kernel.check(assumptions),
    );
    this.isFirst = false;
    if (result === L_TRUE) {
      this.model = this.getContextModel();
      if (this.objectiveModels.length === 1) this.objectiveModels[0] = this.model;
    }
    return result;
  }

  getUnsatCore() {
    return this.kernel.context.unsatCore;
  }

  get reasonUnknown() {
    return this.kernel.context.getLastFailureMessage();
  }

  findMutexes(vars: readonly number[]) {
    const mutexes = this.kernel.context.findMutexes(vars);
    for (const mutex of mutexes) for (const literal of mutex) this.pinned.push(literal);
    return mutexes;
  }

  getModel() {
    if (this.model !== null) return this.model;
    for (let index = this.objectiveModels.length; index-- > 0;) {
      const model = this.objectiveModels[index];
      if (model !== null) return model;
    }
    return null;
  }

  addObjective(term: number) {
    this.pinned.push(term);
    this.objectiveVars.push(this.arith.addObjective(term));
    this.objectiveValues.push(InfEps.minusInfinity);
    this.objectiveTerms.push(term);
    this.objectiveModels.push(null);
  }

  resetObjectives() {
    this.objectiveVars = [];
    this.objectiveValues = [];
    this.objectiveTerms = [];
  }

  getSavedObjectiveValue(index: number) {
    return this.objectiveValues[index];
  }

  private getModelValueLowerBound(model: ProtoModel, index: number) {
    const value = model.eval(this.objectiveTerms[index], false);
    const bound = getModelValueBound(this.manager, this.manager.am, value, true);
    this.manager.decRef(value);
    return bound;
  }

  mkGe(index: number, value: InfEps) {
    const manager = this.manager;
    if (!value.isFinite()) return value.isPositive() ? manager.falseExpr : manager.trueExpr;
    const bound = this.arith.mkGe(this.objectiveVars[index], value);
    this.pinned.push(bound);
    return bound;
  }

  maximizeObjective(index: number, isDual = false, isProbing = true) {
    this.model = null;
    const maximized = this.arith.maximize(this.objectiveVars[index], isDual);
    this.pinned.push(maximized.blocker);
    const value = maximized.value;
    const upper = maximized.upper;
    const result: MaximizeResult = {
      isBoundValid: false,
      hint: value,
      hintStatus: L_UNDEF,
      upperBound: upper?.isGlobal === true ? upper.value : null,
    };
    const outcome = { result, blocker: maximized.blocker };
    this.model = this.getContextModel();
    this.objectiveModels[index] ??= this.model;
    if (this.manager.limit.isExhausted()) return outcome;
    const bound = this.getModelValueLowerBound(this.model, index);
    if (bound !== undefined && InfEps.of(bound).compare(this.objectiveValues[index]) > 0)
      this.objectiveValues[index] = InfEps.of(bound);
    if (this.manager.limit.isExhausted()) return outcome;
    if (
      isProbing &&
      value.isFinite() &&
      upper !== null &&
      !upper.isGlobal &&
      this.dualBoundRlimit !== 0
    ) {
      if (this.checkUpperBound(index, upper.value) === L_FALSE) result.upperBound = upper.value;
      if (!this.manager.limit.inc() || !this.checkBound(index, value, result)) return outcome;
    } else if (value.isFinite()) {
      this.kernel.context.updateModel();
      if (!this.checkBound(index, value, result)) return outcome;
    }
    this.objectiveValues[index] = value;
    result.hintStatus = L_TRUE;
    result.isBoundValid = true;
    return outcome;
  }

  private checkUpperBound(index: number, value: Rational) {
    const limit = this.manager.limit;
    if (!limit.inc()) return L_UNDEF;
    const baseline = this.model;
    try {
      this.kernel.push();
    } catch (error) {
      const isPushCanceled = error instanceof SmtDefaultError && error.message === "push canceled";
      if (!(error instanceof SmtCanceledError || isPushCanceled)) throw error;
      return L_UNDEF;
    }
    limit.push(this.dualBoundRlimit);
    const result = (() => {
      try {
        this.assertExpr(this.mkGe(index, InfEps.of(value, Rational.one)));
        return this.kernel.check();
      } catch (error) {
        if (!(error instanceof SmtCanceledError)) throw error;
        return L_UNDEF;
      }
    })();
    limit.pop();
    this.kernel.pop(1);
    this.model = baseline;
    return result;
  }

  getAssertions() {
    return this.kernel.getAssertions();
  }

  private checkBound(index: number, value: InfEps, result: MaximizeResult) {
    if (this.manager.limit.isExhausted()) return false;
    const bounded = this.boundValue(index, value);
    result.hintStatus = bounded === L_TRUE ? this.kernel.check() : bounded;
    return result.hintStatus === L_TRUE;
  }

  private boundValue(index: number, value: InfEps) {
    this.kernel.push();
    this.assertExpr(this.mkGe(index, value));
    const result = this.adjustResult(this.kernel.check());
    if (result === L_TRUE) {
      this.model = this.getContextModel();
      this.objectiveModels[index] = this.model;
    }
    this.kernel.pop(1);
    return result;
  }

  release() {
    for (const model of this.models) model.decRef();
    this.models = [];
    this.pinned.reset();
  }
}

export class OptParetoSolver implements ParetoSolver {
  reasonUnknown = "";

  constructor(private readonly solver: OptSolver) {}

  get model() {
    return this.solver.getModel();
  }

  check() {
    return this.solver.check();
  }

  assert(expr: number) {
    this.solver.assertExpr(expr);
  }

  push() {
    this.solver.push();
  }

  pop() {
    this.solver.pop(1);
  }

  release() {}
}
