import {
  type AstManager,
  FAMILY_ARITH,
  FAMILY_ARRAY,
  FAMILY_BV,
  FAMILY_CHAR,
  FAMILY_DATALOG_RELATION,
  FAMILY_DATATYPE,
  FAMILY_FF,
  FAMILY_FINITE_SET,
  FAMILY_FPA,
  FAMILY_POLY,
  FAMILY_RECFUN,
  FAMILY_SEQ,
  FAMILY_SPECIAL_RELATIONS,
} from "./ast";
import { SmtDefaultError } from "../../../errors";
import { collectStaticFeatures, isDense, type StaticFeatures } from "./static-features";
import { Rational } from "./rational";

const AUFLIA_LOGICS = new Set([
  "AUFLIA",
  "AUFLIA+",
  "AUFLIA-",
  "AUFLIRA",
  "AUFLIRA+",
  "AUFLIRA-",
  "AUFNIRA",
  "AUFNIRA+",
  "AUFNIRA-",
  "UFNIA",
]);

const STATIC_FEATURE_LOGICS = new Set([
  "QF_BV",
  "QF_AUFBV",
  "QF_ABV",
  "QF_UFBV",
  "QF_UF",
  "QF_RDL",
  "QF_IDL",
  "QF_UFIDL",
  "QF_LRA",
  "QF_LIA",
  "QF_UFLIA",
  "QF_UFLRA",
  "QF_AX",
  "QF_BVRE",
  "QF_AUFLIA",
  "QF_S",
  "QF_SLIA",
  "QF_DT",
  "LRA",
  "QF_FF",
  "QF_FFA",
  ...AUFLIA_LOGICS,
]);

export interface SmtSetup {
  logic: string | undefined;
  isAutoConfig: boolean;
  isArithAutoConfigSimplex?: boolean;
}

export interface ContextParams {
  isMbqi: boolean;
  mbqiMaxIterations: number;
  isFindingMacros?: boolean;
  isEmatching?: boolean;
  relevancyLevel: number;
  caseSplitStrategy?: number;
  phaseSelection?: number;
  restartStrategy?: number;
  restartFactor?: number;
  randomSeed?: number;
  intHammerPeriod?: number;
  isArithPropagatingEqs?: boolean;
  qiCost?: string;
  qiEagerThreshold?: number;
  qiLazyThreshold?: number;
  qiMaxInstances?: number;
  qiMaxEagerMultipatterns?: number;
  isQiUpdatingGeneration?: boolean;
  mbqiMaxCexs?: number;
  mbqiForceTemplate?: number;
  mbqiId?: string;
  isModelValidating?: boolean;
  isArrayExtensional?: boolean;
  isArrayFakeSupport?: boolean;
  isProofsEnabled?: boolean;
}

export interface KernelParams extends Omit<ContextParams, "isArrayFakeSupport" | "relevancyLevel"> {
  isFindingMacros: boolean;
  relevancyLevel?: number;
  isCoreMinimizing?: boolean;
  setup?: SmtSetup;
}

export const getContextParams = (params: KernelParams): ContextParams => ({
  isMbqi: params.isMbqi,
  mbqiMaxIterations: params.mbqiMaxIterations,
  isFindingMacros: params.isFindingMacros,
  isEmatching: params.isEmatching,
  relevancyLevel: params.relevancyLevel ?? 2,
  caseSplitStrategy: params.caseSplitStrategy,
  phaseSelection: params.phaseSelection,
  restartStrategy: params.restartStrategy,
  restartFactor: params.restartFactor,
  randomSeed: params.randomSeed,
  intHammerPeriod: params.intHammerPeriod,
  isArithPropagatingEqs: params.isArithPropagatingEqs,
  qiCost: params.qiCost,
  qiEagerThreshold: params.qiEagerThreshold,
  qiLazyThreshold: params.qiLazyThreshold,
  qiMaxInstances: params.qiMaxInstances,
  qiMaxEagerMultipatterns: params.qiMaxEagerMultipatterns,
  isQiUpdatingGeneration: params.isQiUpdatingGeneration,
  mbqiMaxCexs: params.mbqiMaxCexs,
  mbqiForceTemplate: params.mbqiForceTemplate,
  mbqiId: params.mbqiId,
  isModelValidating: params.isModelValidating,
  isArrayExtensional: params.isArrayExtensional,
  isProofsEnabled: params.isProofsEnabled,
});

export const isMbqiByLogic = (setup: SmtSetup) =>
  setup.isAutoConfig && (AUFLIA_LOGICS.has(setup.logic ?? "") || setup.logic === "UFLRA");

export const isMbqiByFeatures = (setup: SmtSetup, hasQuantifiers: boolean) =>
  setup.isAutoConfig &&
  (AUFLIA_LOGICS.has(setup.logic ?? "") ||
    (!STATIC_FEATURE_LOGICS.has(setup.logic ?? "") && hasQuantifiers));

export const PS_ALWAYS_FALSE = 0;
export const PS_ALWAYS_TRUE = 1;
const PS_CACHING = 2;
export const PS_CACHING_CONSERVATIVE = 3;
export const PS_CACHING_CONSERVATIVE2 = 4;
export const PS_RANDOM = 5;
export const PS_OCCURRENCE = 6;
export const PS_THEORY = 7;

export const getPhaseSelection = (phaseSelection: number) => {
  if (phaseSelection > PS_THEORY) throw new SmtDefaultError("illegal phase selection numeral");
  return phaseSelection;
};

export const RS_GEOMETRIC = 0;
export const RS_IN_OUT_GEOMETRIC = 1;
export const RS_LUBY = 2;
export const RS_ARITHMETIC = 4;

export const getRestartStrategy = (restartStrategy: number) => {
  if (restartStrategy > RS_ARITHMETIC)
    throw new SmtDefaultError("illegal restart strategy numeral");
  return restartStrategy;
};

export const checkSmtNumerals = (parameters: ReadonlyMap<string, string>) => {
  getPhaseSelection(Number(parameters.get("smt.phase_selection") ?? "3"));
  getRestartStrategy(Number(parameters.get("smt.restart_strategy") ?? "1"));
};

const IA_ZERO = 0;
export const IA_RANDOM_WHEN_SEARCHING = 1;
export const IA_RANDOM = 2;

export interface SmtConfig {
  theories: number[];
  relevancyLevel: number | undefined;
  phaseSelection: number;
  restartStrategy: number;
  restartFactor: number;
  isRestartAdaptive: boolean;
  randomInitialActivity: number;
  isNnfCnf: boolean;
  isEq2Ineq: boolean;
  isFindingMacros: boolean;
  isEmatching: boolean;
  isUsingPatternDatabase: boolean;
  isEliminatingTermIte: boolean;
  isLiftingNonGroundIte: boolean;
  isEliminatingBounds: boolean;
  isArithReflecting: boolean;
  isArithPropagatingEqs: boolean;
  arithPropagationThreshold: number;
  isArithBoundPropagating: boolean;
  qiLazyThreshold: number;
  qiMaxInstances: number;
  qiMaxEagerMultipatterns: number;
  isQiUpdatingGeneration: boolean;
  mbqiMaxCexs: number;
  mbqiForceTemplate: number;
  mbqiId: string;
  arrayLazyIeqDelay: number | undefined;
  isArraySimple: boolean;
  isUsingExtGates: boolean;
}

const UNKNOWN_THEORIES = [
  FAMILY_ARITH,
  FAMILY_ARRAY,
  FAMILY_BV,
  FAMILY_DATATYPE,
  FAMILY_RECFUN,
  FAMILY_DATALOG_RELATION,
  FAMILY_SEQ,
  FAMILY_CHAR,
  FAMILY_FPA,
  FAMILY_FF,
  FAMILY_FINITE_SET,
  FAMILY_SPECIAL_RELATIONS,
  FAMILY_POLY,
];

export const DEFAULT_CONFIG: SmtConfig = {
  theories: [],
  relevancyLevel: undefined,
  phaseSelection: PS_CACHING_CONSERVATIVE,
  restartStrategy: RS_IN_OUT_GEOMETRIC,
  restartFactor: 1.1,
  isRestartAdaptive: true,
  randomInitialActivity: IA_RANDOM_WHEN_SEARCHING,
  isNnfCnf: true,
  isEq2Ineq: false,
  isFindingMacros: false,
  isEmatching: true,
  isUsingPatternDatabase: false,
  isEliminatingTermIte: false,
  isLiftingNonGroundIte: false,
  isEliminatingBounds: false,
  isArithReflecting: true,
  isArithPropagatingEqs: true,
  arithPropagationThreshold: Infinity,
  isArithBoundPropagating: true,
  qiLazyThreshold: 20,
  qiMaxInstances: 4294967295,
  qiMaxEagerMultipatterns: 0,
  isQiUpdatingGeneration: true,
  mbqiMaxCexs: 1,
  mbqiForceTemplate: 10,
  mbqiId: "",
  arrayLazyIeqDelay: undefined,
  isArraySimple: false,
  isUsingExtGates: false,
};

const setupUnknown = (config: SmtConfig, features: StaticFeatures) => {
  config.theories.push(...UNKNOWN_THEORIES);
  if (features.hasBv && features.numQuantifiers === 0) config.relevancyLevel = 0;
};

const setupQfUf = (config: SmtConfig) => {
  config.relevancyLevel = 0;
  config.isNnfCnf = false;
  config.restartStrategy = RS_LUBY;
  config.phaseSelection = PS_CACHING_CONSERVATIVE2;
  config.randomInitialActivity = IA_RANDOM;
};

const setupQfUfByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  if (isArith(features))
    throw new SmtDefaultError(
      "Benchmark constrains arithmetic, but specified logic does not support it.",
    );
  setupQfUf(config);
};

const setupQfDt = (config: SmtConfig) => {
  setupQfUf(config);
  config.theories.push(FAMILY_DATATYPE, FAMILY_RECFUN);
};

const setupDiffLogicParams = (config: SmtConfig) => {
  config.relevancyLevel = 0;
  config.isEq2Ineq = true;
  config.isArithReflecting = false;
  config.isArithPropagatingEqs = false;
  config.isNnfCnf = false;
};

const setupQfLia = (config: SmtConfig) => {
  setupDiffLogicParams(config);
  config.theories.push(FAMILY_ARITH);
};

const checkNoUninterpretedFunctions = (features: StaticFeatures) => {
  if (features.numUninterpretedFunctions !== 0)
    throw new SmtDefaultError(
      "Benchmark contains uninterpreted function symbols, but specified logic does not support them.",
    );
};

const setupQfLiaByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  checkNoUninterpretedFunctions(features);
  setupDiffLogicParams(config);
  if (features.maxIteTreeDepth > 50) {
    config.isEq2Ineq = false;
    config.isArithPropagatingEqs = true;
    config.relevancyLevel = 2;
  } else if (features.numClauses === features.numUnits) {
    config.relevancyLevel = 2;
    config.isEliminatingTermIte = true;
  } else {
    config.isEliminatingTermIte = true;
    config.isRestartAdaptive = false;
    config.restartStrategy = RS_GEOMETRIC;
    config.restartFactor = 1.5;
  }
  if (
    features.numBinClauses + features.numUnits === features.numClauses &&
    features.isCnf &&
    features.arithKSum.compare(Rational.of(100000n)) > 0
  )
    config.isArithBoundPropagating = false;
  config.theories.push(FAMILY_ARITH);
};

const setupQfLra = (config: SmtConfig) => {
  setupDiffLogicParams(config);
  config.isEliminatingTermIte = true;
  config.phaseSelection = PS_THEORY;
  config.theories.push(FAMILY_ARITH);
};

const setupQfLraByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  checkNoUninterpretedFunctions(features);
  setupQfLra(config);
  if (features.arithKSum.num > 2000000n && features.arithKSum.den > 500n) config.relevancyLevel = 2;
  if (features.isCnf) return;
  config.restartStrategy = RS_GEOMETRIC;
  config.isRestartAdaptive = false;
};

const setupQfRdlByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  if (!isInDiffLogic(features))
    throw new SmtDefaultError("Benchmark is not in QF_RDL (real difference logic).");
  if (features.hasInt)
    throw new SmtDefaultError(
      "Benchmark has integer variables but it is marked as QF_RDL (real difference logic).",
    );
  checkNoUninterpretedFunctions(features);
  setupDiffLogicParams(config);
  if (isDense(features)) {
    config.restartStrategy = RS_GEOMETRIC;
    config.isRestartAdaptive = false;
    config.phaseSelection = PS_CACHING;
  }
  config.theories.push(FAMILY_ARITH);
};

const setupQfIdlByFeatures = (config: SmtConfig, features: StaticFeatures, setup: SmtSetup) => {
  if (!isInDiffLogic(features))
    throw new SmtDefaultError("Benchmark is not in QF_IDL (integer difference logic).");
  if (features.hasReal)
    throw new SmtDefaultError(
      "Benchmark has real variables but it is marked as QF_IDL (integer difference logic).",
    );
  checkNoUninterpretedFunctions(features);
  setupDiffLogicParams(config);
  if (features.numUninterpretedConstants > 5000) config.relevancyLevel = 2;
  else if (features.isCnf && !isDense(features)) config.phaseSelection = PS_CACHING_CONSERVATIVE2;
  else config.phaseSelection = PS_CACHING;
  if (isDense(features) && features.numBinClauses + features.numUnits === features.numClauses) {
    config.isRestartAdaptive = false;
    config.restartStrategy = RS_GEOMETRIC;
  }
  if (features.isCnf && features.numUnits === features.numClauses)
    config.randomInitialActivity = IA_RANDOM;
  if (setup.isArithAutoConfigSimplex !== true && isDense(features))
    config.phaseSelection = PS_CACHING_CONSERVATIVE;
  config.theories.push(FAMILY_ARITH);
};

const setupQfUfIdl = (config: SmtConfig) => {
  config.relevancyLevel = 0;
  config.isArithReflecting = false;
  config.isNnfCnf = false;
  config.isEq2Ineq = true;
  config.restartStrategy = RS_GEOMETRIC;
  config.restartFactor = 1.5;
  config.isRestartAdaptive = false;
  config.theories.push(FAMILY_ARITH);
};

const setupQfUfIdlByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  if (features.hasReal)
    throw new SmtDefaultError(
      "Benchmark has real variables but it is marked as QF_UFIDL (uninterpreted functions and difference logic).",
    );
  config.relevancyLevel = 0;
  config.isArithReflecting = false;
  config.isNnfCnf = false;
  if (features.numUninterpretedFunctions === 0) {
    config.isEq2Ineq = true;
    config.isArithPropagatingEqs = false;
    if (isDense(features)) {
      config.restartStrategy = RS_GEOMETRIC;
      config.theories.push(FAMILY_ARITH);
      return;
    }
  }
  config.restartStrategy = RS_GEOMETRIC;
  config.restartFactor = 1.5;
  config.isRestartAdaptive = false;
  config.theories.push(FAMILY_ARITH);
};

const setupQfUfLra = (config: SmtConfig) => {
  config.theories.push(FAMILY_ARITH);
  config.relevancyLevel = 0;
  config.isArithReflecting = false;
  config.isNnfCnf = false;
};

const setupQfUfLia = (config: SmtConfig) => {
  setupQfUfLra(config);
  config.arithPropagationThreshold = 1000;
};

const setupQfBv = (config: SmtConfig) => {
  config.relevancyLevel = 0;
  config.isArithReflecting = false;
  config.isUsingExtGates = true;
  config.isNnfCnf = false;
  config.theories.push(FAMILY_BV);
};

const setupQfUfLiaByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  if (features.hasReal)
    throw new SmtDefaultError(
      "Benchmark has real variables but it is marked as QF_UFLIA (uninterpreted functions and linear integer arithmetic).",
    );
  setupQfUfLia(config);
  if (features.hasBv) setupQfBv(config);
};

const setupQfAufBv = (config: SmtConfig) => {
  config.isArraySimple = false;
  config.relevancyLevel = 0;
  config.isUsingExtGates = true;
  config.isNnfCnf = false;
  config.theories.push(FAMILY_BV, FAMILY_ARRAY);
};

const setupQfFp = (config: SmtConfig) => {
  setupQfBv(config);
  config.theories.push(FAMILY_FPA);
};

const setupQfAx = (config: SmtConfig) => {
  config.isArraySimple = true;
  config.isNnfCnf = false;
  config.theories.push(FAMILY_ARRAY);
};

const setupQfAxByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  config.isArraySimple = !features.hasExtArrays;
  config.isNnfCnf = false;
  if (features.numClauses === features.numUnits) {
    config.relevancyLevel = 0;
    config.phaseSelection = PS_ALWAYS_FALSE;
  } else config.relevancyLevel = 2;
  config.theories.push(FAMILY_ARRAY);
};

const setupQfAufLia = (config: SmtConfig) => {
  config.isArraySimple = true;
  config.isNnfCnf = false;
  config.relevancyLevel = 2;
  config.restartStrategy = RS_GEOMETRIC;
  config.restartFactor = 1.5;
  config.phaseSelection = PS_CACHING_CONSERVATIVE2;
  config.theories.push(FAMILY_ARITH, FAMILY_ARRAY);
};

const setupQfAufLiaByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  config.isArraySimple = !features.hasExtArrays;
  config.isNnfCnf = false;
  config.relevancyLevel = 0;
  if (features.numClauses === features.numUnits) config.phaseSelection = PS_ALWAYS_FALSE;
  else {
    config.restartStrategy = RS_GEOMETRIC;
    config.restartFactor = 1.5;
    config.phaseSelection = PS_CACHING_CONSERVATIVE2;
    config.randomInitialActivity = IA_ZERO;
  }
  config.theories.push(FAMILY_ARITH, FAMILY_ARRAY);
};

const setupAufLia = (config: SmtConfig, isArraySimple = true) => {
  config.isArraySimple = isArraySimple;
  config.isUsingPatternDatabase = true;
  config.phaseSelection = PS_ALWAYS_FALSE;
  config.restartStrategy = RS_GEOMETRIC;
  config.restartFactor = 1.5;
  config.isEliminatingBounds = true;
  config.qiLazyThreshold = 20;
  config.isLiftingNonGroundIte = true;
  config.theories.push(FAMILY_ARITH, FAMILY_ARRAY);
};

const setupAufLiaByFeatures = (config: SmtConfig, features: StaticFeatures) => {
  if (features.hasReal)
    throw new SmtDefaultError(
      "Benchmark has real variables but it is marked as AUFLIA (arrays, uninterpreted functions and linear integer arithmetic).",
    );
  setupAufLia(config);
};

const setupAufLira = (config: SmtConfig, isArraySimple = true) => {
  config.isArraySimple = isArraySimple;
  config.phaseSelection = PS_ALWAYS_FALSE;
  config.isEliminatingBounds = true;
  config.qiLazyThreshold = 20;
  config.isFindingMacros = true;
  config.isLiftingNonGroundIte = true;
  config.arrayLazyIeqDelay = 4;
  config.theories.push(FAMILY_ARITH, FAMILY_ARRAY);
};

const setupLra = (config: SmtConfig) => {
  config.relevancyLevel = 0;
  config.isArithReflecting = false;
  config.isArithPropagatingEqs = false;
  config.isEliminatingTermIte = true;
  config.theories.push(FAMILY_ARITH);
};

const setupFf = (config: SmtConfig) => {
  config.theories.push(FAMILY_BV, FAMILY_FF);
};

const setupQfBvre = (config: SmtConfig) => {
  setupQfBv(config);
  setupQfLia(config);
  config.theories.push(FAMILY_SEQ, FAMILY_CHAR);
};

const DEFAULT_SETUPS = new Map<string, (config: SmtConfig) => void>([
  ["QF_UF", setupQfUf],
  ["QF_RDL", setupQfLia],
  ["QF_IDL", setupQfLia],
  ["QF_UFIDL", setupQfUfIdl],
  ["QF_LRA", setupQfLra],
  ["QF_LIA", setupQfLia],
  ["QF_UFLIA", setupQfUfLia],
  ["QF_UFLRA", setupQfUfLra],
  ["QF_AX", setupQfAx],
  ["QF_AUFLIA", setupQfAufLia],
  ["QF_BV", setupQfBv],
  ["QF_AUFBV", setupQfAufBv],
  ["QF_ABV", setupQfAufBv],
  ["QF_UFBV", setupQfAufBv],
  ["QF_BVRE", setupQfBvre],
  ["AUFLIA", setupAufLia],
  ["AUFLIRA", setupAufLira],
  ["AUFNIRA", setupAufLira],
  ["AUFLIA+", setupAufLia],
  ["AUFLIA-", setupAufLia],
  ["AUFLIRA+", setupAufLira],
  ["AUFLIRA-", setupAufLira],
  ["AUFNIRA+", setupAufLira],
  ["AUFNIRA-", setupAufLira],
  ["UFNIA", setupAufLia],
  ["UFLRA", setupAufLira],
  ["LRA", setupLra],
  ["QF_FP", setupQfFp],
  ["QF_FPBV", setupQfFp],
  ["QF_BVFP", setupQfFp],
  ["QF_DT", setupQfDt],
  ["QF_FF", setupFf],
  ["QF_FFA", setupFf],
]);

const isInDiffLogic = (features: StaticFeatures) =>
  features.numArithEqs === features.numDiffEqs &&
  features.numArithTerms === features.numDiffTerms &&
  features.numArithIneqs === features.numDiffIneqs;

const isDiffLogic = (features: StaticFeatures) =>
  isInDiffLogic(features) &&
  (features.numDiffIneqs > 0 || features.numDiffEqs > 0 || features.numDiffTerms > 0);

const isArith = (features: StaticFeatures) =>
  features.numArithIneqs > 0 || features.numArithTerms > 0 || features.numArithEqs > 0;

const setupQuantified = (config: SmtConfig, features: StaticFeatures) => {
  if (features.hasReal) setupAufLira(config, false);
  else setupAufLia(config, false);
  config.theories.push(
    FAMILY_DATATYPE,
    FAMILY_BV,
    FAMILY_DATALOG_RELATION,
    FAMILY_SEQ,
    FAMILY_CHAR,
    FAMILY_FINITE_SET,
    FAMILY_FPA,
    FAMILY_FF,
    FAMILY_RECFUN,
    FAMILY_SPECIAL_RELATIONS,
    FAMILY_POLY,
  );
};

const setupUnknownByFeatures = (config: SmtConfig, features: StaticFeatures, setup: SmtSetup) => {
  const hasUf = features.numUninterpretedFunctions > 0;
  const numTheories = features.numTheories + (hasUf ? 1 : 0);
  const isTwoWithUf = numTheories === 2 && hasUf;
  const isLinear = features.numNonLinear === 0;
  if (features.numQuantifiers > 0) setupQuantified(config, features);
  else if (features.numTheories === 0) setupQfUf(config);
  else if (numTheories === 1 && isDiffLogic(features)) {
    if (features.hasReal && !features.hasInt) setupQfRdlByFeatures(config, features);
    else if (!features.hasReal && features.hasInt) setupQfIdlByFeatures(config, features, setup);
    else setupUnknown(config, features);
  } else if (isTwoWithUf && isDiffLogic(features)) {
    if (!features.hasReal && features.hasInt) setupQfUfIdlByFeatures(config, features);
    else setupUnknown(config, features);
  } else if (numTheories === 1 && isArith(features)) {
    if ((features.hasInt && features.hasReal) || !isLinear) config.theories.push(FAMILY_ARITH);
    else if (features.hasReal) setupQfLraByFeatures(config, features);
    else setupQfLiaByFeatures(config, features);
  } else if (isTwoWithUf && isArith(features)) {
    if (!features.hasReal && isLinear) setupQfUfLiaByFeatures(config, features);
    else if (!features.hasInt && isLinear) setupQfUfLra(config);
    else setupUnknown(config, features);
  } else if (numTheories === 1 && features.hasBv) setupQfBv(config);
  else if (numTheories === 1 && features.hasFpa) setupQfFp(config);
  else if (numTheories === 2 && features.hasFpa && features.hasBv) setupQfFp(config);
  else if (numTheories === 1 && features.hasArrays) setupQfAxByFeatures(config, features);
  else if (isTwoWithUf && features.hasArrays && !features.hasExtArrays && features.hasBv)
    setupQfAufBv(config);
  else if (isTwoWithUf && features.hasArrays && features.hasInt)
    setupQfAufLiaByFeatures(config, features);
  else setupUnknown(config, features);
};

const AUTO_SETUPS = new Map<
  string,
  (config: SmtConfig, features: StaticFeatures, setup: SmtSetup) => void
>([
  ["QF_UF", setupQfUfByFeatures],
  ["QF_RDL", setupQfRdlByFeatures],
  ["QF_IDL", setupQfIdlByFeatures],
  ["QF_UFIDL", setupQfUfIdlByFeatures],
  ["QF_LRA", setupQfLraByFeatures],
  ["QF_LIA", setupQfLiaByFeatures],
  ["QF_UFLIA", setupQfUfLiaByFeatures],
  ["QF_UFLRA", setupQfUfLra],
  ["QF_AX", setupQfAxByFeatures],
  ["QF_BVRE", setupQfBvre],
  ["QF_AUFLIA", setupQfAufLiaByFeatures],
  ["QF_S", setupUnknown],
  ["QF_SLIA", setupUnknown],
  ["AUFLIA", setupAufLiaByFeatures],
  ["AUFLIRA", (config) => setupAufLira(config)],
  ["AUFNIRA", (config) => setupAufLira(config)],
  ["AUFLIA+", (config) => setupAufLia(config)],
  ["AUFLIA-", (config) => setupAufLia(config)],
  ["AUFLIRA+", (config) => setupAufLira(config)],
  ["AUFLIRA-", (config) => setupAufLira(config)],
  ["AUFNIRA+", (config) => setupAufLira(config)],
  ["AUFNIRA-", (config) => setupAufLira(config)],
  ["UFNIA", (config) => setupAufLia(config)],
  ["QF_DT", setupQfDt],
  ["LRA", setupLra],
  ["QF_FF", setupFf],
  ["QF_FFA", setupFf],
]);

export const getSmtConfig = (
  manager: AstManager,
  setup: SmtSetup | undefined,
  isUsingStaticFeatures: boolean,
  formulas: readonly number[],
  base: SmtConfig,
) => {
  const config: SmtConfig = { ...base, theories: [] };
  const logic = setup?.logic ?? "";
  const defaultSetup = isUsingStaticFeatures ? undefined : DEFAULT_SETUPS.get(logic);
  if (
    setup === undefined ||
    !setup.isAutoConfig ||
    (!isUsingStaticFeatures && defaultSetup === undefined)
  )
    setupUnknown(config, collectStaticFeatures(manager, formulas));
  else if (defaultSetup !== undefined) defaultSetup(config);
  else if (logic === "QF_BV") setupQfBv(config);
  else if (logic === "QF_AUFBV" || logic === "QF_ABV" || logic === "QF_UFBV") setupQfAufBv(config);
  else
    (AUTO_SETUPS.get(logic) ?? setupUnknownByFeatures)(
      config,
      collectStaticFeatures(manager, formulas),
      setup,
    );
  return config;
};
