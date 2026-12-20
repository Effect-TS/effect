import {
  SmtCanceledError,
  SmtParseError,
  SmtDefaultError,
  SmtRewriterCanceledError,
  SmtTacticError,
  SmtUnsupportedError,
} from "../../../errors";
import { type AstManager, OP_OR, SORT_BOOL } from "./ast";
import { createQfufbvAckrTactic, runAckermannizeBv } from "./ackermannize-bv-tactic";
import { createAigTactic } from "./aig-tactic";
import { blastTermIte } from "./blast-term-ite";
import { card2bv, getCardinalityOptions } from "./card2bv";
import { getCaseSplitStrategy } from "./case-split-queue";
import type { Context } from "./context";
import { CtxSimplifier } from "./ctx-simplify";
import { createCtxSolverSimplify } from "./ctx-solver-simplify";
import { type Dependency, Goal, decConverterRefs, extractClauses, mkCoreDependency } from "./goal";
import type { AckrSolver } from "./lackr";
import { L_FALSE, L_TRUE, L_UNDEF } from "./lbool";
import { DerRewriter } from "./der";
import { finishSimplifier, runSimplifier } from "./dependent-expr-state";
import { fixDlVar } from "./fix-dl-var";
import { runFpa2Bv } from "./fpa2bv-tactic";
import { runBitBlast } from "./bit-blast-tactic";
import { runMaxBvSharing } from "./max-bv-sharing-tactic";
import { BvBoundChkTactic } from "./bv-bound-chk";
import { runBvDivremBounds } from "./bv-divrem-bounds";
import { createBv1Blast } from "./bv1-blast";
import { runReduceBvSize } from "./reduce-bv-size";
import { createSatTactic } from "./sat/sat-tactic";
import { mkSatThSolver } from "./sat/inc-sat-solver";
import { getHammerPeriod } from "./lp/lp-settings";
import {
  getDoubleParameter,
  getZ3Parameter,
  getZ3ParameterNames,
  isPortedParameter,
  PARAM_BOOL,
  PARAM_DOUBLE,
  PARAM_STRING,
  PARAM_SYMBOL,
  PARAM_UINT,
} from "./gparams";
import { createFdTactic } from "./fd-solver";
import { elimUncnstr } from "./elim-uncnstr";
import { runElimTermIte } from "./elim-term-ite-tactic";
import { rewriteUfbv } from "./demodulator";
import { distributeForall } from "./distribute-forall";
import { createDt2BvTactic } from "./dt2bv-tactic";
import { createEq2BvTactic } from "./eq2bv-tactic";
import { runElimSmallBv } from "./elim-small-bv-tactic";
import { domSimplify } from "./dom-simplify";
import { factor } from "./factor";
import { findGoalMacros } from "./macro-finder";
import { findQuasiMacros } from "./quasi-macros";
import { reduceArgs } from "./reduce-args";
import { DefinedNames, NNF_FULL, NNF_QUANT, NNF_SKOLEM, Nnf } from "./nnf";
import { normalizeBounds } from "./normalize-bounds";
import { propagateIneqs } from "./bound-simplifier";
import { diffNeq } from "./diff-neq";
import { lia2pb } from "./lia2pb";
import { runPb2Bv } from "./pb2bv-tactic";
import { fm } from "./fm-tactic";
import { addBounds } from "./add-bounds-tactic";
import { cofactorTermIte } from "./cofactor-elim-term-ite";
import { nla2bv } from "./nla2bv-tactic";
import { Rational } from "./rational";
import { runNlsat } from "./nlsat-tactic";
import { runNlqsat } from "./nlqsat";
import { occf } from "./occf";
import { PropagateValuesTactic } from "./propagate-values";
import { purifyArith } from "./purify-arith";
import { ProtoModel } from "./proto-model";
import { getGlobalSmtParams, SmtKernel } from "./smt-kernel";
import {
  checkSmtNumerals,
  getPhaseSelection,
  getRestartStrategy,
  isMbqiByFeatures,
  type SmtSetup,
} from "./smt-setup";
import { compileProbe, formatDouble, isQfufbv } from "./probes";
import { runHorn } from "./muz/horn-tactic";
import { runQe } from "./qe";
import { applyQeLite } from "./qe-lite";
import { QSAT_QE, QSAT_QE_REC, QSAT_SAT, runQsat } from "./qsat";
import { SimplifyTactic } from "./quant-tactics";
import { SolveEqs } from "./solve-eqs";
import { RefVector } from "./ref-vector";
import { type RewriterOptions, getRewriterOptions } from "./rewriter-options";
import { createLia2Card } from "./lia2card";
import { createSymmetryReduce } from "./symmetry-reduce-tactic";
import { LOGIC_TACTICS, QFAUFBV, QFUFBV_ACKR_PREAMBLE } from "./logic-tactics";
import {
  createCommandReader,
  isSymbol,
  isUnsigned,
  type SExpr,
  type SmtList,
  type SmtToken,
} from "./smtlib-parser";
import { solveParallel } from "./parallel-tactic";
import { solveAssuming, solveGoal } from "./solver";
import { TseitinCnfTactic } from "./tseitin-cnf";
import {
  type TacticParam,
  type TacticParams,
  getBool,
  getUint,
  UINT_MAX,
  getSatParams,
  getNumeral,
} from "./tactic-params";
import { applyConverter } from "./goal-converters";
import {
  type Tactic,
  withCleanup,
  inPlace,
  runAndThen,
  runCond,
  runOrElse,
  runRepeat,
  withGuardedCleanup,
  isDecidedUnsat,
  isDecidedSat,
} from "./tacticals";
import { getPresent } from "../../../get-present";

const PARAM_NUMERAL = "rational";

interface ParamDescr {
  kind: string;
  module: string;
  defaultValue: TacticParam;
  isPorted: boolean;
}

interface ParamDescrs {
  get(name: string): ParamDescr | undefined;
}

export interface TacticEnvironment {
  manager: AstManager;
  isMbqi: boolean;
  mbqiMaxIterations: number;
  isFindingMacros: boolean;
  setup: SmtSetup;
  write: (text: string, isDiagnostic: boolean) => void;
  parameters: ReadonlyMap<string, string>;
  hasDefinitions: () => boolean;
  destructors: (() => void)[];
  inits: (() => void)[];
}

// Z3's and-then frees its last tactic first.
export const destroyTactics = (destructors: (() => void)[]) => {
  for (let index = destructors.length - 1; index >= 0; index--) destructors[index]();
  destructors.length = 0;
};

const mkTseitinCnfCoreTactic = (environment: TacticEnvironment) => {
  const tactic = new TseitinCnfTactic(environment.manager);
  environment.destructors.push(() => tactic.release());
  // Z3's clean cleans the tactic up after each run that returns, and never passes a later cleanup on to it.
  return inPlace((goal) => {
    tactic.run(goal);
    tactic.cleanup();
  });
};

const mkSimplifyTactic = (environment: TacticEnvironment, options: RewriterOptions) => {
  const tactic = new SimplifyTactic(environment.manager, options);
  environment.destructors.push(() => tactic.release());
  return tactic;
};

interface TacticBuilder {
  descrs: ParamDescrs;
  isRejectingUnknown: boolean;
  isTrackingDependencies: boolean;
  build: (params: TacticParams) => Tactic;
}

interface CompileState {
  frames: TacticBuilder[][];
  unportedError: SmtUnsupportedError | undefined;
}

interface NamedTactic {
  descrs: ParamDescrs;
  isRejectingUnknown?: boolean;
  isTrackingDependencies?: boolean;
  isCatchingRewriterCancel?: boolean;
  build: (environment: TacticEnvironment, params: TacticParams) => Tactic;
}

const catchRewriterCancel = (tactic: Tactic) =>
  withCleanup((goal) => {
    try {
      return tactic(goal);
    } catch (error) {
      if (error instanceof SmtRewriterCanceledError) throw new SmtCanceledError();
      throw error;
    }
  }, tactic.cleanup);

const getDescrs = (module: string, entries: [string, string, TacticParam, boolean?][]) =>
  new Map(
    entries.map((entry) => [
      entry[0],
      { kind: entry[1], module, defaultValue: entry[2], isPorted: entry[3] ?? false },
    ]),
  );

const getModuleDescrs = (module: string, names: string[]) => ({
  get: (name: string) => {
    if (!names.includes(name)) return undefined;
    const parameter = getZ3Parameter(module, name);
    const kind = parameter.kind;
    return {
      kind,
      module,
      defaultValue:
        kind === PARAM_BOOL
          ? parameter.defaultValue === "true"
          : kind === PARAM_UINT || kind === PARAM_DOUBLE
            ? Number(parameter.defaultValue)
            : parameter.defaultValue,
      isPorted: isPortedParameter(module, name),
    };
  },
});

const joinDescrs = (first: ParamDescrs, second: ParamDescrs) => ({
  get: (name: string) => second.get(name) ?? first.get(name),
});

const REWRITER_DESCRS = getModuleDescrs("rewriter", [
  "ite_extra_rules",
  "flat",
  "flat_and_or",
  "sort_disjunctions",
  "elim_and",
  "elim_ite",
  "local_ctx",
  "local_ctx_limit",
  "blast_distinct",
  "blast_distinct_threshold",
  "som",
  "som_blowup",
  "hoist_mul",
  "hoist_ite",
  "algebraic_number_evaluator",
  "mul_to_power",
  "expand_power",
  "expand_tan",
  "max_degree",
  "sort_sums",
  "gcd_rounding",
  "arith_lhs",
  "arith_ineq_lhs",
  "elim_to_real",
  "push_to_real",
  "eq2ineq",
  "elim_rem",
  "split_concat_eq",
  "bit2bool",
  "blast_eq_value",
  "elim_sign_ext",
  "hi_div0",
  "mul2concat",
  "bv_sort_ac",
  "bv_extract_prop",
  "bv_not_simpl",
  "bv_ite2id",
  "bv_le_extra",
  "bv_le2extract",
  "expand_select_store",
  "blast_select_store",
  "expand_nested_stores",
  "expand_select_ite",
  "expand_store_eq",
  "sort_store",
  "max_memory",
  "max_steps",
  "push_ite_arith",
  "push_ite_bv",
  "pull_cheap_ite",
  "bv_ineq_consistency_test_max",
  "unfold_recursive_functions",
  "cache_all",
  "enable_der",
  "rewrite_patterns",
  "ignore_patterns_on_ground_qbody",
]);

const BOOL_REWRITER_PARAMS = [
  "ite_extra_rules",
  "flat_and_or",
  "sort_disjunctions",
  "elim_ite",
  "local_ctx",
  "local_ctx_limit",
  "blast_distinct",
  "blast_distinct_threshold",
];

const SMT_KERNEL_DESCRS = getModuleDescrs("smt", getZ3ParameterNames("smt"));

const SMT_DESCRS = joinDescrs(
  SMT_KERNEL_DESCRS,
  getDescrs("", [["fail_if_inconclusive", PARAM_BOOL, true]]),
);

const getSmtDouble = (environment: TacticEnvironment, params: TacticParams, name: string) => {
  const value = params.get(name);
  return typeof value === "number"
    ? value
    : getDoubleParameter(environment.parameters, `smt.${name}`);
};

const isEmatching = (environment: TacticEnvironment, params: TacticParams) =>
  getBool(params, "ematching", getParameter(environment, "smt.ematching", "true") !== "false");

const getRelevancyLevel = (environment: TacticEnvironment, params: TacticParams) =>
  getUint(params, "relevancy", Number(getParameter(environment, "smt.relevancy", "2")));

const getSmtRandomSeed = (environment: TacticEnvironment, params: TacticParams) =>
  getUint(params, "random_seed", Number(getParameter(environment, "smt.random_seed", "0")));

const isArithPropagatingEqs = (environment: TacticEnvironment) =>
  getParameter(environment, "smt.arith.propagate_eqs", "true") !== "false";

// Z3 ands the tactic's auto_config with the global one, which smt does not scope.
const isAutoConfig = (environment: TacticEnvironment, params: TacticParams) =>
  getBool(
    params,
    "auto_config",
    getParameter(environment, "smt.auto_config", "true") !== "false",
  ) && getParameter(environment, "auto_config", "true") !== "false";

const getSmtCaseSplitStrategy = (environment: TacticEnvironment, params: TacticParams) =>
  getCaseSplitStrategy(
    getUint(params, "case_split", Number(getParameter(environment, "smt.case_split", "1"))),
    getRelevancyLevel(environment, params),
    isAutoConfig(environment, params),
  );

const getSmtPhaseSelection = (environment: TacticEnvironment, params: TacticParams) =>
  getPhaseSelection(
    getUint(
      params,
      "phase_selection",
      Number(getParameter(environment, "smt.phase_selection", "3")),
    ),
  );

const getSmtRestartStrategy = (environment: TacticEnvironment, params: TacticParams) =>
  getRestartStrategy(
    getUint(
      params,
      "restart_strategy",
      Number(getParameter(environment, "smt.restart_strategy", "1")),
    ),
  );

const getKernelParams = (environment: TacticEnvironment, params: TacticParams, goal: Goal) => {
  const manager = environment.manager;
  const hasQuantifiers = goal.forms.items.some((form) => manager.hasQuantifierFlags[form]);
  const setup = { ...environment.setup, isAutoConfig: isAutoConfig(environment, params) };
  return {
    isMbqi: getBool(params, "mbqi", environment.isMbqi) || isMbqiByFeatures(setup, hasQuantifiers),
    mbqiMaxIterations: getUint(params, "mbqi.max_iterations", environment.mbqiMaxIterations),
    isFindingMacros: environment.isFindingMacros,
    isEmatching: isEmatching(environment, params),
    relevancyLevel: getRelevancyLevel(environment, params),
    caseSplitStrategy: getSmtCaseSplitStrategy(environment, params),
    phaseSelection: getSmtPhaseSelection(environment, params),
    restartStrategy: getSmtRestartStrategy(environment, params),
    restartFactor: getSmtDouble(environment, params, "restart_factor"),
    setup,
    randomSeed: getSmtRandomSeed(environment, params),
    intHammerPeriod: getHammerPeriod(environment.parameters),
    isArithPropagatingEqs: isArithPropagatingEqs(environment),
    qiCost: params.has("qi.cost")
      ? String(params.get("qi.cost"))
      : environment.parameters.get("smt.qi.cost"),
    qiEagerThreshold: getSmtDouble(environment, params, "qi.eager_threshold"),
    qiLazyThreshold: getSmtDouble(environment, params, "qi.lazy_threshold"),
    qiMaxInstances: Number(getParameter(environment, "smt.qi.max_instances", "4294967295")),
    qiMaxEagerMultipatterns: Number(getParameter(environment, "smt.qi.max_multi_patterns", "0")),
    isQiUpdatingGeneration:
      getParameter(environment, "smt.qi.update_generation", "true") !== "false",
    mbqiMaxCexs: Number(getParameter(environment, "smt.mbqi.max_cexs", "1")),
    mbqiForceTemplate: Number(getParameter(environment, "smt.mbqi.force_template", "10")),
    mbqiId: getParameter(environment, "smt.mbqi.id", ""),
    isModelValidating: environment.parameters.get("model_validate") === "true",
    isArrayExtensional: getBool(
      params,
      "array.extensional",
      getParameter(environment, "smt.array.extensional", "true") !== "false",
    ),
    isProofsEnabled: goal.isProofsEnabled,
  };
};

export const getSmtTacticFailure = (context: Context) =>
  context.checkCanceled()
    ? "canceled"
    : `smt tactic failed to show goal to be sat/unsat ${context.getLastFailureMessage()}`;

const getSatTacticParams = (environment: TacticEnvironment, params: TacticParams) =>
  new Map([...getSatParams(environment.parameters), ...params]);

const runSat = (environment: TacticEnvironment, params: TacticParams) => (goal: Goal) => {
  const satParams = getSatTacticParams(environment, params);
  return createSatTactic(
    environment.manager,
    satParams,
    environment.parameters.get("model_validate") === "true",
    environment.parameters.get("smt.arith.ignore_int") === "true",
    satParams.get("euf") === true
      ? mkSatThSolver(environment.manager, environment.parameters)
      : null,
  )(goal);
};

const runSmt = (environment: TacticEnvironment, params: TacticParams) => {
  // Z3 checks the global numerals when it makes the smt tactic, and the tactic's own at each update.
  if (environment.parameters.get("sat.euf") !== "true") {
    checkSmtNumerals(environment.parameters);
    environment.inits.push(() => {
      getSmtPhaseSelection(environment, params);
      getSmtRestartStrategy(environment, params);
    });
  }
  return (goal: Goal) => {
    const manager = environment.manager;
    if (environment.parameters.get("sat.euf") === "true") return runSat(environment, params)(goal);
    const kernelParams = getKernelParams(environment, params, goal);
    const extracted = goal.isCoresEnabled
      ? extractClauses(manager, goal)
      : { clauses: new RefVector(manager), assumptions: [] };
    const solved =
      extracted.assumptions.length === 0
        ? solveGoal(manager, goal.forms.items, kernelParams)
        : solveAssuming(manager, extracted.clauses.items, extracted.assumptions, kernelParams);
    const context = solved.context;
    const release = () => {
      extracted.clauses.reset();
      context.release(solved.asserted);
    };
    if (solved.result === L_UNDEF) {
      const reasonUnknown = solved.reasonUnknown ?? getSmtTacticFailure(context);
      release();
      throw new SmtTacticError(reasonUnknown);
    }
    goal.reset();
    if (solved.result === L_FALSE) {
      goal.assert(environment.manager.falseExpr, mkCoreDependency(context.unsatCore));
      release();
      return [goal];
    }
    const model = goal.isModelsEnabled ? context.getModel() : undefined;
    if (model !== undefined) {
      model.incRef();
      goal.addModelConversion(
        () => model.copy(),
        () => model.decRef(),
      );
    }
    const isCanceled = context.checkCanceled();
    release();
    if (isCanceled) throw new SmtTacticError("canceled");
    return [goal];
  };
};

const getParameter = (environment: TacticEnvironment, name: string, defaultValue: string) =>
  environment.parameters.get(name) ?? defaultValue;

const runParallelSmt = (environment: TacticEnvironment) => (goal: Goal) => {
  if (goal.isProofsEnabled)
    throw new SmtTacticError("parallel_tactic does not support proof production");
  const manager = environment.manager;
  const extracted = extractClauses(manager, goal);
  const solved = solveParallel(
    manager,
    getKernelParams(environment, new Map(), goal),
    {
      threadsMax: Number(getParameter(environment, "parallel.threads.max", "10000")),
      numBbThreads: Number(getParameter(environment, "parallel.num_bb_threads", "2")),
      isAblatingBacktracking:
        getParameter(environment, "parallel.ablate_backtracking", "false") === "true",
    },
    extracted.clauses.items,
    extracted.assumptions,
  );
  extracted.clauses.reset();
  if (solved.status === L_TRUE) {
    goal.reset();
    goal.model = solved.model;
  }
  if (solved.status === L_FALSE)
    goal.assert(
      manager.falseExpr,
      mkCoreDependency(solved.core.filter((literal) => extracted.assumptions.includes(literal))),
    );
  if (solved.status === L_UNDEF && !manager.limit.inc()) throw new SmtCanceledError();
  return [goal];
};

const createTacticSolver = (environment: TacticEnvironment, strategy: string): AckrSolver => {
  const manager = environment.manager;
  const destructors: (() => void)[] = [];
  const inits: (() => void)[] = [];
  const tactic = compileInternalTactic({ ...environment, destructors, inits }, strategy);
  const assertions = new RefVector(manager);
  let model: ProtoModel | undefined;
  let converters: Goal["converters"] = [];
  return {
    assert: (expr) => assertions.push(expr),
    // Z3's tactic2solver cleans its tactic before the goal is built and again before it is freed.
    check: () => {
      model?.decRef();
      model = undefined;
      tactic.cleanup?.();
      for (const init of inits) init();
      const goal = new Goal(manager);
      for (const assertion of assertions.items) goal.assert(assertion);
      const checked = checkSatUsing(tactic, goal);
      decConverterRefs(manager, converters);
      converters = goal.converters;
      goal.converters = [];
      model = checked.model;
      model?.incRef();
      tactic.cleanup?.();
      goal.reset();
      return checked.status;
    },
    getModel: () => getPresent(model),
    release: () => {
      decConverterRefs(manager, converters);
      destroyTactics(destructors);
      model?.decRef();
      assertions.reset();
    },
  };
};

const runUnitSubsume = (environment: TacticEnvironment) => {
  const manager = environment.manager;
  const kernel = new SmtKernel(manager, {
    isMbqi: environment.isMbqi,
    mbqiMaxIterations: environment.mbqiMaxIterations,
    isFindingMacros: environment.isFindingMacros,
    ...getGlobalSmtParams(environment.parameters),
  });
  const clauses = new RefVector(manager);
  environment.destructors.push(() => {
    clauses.reset();
    kernel.release();
  });
  return (goal: Goal) => {
    if (goal.isProofsEnabled)
      throw new SmtTacticError("unit-subsume-simplify does not support proof production");
    const count = goal.forms.size;
    kernel.push();
    for (let index = 0; index < count; index++) {
      if (index === clauses.size) clauses.push(manager.mkFreshConst("#clause", SORT_BOOL));
      const definition = manager.mkEq(clauses.items[index], goal.forms.get(index));
      manager.incRef(definition);
      kernel.assertExpr(definition);
      manager.decRef(definition);
    }
    kernel.push();
    const isDeleted = Array.from({ length: count }, () => false);
    const deleted: number[] = [];
    for (let index = 0; index < count; index++) {
      kernel.push();
      for (let other = 0; other < count; other++)
        if (other === index) {
          const negated = manager.mkNot(clauses.items[other]);
          manager.incRef(negated);
          kernel.assertExpr(negated);
          manager.decRef(negated);
        } else if (!isDeleted[other]) kernel.assertExpr(clauses.items[other]);
      kernel.push();
      const isUnsat = kernel.context.isInconsistent();
      kernel.pop(2);
      if (!isUnsat) continue;
      isDeleted[index] = true;
      deleted.push(index);
    }
    for (const index of deleted) goal.update(index, manager.trueExpr);
    goal.elimTrue();
    kernel.pop(2);
    return [goal];
  };
};

const selectClause = (goal: Goal, isLargest: boolean) => {
  const manager = goal.manager;
  let position = -1;
  let length = 0;
  for (let index = 0; index < goal.forms.size; index++) {
    const form = goal.forms.get(index);
    if (manager.getOp(form) !== OP_OR) continue;
    const currentLength = manager.getNumArgs(form);
    if (currentLength < 2) continue;
    if (!isLargest) return index;
    if (currentLength > length) {
      position = index;
      length = currentLength;
    }
  }
  return position;
};

const runSplitClause = (isLargest: boolean) => (goal: Goal) => {
  const manager = goal.manager;
  const position = selectClause(goal, isLargest);
  if (position === -1)
    throw new SmtTacticError("split-clause tactic failed, goal does not contain any clause");
  if (goal.isProofsEnabled) throw new SmtUnsupportedError("the proofs of split-clause");
  const dependency = goal.dependencies[position];
  return manager.getArgs(goal.forms.get(position)).map((literal) => {
    const subgoal = goal.copy();
    subgoal.update(position, literal, dependency);
    subgoal.depth++;
    return subgoal;
  });
};

const runDer = (manager: AstManager) => (goal: Goal) => {
  runSimplifier(goal, true, (state) => {
    const rewriter = new DerRewriter(manager);
    return {
      reduce: () => state.rewriteEach((form) => rewriter.rewrite(form)),
      release: () => {
        rewriter.der.release();
        rewriter.release();
      },
    };
  });
  return [goal];
};

const NNF_MODES = new Map([
  ["skolem", NNF_SKOLEM],
  ["quantifiers", NNF_QUANT],
  ["full", NNF_FULL],
]);

const NNF_DESCRS = getModuleDescrs("nnf", ["mode", "max_memory", "sk_hack", "ignore_labels"]);

const NLSAT_DESCRS = getModuleDescrs("nlsat", [
  "seed",
  "factor",
  "shuffle_vars",
  "variable_ordering_strategy",
]);

const TSEITIN_DESCRS = getDescrs("", [
  ["max_memory", PARAM_UINT, UINT_MAX, true],
  ["common_patterns", PARAM_BOOL, true],
  ["distributivity", PARAM_BOOL, true],
  ["distributivity_blowup", PARAM_UINT, 32],
  ["ite_chaing", PARAM_BOOL, true],
  ["ite_extra", PARAM_BOOL, true],
]);

const runNnf = (manager: AstManager, params: TacticParams) => (goal: Goal) => {
  const mode = NNF_MODES.get(String(params.get("mode") ?? "skolem"));
  if (mode === undefined) throw new SmtUnsupportedError("an invalid NNF mode");
  const names = new DefinedNames(manager);
  const nnf = new Nnf(manager, names, mode, getBool(params, "ignore_labels", false));
  const definitions = new RefVector(manager);
  const size = goal.forms.size;
  try {
    for (let index = 0; !goal.isInconsistent && index < size; index++) {
      const result = nnf.apply(goal.forms.get(index), definitions);
      goal.update(index, result, goal.getDependency(index));
      manager.decRef(result);
    }
  } catch (error) {
    // Z3's nnf stops at the limit with a default_exception, which or-else lets pass.
    if (!(error instanceof SmtCanceledError)) throw error;
    throw new SmtDefaultError(manager.limit.getCancelMessage());
  }
  for (const definition of definitions.items) {
    if (goal.isInconsistent) break;
    goal.assert(definition);
  }
  goal.depth++;
  if (!goal.isInconsistent)
    for (let index = 0; index < names.numNames; index++)
      goal.addConverter(names.getNameDecl(index));
  definitions.reset();
  nnf.release();
  names.release();
  return [goal];
};

const SAT_DESCRS = joinDescrs(
  getModuleDescrs("sat", [
    "max_memory",
    "restart",
    "restart.fast",
    "phase",
    "rephase.base",
    "search.sat.conflicts",
    "search.unsat.conflicts",
    "restart.initial",
    "restart.max",
    "inprocess.max",
    "random_seed",
    "burst_search",
    "enable_pre_simplify",
    "max_conflicts",
    "simplify.delay",
    "gc",
    "gc.initial",
    "gc.increment",
    "gc.small_lbd",
    "gc.k",
    "gc.burst",
    "gc.defrag",
    "force_cleanup",
    "backtrack.scopes",
    "backtrack.conflicts",
    "minimize_lemmas",
    "dyn_sub_res",
    "variable_decay",
    "scc",
    "scc.tr",
    "abce",
    "acce",
    "ate",
    "bce",
    "cce",
    "bce_at",
    "bce_delay",
    "blocked_clause_limit",
    "elim_vars",
    "subsumption",
    "subsumption.limit",
    "override_incremental",
    "resolution.limit",
    "resolution.occ_cutoff",
    "resolution.occ_cutoff_range1",
    "resolution.occ_cutoff_range2",
    "resolution.occ_cutoff_range3",
    "resolution.lit_cutoff_range1",
    "resolution.lit_cutoff_range2",
    "resolution.lit_cutoff_range3",
    "resolution.cls_cutoff1",
    "resolution.cls_cutoff2",
    "asymm_branch",
    "asymm_branch.rounds",
    "asymm_branch.delay",
    "asymm_branch.sampled",
    "asymm_branch.limit",
    "asymm_branch.all",
    "probing",
    "probing_limit",
    "probing_cache",
    "probing_cache_limit",
    "probing_binary",
    "local_search",
    "threads",
    "euf",
    "cardinality.solver",
    "anf",
    "anf.delay",
    "anf.exlin",
    "bca",
    "branching.anti_exploration",
    "branching.heuristic",
    "cardinality.encoding",
    "core.minimize",
    "core.minimize_partial",
    "ddfw.init_clause_weight",
    "ddfw.reinit_base",
    "ddfw.restart_base",
    "ddfw.threads",
    "ddfw.use_reward_pct",
    "ddfw_search",
    "dimacs.core",
    "drat.activity",
    "drat.binary",
    "drat.check_sat",
    "drat.check_unsat",
    "drat.disable",
    "drat.file",
    "inprocess.out",
    "local_search_dbg_flips",
    "local_search_mode",
    "local_search_threads",
    "lookahead.cube.cutoff",
    "lookahead.cube.depth",
    "lookahead.cube.fraction",
    "lookahead.cube.freevars",
    "lookahead.cube.psat.clause_base",
    "lookahead.cube.psat.trigger",
    "lookahead.cube.psat.var_exp",
    "lookahead.delta_fraction",
    "lookahead.double",
    "lookahead.global_autarky",
    "lookahead.preselect",
    "lookahead.reward",
    "lookahead.use_learned",
    "lookahead_scores",
    "lookahead_simplify",
    "lookahead_simplify.bca",
    "pb.lemma_format",
    "pb.min_arity",
    "pb.resolve",
    "pb.solver",
    "phase.sticky",
    "prob_search",
    "propagate.prefetch",
    "random_freq",
    "reorder.activity_scale",
    "reorder.base",
    "reorder.itau",
    "restart.emafastglue",
    "restart.emaslowglue",
    "restart.factor",
    "restart.margin",
    "retain_blocked_clauses",
    "smt",
    "smt.proof.check",
  ]),
  getDescrs("sat", [
    ["ite_extra", PARAM_BOOL, true, true],
    ["learned", PARAM_BOOL, false],
  ]),
);

const NAMED_TACTICS = new Map<string, NamedTactic>([
  [
    "simplify",
    {
      isCatchingRewriterCancel: true,
      descrs: REWRITER_DESCRS,
      isTrackingDependencies: true,
      build: (environment, params) => {
        const tactic = mkSimplifyTactic(
          environment,
          getRewriterOptions(environment.manager, params),
        );
        return inPlace((goal) => tactic.run(goal));
      },
    },
  ],
  [
    "elim-and",
    {
      isCatchingRewriterCancel: true,
      descrs: REWRITER_DESCRS,
      isTrackingDependencies: true,
      build: (environment, params) => {
        const tactic = mkSimplifyTactic(environment, {
          ...getRewriterOptions(environment.manager, params),
          isEliminatingAnd: true,
        });
        return inPlace((goal) => tactic.run(goal));
      },
    },
  ],
  [
    "propagate-values",
    {
      isCatchingRewriterCancel: true,
      descrs: joinDescrs(REWRITER_DESCRS, getDescrs("", [["max_rounds", PARAM_UINT, 4, true]])),
      isTrackingDependencies: true,
      build: (environment, params) => {
        const tactic = new PropagateValuesTactic(
          environment.manager,
          getUint(params, "max_rounds", 4),
          getRewriterOptions(environment.manager, params),
        );
        environment.destructors.push(() => tactic.release());
        return withCleanup(
          inPlace((goal) => tactic.run(goal)),
          () => tactic.cleanup(),
        );
      },
    },
  ],
  [
    "ctx-simplify",
    {
      descrs: getDescrs("", [
        ["max_memory", PARAM_UINT, UINT_MAX, true],
        ["max_steps", PARAM_UINT, UINT_MAX, true],
        ["max_depth", PARAM_UINT, 1024, true],
        ["propagate_eq", PARAM_BOOL, false],
      ]),
      isTrackingDependencies: true,
      build: (environment, params) => {
        const createSimplifier = () =>
          new CtxSimplifier(
            environment.manager,
            getUint(params, "max_depth", 1024),
            getUint(params, "max_steps", UINT_MAX),
          );
        let simplifier = createSimplifier();
        environment.destructors.push(() => simplifier.release());
        return inPlace((goal) => {
          simplifier.apply(goal);
          goal.depth++;
          // Z3's clean() renews the simplifier only after a run returns, never from tactic2solver.
          const cleaned = createSimplifier();
          simplifier.release();
          simplifier = cleaned;
        });
      },
    },
  ],
  [
    "ctx-solver-simplify",
    {
      descrs: SMT_KERNEL_DESCRS,
      build: (environment, params) => {
        const getSimplifierParams = (tacticParams: TacticParams) => ({
          isMbqi: getBool(tacticParams, "mbqi", environment.isMbqi),
          mbqiMaxIterations: getUint(
            tacticParams,
            "mbqi.max_iterations",
            environment.mbqiMaxIterations,
          ),
          isFindingMacros: environment.isFindingMacros,
          isEmatching: isEmatching(environment, tacticParams),
          relevancyLevel: getRelevancyLevel(environment, tacticParams),
          caseSplitStrategy: getSmtCaseSplitStrategy(environment, tacticParams),
          phaseSelection: getSmtPhaseSelection(environment, tacticParams),
          restartStrategy: getSmtRestartStrategy(environment, tacticParams),
          restartFactor: getSmtDouble(environment, tacticParams, "restart_factor"),
          randomSeed: getSmtRandomSeed(environment, tacticParams),
          isArithPropagatingEqs: isArithPropagatingEqs(environment),
          qiCost: tacticParams.has("qi.cost")
            ? String(tacticParams.get("qi.cost"))
            : environment.parameters.get("smt.qi.cost"),
          qiEagerThreshold: getSmtDouble(environment, tacticParams, "qi.eager_threshold"),
          qiLazyThreshold: getSmtDouble(environment, tacticParams, "qi.lazy_threshold"),
          qiMaxInstances: Number(getParameter(environment, "smt.qi.max_instances", "4294967295")),
          qiMaxEagerMultipatterns: Number(
            getParameter(environment, "smt.qi.max_multi_patterns", "0"),
          ),
          isQiUpdatingGeneration:
            getParameter(environment, "smt.qi.update_generation", "true") !== "false",
          mbqiMaxCexs: Number(getParameter(environment, "smt.mbqi.max_cexs", "1")),
          mbqiForceTemplate: Number(getParameter(environment, "smt.mbqi.force_template", "10")),
          mbqiId: getParameter(environment, "smt.mbqi.id", ""),
          isModelValidating: environment.parameters.get("model_validate") === "true",
          isArrayExtensional: getBool(
            tacticParams,
            "array.extensional",
            getParameter(environment, "smt.array.extensional", "true") !== "false",
          ),
        });
        const simplifier = createCtxSolverSimplify(
          environment.manager,
          getSimplifierParams(new Map()),
          getSimplifierParams(params),
        );
        environment.destructors.push(simplifier.release);
        return inPlace(simplifier.run);
      },
    },
  ],
  [
    "unit-subsume-simplify",
    { isTrackingDependencies: true, descrs: new Map(), build: runUnitSubsume },
  ],
  [
    "purify-arith",
    {
      isCatchingRewriterCancel: true,
      descrs: joinDescrs(
        REWRITER_DESCRS,
        getDescrs("", [
          ["complete", PARAM_BOOL, true, true],
          ["elim_root_objects", PARAM_BOOL, true, true],
          ["elim_inverses", PARAM_BOOL, true, true],
        ]),
      ),
      isTrackingDependencies: true,
      build: (environment, params) => {
        const manager = environment.manager;
        const elimRemParams = new Map([...params, ["elim_rem", true]]);
        const elimRemSimplify = mkSimplifyTactic(
          environment,
          getRewriterOptions(manager, elimRemParams),
        );
        const simplify = mkSimplifyTactic(environment, getRewriterOptions(manager, params));
        return [
          runNnf(manager, new Map()),
          inPlace((goal) => elimRemSimplify.run(goal)),
          inPlace((goal) =>
            purifyArith(manager, goal, {
              isComplete: getBool(params, "complete", true),
              isElimRootObjects: getBool(params, "elim_root_objects", true),
              isElimInverses: getBool(params, "elim_inverses", true),
            }),
          ),
          inPlace((goal) => simplify.run(goal)),
        ].reduceRight((second, first) => runAndThen(first, second));
      },
    },
  ],
  [
    "elim-term-ite",
    {
      isTrackingDependencies: true,
      descrs: getDescrs("", [["max_memory", PARAM_UINT, UINT_MAX, true]]),
      build: (environment) => runElimTermIte(environment.manager),
    },
  ],
  [
    "tseitin-cnf-core",
    {
      descrs: TSEITIN_DESCRS,
      isTrackingDependencies: true,
      build: (environment) => mkTseitinCnfCoreTactic(environment),
    },
  ],
  [
    "tseitin-cnf",
    {
      descrs: TSEITIN_DESCRS,
      isTrackingDependencies: true,
      build: (environment, params) => {
        const manager = environment.manager;
        const simplify = mkSimplifyTactic(environment, {
          ...getRewriterOptions(manager, params),
          isEliminatingAnd: true,
          isBlastingDistinct: true,
        });
        return runOrElse([
          mkTseitinCnfCoreTactic(environment),
          runAndThen(
            inPlace((goal) => simplify.run(goal)),
            mkTseitinCnfCoreTactic(environment),
          ),
        ]);
      },
    },
  ],
  [
    "qe-light",
    {
      isCatchingRewriterCancel: true,
      descrs: new Map(),
      build: (environment) =>
        inPlace((goal) =>
          goal.isProofsEnabled ? finishSimplifier(goal) : applyQeLite(environment.manager, goal),
        ),
    },
  ],
  [
    "solve-eqs",
    {
      isCatchingRewriterCancel: true,
      isTrackingDependencies: true,
      // Z3 never counts the occurrences that solve_eqs_max_occs bounds, so the bound has no effect.
      descrs: getDescrs("", [
        ["solve_eqs_max_occs", PARAM_UINT, UINT_MAX, true],
        ["theory_solver", PARAM_BOOL, true, true],
        ["ite_solver", PARAM_BOOL, true, true],
        ["context_solve", PARAM_BOOL, false, true],
        ["eliminate_mod", PARAM_BOOL, true, true],
      ]),
      build: (environment, params) =>
        inPlace((goal) => {
          checkParams(REWRITER_DESCRS, params);
          const solver = new SolveEqs(environment.manager, goal, {
            isTheorySolver: getBool(params, "theory_solver", true),
            isIteSolver: getBool(params, "ite_solver", true),
            isContextSolve: getBool(params, "context_solve", true),
            isEliminatingMod: getBool(params, "eliminate_mod", true),
            rewriter: getRewriterOptions(environment.manager, params),
          });
          solver.reduce();
          solver.release();
        }),
    },
  ],
  [
    "elim-uncnstr",
    {
      isTrackingDependencies: true,
      descrs: getDescrs("", [
        ["max_memory", PARAM_UINT, UINT_MAX, true],
        ["max_steps", PARAM_UINT, UINT_MAX],
      ]),
      build: (environment) => {
        const bodies = new RefVector(environment.manager);
        environment.destructors.push(() => bodies.reset());
        return inPlace((goal) => elimUncnstr(environment.manager, goal, bodies));
      },
    },
  ],
  [
    "lia2card",
    {
      isTrackingDependencies: true,
      descrs: getDescrs("", [["compile_equality", PARAM_BOOL, true, true]]),
      build: (environment, params) => {
        const tactic = createLia2Card(
          environment.manager,
          getUint(params, "lia2card.max_range", 100),
          getUint(params, "lia2card.max_ite_nesting", 4),
          getBool(params, "compile_equality", true),
        );
        environment.destructors.push(tactic.release);
        return inPlace(tactic.run);
      },
    },
  ],
  [
    "symmetry-reduce",
    {
      descrs: getDescrs("", []),
      build: (environment) => {
        const tactic = createSymmetryReduce(environment.manager);
        environment.destructors.push(tactic.release);
        return inPlace(tactic.run);
      },
    },
  ],
  [
    "card2bv",
    {
      isCatchingRewriterCancel: true,
      descrs: getDescrs("", [
        ["keep_cardinality_constraints", PARAM_BOOL, false, true],
        ["pb.solver", PARAM_SYMBOL, "solver", true],
        ["cardinality.encoding", PARAM_SYMBOL, "none", true],
      ]),
      isTrackingDependencies: true,
      build: (environment, params) =>
        inPlace((goal) => {
          checkParams(REWRITER_DESCRS, params);
          card2bv(
            environment.manager,
            goal,
            getRewriterOptions(environment.manager, params),
            getCardinalityOptions(params, getSatParams(environment.parameters)),
          );
        }),
    },
  ],
  [
    "normalize-bounds",
    {
      isCatchingRewriterCancel: true,
      descrs: getDescrs("", [
        ["produce_models", PARAM_BOOL, false, true],
        ["norm_int_only", PARAM_BOOL, true, true],
      ]),
      isTrackingDependencies: true,
      build: (environment, params) =>
        inPlace((goal) => {
          checkParams(REWRITER_DESCRS, params);
          normalizeBounds(
            environment.manager,
            goal,
            getRewriterOptions(environment.manager, params),
            getBool(params, "norm_int_only", true),
          );
        }),
    },
  ],
  [
    "propagate-ineqs",
    {
      isCatchingRewriterCancel: true,
      isTrackingDependencies: true,
      descrs: getDescrs("", [["bound_max_refinements", PARAM_UINT, 16, true]]),
      build: (environment) => inPlace((goal) => propagateIneqs(environment.manager, goal)),
    },
  ],
  [
    "lia2pb",
    {
      isCatchingRewriterCancel: true,
      descrs: joinDescrs(
        REWRITER_DESCRS,
        getDescrs("", [
          ["lia2pb_partial", PARAM_BOOL, false, true],
          ["lia2pb_max_bits", PARAM_UINT, 32, true],
          ["lia2pb_total_bits", PARAM_UINT, 2048, true],
        ]),
      ),
      isTrackingDependencies: true,
      build: (environment, params) =>
        inPlace((goal) =>
          lia2pb(environment.manager, goal, {
            isPartial: getBool(params, "lia2pb_partial", false),
            maxBits: getUint(params, "lia2pb_max_bits", 32),
            totalBits: getUint(params, "lia2pb_total_bits", 2048),
            rewriter: getRewriterOptions(environment.manager, params),
          }),
        ),
    },
  ],
  [
    "pb2bv",
    {
      descrs: joinDescrs(
        getModuleDescrs("rewriter", BOOL_REWRITER_PARAMS),
        getDescrs("", [
          ["max_memory", PARAM_UINT, UINT_MAX, true],
          ["pb2bv_all_clauses_limit", PARAM_UINT, 8, true],
          ["pb2bv_cardinality_limit", PARAM_UINT, UINT_MAX, true],
          ["keep_cardinality_constraints", PARAM_BOOL, false, true],
          ["pb.solver", PARAM_SYMBOL, "solver", true],
          ["cardinality.encoding", PARAM_SYMBOL, "none", true],
        ]),
      ),
      isTrackingDependencies: true,
      build: (environment, params) =>
        runPb2Bv(
          environment.manager,
          params,
          getRewriterOptions(environment.manager, params),
          getCardinalityOptions(params, getSatParams(environment.parameters)),
        ),
    },
  ],
  [
    "diff-neq",
    {
      descrs: getDescrs("", [["diff_neq_max_k", PARAM_UINT, 1024, true]]),
      isTrackingDependencies: true,
      build: (environment, params) =>
        inPlace((goal) =>
          diffNeq(environment.manager, goal, getUint(params, "diff_neq_max_k", 1024)),
        ),
    },
  ],
  [
    "fm",
    {
      isTrackingDependencies: true,
      descrs: joinDescrs(
        REWRITER_DESCRS,
        getDescrs("", [
          ["produce_models", PARAM_BOOL, false, true],
          ["fm_real_only", PARAM_BOOL, true, true],
          ["fm_occ", PARAM_BOOL, false, true],
          ["fm_limit", PARAM_UINT, 5000000, true],
          ["fm_cutoff1", PARAM_UINT, 8, true],
          ["fm_cutoff2", PARAM_UINT, 256, true],
          ["fm_extra", PARAM_UINT, 0, true],
        ]),
      ),
      build: (environment, params) => {
        const manager = environment.manager;
        const simplify = mkSimplifyTactic(
          environment,
          getRewriterOptions(
            manager,
            new Map([...params, ["arith_lhs", true], ["elim_and", true], ["som", true]]),
          ),
        );
        return inPlace((goal) => {
          simplify.run(goal);
          if (goal.isDecided()) return;
          fm(manager, goal, {
            isRealOnly: getBool(params, "fm_real_only", true),
            limit: getUint(params, "fm_limit", 5000000),
            cutoff1: getUint(params, "fm_cutoff1", 8),
            cutoff2: getUint(params, "fm_cutoff2", 256),
            extra: getUint(params, "fm_extra", 0),
            isOcc: getBool(params, "fm_occ", false),
          });
        });
      },
    },
  ],
  [
    "add-bounds",
    {
      descrs: getDescrs("", [
        ["add_bound_lower", PARAM_NUMERAL, "-2", true],
        ["add_bound_upper", PARAM_NUMERAL, "2", true],
      ]),
      isTrackingDependencies: true,
      build: (environment, params) =>
        inPlace((goal) =>
          addBounds(
            environment.manager,
            goal,
            getNumeral(params, "add_bound_lower", "-2"),
            getNumeral(params, "add_bound_upper", "2"),
          ),
        ),
    },
  ],
  [
    "cofactor-term-ite",
    {
      isCatchingRewriterCancel: true,
      descrs: getDescrs("", [["cofactor_equalities", PARAM_BOOL, true, true]]),
      build: (environment, params) =>
        inPlace((goal) =>
          cofactorTermIte(
            environment.manager,
            goal,
            getRewriterOptions(environment.manager, params),
            getBool(params, "cofactor_equalities", true),
          ),
        ),
    },
  ],
  [
    "nla2bv",
    {
      descrs: getDescrs("", [
        ["nla2bv_max_bv_size", PARAM_UINT, UINT_MAX, true],
        ["nla2bv_bv_size", PARAM_UINT, 4, true],
        ["nla2bv_root", PARAM_UINT, 2, true],
        ["nla2bv_divisor", PARAM_UINT, 2, true],
      ]),
      isTrackingDependencies: true,
      build: (environment, params) =>
        inPlace((goal) =>
          nla2bv(environment.manager, goal, {
            maxBvSize: getUint(params, "nla2bv_max_bv_size", UINT_MAX),
            bvSize: getUint(params, "nla2bv_bv_size", 4),
            root: getUint(params, "nla2bv_root", 2),
            divisor: getUint(params, "nla2bv_divisor", 2),
          }),
        ),
    },
  ],
  [
    "fix-dl-var",
    {
      isCatchingRewriterCancel: true,
      isTrackingDependencies: true,
      descrs: REWRITER_DESCRS,
      build: (environment, params) =>
        inPlace((goal) =>
          fixDlVar(environment.manager, goal, getRewriterOptions(environment.manager, params)),
        ),
    },
  ],
  [
    "factor",
    {
      isCatchingRewriterCancel: true,
      isTrackingDependencies: true,
      descrs: getDescrs("", [
        ["split_factors", PARAM_BOOL, true, true],
        ["max_search_size", PARAM_UINT, UINT_MAX],
        ["max_prime", PARAM_UINT, UINT_MAX],
        ["num_primes", PARAM_UINT, 4],
      ]),
      build: (environment, params) =>
        inPlace((goal) =>
          factor(environment.manager, goal, getBool(params, "split_factors", true)),
        ),
    },
  ],
  [
    "der",
    {
      isCatchingRewriterCancel: true,
      isTrackingDependencies: true,
      descrs: new Map(),
      build: (environment) => runDer(environment.manager),
    },
  ],
  [
    "blast-term-ite",
    {
      isCatchingRewriterCancel: true,
      isTrackingDependencies: true,
      descrs: new Map(),
      build: (environment) => inPlace((goal) => blastTermIte(environment.manager, goal)),
    },
  ],
  [
    "distribute-forall",
    {
      isCatchingRewriterCancel: true,
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => inPlace((goal) => distributeForall(environment.manager, goal)),
    },
  ],
  [
    "quasi-macros",
    {
      descrs: getDescrs("", [
        ["max_memory", PARAM_UINT, UINT_MAX, true],
        ["produce_models", PARAM_BOOL, false, true],
        ["produce_proofs", PARAM_BOOL, false, true],
      ]),
      build: (environment) =>
        inPlace((goal) => {
          if (!environment.hasDefinitions()) findQuasiMacros(environment.manager, goal);
        }),
    },
  ],
  [
    "ufbv-rewriter",
    {
      descrs: getDescrs("", [
        ["max_memory", PARAM_UINT, UINT_MAX, true],
        ["produce_models", PARAM_BOOL, false, true],
      ]),
      isTrackingDependencies: true,
      build: (environment) => inPlace((goal) => rewriteUfbv(environment.manager, goal)),
    },
  ],
  [
    "reduce-args",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => inPlace((goal) => reduceArgs(environment.manager, goal)),
    },
  ],
  [
    "macro-finder",
    {
      descrs: getDescrs("", [
        ["max_memory", PARAM_UINT, UINT_MAX, true],
        ["produce_models", PARAM_BOOL, false, true],
        ["produce_proofs", PARAM_BOOL, false, true],
        ["elim_and", PARAM_BOOL, false, true],
      ]),
      isTrackingDependencies: true,
      build: (environment) =>
        inPlace((goal) => {
          if (!environment.hasDefinitions()) findGoalMacros(environment.manager, goal);
        }),
    },
  ],
  [
    "dom-simplify",
    {
      isCatchingRewriterCancel: true,
      isTrackingDependencies: true,
      descrs: new Map(),
      build: (environment) => inPlace((goal) => domSimplify(environment.manager, goal)),
    },
  ],
  [
    "split-clause",
    {
      descrs: getDescrs("", [["split_largest_clause", PARAM_BOOL, false, true]]),
      isTrackingDependencies: true,
      build: (_environment, params) =>
        runSplitClause(getBool(params, "split_largest_clause", false)),
    },
  ],
  [
    "occf",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => inPlace((goal) => occf(environment.manager, goal)),
    },
  ],
  [
    "fpa2bv",
    {
      isCatchingRewriterCancel: true,
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => runFpa2Bv(environment.manager),
    },
  ],
  [
    "elim-small-bv",
    {
      descrs: getDescrs("", [
        ["max_memory", PARAM_UINT, UINT_MAX, true],
        ["max_steps", PARAM_UINT, UINT_MAX, true],
        ["max_bits", PARAM_UINT, 4, true],
      ]),
      isTrackingDependencies: true,
      build: (environment, params) =>
        runElimSmallBv(
          environment.manager,
          getUint(params, "max_bits", 4),
          getUint(params, "max_steps", UINT_MAX),
        ),
    },
  ],
  [
    "dt2bv",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => {
        const tactic = createDt2BvTactic(environment.manager);
        return withCleanup(tactic.run, tactic.cleanup);
      },
    },
  ],
  [
    "eq2bv",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => createEq2BvTactic(environment.manager),
    },
  ],
  [
    "bit-blast",
    {
      isCatchingRewriterCancel: true,
      descrs: getDescrs("", [
        ["max_memory", PARAM_UINT, UINT_MAX, true],
        ["max_steps", PARAM_UINT, UINT_MAX],
        ["blast_mul", PARAM_BOOL, true, true],
        ["blast_add", PARAM_BOOL, true, true],
        ["blast_quant", PARAM_BOOL, false, true],
        ["blast_full", PARAM_BOOL, false, true],
      ]),
      isTrackingDependencies: true,
      build: (environment, params) =>
        runBitBlast(environment.manager, {
          isBlastingMul: getBool(params, "blast_mul", true),
          isBlastingAdd: getBool(params, "blast_add", true),
          isBlastingQuant: getBool(params, "blast_quant", false),
          isBlastingFull: getBool(params, "blast_full", false),
        }),
    },
  ],
  [
    "max-bv-sharing",
    {
      isCatchingRewriterCancel: true,
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => runMaxBvSharing(environment.manager),
    },
  ],
  [
    "bv_bound_chk",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment, params) => {
        const tactic = new BvBoundChkTactic(
          environment.manager,
          getUint(params, "bv_ineq_consistency_test_max", 0),
        );
        environment.destructors.push(() => tactic.release());
        return withCleanup(
          (goal) => tactic.run(goal),
          () => tactic.cleanup(),
        );
      },
    },
  ],
  [
    "bv-divrem-bounds",
    {
      isCatchingRewriterCancel: true,
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => runBvDivremBounds(environment.manager),
    },
  ],
  [
    "reduce-bv-size",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => runReduceBvSize(environment.manager),
    },
  ],
  [
    "bv1-blast",
    {
      isCatchingRewriterCancel: true,
      descrs: getDescrs("", [
        ["max_memory", PARAM_UINT, UINT_MAX, true],
        ["max_steps", PARAM_UINT, UINT_MAX],
      ]),
      isTrackingDependencies: true,
      build: (environment) => {
        const tactic = createBv1Blast(environment.manager);
        environment.inits.push(tactic.init);
        environment.destructors.push(tactic.release);
        return tactic.run;
      },
    },
  ],
  [
    "ackermannize_bv",
    {
      descrs: getDescrs("rewriter", [["div0_ackermann_limit", PARAM_UINT, 1000, true]]),
      isTrackingDependencies: true,
      build: (environment, params) =>
        runAckermannizeBv(
          environment.manager,
          getRewriterOptions(environment.manager, new Map()),
          getUint(params, "div0_ackermann_limit", 1000),
        ),
    },
  ],
  [
    "qfufbv_ackr",
    {
      descrs: joinDescrs(REWRITER_DESCRS, SMT_DESCRS),
      isRejectingUnknown: false,
      build: (environment, params) => {
        const manager = environment.manager;
        const preamble = getPresent(createCommandReader(QFUFBV_ACKR_PREAMBLE).read());
        return runAndThen(
          compile(environment, preamble, true).build(params),
          runCond(
            isQfufbv,
            createQfufbvAckrTactic(manager, getRewriterOptions(manager, new Map()), true, () =>
              createTacticSolver(environment, QFAUFBV),
            ),
            runSmt(environment, params),
          ),
        );
      },
    },
  ],
  [
    "smt",
    {
      isCatchingRewriterCancel: true,
      descrs: SMT_DESCRS,
      isTrackingDependencies: true,
      build: runSmt,
    },
  ],
  [
    "psmt",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: (environment) => {
        checkSmtNumerals(environment.parameters);
        return runParallelSmt(environment);
      },
    },
  ],
  [
    "nlsat",
    {
      descrs: NLSAT_DESCRS,
      isRejectingUnknown: false,
      build: (environment, params) =>
        runNlsat(environment.manager, {
          seed: getUint(params, "seed", 0),
          isFactoring: getBool(params, "factor", true),
          isShufflingVars: getBool(params, "shuffle_vars", false),
          variableOrderingStrategy: getUint(params, "variable_ordering_strategy", 0),
        }),
    },
  ],
  [
    "nlqsat",
    {
      descrs: new Map(),
      build: (environment, params) =>
        runNlqsat(
          environment.manager,
          getUint(params, "seed", 0),
          compileInternalTactic(environment, "tseitin-cnf"),
        ),
    },
  ],
  [
    "horn",
    {
      descrs: new Map(),
      isRejectingUnknown: false,
      build: (environment) => {
        checkSmtNumerals(environment.parameters);
        return runHorn(
          environment.manager,
          environment.parameters,
          getRewriterOptions(environment.manager, new Map()),
          environment.destructors,
        );
      },
    },
  ],
  [
    "qe",
    {
      descrs: new Map(),
      isRejectingUnknown: false,
      build: (environment) => {
        checkSmtNumerals(environment.parameters);
        return runQe(environment);
      },
    },
  ],
  [
    "qsat",
    {
      descrs: new Map(),
      isRejectingUnknown: false,
      build: (environment) => runQsat(environment, QSAT_SAT),
    },
  ],
  [
    "qe2",
    {
      descrs: new Map(),
      isRejectingUnknown: false,
      build: (environment) => runQsat(environment, QSAT_QE),
    },
  ],
  [
    "qe_rec",
    {
      descrs: new Map(),
      isRejectingUnknown: false,
      build: (environment) => runQsat(environment, QSAT_QE_REC),
    },
  ],
  [
    "sat",
    {
      descrs: SAT_DESCRS,
      isTrackingDependencies: true,
      build: runSat,
    },
  ],
  [
    "qffd",
    {
      descrs: SAT_DESCRS,
      isRejectingUnknown: false,
      isTrackingDependencies: true,
      // Z3 makes the euf solver for a global sat.euf even when using-params turns it off.
      build: (environment, params) => {
        if (environment.parameters.get("sat.euf") === "true" || params.get("euf") === true)
          checkSmtNumerals(environment.parameters);
        const isParallel = environment.parameters.get("parallel.enable") === "true";
        return (goal) => {
          if (isParallel) throw new SmtUnsupportedError("the parallel qffd tactic");
          return createFdTactic(
            environment.manager,
            getSatTacticParams(environment, params),
            environment.parameters,
          )(goal);
        };
      },
    },
  ],
  [
    "psat",
    {
      descrs: SAT_DESCRS,
      isTrackingDependencies: true,
      build: runSat,
    },
  ],
  [
    "snf",
    {
      descrs: NNF_DESCRS,
      isTrackingDependencies: true,
      build: (environment, params) => runNnf(environment.manager, params),
    },
  ],
  [
    "nnf",
    {
      descrs: NNF_DESCRS,
      isTrackingDependencies: true,
      build: (environment, params) =>
        runNnf(environment.manager, new Map([...params, ["mode", "full"]])),
    },
  ],
  [
    "aig",
    {
      descrs: getDescrs("", [["max_memory", PARAM_UINT, UINT_MAX, true]]),
      isTrackingDependencies: true,
      build: (environment) => createAigTactic(environment.manager),
    },
  ],
  ["skip", { descrs: new Map(), isTrackingDependencies: true, build: () => (goal) => [goal] }],
  [
    "fail",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: () => () => {
        throw new SmtTacticError("fail tactic");
      },
    },
  ],
  [
    "fail-if-undecided",
    {
      descrs: new Map(),
      isTrackingDependencies: true,
      build: () => (goal) => {
        if (!goal.isDecided()) throw new SmtTacticError("undecided");
        return [goal];
      },
    },
  ],
]);

const UNPORTED_TACTICS = new Set(
  (
    "bv-slice bvarray2uf collect-statistics " +
    "degree-shift demodulator " +
    "elim-predicates elim-uncnstr2 " +
    "euf-completion ff-sat ff-simplify ff-solve ff-unique ff2bv fold-unfold fpa2bv " +
    "horn-simplify injectivity pb-preprocess pqffd propagate-bv-bounds " +
    "propagate-bv-bounds2 propagate-values2 qfbv-sls recover-01 reduce-args2 " +
    "sat-preprocess sls-smt smtfd solver-subsumption special-relations " +
    "subpaving"
  ).split(" "),
);

const isUnsignedNumeral = (sexpr: SExpr | undefined): sexpr is SmtToken =>
  sexpr?.kind === "numeral" && isUnsigned(sexpr.text);

const getParamName = (keyword: string) =>
  keyword.replace(/^:/, "").toLowerCase().replaceAll("-", "_");

const findParam = (descrs: ParamDescrs, name: string) => {
  const descr = descrs.get(name);
  if (descr !== undefined) return { name, descr };
  const period = name.indexOf(".");
  if (period === -1) return undefined;
  const suffix = name.slice(period + 1);
  const suffixDescr = descrs.get(suffix);
  return suffixDescr?.module === name.slice(0, period)
    ? { name: suffix, descr: suffixDescr }
    : undefined;
};

const parseParamValue = (kind: string, value: SExpr) =>
  kind === PARAM_BOOL
    ? isSymbol(value, "true") || (isSymbol(value, "false") ? false : undefined)
    : kind === PARAM_UINT
      ? isUnsignedNumeral(value)
        ? Number(value.text)
        : undefined
      : kind === PARAM_NUMERAL || kind === PARAM_DOUBLE
        ? value.kind === "numeral" || value.kind === "decimal"
          ? kind === PARAM_DOUBLE
            ? Rational.fromDecimal(value.text).toDouble()
            : value.text
          : undefined
        : kind === PARAM_STRING
          ? value.kind === "string"
            ? value.text
            : undefined
          : isSymbol(value)
            ? value.text
            : undefined;

const getUntypedParamValue = (value: SExpr) =>
  value.kind === "list"
    ? undefined
    : value.kind === "numeral"
      ? Number(value.text)
      : value.text === "true" || (value.text === "false" ? false : value.text);

const isUnportedParam = (descr: ParamDescr, value: TacticParam) =>
  !descr.isPorted && value !== descr.defaultValue;

const checkParams = (descrs: ParamDescrs, params: TacticParams) => {
  for (const [name, value] of params) {
    const descr = descrs.get(name);
    if (descr !== undefined && isUnportedParam(descr, value))
      throw new SmtUnsupportedError(`the parameter ${name} of the tactic`);
  }
};

const getSexprPosition = (sexpr: SExpr) => (sexpr.kind === "list" ? sexpr.end : sexpr);

const getParams = (
  builder: TacticBuilder,
  items: SExpr[],
  isInternal: boolean,
): Map<string, TacticParam> => {
  const params = new Map<string, TacticParam>();
  for (let index = 2; index < items.length; index += 2) {
    const keyword = items[index];
    if (keyword.kind !== "keyword")
      throw new SmtParseError(
        "invalid using-params combinator, keyword expected",
        getSexprPosition(keyword),
      );
    const value = items[index + 1];
    if (value === undefined)
      throw new SmtParseError("invalid using-params combinator, parameter value expected", keyword);
    const found = findParam(builder.descrs, getParamName(keyword.text));
    if (isInternal) {
      const parsed =
        found === undefined
          ? getUntypedParamValue(value)
          : parseParamValue(found.descr.kind, value);
      if (parsed === undefined)
        throw new SmtParseError("invalid parameter value", getSexprPosition(value));
      params.set(found?.name ?? getParamName(keyword.text), parsed);
      continue;
    }
    if (found === undefined) {
      if (!builder.isRejectingUnknown)
        throw new SmtUnsupportedError(`the parameter ${keyword.text} of the tactic`);
      throw new SmtParseError(
        `invalid using-params combinator, unknown parameter ${getParamName(keyword.text)}`,
        getSexprPosition(value),
      );
    }
    if (found.descr.kind === PARAM_STRING)
      throw new SmtDefaultError("invalid using-params combinator, unsupported parameter kind");
    const parsed = parseParamValue(found.descr.kind, value);
    if (parsed === undefined)
      throw new SmtParseError(
        found.descr.kind === PARAM_BOOL
          ? "invalid parameter value, true or false expected"
          : found.descr.kind === PARAM_UINT
            ? "invalid parameter value, unsigned integer expected"
            : found.descr.kind === PARAM_NUMERAL || found.descr.kind === PARAM_DOUBLE
              ? "invalid parameter value, numeral expected"
              : "invalid parameter value, symbol expected",
        getSexprPosition(value),
      );
    if (isUnportedParam(found.descr, parsed))
      throw new SmtUnsupportedError(`the parameter ${found.name} of the tactic`);
    params.set(found.name, parsed);
  }
  return params;
};

const mergeDescrs = (builders: TacticBuilder[]) => ({
  descrs: {
    get: (name: string) => {
      for (let index = 0; index < builders.length; index++) {
        const descr = builders[index].descrs.get(name);
        if (descr !== undefined) return descr;
      }
      return undefined;
    },
  },
  isRejectingUnknown: builders.every((builder) => builder.isRejectingUnknown),
  isTrackingDependencies: builders.every((builder) => builder.isTrackingDependencies),
});

const checkHasArgument = (list: SmtList, combinator: string) => {
  if (list.items.length < 2)
    throw new SmtParseError(
      `invalid ${combinator} combinator, at least one argument expected`,
      list.end,
    );
};

const buildFirstToLast = (
  environment: TacticEnvironment,
  children: TacticBuilder[],
  params: TacticParams,
) => {
  const destructors = environment.destructors;
  const built = children.map((child) => {
    const start = destructors.length;
    const tactic = child.build(params);
    return { tactic, destructors: destructors.splice(start) };
  });
  destructors.push(() => {
    for (const child of built) destroyTactics(child.destructors);
  });
  return built.map((child) => child.tactic);
};

const compile = (
  environment: TacticEnvironment,
  sexpr: SExpr,
  isInternal: boolean,
  state: CompileState = { frames: [], unportedError: undefined },
): TacticBuilder => {
  const frames = state.frames;
  if (sexpr.kind !== "list") {
    if (!isSymbol(sexpr)) throw new SmtParseError("invalid tactic, unexpected input", sexpr);
    const named = NAMED_TACTICS.get(
      sexpr.text === "smt" && environment.parameters.get("sat.euf") === "true" ? "sat" : sexpr.text,
    );
    if (named !== undefined) {
      return {
        descrs: named.descrs,
        isRejectingUnknown: named.isRejectingUnknown ?? true,
        isTrackingDependencies: named.isTrackingDependencies ?? false,
        build: (params) => {
          const built = named.build(environment, params);
          const tactic = named.isCatchingRewriterCancel ? catchRewriterCancel(built) : built;
          if (!isInternal) return tactic;
          return withCleanup((goal) => {
            checkParams(named.descrs, params);
            return tactic(goal);
          }, tactic.cleanup);
        },
      };
    }
    const strategy = LOGIC_TACTICS.get(sexpr.text);
    if (strategy !== undefined)
      return compile(environment, getPresent(createCommandReader(strategy).read()), true, state);
    if (UNPORTED_TACTICS.has(sexpr.text)) {
      const error = new SmtUnsupportedError(`the tactic ${sexpr.text}`);
      if (!isInternal) state.unportedError ??= error;
      return {
        descrs: new Map(),
        isRejectingUnknown: false,
        isTrackingDependencies: false,
        build: () => () => {
          throw error;
        },
      };
    }
    throw new SmtParseError(`invalid tactic, unknown tactic ${sexpr.text}`, sexpr);
  }
  const head = sexpr.items[0];
  if (head === undefined) throw new SmtParseError("invalid tactic, arguments expected", sexpr.end);
  if (!isSymbol(head)) throw new SmtParseError("invalid tactic, symbol expected", sexpr.end);
  const compileChildren = (combinator: string) => {
    checkHasArgument(sexpr, combinator);
    return compileFrame(sexpr.items.slice(1));
  };
  const compileFrame = (children: SExpr[]) => {
    const frame: TacticBuilder[] = [];
    frames.push(frame);
    for (const child of children) frame.push(compile(environment, child, isInternal, state));
    frames.pop();
    return frame;
  };
  switch (head.text) {
    case "then":
    case "and-then": {
      const children = compileChildren("and-then");
      return {
        ...mergeDescrs(children),
        build: (params) =>
          children
            .map((child) => child.build(params))
            .reduceRight((second, first) => runAndThen(first, second)),
      };
    }
    case "or-else": {
      const children = compileChildren("or-else");
      if (children.length === 1) return children[0];
      return {
        ...mergeDescrs(children),
        build: (params) => runOrElse(buildFirstToLast(environment, children, params)),
      };
    }
    // Z3 runs these children in threads, and running them in order is one schedule it may pick.
    case "par":
    case "par-or": {
      const children = compileChildren("par-or");
      if (children.length === 1) return children[0];
      return {
        ...mergeDescrs(children),
        build: (params) => runOrElse(buildFirstToLast(environment, children, params)),
      };
    }
    case "par-then": {
      const children = compileChildren("par-then");
      if (children.length === 1) return children[0];
      return {
        ...mergeDescrs(children),
        build: (params) =>
          children
            .map((child) => child.build(params))
            .reduceRight((second, first) => (goal) => {
              if (goal.isProofsEnabled)
                throw new SmtTacticError("par_and_then does not support proof production");
              return runAndThen(first, second)(goal);
            }),
      };
    }
    case "try-for": {
      if (sexpr.items.length !== 3)
        throw new SmtParseError("invalid try-for combinator, two arguments expected", sexpr.end);
      if (!isUnsignedNumeral(sexpr.items[2]))
        throw new SmtParseError(
          "invalid try-for combinator, second argument must be an unsigned integer",
          sexpr.end,
        );
      const child = compile(environment, sexpr.items[1], isInternal, state);
      return {
        ...child,
        build: (params) => {
          const tactic = child.build(params);
          return (goal) => {
            try {
              return tactic(goal);
            } catch (error) {
              if (error instanceof SmtDefaultError) throw new SmtTacticError(error.message);
              if (error instanceof SmtCanceledError)
                throw new SmtTacticError(goal.manager.limit.getCancelMessage());
              throw error;
            }
          };
        },
      };
    }
    case "fail-if-branching": {
      if (sexpr.items.length !== 3 && sexpr.items.length !== 2)
        throw new SmtParseError(
          "invalid fail-if-branching combinator, one or two arguments expected",
          sexpr.end,
        );
      const bound = sexpr.items[2];
      if (bound !== undefined && !isUnsignedNumeral(bound))
        throw new SmtParseError(
          "invalid fail-if-branching combinator, second argument must be an unsigned integer",
          sexpr.end,
        );
      const child = compile(environment, sexpr.items[1], isInternal, state);
      const threshold = bound === undefined ? 1 : Number(bound.text);
      return {
        ...mergeDescrs([child]),
        build: (params) => {
          const tactic = child.build(params);
          return (goal) => {
            const goals = tactic(goal);
            if (goals.length > threshold) throw new SmtTacticError("failed-if-branching tactical");
            return goals;
          };
        },
      };
    }
    case "if-no-proofs":
    case "if-no-unsat-cores":
    case "if-no-models": {
      if (sexpr.items.length !== 2)
        throw new SmtParseError(
          `invalid ${head.text} combinator, one argument expected`,
          sexpr.end,
        );
      const child = compile(environment, sexpr.items[1], isInternal, state);
      const isSkipping = (goal: Goal) =>
        head.text === "if-no-models"
          ? goal.isModelsEnabled
          : head.text === "if-no-proofs"
            ? goal.isProofsEnabled
            : goal.isCoresEnabled;
      return {
        ...mergeDescrs([child]),
        build: (params) => {
          const tactic = child.build(params);
          return (goal) => (isSkipping(goal) ? [goal] : tactic(goal));
        },
      };
    }
    case "repeat": {
      if (sexpr.items.length !== 3 && sexpr.items.length !== 2)
        throw new SmtParseError(
          "invalid repeat combinator, one or two arguments expected",
          sexpr.end,
        );
      const bound = sexpr.items[2];
      if (bound !== undefined && !isUnsignedNumeral(bound))
        throw new SmtParseError(
          "invalid repeat combinator, second argument must be an unsigned integer",
          sexpr.end,
        );
      const child = compile(environment, sexpr.items[1], isInternal, state);
      const maxDepth = bound === undefined ? UINT_MAX : Number(bound.text);
      return {
        ...mergeDescrs([child]),
        build: (params) => runRepeat(child.build(params), maxDepth),
      };
    }
    case "!":
    case "using-params":
    case "with": {
      checkHasArgument(sexpr, "using-params");
      const child = compile(environment, sexpr.items[1], isInternal, state);
      if (sexpr.items.length === 2) return child;
      frames.push([child]);
      const own = getParams(child, sexpr.items, isInternal);
      frames.pop();
      return {
        ...mergeDescrs([child]),
        build: (params) => {
          const start = environment.inits.length;
          const tactic = child.build(new Map([...params, ...own]));
          for (const init of environment.inits.slice(start)) init();
          return withGuardedCleanup(tactic, [tactic]);
        },
      };
    }
    case "skip-if-failed": {
      if (sexpr.items.length !== 2)
        throw new SmtParseError(
          "invalid skip-if-failed combinator, one argument expected",
          sexpr.end,
        );
      const child = compile(environment, sexpr.items[1], isInternal, state);
      return {
        ...mergeDescrs([child]),
        build: (params) => runOrElse([child.build(params), (goal) => [goal]]),
      };
    }
    // Z3's annotate_tactical never passes cleanup on to its child.
    case "annotate": {
      if (!isInternal)
        throw new SmtParseError(`invalid tactic, unknown tactic combinator annotate`, sexpr.end);
      const child = compile(environment, sexpr.items[1], isInternal, state);
      return {
        ...mergeDescrs([child]),
        build: (params) => {
          const tactic = child.build(params);
          return (goal) => tactic(goal);
        },
      };
    }
    case "lazy": {
      if (!isInternal)
        throw new SmtParseError(`invalid tactic, unknown tactic combinator lazy`, sexpr.end);
      return {
        descrs: new Map(),
        isRejectingUnknown: true,
        isTrackingDependencies: false,
        build: (params) => {
          let tactic: Tactic | undefined;
          let destructors: (() => void)[] = [];
          environment.destructors.push(() => destroyTactics(destructors));
          return withCleanup(
            (goal) => {
              if (tactic === undefined) {
                const start = environment.destructors.length;
                tactic = compile(environment, sexpr.items[1], isInternal).build(params);
                destructors = environment.destructors.splice(start);
              }
              return tactic(goal);
            },
            () => tactic?.cleanup?.(),
          );
        },
      };
    }
    case "if":
    case "ite":
    case "cond": {
      if (sexpr.items.length !== 4)
        throw new SmtParseError(
          "invalid if/conditional combinator, three arguments expected",
          sexpr.end,
        );
      const probe = compileProbe(sexpr.items[1], isInternal);
      const children = compileFrame(sexpr.items.slice(2));
      return {
        ...mergeDescrs(children),
        build: (params) => runCond(probe, children[0].build(params), children[1].build(params)),
      };
    }
    case "when": {
      if (sexpr.items.length !== 3)
        throw new SmtParseError("invalid when combinator, two arguments expected", sexpr.end);
      const probe = compileProbe(sexpr.items[1], isInternal);
      const child = compile(environment, sexpr.items[2], isInternal, state);
      return {
        ...mergeDescrs([child]),
        build: (params) => runCond(probe, child.build(params), (goal) => [goal]),
      };
    }
    case "fail-if": {
      if (sexpr.items.length !== 2)
        throw new SmtParseError("invalid fail-if tactic, one argument expected", sexpr.end);
      const probe = compileProbe(sexpr.items[1], isInternal);
      return {
        descrs: new Map(),
        isRejectingUnknown: true,
        isTrackingDependencies: true,
        build: () => (goal) => {
          if (probe(goal) !== 0) throw new SmtTacticError("fail-if tactic");
          return [goal];
        },
      };
    }
    case "echo": {
      if (sexpr.items.length < 2)
        throw new SmtParseError("invalid echo tactic, must have at least one argument", sexpr.end);
      const pieces = sexpr.items.slice(1).map((piece, index, all): Tactic => {
        const newline = index === all.length - 1 ? "\n" : "";
        if (piece.kind === "string")
          return (goal) => {
            environment.write(piece.text + newline, false);
            return [goal];
          };
        const probe = compileProbe(piece, isInternal);
        return (goal) => {
          environment.write(formatDouble(probe(goal)) + newline, true);
          return [goal];
        };
      });
      return {
        descrs: new Map(),
        isRejectingUnknown: true,
        isTrackingDependencies: true,
        build: () => pieces.reduceRight((second, first) => runAndThen(first, second)),
      };
    }
    default:
      throw new SmtParseError(`invalid tactic, unknown tactic combinator ${head.text}`, sexpr.end);
  }
};

// Z3 makes each tactic as it reads it, so a parse error frees those read so far, innermost first.
export const compileTactic = (environment: TacticEnvironment, sexpr: SExpr) => {
  const state: CompileState = { frames: [], unportedError: undefined };
  const builder = (() => {
    try {
      return compile(environment, sexpr, false, state);
    } catch (error) {
      const destructors = environment.destructors;
      const built = state.frames.map((frame) =>
        frame.map((child) => {
          const start = destructors.length;
          child.build(new Map());
          return destructors.splice(start);
        }),
      );
      for (const frame of built.reverse()) for (const tactic of frame) destroyTactics(tactic);
      throw error;
    }
  })();
  if (state.unportedError !== undefined) throw state.unportedError;
  return builder;
};

export const compileInternalTactic = (environment: TacticEnvironment, text: string) =>
  compile(environment, createCommandReader(text).readSExpr(), true).build(new Map());

interface TacticCheck {
  status: number;
  model: ProtoModel | undefined;
  core: Dependency | undefined;
  reasonUnknown: string | undefined;
  isConversionCanceled: boolean;
  hasProof: boolean;
}

const getConvertedModel = (goal: Goal) => {
  let model = goal.model?.copy() ?? new ProtoModel(goal.manager).mkModel();
  for (let index = goal.converters.length - 1; index >= 0; index--) {
    try {
      model = applyConverter(goal.converters[index], model);
    } catch (error) {
      if (!(error instanceof SmtCanceledError)) throw error;
      return { model, isCanceled: true };
    }
  }
  return { model, isCanceled: false };
};

const getTacticCheck = (goal: Goal, goals: Goal[] | string | undefined): TacticCheck => {
  const undecided = {
    status: L_UNDEF,
    model: undefined,
    core: undefined,
    isConversionCanceled: false,
    hasProof: Array.isArray(goals) && goals.length > 0 && goals[0].forms.size > 0,
  };
  if (goals === undefined) return { ...undecided, reasonUnknown: undefined };
  if (typeof goals === "string") return { ...undecided, reasonUnknown: goals };
  if (isDecidedUnsat(goals))
    return { ...undecided, status: L_FALSE, core: goals[0].getDependency(0), reasonUnknown: "" };
  const isSat = isDecidedSat(goals);
  const converted =
    isSat ||
    (goal.isModelsEnabled &&
      goals.length > 0 &&
      (goals[0].model !== undefined || goals[0].converters.length > 0))
      ? getConvertedModel(goals[0])
      : undefined;
  const model = converted?.model;
  if (converted?.isCanceled === true)
    return { ...undecided, model, reasonUnknown: undefined, isConversionCanceled: true };
  if (isSat)
    return goal.manager.limit.inc()
      ? { ...undecided, status: L_TRUE, model, reasonUnknown: "" }
      : { ...undecided, model, reasonUnknown: "canceled" };
  return {
    ...undecided,
    model,
    reasonUnknown:
      goals.length === 1 && goals[0].reasonUnknown !== "" ? goals[0].reasonUnknown : "unknown",
  };
};

const exec = (tactic: Tactic, goal: Goal) => {
  try {
    const goals = tactic(goal);
    tactic.cleanup?.();
    return goals;
  } catch (error) {
    if (
      error instanceof SmtTacticError ||
      (error instanceof SmtCanceledError && !(error instanceof SmtRewriterCanceledError))
    )
      tactic.cleanup?.();
    throw error;
  }
};

export const checkSatUsing = (tactic: Tactic, goal: Goal) => {
  const goals = (() => {
    try {
      return exec(tactic, goal);
    } catch (error) {
      if (error instanceof SmtTacticError || error instanceof SmtDefaultError) return error.message;
      if (error instanceof SmtCanceledError) return undefined;
      throw error;
    }
  })();
  try {
    return getTacticCheck(goal, goals);
  } finally {
    if (Array.isArray(goals))
      for (const result of goals)
        if (result !== goal) {
          result.release();
        }
  }
};

export const applyTactic = (tactic: Tactic, goal: Goal) => {
  try {
    return exec(tactic, goal);
  } catch (error) {
    // Z3's apply only catches tactic_exception, so a rewriter_exception fails the command.
    if (error instanceof SmtRewriterCanceledError)
      throw new SmtDefaultError(goal.manager.limit.getCancelMessage());
    if (error instanceof SmtCanceledError)
      throw new SmtTacticError(goal.manager.limit.getCancelMessage());
    throw error;
  }
};
