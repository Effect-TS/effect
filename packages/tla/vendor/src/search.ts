import {
  getOpDefBody,
  isLocallyResolved,
  type Assumption,
  type Definition,
  type Expression,
  type Module,
  type OperatorDefinition,
  type SourceLocation,
} from "./ast";
import type { PlainRecord } from "./plain-module";
import { getKeyName } from "./resolve";
import type {
  CheckOptions,
  InitialStatesProgress,
  InitialStateViolation,
  ModuleOperator,
  OutputLine,
  Postcondition,
  TraceSpecOptions,
  Violation,
} from "./check";
import { parseConfig, type ConfigValue, type ModelConfig } from "./config";
import {
  addCoverageRelation,
  buildCoverage,
  getCoverageEnvironment,
  getCoverageLabel,
  getCoverageReport,
  runAtCoverageNode,
  type Coverage,
  type CoverageKind,
} from "./coverage";
import {
  getReadVariables,
  isExpressionImpure,
  isImpureDefinition,
  isDeserializer,
  isWideDefinition,
  isWideString,
  type LocalFacts,
} from "./dependencies";
import {
  createEnvironment,
  LayeredDefinitions,
  type ResolvedModuleOperator,
  type RuntimeInvariant,
} from "./environment";
import {
  TlaConfigError,
  TlaEvaluationError,
  TlaModuleError,
  TlaTooManyStatesError,
  TlaWarningAsError,
  UNEXPECTED_EXCEPTION,
  formatRange,
} from "./errors";
import {
  evaluate,
  evaluateStartupDefinitions,
  type StartupEnumerator,
  getStartupValue,
  hasStartupValue,
  hasReplayedConstant,
  hasReplayedDefinition,
  hasReplayedStartupValue,
  expectBoolean,
  expectBooleanBody,
  getBuiltin,
  getBuiltinName,
  getConfigNameDefinition,
  getDefinition,
  getLookupValue,
  getZeroArityBody,
  isImpure,
  type Builtin,
  type Context,
  type Environment,
  type Scope,
  type StartupModule,
  type State,
} from "./evaluate";
import { getRootKey } from "./root-key";
import { describeNode, describeRange } from "./describe-expression";
import { EXIT_STATUS, setExitCode } from "./exit-codes";
import type { JavaOverride } from "./java-overrides";
import { ACTION_LEVEL, CONSTANT_LEVEL, TEMPORAL_LEVEL, VARIABLE_LEVEL } from "./levels";
import {
  expandTemporal,
  getLevel,
  getLevelBound,
  getReferenceName,
  getSanyLevel,
  type ScopedExpression,
  type TemporalProperty,
  type TheoremReference,
  withExpandedSubstitutions,
} from "./liveness";
import { getLiveExpressions } from "./liveness-checker";
import { prettyPrint, prettyPrintT } from "./pretty-print";
import { parenthesizedRanges } from "./parser";
import {
  getActionPredicate,
  getOperatorDefinition,
  getSubstitutedName,
  substitutionFrames,
} from "./instances";
import {
  getPossibleCounts,
  getPossibleTotals,
  PERIODIC_STATE,
  type CheckerRuntime,
  type ExportChecks,
} from "./runtime";
import {
  createIncompleteSuccessorError,
  forEachInitialState,
  type SuccessorGenerator,
} from "./successors";
import {
  getSpecDescription,
  getSpecificationValue,
  getSubscriptVariables,
  type SpecAction,
  type SpecDescription,
} from "./spec-description";
import { getRepresentative, getSymmetryGroup, isPermutation, type Images } from "./symmetry";
import type { Solution } from "./tableau";
import {
  formatInnerMessage,
  formatNestedMessage,
  formatPrompt,
  MESSAGE_CODE,
  MISSING_INIT_174,
  withHeadline,
} from "./tlc/messages";
import { createTlcOrder } from "./tlc/order";
import type { WorkerProgram } from "./typescript/spec/worker-program";
import {
  computeStartupCacheKey,
  isDiskUnitCacheEnabled,
  loadStartupValuesImage,
  saveStartupValuesImage,
} from "./typescript/spec/module-unit";
import { STEP_ENGINE_MODE } from "./step-engine/mode";
import { createStateDecoder, createStateEncoder } from "./transfer";
import { getBodyModule } from "./lazy-body";
import type { Natives } from "./js-tla-native";
import type { SuccessorWorkerLauncher } from "./successor-workers";
import type { ParsedSource } from "./sany/parse";
import { getPrimedRanges, replayInitialStates, walkSuccessors } from "./tlc/replay";
import { getTlcFingerprint, getTlcFingerprints, setFingerprintPolynomial } from "./tlc/fingerprint";
import { writeTraceSpec } from "./tlc/trace-spec";
import type { TlcVersion } from "./tlc/version";
import type { GraphState } from "./state-graph";
import {
  ALIAS_EVAL_ERROR,
  createModelValue,
  formatValue,
  freezeStringOrder,
  getModelValues,
  getRankedCount,
  getRankedStrings,
  getSetBound,
  getValueFlags,
  getWrittenPairs,
  hasTypedModelValues,
  isEqualLikeTlc,
  isFunctionValue,
  isLazyValueExpanded,
  isUpdatedElementOf,
  markNormalized,
  normalizeDeeply,
  raiseValueFlags,
  rankString,
  setAliasedState,
  setAliasName,
  resetStringOrder,
  setStringOrder,
  setValueOptions,
  setViewText,
  toFiniteFunction,
  type Value,
} from "./values";

export interface CliSettings {
  readLine?: () => string | undefined;
  printPrompt?: (text: string, code?: number) => void;
  hasUserFile?: boolean;
  runtimeInvariants?: RuntimeInvariant[];
  errorCodes?: number[];
  systemProperties?: ReadonlyMap<string, string>;
  environmentVariables?: ReadonlyMap<string, string>;
  // Whether SANY's checks accepted the spec, whose levels the check then doesn't check again.
  isSanyAccepted?: boolean;
  onFrontEnd?: (hasWarnings: boolean) => void;
  // The modules SANY's report parsed, by their texts, which the check reads rather than parsing them.
  parsedSources?: ReadonlyMap<string, ParsedSource>;
  // The modules whose operators TLC overrides in Java, as the class path's override classes name them.
  overriddenModules?: ReadonlySet<string>;
  rankedStrings?: readonly string[];
  getWorkerProgram?: () => WorkerProgram;
  /** Starts the successor workers of a spec that sets getWorkerProgram. */
  successorWorkers?: SuccessorWorkerLauncher;
  /** The JavaScript operators of a spec compiled from TypeScript, which a TLA+ spec never loads. */
  natives?: Natives;
  // Called once a breadth-first search has generated enough states to repay V8's optimizing compiler.
  onLongSearch?: () => void;
  exportChecks?: ExportChecks;
}

interface EnvironmentSettings
  extends
    Pick<
      CheckOptions,
      | "source"
      | "loadModule"
      | "preparedModules"
      | "loadClass"
      | "readFile"
      | "writeFile"
      | "makeDirectory"
      | "seed"
      | "workers"
      | "isTool"
      | "traceSpec"
      | "isSanyReported"
      | "isWarningEnabled"
      | "version"
      | "moduleOperators"
      | "fingerprintPolynomial"
      | "maxSetSize"
      | "isLazyValueExpanded"
      | "isViewPrinted"
      | "coverage"
      | "maxHeapObjects"
    >,
    CliSettings {
  onPlainModule?: (module: Module, record: () => PlainRecord) => void;
  localFacts?: LocalFacts;
  onLocalFacts?: (local: LocalFacts) => void;
  isStringOrderFrozen?: boolean;
}

interface NamedExpression {
  name: string;
  expression: Expression;
  scope: Scope | undefined;
}

interface CoveredCheck {
  expression: Expression;
  scope: Scope | undefined;
  node: number;
}

type InvariantParent = Value[] | "unchecked" | undefined;

interface StateCheck extends NamedExpression {
  conjuncts: StateConjunct[];
}

interface StateConjunct {
  expression: Expression;
  variables: number[] | undefined;
  membership: Membership | undefined;
}

interface Membership {
  variable: number;
  set: Expression;
}

interface ActionProperty extends NamedExpression {
  box: Expression;
  action: Expression;
  subscript: Expression;
  unchanged: Expression;
}

interface Specification {
  init: Expression | undefined;
  initPredicates: ReadonlyMap<Expression, Expression>;
  next: Expression | undefined;
  scope: Scope | undefined;
  temporals: ScopedExpression[];
  isPropertyFairness: boolean;
}

interface Properties {
  initialPredicates: NamedExpression[];
  invariants: NamedExpression[];
  actionProperties: ActionProperty[];
  liveness: TemporalProperty[];
}

const START: SourceLocation = { line: 0, column: 0 };

const createIdentifier = (name: string): Expression => ({
  kind: "Identifier",
  name,
  location: START,
});

const createNamedIdentifier = (name: string, environment: Environment): NamedExpression => ({
  name,
  expression: createIdentifier(getRootKey(name, environment)),
  scope: undefined,
});

const UNNAMED_ARGUMENT_KINDS = new Set(["name", "property"]);

const createUndefinedNameError = (kind: string, name: string) =>
  new TlaConfigError(
    `The ${kind} ${name} specified in the configuration file\nis not defined in the specification.`,
  );

const getConfigOperator = (kind: string, name: string, environment: Environment) => {
  const key = environment.rootKeys.get(name);
  const definition = key === undefined ? undefined : getConfigNameDefinition(key, environment);
  if (!definition) throw createUndefinedNameError(kind, name);
  if (definition.kind === "Operator" && definition.params.length > 0) {
    throw new TlaConfigError(
      UNNAMED_ARGUMENT_KINDS.has(kind)
        ? `TLC requires ${name} not to take any argument.`
        : `TLC requires ${kind} not to take any argument, but one was given: ${name}`,
    );
  }
  return definition;
};

const hasBodyValue = (definition: Definition, environment: Environment) =>
  definition.body.kind === "Number" ||
  definition.body.kind === "String" ||
  environment.bodyValues.has(definition.body);

// TLC's defns holds the definition a configuration file substitutes for a name, not the value processConstantDefns stored for it.
const getConstantValue = (key: string, definition: Definition, environment: Environment) => {
  if (environment.constants.has(key)) return environment.constants.get(key);
  return hasBodyValue(definition, environment) || environment.substitutions.has(key)
    ? undefined
    : getStartupValue(definition, environment);
};

const getValueBuiltin = (key: string, environment: Environment) =>
  environment.constants.has(key) ? undefined : getBuiltin(key, environment);

const formatBuiltin = (builtin: Builtin) =>
  builtin.signature === undefined
    ? formatValue(builtin.evaluate([]))
    : `<Java Method: ${builtin.signature}>`;

const getConfigDefinition = (kind: string, name: string, environment: Environment) => {
  const key = environment.rootKeys.get(name);
  if (key === undefined) throw createUndefinedNameError(kind, name);
  if (environment.constants.has(key) || getBuiltin(key, environment)) {
    throw new TlaConfigError(`The ${kind} ${name} cannot be a constant.`);
  }
  const definition = getConfigOperator(kind, name, environment);
  if (getConstantValue(key, definition, environment) !== undefined) {
    throw new TlaConfigError(`The ${kind} ${name} cannot be a constant.`);
  }
  return definition;
};

const getConfigPredicate = (kind: string, name: string, environment: Environment) => {
  const key = environment.rootKeys.get(name);
  if (key === undefined) throw createUndefinedNameError(kind, name);
  const builtin = getValueBuiltin(key, environment);
  if (builtin) {
    if (builtin.signature === undefined && builtin.evaluate([]) === true) return undefined;
    throw new TlaConfigError(`The ${kind} of ${name} is equal to ${formatBuiltin(builtin)}`);
  }
  const definition = environment.constants.has(key)
    ? undefined
    : getConfigOperator(kind, name, environment);
  const value = definition
    ? getConstantValue(key, definition, environment)
    : environment.constants.get(key);
  if (value !== undefined && value !== true) {
    throw new TlaConfigError(`The ${kind} of ${name} is equal to ${formatValue(value)}`);
  }
  return value === undefined ? definition : undefined;
};

export const reportInitialStatesProgress = (
  count: number,
  onProgress: ((progress: InitialStatesProgress) => void) | undefined,
) => {
  if (count > 1 && (count & (count - 1)) === 0) {
    onProgress?.({ kind: "initial-states-progress", count });
  }
};

interface StartupSpecification {
  environment: Environment;
  startupModules: StartupModule[];
  javaOverrides: JavaOverride[];
}

export interface StartupCacheSession {
  readonly cachedInitialStates: Value[][] | undefined;
  readonly canSaveInitialStates: boolean;
  readonly save: (initialStates?: readonly Value[][]) => void;
}

export const reportStartup = (
  specification: StartupSpecification,
  config: ModelConfig,
  onProgress: CheckOptions["onProgress"],
  enumerateCompiled?: StartupEnumerator,
  useStartupCache = true,
  deferSave = false,
): StartupCacheSession | undefined => {
  const environment = specification.environment;
  let startupWarnings = 0;
  environment.runtime.warn = (code, text) => {
    startupWarnings++;
    onProgress?.({ kind: "warning", code, text });
  };
  onProgress?.({ kind: "parsed" });
  for (const override of specification.javaOverrides)
    onProgress?.({ kind: "java-override", ...override });

  const cacheKey =
    useStartupCache &&
    isDiskUnitCacheEnabled() &&
    environment.programCodeCacheKey !== undefined &&
    environment.coverage === undefined &&
    environment.callStack === undefined &&
    STEP_ENGINE_MODE !== "differential"
      ? computeStartupCacheKey(
          environment.programCodeCacheKey,
          JSON.stringify([
            config,
            environment.runtime.version,
            getSetBound(),
            isLazyValueExpanded(),
            getRankedCount(),
            environment.facts.definitions.length,
            environment.isCodeGenerationAllowed,
            environment.variables,
          ]),
        )
      : undefined;

  let loadedFromCache = false;
  let cachedInitialStates: Value[][] | undefined;
  if (cacheKey !== undefined) {
    const image = loadStartupValuesImage(cacheKey);
    if (image !== undefined) {
      const factDefs = environment.facts.definitions;
      const isLazyProgramCode = environment.facts.isLazyStoredId;
      let valid = true;
      for (let i = 0; i < image.entries.length; i++) {
        const [defId, name, mod] = image.entries[i];
        if (mod === "ProgramCode" && isLazyProgramCode?.(defId) === true) continue;
        const def = factDefs[defId];
        if (def === undefined || def.name !== name || (getBodyModule(def) ?? "") !== mod) {
          valid = false;
          break;
        }
      }
      const hasValidInitShape =
        image.initialStateCount === 0 ||
        (image.initialStateCount > 0 && image.initialStateWidth === environment.variables.length);
      if (valid && hasValidInitShape) {
        try {
          const totalWidth =
            image.entries.length + image.initialStateCount * image.initialStateWidth;
          const decoded =
            createStateDecoder(
              totalWidth,
              true,
            )({
              words: image.words,
              strings: image.strings,
              count: image.count,
            })[0] ?? [];
          if (decoded.length === totalWidth) {
            for (let i = 0; i < image.addedStrings.length; i++) {
              rankString(image.addedStrings[i]);
            }
            if (image.valueFlags !== 0) raiseValueFlags(image.valueFlags);
            for (let i = 0; i < image.entries.length; i++) {
              const defId = image.entries[i][0];
              const value = decoded[i];
              markNormalized(value);
              environment.startupValues[defId] = value;
              environment.preparedStartup[defId] = undefined;
              if (environment.releaseExportInput !== undefined) {
                environment.releaseExportInput(factDefs[defId]);
              }
            }
            if (image.initialStateCount > 0 && image.initialStateWidth > 0) {
              const width = image.initialStateWidth;
              const states: Value[][] = [];
              let offset = image.entries.length;
              for (let s = 0; s < image.initialStateCount; s++) {
                // eslint-disable-next-line unicorn/no-new-array
                const state = new Array<Value>(width);
                for (let v = 0; v < width; v++) {
                  const item = decoded[offset++];
                  markNormalized(item);
                  state[v] = item;
                }
                states.push(state);
              }
              cachedInitialStates = states;
            }
            loadedFromCache = true;
          }
        } catch {
          // Corrupt or incompatible startup snapshot; fall back to normal evaluation.
        }
      }
    }
  }

  const beforePrinted = environment.runtime.printed;
  const beforeRankedCount = getRankedCount();
  const beforeWarnings = startupWarnings;
  environment.runtime.usedStartupRandom = false;
  const evaluatedIds = cacheKey !== undefined && !loadedFromCache ? [] : undefined;
  environment.recordedStartupIds = evaluatedIds;
  try {
    evaluateStartupDefinitions(specification.startupModules, environment, {
      enumerateCompiled,
    });
  } finally {
    environment.recordedStartupIds = undefined;
  }

  const isStartupClean = () =>
    cacheKey !== undefined &&
    evaluatedIds !== undefined &&
    evaluatedIds.length > 0 &&
    environment.runtime.printed === beforePrinted &&
    !environment.runtime.usedStartupRandom &&
    startupWarnings === beforeWarnings &&
    environment.startupErrors.every((err) => err === undefined) &&
    environment.runtime.registers.size === 0 &&
    environment.runtime.namedRegisters.size === 0 &&
    environment.runtime.properties.size === 0 &&
    environment.runtime.possibleCounts.size === 0;

  let saved = false;
  const saveSnapshot = (initialStates?: readonly Value[][]) => {
    if (saved || !isStartupClean()) return;
    saved = true;
    const factDefs = environment.facts.definitions;
    const candidateEntries: [number, string, string][] = [];
    const candidateValues: Value[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < evaluatedIds!.length; i++) {
      const defId = evaluatedIds![i];
      if (seen.has(defId)) continue;
      seen.add(defId);
      const val = environment.startupValues[defId];
      if (val === undefined) continue;
      if (
        typeof val === "object" &&
        val.kind === "FilteredSet" &&
        val.enumerateCompiled !== undefined
      ) {
        continue;
      }
      const def = factDefs[defId];
      if (def === undefined) continue;
      candidateEntries.push([defId, def.name, getBodyModule(def) ?? ""]);
      candidateValues.push(val);
    }
    const width = environment.variables.length;
    const canIncludeInit =
      initialStates !== undefined &&
      initialStates.length > 0 &&
      initialStates.length <= 256 &&
      width > 0;
    const startupCount = candidateValues.length;
    if (canIncludeInit) {
      for (let s = 0; s < initialStates.length; s++) {
        const state = initialStates[s];
        for (let v = 0; v < width; v++) candidateValues.push(state[v]);
      }
    }
    if (candidateValues.length > 0) {
      for (let i = 0; i < candidateValues.length; i++) markNormalized(candidateValues[i]);
      const encoder = createStateEncoder({ allowObservedEnumerated: true });
      const kept = encoder.encodeEach(candidateValues);
      if (kept.length > 0) {
        let keptStartup: [number, string, string][] = [];
        let keptInitValues = 0;
        for (let i = 0; i < kept.length; i++) {
          const idx = kept[i];
          if (idx < startupCount) keptStartup.push(candidateEntries[idx]);
          else keptInitValues++;
        }
        const expectedInitValues = canIncludeInit ? initialStates.length * width : 0;
        if (canIncludeInit && keptInitValues === expectedInitValues) {
          const encoded = encoder.finish();
          saveStartupValuesImage(cacheKey!, {
            entries: keptStartup,
            words: encoded.words,
            strings: encoded.strings,
            count: encoded.count,
            addedStrings: getRankedStrings(beforeRankedCount),
            valueFlags: getValueFlags(),
            initialStateCount: initialStates.length,
            initialStateWidth: width,
          });
          return;
        }
        if (canIncludeInit && keptInitValues > 0) {
          // Some initial state value was unencodable; re-encode startup values only.
          const startupOnly = createStateEncoder({ allowObservedEnumerated: true });
          const keptOnly = startupOnly.encodeEach(candidateValues.slice(0, startupCount));
          if (keptOnly.length > 0) {
            const encodedOnly = startupOnly.finish();
            saveStartupValuesImage(cacheKey!, {
              entries: keptOnly.map((idx) => candidateEntries[idx]),
              words: encodedOnly.words,
              strings: encodedOnly.strings,
              count: encodedOnly.count,
              addedStrings: getRankedStrings(beforeRankedCount),
              valueFlags: getValueFlags(),
              initialStateCount: 0,
              initialStateWidth: 0,
            });
          }
          return;
        }
        const encoded = encoder.finish();
        saveStartupValuesImage(cacheKey!, {
          entries: keptStartup,
          words: encoded.words,
          strings: encoded.strings,
          count: encoded.count,
          addedStrings: getRankedStrings(beforeRankedCount),
          valueFlags: getValueFlags(),
          initialStateCount: 0,
          initialStateWidth: 0,
        });
      }
    }
  };

  for (const name of config.invariants) {
    const definition = getConfigPredicate("invariant", name, environment);
    if (!definition) {
      onProgress?.({ kind: "constant-level-invariant", name });
      continue;
    }
    if (loadedFromCache) continue;
    const levels = environment.sanyLevels.analyzeDefinition(definition, new Map());
    if (levels.level >= ACTION_LEVEL) {
      const note =
        (levels.params?.size ?? 0) === 0
          ? ""
          : "\nNote that a bug can cause TLC to incorrectly report this error.\nIf you believe your TLA+ or PlusCal specification to be correct,\nplease check if this bug described in LevelNode.java starting at line 590ff affects you.";
      // TLC names the definition a <- substitutes for the invariant, not the configured name.
      throw setExitCode(
        new TlaConfigError(
          `The invariant ${definition.name} is not a state predicate (one with no primes or temporal operators).${note}`,
        ),
        EXIT_STATUS.safetyEvaluationFailure,
      );
    }
  }
  if (!deferSave) saveSnapshot();
  return cacheKey !== undefined
    ? {
        cachedInitialStates,
        canSaveInitialStates: deferSave && !loadedFromCache && isStartupClean(),
        save: saveSnapshot,
      }
    : undefined;
};

const getConjuncts = (expression: Expression, environment: Environment): Expression[] => {
  if (expression.kind === "And")
    return expression.operands.flatMap((operand) => getConjuncts(operand, environment));
  if (expression.kind === "Identifier") {
    const definition = getZeroArityBody(expression.name, environment);
    if (definition && !hasStartupValue(definition, environment))
      return getConjuncts(definition.body, environment);
  }
  return [expression];
};

const createTheoremError = (theorem: TheoremReference, usage: string) =>
  new TlaConfigError(
    `The operator ${theorem.name}, which equals ${formatRange(theorem.range)},\ncannot be used as a ${usage}`,
  );

const isTrueValue = (
  value: Value | undefined,
  reference: Expression & { kind: "Identifier" | "Apply" },
  key: string,
  environment: Environment,
  usage: string,
) => {
  const builtin = getValueBuiltin(key, environment);
  // TLC's SpecProcessor binds every Java override in defns, so a state-level one such as Trace has a value there too.
  const description =
    builtin?.signature !== undefined
      ? formatBuiltin(builtin)
      : value === undefined
        ? undefined
        : formatValue(value);
  if (description === undefined) return false;
  const name =
    getReferenceName(reference, key, environment) ?? getKeyName(reference.writtenKey ?? key);
  if (value === false) {
    throw new TlaConfigError(`The spec is trivially false because ${name} is false.`);
  }
  if (value !== true) {
    throw new TlaConfigError(
      `The operator ${name}, which equals ${description},\ncannot be used as a ${usage}`,
    );
  }
  return true;
};

const isConstantTrue = (
  item: ScopedExpression & { argumentFreeDefinition?: Definition },
  environment: Environment,
  usage: string,
) => {
  const conjunct = item.expression;
  if (item.argumentFreeDefinition && conjunct.kind === "Apply") {
    return isTrueValue(
      getLookupValue(item.argumentFreeDefinition, environment),
      conjunct,
      conjunct.operator,
      environment,
      usage,
    );
  }
  if (conjunct.kind !== "Identifier" || getSubstitutedName(conjunct) !== undefined) return false;
  const definition =
    isLocallyResolved(conjunct) || environment.constants.has(conjunct.name)
      ? undefined
      : getDefinition(conjunct.name, environment);
  const value = definition
    ? getLookupValue(definition, environment)
    : getLevel(conjunct, item.scope, environment) > CONSTANT_LEVEL
      ? undefined
      : evaluate(conjunct, getContext(environment, undefined, undefined, item.scope));
  return isTrueValue(value, conjunct, conjunct.name, environment, usage);
};

const getSpecification = (
  config: ModelConfig,
  environment: Environment,
  getVariableOrder: () => string[],
  onProgress: CheckOptions["onProgress"],
): Specification => {
  if (config.specification === undefined) {
    const getOperator = (name: string | undefined, description: string) => {
      if (name === undefined) return undefined;
      getConfigDefinition(description, name, environment);
      return createIdentifier(getRootKey(name, environment));
    };
    return {
      init: getOperator(config.init, "initial predicate"),
      initPredicates: new Map(),
      next: getOperator(config.next, "next state action"),
      scope: undefined,
      temporals: [],
      isPropertyFairness: false,
    };
  }
  if (config.init !== undefined || config.next !== undefined) {
    throw new TlaConfigError(
      "The configuration file cannot specify both INIT/NEXT and SPECIFICATION fields.",
    );
  }
  const initConjuncts: (ScopedExpression & { predicate: Expression })[] = [];
  const nextActions: ScopedExpression[] = [];
  const temporals: ScopedExpression[] = [];
  const specificationKey = environment.rootKeys.get(config.specification);
  if (specificationKey === undefined) throw createUndefinedNameError("name", config.specification);
  const builtin = getValueBuiltin(specificationKey, environment);
  if (builtin) {
    throw new TlaConfigError(
      `The value of ${config.specification} is equal to ${formatBuiltin(builtin)}`,
    );
  }
  const value = environment.constants.has(specificationKey)
    ? environment.constants.get(specificationKey)
    : getConstantValue(
        specificationKey,
        getConfigOperator("name", config.specification, environment),
        environment,
      );
  if (value !== undefined) {
    throw new TlaConfigError(
      `The value of ${config.specification} is equal to ${formatValue(value)}`,
    );
  }
  const definition = getConfigOperator("name", config.specification, environment);
  const property = config.properties.length === 1 ? config.properties[0] : undefined;
  let isUntaggedFound = false;
  for (const item of expandTemporal(getOpDefBody(definition), undefined, environment, false)) {
    const conjunct = item.expression;
    if (item.theorem) throw createTheoremError(item.theorem, "spec");
    // TLC's SpecProcessor#processConfigSpec rejects <<>> and {} as $Tuple and $SetEnumerate, whose arity isn't 0.
    if (
      (conjunct.kind === "Tuple" || conjunct.kind === "SetEnumeration") &&
      conjunct.elements.length === 0
    ) {
      throw new TlaConfigError(
        `The operator ${conjunct.kind === "Tuple" ? "$Tuple" : "$SetEnumerate"} cannot take any argument.`,
      );
    }
    if (isConstantTrue(item, environment, "spec")) continue;
    // Deviation from TLC: SpecProcessor#processConfigSpec looks an instance's parameter up without its substitute and rejects it as "cannot be used as a spec", where tla-ts takes the substitute.
    const variableIndex =
      conjunct.kind === "Identifier" && !isLocallyResolved(conjunct)
        ? environment.variableIndex.get(conjunct.name)
        : undefined;
    if (conjunct.kind === "Identifier" && variableIndex !== undefined) {
      const range = environment.variableLocations[variableIndex].range;
      throw new TlaConfigError(
        `The operator ${conjunct.name}, which equals ${range ? formatRange(range) : conjunct.name},\ncannot be used as a spec`,
      );
    }
    if (conjunct.kind === "UnboundedQuantifier" && conjunct.isTemporal) {
      throw setExitCode(
        new TlaConfigError(
          "TLC does not support temporal existential, nor universal, quantification over state variables.",
        ),
        EXIT_STATUS.error,
      );
    }
    if (conjunct.kind === "Always" && conjunct.expression.kind === "BoxAction") {
      // Deviation from TLC: SpecProcessor's SubscriptCollector binds each enclosing instance's substitutes in the context outside them all, so it misses a variable two instances down and warns the subscript lacks it.
      const variables = getSubscriptVariables(
        conjunct.expression.subscript,
        item.scope,
        environment,
      );
      if (variables === undefined) {
        onProgress?.({
          kind: "warning",
          code: MESSAGE_CODE.subscriptUndetermined,
          text: "TLC could not determine if the subscript of the next-state relation contains\nall state variables. Proceed with fingers crossed.",
        });
      }
      for (const name of getVariableOrder().filter(
        (innerName) => variables !== undefined && !variables.includes(innerName),
      ))
        onProgress?.({
          kind: "warning",
          code: MESSAGE_CODE.subscriptMissingVariable,
          text: `The subscript of the next-state relation specified by the specification\ndoes not seem to contain the state variable ${name}`,
        });
      if (nextActions.length > 0) {
        throw new TlaConfigError(
          "The specification contains more than one conjunct of the form [][Next]_v,\nbut TLC can handle only specifications with one next-state relation.",
        );
      }
      nextActions.push({ expression: conjunct.expression.action, scope: item.scope });
      continue;
    }
    if (
      conjunct.kind === "Always" &&
      conjunct.expression.kind !== "Let" &&
      conjunct.expression.kind !== "Label" &&
      getSanyLevel(conjunct.expression, item.scope, environment) < ACTION_LEVEL
    ) {
      throw setExitCode(
        new TlaEvaluationError(
          `TLC cannot handle the temporal formula ${describeRange(conjunct.expression)}`,
        ),
        EXIT_STATUS.error,
      );
    }
    const level = getLevelBound(conjunct, item.scope, environment);
    if (level === TEMPORAL_LEVEL) {
      if (property === undefined || !item.path.includes(property)) isUntaggedFound = true;
      temporals.push(item);
      continue;
    }
    if (level === ACTION_LEVEL) {
      throw new TlaConfigError(
        `TLC cannot handle this conjunct of the spec:\n${describeRange(conjunct)}`,
      );
    }
    initConjuncts.push(item);
  }
  const items = [...initConjuncts, ...nextActions];
  const getName = (index: number) => `$specification${index}`;
  const scope = items.reduce<Scope | undefined>(
    (parent, item, index) =>
      item.scope === undefined
        ? parent
        : {
            name: getName(index),
            binding: {
              kind: "Thunk",
              expression: item.expression,
              site: undefined,
              scope: item.scope,
              state: undefined,
              next: undefined,
              control: "Clear",
              cache: undefined,
              isStreamed: false,
              isRebuilt: false,
              isNamed: false,
              isUncached: false,
              isReleased: false,
              code: undefined,
            },
            parent,
          },
    undefined,
  );
  const getReference = (item: ScopedExpression, index: number): Expression =>
    item.scope === undefined
      ? item.expression
      : {
          kind: "Identifier",
          name: getName(index),
          location: item.expression.location,
          resolution: { kind: "Local" },
        };
  const operands = initConjuncts.map(getReference);
  return {
    init: operands.length === 0 ? undefined : { kind: "And", operands, location: START },
    initPredicates: new Map(
      initConjuncts.map((item, index): [Expression, Expression] => [
        operands[index],
        item.predicate,
      ]),
    ),
    next: nextActions.length === 0 ? undefined : getReference(nextActions[0], initConjuncts.length),
    scope,
    temporals,
    isPropertyFairness: temporals.length > 0 && !isUntaggedFound,
  };
};

const getProperties = (
  config: ModelConfig,
  environment: Environment,
  onProgress: CheckOptions["onProgress"],
): Properties => {
  const properties: Properties = {
    initialPredicates: [],
    invariants: [],
    actionProperties: [],
    liveness: [],
  };
  for (const name of config.properties) {
    const definition = getConfigPredicate("property", name, environment);
    if (!definition) continue;
    const body = getOpDefBody(definition);
    if (getSanyLevel(body, undefined, environment) === VARIABLE_LEVEL) {
      onProgress?.({ kind: "state-level-property", name });
    }
    const bodyFrames = substitutionFrames.get(body) ?? [];
    for (const item of expandTemporal(body, undefined, environment, true)) {
      const conjunct = item.expression;
      if (item.theorem) throw createTheoremError(item.theorem, "property");
      if (isConstantTrue(item, environment, "property")) continue;
      // Deviation from TLC: SpecProcessor#processConfigProps looks an instance's constant up without its substitute and rejects it as "cannot be used as a property", where tla-ts checks the substitute.
      const partName = item.name ?? name;
      const frames = [...bodyFrames, ...item.frames.filter((frame) => !bodyFrames.includes(frame))];
      const withFrames = (check: Expression) =>
        withExpandedSubstitutions(
          item.substitutions,
          check,
          frames.filter((frame) => !substitutionFrames.get(check)?.includes(frame)),
          environment,
        );
      if (conjunct.kind === "Always" && conjunct.expression.kind === "BoxAction") {
        const box = conjunct.expression;
        properties.actionProperties.push({
          name: partName,
          box,
          expression: withFrames(box),
          action: withExpandedSubstitutions(item.substitutions, box.action, [], environment),
          subscript: box.subscript,
          unchanged: withExpandedSubstitutions(
            item.substitutions,
            { kind: "Unchanged", expression: box.subscript, location: START },
            [],
            environment,
          ),
          scope: item.scope,
        });
        continue;
      }
      if (
        conjunct.kind === "Always" &&
        getLevelBound(conjunct.expression, item.scope, environment) <= VARIABLE_LEVEL
      ) {
        const innerBody = conjunct.expression;
        const substituted = getSubstitutedName(innerBody);
        properties.invariants.push({
          name:
            substituted !== undefined
              ? getKeyName(substituted)
              : innerBody.kind === "Identifier"
                ? (getReferenceName(innerBody, innerBody.name, environment) ??
                  (isLocallyResolved(innerBody)
                    ? undefined
                    : environment.definitions.get(innerBody.name)?.name) ??
                  innerBody.name)
                : partName,
          expression: withFrames(innerBody),
          scope: item.scope,
        });
        continue;
      }
      const level = getLevelBound(conjunct, item.scope, environment);
      if (level < ACTION_LEVEL) {
        properties.initialPredicates.push({
          name: partName,
          expression: withFrames(conjunct),
          scope: item.scope,
        });
        continue;
      }
      if (level === ACTION_LEVEL) {
        const location = describeRange(conjunct);
        const book = "Specifying Systems at https://lamport.azurewebsites.net/tla/book.html";
        const advice =
          conjunct.kind === "BoxAction"
            ? `To check that action ${partName} holds in *every* step of the behavior, define a temporal property by applying the "always" temporal operator ([]) to the formula at ${location} (compare page 90 of ${book}).`
            : conjunct.kind === "AngleAction"
              ? `To check that infinitely many ${partName} steps occur, define a temporal property by applying the "always eventually" temporal operator combination ([]<>) to the formula at ${location} (compare page 91 of ${book}).`
              : `To check that action ${partName} holds in *every* step of the behavior, define a temporal property: Let A be the formula at ${location}; rewrite A as [][A]_v, where v is a state function (typically the tuple of variables) (compare page 90 of ${book}).`;
        throw new TlaConfigError(
          `The formula ${partName} at ${location} is an action-level formula (i.e., it contains no temporal operators). Only temporal-level (or state-level) formulas are allowed under PROPERTY or PROPERTIES. ${advice}`,
        );
      }
      properties.liveness.push({ name, expression: conjunct, scope: item.scope });
    }
  }
  return properties;
};

const getScopeExpressions = (scope: Scope | undefined): Expression[] | undefined => {
  const expressions: Expression[] = [];
  const visited = new Set<Scope>();
  const visit = (current: Scope | undefined): boolean => {
    if (current === undefined || visited.has(current)) return true;
    visited.add(current);
    const binding = current.binding;
    if (binding.kind === "Thunk") {
      expressions.push(binding.expression);
      return visit(binding.scope) && visit(current.parent);
    }
    if (binding.kind === "Operator") {
      if (binding.operator.kind !== "Closure") return false;
      expressions.push(binding.operator.body);
      return visit(binding.operator.scope) && visit(current.parent);
    }
    return visit(current.parent);
  };
  return visit(scope) ? expressions : undefined;
};

const getNamedExpressions = (
  kind: string,
  names: string[],
  environment: Environment,
): NamedExpression[] =>
  names.flatMap((name) =>
    getConfigPredicate(kind, name, environment) ? [createNamedIdentifier(name, environment)] : [],
  );

// SANY locates a parenthesized body at the expression inside the parentheses.
const getOperatorBodyRange = (definition: OperatorDefinition) =>
  parenthesizedRanges.has(definition.body)
    ? (definition.body.location.range ?? definition.bodyRange)
    : definition.bodyRange;

const getBodyRange = (name: string, environment: Environment) => {
  const definition = getDefinition(name, environment);
  return definition?.kind === "Operator"
    ? getOperatorBodyRange(definition)
    : definition?.location.range;
};

const getPossiblePredicates = (names: string[], environment: Environment) => {
  const predicates = names.map((name) => {
    getConfigDefinition("possible", name, environment);
    const possible = createNamedIdentifier(name, environment);
    if (getSanyLevel(possible.expression, undefined, environment) === TEMPORAL_LEVEL) {
      throw new TlaConfigError(
        `The possible of ${name} is equal to a temporal formula; only state- and action-level predicates are supported`,
      );
    }
    return possible;
  });
  // TLC's generated _POSSIBLE module defines one operator per listed name, so SANY rejects a name listed twice.
  if (new Set(names).size !== names.length) {
    throw setExitCode(
      new TlaConfigError(
        "Parsing or semantic analysis failed._POSSIBLE: semantic analysis of generated module failed",
      ),
      EXIT_STATUS.specParseError,
    );
  }
  return predicates;
};

const getMembership = (
  expression: Expression,
  variables: number[] | undefined,
  environment: Environment,
): Membership | undefined => {
  if (expression.kind !== "Apply" || expression.operator !== "\\in" || variables?.length !== 1)
    return undefined;
  const element = expression.args[0];
  if (element.kind !== "Identifier" || isLocallyResolved(element)) return undefined;
  const set = expression.args[1];
  if (environment.variableIndex.get(element.name) !== variables[0]) return undefined;
  return getReadVariables(set, environment)?.length === 0
    ? { variable: variables[0], set }
    : undefined;
};

const getPredicate = (expression: Expression, environment: Environment) =>
  expression.kind === "Identifier" && !expression.location.range
    ? (getZeroArityBody(expression.name, environment)?.body ?? expression)
    : expression;

const getStateChecks = (named: NamedExpression[], environment: Environment): StateCheck[] =>
  named.map((item) => {
    const predicate = getPredicate(item.expression, environment);
    const reads = item.scope === undefined ? getReadVariables(predicate, environment) : undefined;
    const isInnerImpure = item.scope === undefined && reads === undefined;
    // TLC evaluates an invariant whole, so one that prints isn't split into conjuncts.
    const expressions = isInnerImpure ? [predicate] : getConjuncts(item.expression, environment);
    const conjuncts = expressions.map((expression) => {
      const variables =
        item.scope !== undefined || expression === predicate
          ? reads
          : getReadVariables(expression, environment);
      return {
        expression,
        variables,
        membership: getMembership(expression, variables, environment),
      };
    });
    return { name: item.name, expression: predicate, scope: item.scope, conjuncts };
  });

const isUnchangedFor = (stateCheck: StateConjunct, state: State, parent: Value[] | undefined) => {
  const variables = stateCheck.variables;
  if (!parent || !variables) return false;
  for (let index = 0; index < variables.length; index++) {
    if (state[variables[index]] !== parent[variables[index]]) return false;
  }
  return true;
};

const isWideConfigValue = (value: ConfigValue): boolean =>
  value.kind === "String"
    ? isWideString(value.value)
    : value.kind === "Set" && value.elements.some(isWideConfigValue);

// TLC fingerprints a string by the low byte of each character, so it merges states whose strings differ only above U+00FF.
const hasWideString = (config: ModelConfig, environment: Environment) => {
  const checked = new Set<Expression>();
  let resolveName: ((name: string) => string) | undefined;
  for (const builtin of environment.builtins.values()) {
    if (isDeserializer(builtin.name)) {
      resolveName = (name) => getBuiltinName(name, environment);
      break;
    }
  }
  for (const constant of config.constants) {
    if (isWideConfigValue(constant.value) || constant.args?.some(isWideConfigValue)) return true;
  }
  const hasNarrowModule = environment.narrowDefinitions.hasModule;
  if (
    !resolveName &&
    hasNarrowModule !== undefined &&
    environment.definitions instanceof LayeredDefinitions
  ) {
    for (const definition of environment.definitions.valuesExcludingModules(hasNarrowModule)) {
      if (environment.narrowDefinitions.has(definition)) continue;
      if (isWideDefinition(definition, checked, resolveName)) return true;
    }
    return false;
  }
  for (const definition of environment.definitions.values()) {
    if (!resolveName && environment.narrowDefinitions.has(definition)) continue;
    if (isWideDefinition(definition, checked, resolveName)) return true;
  }
  return false;
};

export interface Search {
  properties: Properties;
  toRecord: (state: State) => Record<string, Value>;
  evaluateAlias: (alias: string, state: State, next: State | undefined) => Record<string, Value>;
  getGraphState: (state: Value[], fingerprint: bigint, level: number) => GraphState;
  spec: Specification;
  getFingerprintState: (state: Value[], viewEnvironment?: Environment) => Value[];
  getViewState: (state: Value[]) => Value[];
  getViewFingerprint: (viewState: Value[]) => bigint;
  toTlcFingerprint: (fingerprintState: Value[]) => bigint;
  getStoredFingerprints: (states: Value[][], fingerprintStates: Value[][]) => BigInt64Array;
  getTlcOrder: () => number[];
  isSymmetric: boolean;
  isFingerprintedFirst: boolean;
  isViewed: boolean;
  isConstrained: boolean;
  isLookupPure: boolean;
  isNextReplayed: boolean;
  isTraceRebuildShown: boolean;
  isTraceEffectFree: boolean;
  isViewTraced: boolean;
  isViewPure: boolean;
  isImpure: () => boolean;
  getTypedChecks: (liveness: Solution[] | undefined) =>
    | {
        init: Expression;
        initPredicates: ReadonlyMap<Expression, Expression>;
        next: Expression;
        scope: Scope | undefined;
        invariants: Expression[];
        constraints: Expression[];
        actionConstraints: Expression[];
        holdsInitialPredicates: ((state: Value[]) => boolean) | undefined;
        actionProperties: ActionProperty[];
        symmetry: Images[] | undefined;
        view: Expression | undefined;
        variableOrder: number[];
        liveness: Solution[] | undefined;
      }
    | undefined;
  findViolatedInvariant: (state: Value[], parent?: InvariantParent) => StateCheck | undefined;
  forEachViolatedInvariant: (state: Value[], onViolated: (invariant: StateCheck) => void) => void;
  checkReplayedInitialState: (
    state: Value[],
    tracing: Environment,
    addFingerprint: () => void,
    onViolated: (violation: Pick<InitialStateViolation, "status" | "name">) => void,
  ) => void;
  isInReplayedModel: (state: Value[], next: State, tracing: Environment) => boolean;
  checkReplayedSuccessor: (
    state: Value[],
    next: Value[],
    tracing: Environment,
    addFingerprint: () => boolean,
    isGoingOnAfter: (violation: Pick<InitialStateViolation, "status" | "name">) => boolean,
  ) => boolean;
  satisfiesConstraints: (state: State, parent?: Value[]) => boolean;
  findFailedInitialPredicate: (state: Value[], isCounted?: boolean) => NamedExpression | undefined;
  findViolatedActionProperty: (state: Value[], next: Value[]) => ActionProperty | undefined;
  satisfiesActionConstraints: (state: Value[], next: State) => boolean;
  getExcludingConstraints: (state: Value[], next: Value[]) => string[];
  trackStatePossible: (state: Value[]) => void;
  trackActionPossible: (state: Value[], next: Value[]) => void;
  findUnwitnessedPossible: () => Postcondition | undefined;
  getReward: (state: Value[] | undefined, next: Value[], fallback: number) => number;
  findFalsePeriodic: () => Expression | undefined;
  findPostconditionViolation: (isAfterViolation?: boolean) => Postcondition | undefined;
}

const toAliasRecord = (value: Value) => {
  if (!isFunctionValue(value)) return undefined;
  const finite = toFiniteFunction(value);
  const pairs =
    finite.functionClass === "record"
      ? getWrittenPairs(finite)
      : finite.domain.map((key, index): [Value, Value] => [key, finite.range[index]]);
  if (!pairs.every((pair) => typeof pair[0] === "string")) return undefined;
  return Object.fromEntries(pairs.map((pair) => [String(pair[0]), pair[1]]));
};

export const getTraceState = (state: State): Value[] =>
  state.map((value) => value ?? createModelValue("null"));

export const getIncompleteSuccessorMessage = (
  missing: string[],
  action: string | undefined,
  actionCount: number,
  version: TlcVersion | undefined,
) => {
  const subject =
    actionCount === 1 ? "the next-state action" : `action ${action} of the next-state relation`;
  const verb = version === "1.7.4" ? "assigned" : "defined";
  return `Successor state is not completely specified by ${subject}. The following variable${missing.length > 1 ? "s are" : " is"} not ${verb}: ${missing.join(", ")}.\n`;
};

export const getContext = (
  environment: Environment,
  state: State | undefined,
  next: State | undefined,
  scope?: Scope,
) => ({ environment, scope, state, next });

const holds = (expression: Expression, context: Context, description: string) =>
  expectBoolean(evaluate(expression, context), description);

const getExpectedValue = (kind: string, expression: Expression, environment: Environment) => {
  const definition =
    expression.kind === "Identifier" && !expression.location.range
      ? getDefinition(expression.name, environment)
      : undefined;
  const body = definition ? getOpDefBody(definition) : expression;
  const range = definition?.kind === "Operator" ? getOperatorBodyRange(definition) : undefined;
  const location =
    range && body.kind !== "Number" ? formatRange(range) : describeNode(getActionPredicate(body));
  return `TLC expected a ${kind} value, but did not find one. ${location}`;
};

const holdsLikeTlc = (
  expression: Expression,
  context: Context,
  predicate?: Expression,
): boolean => {
  const value = evaluate(expression, context);
  if (typeof value === "boolean") return value;
  if (predicate && predicate !== expression) holdsLikeTlc(predicate, context);
  throw new TlaEvaluationError(getExpectedValue("boolean", expression, context.environment));
};

const ignorePossible = () => {};

const trackPossible = (items: NamedExpression[], runtime: CheckerRuntime, context: Context) => {
  for (const item of items) {
    const count = runtime.possibleCounts.get(item.name) ?? 0;
    const isWitnessed = holds(item.expression, context, `_POSSIBLE ${item.name}`);
    runtime.possibleCounts.set(item.name, isWitnessed ? count + 1 : count);
  }
};

const getConstantFailure = (check: (context: Context) => boolean, environment: Environment) => {
  try {
    return check(getContext(environment, undefined, undefined))
      ? undefined
      : { message: undefined };
  } catch (error) {
    if (error instanceof TlaEvaluationError) return { message: error.message };
    throw error;
  }
};

export const findAssumptionViolation = (
  assumptions: Assumption[],
  environment: Environment,
  isHeld: (expression: Expression) => boolean = () => false,
): Omit<Violation, "loopStart"> | undefined => {
  for (const assumption of assumptions.filter((candidate) => !candidate.isAxiom)) {
    if (isHeld(assumption.expression)) continue;
    const failure = getConstantFailure(
      (context) =>
        expectBooleanBody(evaluate(assumption.expression, context), assumption.expression),
      environment,
    );
    if (failure) {
      return { name: describeNode(assumption.expression), trace: [], message: failure.message };
    }
  }
  return undefined;
};

export const createCheckEnvironment = (
  config: ModelConfig,
  options: EnvironmentSettings,
  print: (text: string) => void,
) => {
  const order = createTlcOrder(
    options.source,
    options.loadModule,
    options.preparedModules,
    options.parsedSources,
  );
  const getOperatorModules = (kind: ModuleOperator["kind"]) =>
    (options.moduleOperators ?? []).flatMap((operator) =>
      operator.kind === kind ? [operator.module] : [],
    );
  const runtimeModules = (options.runtimeInvariants ?? []).flatMap(
    (invariant) => invariant.module ?? [],
  );
  // TLC extends the root with the modules of postconditions, the trace spec's last, before those of constraints and the view.
  const rootExtendees = [
    ...getOperatorModules("postcondition"),
    ...(options.traceSpec?.traceFile === undefined ? [] : ["_TLCTrace"]),
    ...getOperatorModules("constraint"),
    ...getOperatorModules("view"),
  ];
  if (options.rankedStrings !== undefined && runtimeModules.length + rootExtendees.length === 0) {
    setStringOrder(options.rankedStrings);
  } else {
    order.collectStringOrder(config, runtimeModules, rootExtendees, resetStringOrder());
  }
  setValueOptions(options);
  setFingerprintPolynomial(options.fingerprintPolynomial ?? 0);
  if (options.isStringOrderFrozen) freezeStringOrder();
  const specification = createEnvironment(config, {
    source: options.source,
    loadModule: options.loadModule,
    preparedModules: options.preparedModules,
    natives: options.natives,
    order,
    loadClass: options.loadClass,
    overriddenModules: options.overriddenModules,
    print,
    files: {
      readFile: options.readFile,
      writeFile: options.writeFile,
      makeDirectory: options.makeDirectory,
    },
    seed: options.seed,
    workers: options.workers,
    isTool: options.isTool,
    hasUserFile: options.hasUserFile,
    traceFile: options.traceSpec?.traceFile,
    isSanyReported: options.isSanyReported,
    isSanyAccepted: options.isSanyAccepted,
    onFrontEnd: options.onFrontEnd,
    onPlainModule: options.onPlainModule,
    localFacts: options.localFacts,
    onLocalFacts: options.onLocalFacts,
    isWarningEnabled: options.isWarningEnabled,
    version: options.version,
    moduleOperators: options.moduleOperators,
    readLine: options.readLine,
    printPrompt: options.printPrompt,
    exportChecks: options.exportChecks,
    maxHeapObjects: options.maxHeapObjects,
    systemProperties: options.systemProperties,
    environmentVariables: options.environmentVariables,
    runtimeInvariants: options.runtimeInvariants,
  });
  return { order, specification };
};

export const createOutputCapture = (onPrint: (text: string) => void) => {
  let capturedLines: OutputLine[] | undefined;
  return {
    print: (text: string) => {
      if (capturedLines) capturedLines.push(text);
      else onPrint(text);
    },
    captureMessages: (runtime: CheckerRuntime, errorCodes: number[] = []) => {
      const warn = runtime.warn;
      const printPrompt = runtime.printPrompt;
      runtime.warn = (code, text) => {
        runtime.hasWarned = true;
        // TLC's MP#printWarning fails on a warning -messagesAsErrors lists, even one whose output tla-ts holds back.
        if (errorCodes.includes(code)) throw new TlaWarningAsError(code, text);
        if (capturedLines) capturedLines.push({ kind: "warning", code, text });
        else warn(code, text);
      };
      runtime.printPrompt = (text, code) => {
        if (capturedLines) capturedLines.push(formatPrompt(runtime.isTool, text, code));
        else printPrompt(text, code);
      };
    },
    captureOutput: <Result>(innerEvaluate: () => Result) => {
      const outer = capturedLines;
      const lines: OutputLine[] = [];
      capturedLines = lines;
      try {
        return { result: innerEvaluate(), lines };
      } finally {
        capturedLines = outer;
      }
    },
    getCapturedLines: () => capturedLines,
  };
};

export interface TraceSpecOutput {
  kind: "trace-spec";
  text: string;
}

export const createTraceSpecWriter = (
  traceSpec: TraceSpecOptions | undefined,
  specName: string,
  config: ModelConfig,
  environment: Environment,
) =>
  traceSpec &&
  ((states: Record<string, string>[], loopStart: number | undefined) =>
    writeTraceSpec({
      module: traceSpec.module,
      specName,
      rawConstants: config.rawConstants,
      states,
      loopStart,
      modelValues: getModelValues(),
      isDefined: (name) => environment.rootKeys.has(name),
    }));

export const getModelConfig = (options: Pick<CheckOptions, "config" | "version">) =>
  typeof options.config === "string"
    ? parseConfig(options.config, options.version)
    : options.config;

export const prepareSearch = (options: CheckOptions, configStrings: string[]) => {
  const config = getModelConfig(options);
  const created = createCheckEnvironment(config, options, options.onPrint ?? console.log);
  const specification = created.specification;
  reportStartup(specification, config, options.onProgress);
  const environment = getCoverageEnvironment(specification.environment, options.coverage);
  const coverage = environment.coverage;
  let description: SpecDescription | undefined;
  const getDescription = () =>
    (description ??= getSpecDescription(
      config,
      environment,
      specification.instanceActions,
      configStrings,
    ));
  environment.runtime.getSpecification = () =>
    getSpecificationValue(getDescription(), config, environment);
  const search = createSearch(
    config,
    environment,
    created,
    options.onProgress,
    specification.moduleOperators,
    specification.linkTraceOperator,
  );
  const getCoverage = () =>
    coverage && getCoverageReport(coverage, environment, search.getTlcOrder());
  return {
    config,
    specification,
    environment,
    search,
    getDescription,
    getCoverage,
    getTraceSpec: createTraceSpecWriter(
      options.traceSpec,
      specification.rootName,
      config,
      environment,
    ),
  };
};

export interface CoveredAction extends SpecAction {
  node: number;
}

export const STOP_WALK = new Error("The walk stopped");

export const addActionCoverage = (
  coverage: Coverage,
  environment: Environment,
  description: SpecDescription,
) => {
  const addRelations = (kind: "init" | "next", actions: SpecAction[]) =>
    actions.map((action): CoveredAction => ({
      ...action,
      node: addCoverageRelation(
        coverage,
        kind,
        getCoverageLabel(action.name, action.expression, environment, action.head, action.body),
        action.expression,
        action.scope,
      ),
    }));
  const inits = addRelations("init", description.inits);
  const actions = addRelations("next", description.actions);
  // TLC's Spec#getPrimedLocs walks the next-state relation, not its split actions, so it skips the body of a RECURSIVE operator that an action applies.
  buildCoverage(coverage, environment, getPrimedRanges(description.nextRelations, environment));
  return { inits, actions };
};

export const collectInitialStates = (
  spec: Specification,
  environment: Environment,
  replayInits: SpecAction[] | undefined,
): State[] => {
  const generated: State[] = [];
  const addGenerated = (state: State) => {
    if (generated.length === getSetBound()) throw new TlaTooManyStatesError();
    generated.push(state);
    return false;
  };
  const init = spec.init;
  if (replayInits) {
    replayInitialStates(replayInits, environment, addGenerated, (partial) =>
      addGenerated([...partial]),
    );
  } else if (init) {
    forEachInitialState(
      init,
      environment,
      addGenerated,
      spec.scope,
      spec.initPredicates,
      addGenerated,
    );
  }
  return generated;
};

export const walkCoveredSuccessors = (
  coverage: Coverage,
  action: CoveredAction,
  state: Value[],
  environment: Environment,
  onState: (successor: Value[]) => void,
  onIncomplete = (partial: State, name: string | undefined): void => {
    throw createIncompleteSuccessorError(partial, name, environment);
  },
  generator?: SuccessorGenerator,
) =>
  walkSuccessors(
    action,
    action.node,
    state,
    environment,
    (successor) => {
      coverage.primary[action.node]++;
      onState(successor);
    },
    (partial) => {
      coverage.primary[action.node]++;
      onIncomplete(partial, action.name);
      return true;
    },
    generator,
  );

export const reportAssumptionViolation = (
  assumptions: Assumption[],
  environment: Environment,
  message: (code: number, text: string, toolText: string) => void,
) => {
  const assumption = findAssumptionViolation(assumptions, environment);
  if (!assumption) return undefined;
  if (assumption.message === undefined) {
    const text = `Assumption ${assumption.name} is false.`;
    message(MESSAGE_CODE.assumptionFalse, text, text);
    return EXIT_STATUS.assumptionViolation;
  }
  const text = `Evaluating assumption ${assumption.name} failed.\n${assumption.message}`;
  message(
    MESSAGE_CODE.assumptionEvaluationError,
    text,
    formatInnerMessage(MESSAGE_CODE.assumptionEvaluationError, text, true),
  );
  return EXIT_STATUS.assumptionViolation;
};

export const reportPostconditionViolation = (
  search: Search,
  print: (text: string) => void,
  message: (code: number, text: string, toolText: string) => void,
) => {
  const postcondition = search.findPostconditionViolation();
  if (!postcondition) return undefined;
  if (postcondition.counts !== undefined) print(postcondition.counts);
  message(
    postcondition.code,
    postcondition.message,
    formatInnerMessage(postcondition.code, postcondition.message, true),
  );
  return postcondition;
};

export const createMissingOperatorError = (operator: ModuleOperator) =>
  setExitCode(
    new TlaEvaluationError(
      `${UNEXPECTED_EXCEPTION}Could not find operator: ${operator.operator} in module: ${operator.module}`,
    ),
    EXIT_STATUS.error,
  );

export const createSearch = (
  config: ModelConfig,
  environment: Environment,
  created: ReturnType<typeof createCheckEnvironment>,
  onProgress: CheckOptions["onProgress"],
  moduleOperators: ResolvedModuleOperator[],
  linkTraceOperator?: () => ResolvedModuleOperator,
): Search => {
  const getVariableOrder = () =>
    environment.variables.length <= 1
      ? [...environment.variables]
      : created.order.getDeclarationOrder("variable");
  const runtimeInvariants = created.specification.runtimeInvariants;
  const instanceActions = created.specification.instanceActions;
  const getOperatorKey = (operator: ResolvedModuleOperator) => {
    if (operator.key === undefined) throw createMissingOperatorError(operator);
    return { name: operator.operator, key: operator.key };
  };
  const getModuleOperators = (kind: ResolvedModuleOperator["kind"]) =>
    moduleOperators.filter((operator) => operator.kind === kind).map(getOperatorKey);
  const configInvariants = getNamedExpressions("invariant", config.invariants, environment);
  const spec = getSpecification(config, environment, getVariableOrder, onProgress);
  const properties = getProperties(config, environment, onProgress);
  const live = config.properties[0];
  const liveRange =
    live && getDefinition(getRootKey(live, environment), environment)?.location.range;
  const specName = config.specification;
  const specRange =
    specName && getDefinition(getRootKey(specName, environment), environment)?.location.range;
  if (spec.isPropertyFairness && liveRange && specRange) {
    onProgress?.({
      kind: "warning",
      code: MESSAGE_CODE.fairnessTautology,
      text: `Implied-temporal checking is a tautology.\nThe temporal formula ${live} at ${formatRange(liveRange)} equals\nthe fairness constraints of the behavior specification ${specName} at ${formatRange(specRange)}.\nTherefore, checking whether ${specName} => ${live} using TLC will never result in a violation of ${live}.`,
    });
  }
  const checkedInvariants = getStateChecks(
    [...configInvariants, ...properties.invariants],
    environment,
  );
  const isCheckingBehaviors =
    checkedInvariants.length > 0 ||
    properties.actionProperties.length > 0 ||
    properties.liveness.length > 0;
  if (
    spec.init === undefined &&
    (isCheckingBehaviors ||
      properties.initialPredicates.length > 0 ||
      environment.variables.length > 0)
  ) {
    throw new TlaConfigError(
      environment.runtime.version === "1.7.4"
        ? MISSING_INIT_174
        : "The configuration file did not specify the initial state predicate.",
    );
  }
  if (spec.next === undefined && isCheckingBehaviors) {
    throw new TlaConfigError("The configuration file did not specify the next state predicate.");
  }
  const runtimeChecks = getStateChecks(
    runtimeInvariants.map((invariant) => {
      const key = getRootKey(invariant.name, environment);
      const definition = getDefinition(key, environment);
      return {
        name: invariant.name,
        expression: definition?.kind === "Operator" ? definition.body : createIdentifier(key),
        scope: undefined,
      };
    }),
    environment,
  );
  const invariants = [...checkedInvariants, ...runtimeChecks];
  // Deviation from TLC: SpecProcessor#processConstraints and #processActionConstraints make a constraint's body hold its OpDefNode, so a literal body, one a [Mod] value gives or one a substituted name reaches, throws a ClassCastException.
  const namedConstraints = getNamedExpressions(
    "constraint",
    [...config.constraints, ...getModuleOperators("constraint").map((operator) => operator.name)],
    environment,
  );
  const constraints = getStateChecks(namedConstraints, environment);
  const actionConstraints = getNamedExpressions(
    "action constraint",
    config.actionConstraints,
    environment,
  );
  const coverage = environment.coverage;
  const getCoveredChecks = (
    kind: CoverageKind,
    items: NamedExpression[],
    isDefined = true,
  ): CoveredCheck[] => {
    if (!coverage) return [];
    return items.map((item) => {
      const expression = isDefined ? getPredicate(item.expression, environment) : item.expression;
      const rootKey = isDefined ? getRootKey(item.name, environment) : undefined;
      // Action#getDeclaration locates a name an unnamed INSTANCE brings in at the INSTANCE, where SANY builds the root module's OpDefNode.
      const instanceAction =
        rootKey === undefined
          ? undefined
          : instanceActions.get(environment.substitutions.get(rootKey) ?? rootKey);
      const label = instanceAction
        ? getCoverageLabel(
            instanceAction.name,
            expression,
            environment,
            instanceAction.head,
            instanceAction.body,
          )
        : getCoverageLabel(isDefined ? item.name : undefined, expression, environment);
      const node = addCoverageRelation(coverage, kind, label, expression, item.scope);
      return { expression, scope: item.scope, node };
    });
  };
  const coveredInvariants = [
    ...getCoveredChecks("invariant", configInvariants),
    ...getCoveredChecks("invariant", properties.invariants, false),
  ];
  // Deviation from TLC: CostModelCreator replaces the tool object of a constraint's definition with an Action, so under -coverage TLC reports any other use of the operator as undefined, and crashes on the cast when one operator is both kinds of constraint.
  const coveredActionConstraints = getCoveredChecks("constraint", actionConstraints);
  const coveredConstraints = getCoveredChecks("constraint", namedConstraints);
  const coveredInitialPredicates = getCoveredChecks("implied", properties.initialPredicates, false);
  const coveredActionProperties = getCoveredChecks("implied", properties.actionProperties, false);
  const evaluateCovered = (
    covered: Coverage,
    check: CoveredCheck,
    state: State,
    next: State | undefined,
  ) =>
    runAtCoverageNode(covered, check.node, () =>
      evaluate(check.expression, getContext(environment, state, next, check.scope)),
    );
  const holdsReplayed = (
    covered: CoveredCheck | undefined,
    expression: Expression,
    context: Context,
  ) =>
    coverage && covered
      ? runAtCoverageNode(coverage, covered.node, () => holdsLikeTlc(covered.expression, context))
      : holdsLikeTlc(expression, context);
  const holdsConstraint = (
    covered: CoveredCheck | undefined,
    expression: Expression,
    context: Context,
  ) => {
    const isHeld = holdsReplayed(covered, expression, context);
    if (coverage && covered) (isHeld ? coverage.secondary : coverage.primary)[covered.node]++;
    return isHeld;
  };
  const isInReplayedModel = (state: Value[], next: State, tracing: Environment) => {
    const isStateInModel = constraints.every((constraint, index) =>
      holdsConstraint(
        coveredConstraints[index],
        constraint.expression,
        getContext(tracing, next, undefined, constraint.scope),
      ),
    );
    if (!isStateInModel) return false;
    trackPossible(statePossible, runtime, getContext(tracing, next, undefined));
    const isInModel = actionConstraints.every((constraint, index) =>
      holdsConstraint(
        coveredActionConstraints[index],
        constraint.expression,
        getContext(tracing, state, next, constraint.scope),
      ),
    );
    if (isInModel) trackPossible(actionPossible, runtime, getContext(tracing, state, next));
    return isInModel;
  };
  const satisfiesCovered = (checks: CoveredCheck[], state: State, next?: State) => {
    if (!coverage) return undefined;
    for (let index = 0; index < checks.length; index++) {
      const check = checks[index];
      const value = evaluateCovered(coverage, check, state, next);
      if (typeof value !== "boolean") return undefined;
      if (!value) {
        coverage.primary[check.node]++;
        return false;
      }
      coverage.secondary[check.node]++;
    }
    return true;
  };
  if (config.rlReward !== undefined) getConfigOperator("rlreward", config.rlReward, environment);
  const reward =
    config.rlReward === undefined
      ? undefined
      : createIdentifier(getRootKey(config.rlReward, environment));
  const periodic =
    config.periodic === undefined
      ? undefined
      : getOperatorDefinition(getConfigOperator("periodic", config.periodic, environment)).body;
  const possible = getPossiblePredicates(config.possible, environment);
  const viewDefinition =
    config.view === undefined
      ? undefined
      : getConfigDefinition("view function", config.view, environment);
  const viewName = config.view ?? getModuleOperators("view")[0]?.name;
  const view = viewName === undefined ? undefined : createNamedIdentifier(viewName, environment);
  const symmetryGroup =
    config.symmetry === undefined
      ? undefined
      : getSymmetryGroup(config.symmetry, environment, config.substitutions);
  const isActionPossible = (item: NamedExpression) =>
    getSanyLevel(item.expression, undefined, environment) >= ACTION_LEVEL;
  const statePossible = possible.filter((item) => !isActionPossible(item));
  const actionPossible = possible.filter(isActionPossible);
  const runtime = environment.runtime;
  let tlcOrder: number[] | undefined;
  const getTlcOrder = () => {
    if (tlcOrder) return tlcOrder;
    const positions = new Map(getVariableOrder().map((name, position) => [name, position]));
    const getTlcPosition = (index: number) =>
      positions.get(environment.variables[index]) ?? environment.variables.length;
    tlcOrder = environment.variables
      .map((_variable, index) => index)
      .sort((left, right) => getTlcPosition(left) - getTlcPosition(right));
    return tlcOrder;
  };
  const getViewValue = (expression: Expression, state: State, viewEnvironment = environment) =>
    evaluate(expression, getContext(viewEnvironment, state, undefined));
  const getRepresentativeState = (state: Value[]) => {
    const representative =
      symmetryGroup === undefined ? state : getRepresentative(state, symmetryGroup, getTlcOrder());
    // TLC's TLCStateMut#fingerPrint deep-normalizes a state after it permutes it and before it evaluates the view.
    if (view !== undefined)
      for (let index = 0; index < state.length; index++) normalizeDeeply(state[index]);
    return representative;
  };
  const getViewState = (state: Value[], viewEnvironment = environment) => {
    const representative = getRepresentativeState(state);
    return view === undefined
      ? representative
      : [getViewValue(view.expression, representative, viewEnvironment)];
  };
  const getViewFingerprint = (viewState: Value[]) =>
    getTlcFingerprint(
      view === undefined ? getTlcOrder().map((index) => viewState[index]) : viewState,
    );
  const getTlcStateFingerprint = (state: Value[], viewEnvironment = environment) =>
    getViewFingerprint(getViewState(state, viewEnvironment));
  const findFailedInitialPredicate = (state: Value[], isCounted = true) =>
    properties.initialPredicates.find((predicate, index) => {
      const value =
        isCounted && coverage
          ? evaluateCovered(coverage, coveredInitialPredicates[index], state, undefined)
          : undefined;
      return typeof value === "boolean"
        ? !value
        : !holdsLikeTlc(
            predicate.expression,
            getContext(environment, state, undefined, predicate.scope),
          );
    });
  const isViolated = (index: number, state: Value[], parent: InvariantParent) => {
    const invariant = invariants[index];
    const checkedParent = parent === "unchecked" ? undefined : parent;
    try {
      if (coverage && index < coveredInvariants.length) {
        const value = evaluateCovered(coverage, coveredInvariants[index], state, undefined);
        if (typeof value === "boolean") return !value;
        if (
          invariant.conjuncts.length === 1 &&
          invariant.conjuncts[0].expression === invariant.expression
        )
          throw new TlaEvaluationError(
            getExpectedValue("boolean", invariant.expression, environment),
          );
      }
      for (let position = 0; position < invariant.conjuncts.length; position++) {
        const conjunct = invariant.conjuncts[position];
        if (isUnchangedFor(conjunct, state, checkedParent)) continue;
        const context = getContext(environment, state, undefined, invariant.scope);
        const membership = conjunct.membership;
        const isHeld =
          checkedParent && membership
            ? isUpdatedElementOf(
                state[membership.variable],
                checkedParent[membership.variable],
                evaluate(membership.set, context),
              )
            : holdsLikeTlc(conjunct.expression, context, invariant.expression);
        if (!isHeld) return true;
      }
      return false;
    } catch (error) {
      if (!parent) throw error;
      throw withHeadline(
        setExitCode(error, EXIT_STATUS.safetyEvaluationFailure),
        MESSAGE_CODE.invariantEvaluationFailed,
        `Evaluating invariant ${invariant.name} failed.`,
      );
    }
  };
  const isFingerprintedLikeTlc = hasWideString(config, environment);
  runtime.getFingerprint = getTlcStateFingerprint;
  const findUnwitnessedPossible = () => {
    const totals = getPossibleTotals(runtime);
    const unwitnessed = possible.find((item) => !totals.get(item.name));
    if (!unwitnessed) return undefined;
    const key = getRootKey(unwitnessed.name, environment);
    const range = getBodyRange(key, environment);
    const location = range ? ` at ${formatRange(range)}` : "";
    // TLC names the definition a <- substitutes for the predicate, not the configured name.
    const name = getDefinition(key, environment)?.name ?? unwitnessed.name;
    return {
      name: unwitnessed.name,
      code: MESSAGE_CODE.possibleUnwitnessed,
      message: `The _POSSIBLE predicate ${name}${location} was never witnessed.\nOthers may be unwitnessed too; only witnessed predicates appear with a\nnon-zero count in the record printed above.\nSee https://explain.tlapl.us/possible-conditions for additional details.`,
      counts: prettyPrintT(formatValue(getPossibleCounts(runtime), true), runtime.hasUserFile),
    };
  };
  // Deviation from TLC: a tuple VIEW prints as a state only when its elements are distinct variables, since TLC mislabels <<y, x>> and <<x + 1>>.
  const viewElements = viewDefinition?.body.kind === "Tuple" ? viewDefinition.body.elements : [];
  const viewNames = viewElements.flatMap((element) =>
    element.kind === "Identifier" && environment.variables.includes(element.name)
      ? [element.name]
      : [],
  );
  const isStateView =
    viewDefinition?.body.kind === "Tuple" &&
    viewNames.length === viewElements.length &&
    new Set(viewNames).size === viewNames.length;
  const getPrintedViewValue = (expression: Expression, state: State, level: number | undefined) => {
    if (level === undefined) return getViewValue(expression, state);
    const searchLevel = runtime.getLevel;
    runtime.getLevel = () => level;
    try {
      return getViewValue(expression, state);
    } finally {
      runtime.getLevel = searchLevel;
    }
  };
  const getViewText = (expression: Expression, state: State, level: number | undefined) => {
    const indexes = getTlcOrder().filter((index) =>
      viewNames.includes(environment.variables[index]),
    );
    const values = indexes.map((index) => state[index]);
    return isStateView && values.every((value) => value !== undefined)
      ? values
          .map(
            (value, position) =>
              `/\\ ${environment.variables[indexes[position]]} = ${prettyPrint(formatValue(value))}\n`,
          )
          .join("")
      : prettyPrint(formatValue(getPrintedViewValue(expression, state, level)));
  };
  const toRecord = (state: State): Record<string, Value> => {
    const record = Object.fromEntries(
      getTlcOrder().map((index) => [
        environment.variables[index],
        state[index] ?? createModelValue("null"),
      ]),
    );
    return view === undefined
      ? record
      : setViewText(record, (level) => getViewText(view.expression, state, level));
  };
  runtime.toRecord = toRecord;
  const getAliasRecord = (
    alias: string,
    state: State,
    next: State | undefined,
  ): Record<string, Value> | undefined => {
    try {
      getConfigDefinition("alias", alias, environment);
      const value = evaluate(
        createIdentifier(getRootKey(alias, environment)),
        getContext(environment, state, next),
      );
      const record = toAliasRecord(value);
      return record === undefined ? undefined : setAliasName(record, alias);
    } catch (error) {
      if (!(error instanceof TlaConfigError || error instanceof TlaEvaluationError)) throw error;
      return {
        ...toRecord(state),
        [ALIAS_EVAL_ERROR]: formatNestedMessage(error.message, runtime.isTool),
      };
    }
  };
  const evaluateAlias: Search["evaluateAlias"] = (alias, state, next) => {
    const record = getAliasRecord(alias, state, next);
    return record ? setAliasedState(record, () => toRecord(state)) : toRecord(state);
  };
  const scopeExpressions = getScopeExpressions(spec.scope);
  const isStartupValueReplayed = hasReplayedStartupValue(environment);
  return {
    properties,
    spec,
    toRecord,
    evaluateAlias,
    getGraphState: (state, fingerprint, level) => ({
      fingerprint: BigInt.asIntN(64, fingerprint),
      level,
      getRecord: () => toRecord(state),
      getAlias: () =>
        config.alias === undefined ? undefined : getAliasRecord(config.alias, state, undefined),
      getView: () => (view === undefined ? undefined : getViewValue(view.expression, state)),
    }),
    isSymmetric: symmetryGroup !== undefined,
    // TLC's TLCStateMut#fingerPrint permutes a state before it sorts it, and typed model values make the order show in which comparison throws.
    isFingerprintedFirst: symmetryGroup !== undefined && hasTypedModelValues(),
    isViewed: view !== undefined,
    isConstrained: constraints.length > 0 || actionConstraints.length > 0,
    isLookupPure:
      constraints.length === 0 &&
      actionConstraints.length === 0 &&
      possible.length === 0 &&
      properties.actionProperties.length === 0 &&
      view === undefined &&
      symmetryGroup === undefined &&
      !isFingerprintedLikeTlc,
    isNextReplayed:
      spec.next !== undefined &&
      (scopeExpressions === undefined ||
        isStartupValueReplayed ||
        isExpressionImpure([spec.next, ...scopeExpressions], environment, "replayed")),
    isTraceRebuildShown:
      scopeExpressions === undefined ||
      isExpressionImpure(
        [
          ...(spec.init ? [spec.init] : []),
          ...(spec.next ? [spec.next] : []),
          ...(view ? [view.expression] : []),
          ...scopeExpressions,
        ],
        environment,
        "replayed",
      ),
    isTraceEffectFree:
      scopeExpressions !== undefined &&
      !isExpressionImpure(
        [
          ...(spec.init ? [spec.init] : []),
          ...(spec.next ? [spec.next] : []),
          ...(view ? [view.expression] : []),
          ...scopeExpressions,
        ],
        environment,
        "nonPrintEffect",
      ),
    isViewTraced:
      view !== undefined && isExpressionImpure([view.expression], environment, "traced"),
    isViewPure: view === undefined || !isExpressionImpure([view.expression], environment, "any"),
    isImpure: () => {
      const checkScopes = [
        ...invariants,
        ...constraints,
        ...actionConstraints,
        ...properties.initialPredicates,
        ...properties.actionProperties,
      ].map((check) => getScopeExpressions(check.scope));
      return scopeExpressions === undefined ||
        checkScopes.some((expressions) => expressions === undefined)
        ? isImpure(environment)
        : [...environment.facts.ids.keys()].some(
            (definition) =>
              hasStartupValue(definition, environment) &&
              isImpureDefinition(definition, environment),
          ) ||
            isExpressionImpure(
              [
                ...(spec.init ? [spec.init] : []),
                ...(spec.next ? [spec.next] : []),
                ...invariants.map((invariant) => invariant.expression),
                ...constraints.map((constraint) => constraint.expression),
                ...actionConstraints.map((constraint) => constraint.expression),
                ...properties.initialPredicates.map((predicate) => predicate.expression),
                ...properties.actionProperties.flatMap((property) => [
                  property.action,
                  property.subscript,
                ]),
                ...scopeExpressions,
                ...checkScopes.flatMap((expressions) => expressions ?? []),
              ],
              environment,
              "any",
            );
    },
    getTypedChecks: (liveness) => {
      const isInterpreted =
        coverage !== undefined ||
        possible.length > 0 ||
        config.periodic !== undefined ||
        [...invariants, ...constraints, ...actionConstraints].some(
          (check) => check.scope !== undefined,
        ) ||
        properties.actionProperties.some(
          (property) => getScopeExpressions(property.scope) === undefined,
        ) ||
        (properties.liveness.length > 0 && (liveness === undefined || view !== undefined));
      if (isInterpreted || spec.init === undefined || spec.next === undefined) return undefined;
      const invariantExpressions = invariants.map((invariant) => invariant.expression);
      const constraintExpressions = constraints.map((constraint) => constraint.expression);
      const actionConstraintExpressions = actionConstraints.map(
        (constraint) => constraint.expression,
      );
      const initialExpressions = properties.initialPredicates.map(
        (predicate) => predicate.expression,
      );
      const hasReplayedEffects =
        isStartupValueReplayed ||
        (scopeExpressions === undefined
          ? hasReplayedDefinition(environment)
          : hasReplayedConstant(environment) ||
            isExpressionImpure(
              [
                spec.init,
                spec.next,
                ...invariantExpressions,
                ...constraintExpressions,
                ...actionConstraintExpressions,
                ...initialExpressions,
                ...properties.actionProperties.flatMap((property) => [
                  property.action,
                  property.subscript,
                  ...(getScopeExpressions(property.scope) ?? []),
                ]),
                ...(view ? [view.expression] : []),
                ...scopeExpressions,
                ...getLiveExpressions(liveness ?? []),
              ],
              environment,
              "replayed",
            ));
      return hasReplayedEffects || symmetryGroup?.some((images) => !isPermutation(images))
        ? undefined
        : {
            init: spec.init,
            initPredicates: spec.initPredicates,
            next: spec.next,
            scope: spec.scope,
            invariants: invariantExpressions,
            constraints: constraintExpressions,
            actionConstraints: actionConstraintExpressions,
            holdsInitialPredicates:
              properties.initialPredicates.length === 0
                ? undefined
                : (state: Value[]) => findFailedInitialPredicate(state) === undefined,
            actionProperties: properties.actionProperties,
            symmetry: symmetryGroup,
            view: view?.expression,
            variableOrder: getTlcOrder(),
            liveness,
          };
    },
    getTlcOrder,
    getStoredFingerprints: (states, fingerprintStates) => {
      if (view !== undefined || isFingerprintedLikeTlc) {
        return BigInt64Array.from(states, (state) => getTlcStateFingerprint(state));
      }
      return getTlcFingerprints(fingerprintStates, getTlcOrder());
    },
    getFingerprintState: (state, viewEnvironment) =>
      isFingerprintedLikeTlc
        ? [String(getTlcStateFingerprint(state, viewEnvironment))]
        : getViewState(state, viewEnvironment),
    getViewState,
    getViewFingerprint,
    toTlcFingerprint: (fingerprintState) =>
      isFingerprintedLikeTlc
        ? BigInt(String(fingerprintState[0]))
        : getViewFingerprint(fingerprintState),
    findViolatedInvariant: (state, parent) => {
      for (let index = 0; index < invariants.length; index++) {
        if (isViolated(index, state, parent)) return invariants[index];
      }
      return undefined;
    },
    forEachViolatedInvariant: (state, onViolated) => {
      for (let index = 0; index < invariants.length; index++) {
        if (isViolated(index, state, undefined)) onViolated(invariants[index]);
      }
    },
    checkReplayedInitialState: (state, tracing, addFingerprint, onViolated) => {
      const holdsIn = (
        covered: CoveredCheck | undefined,
        expression: Expression,
        scope: Scope | undefined,
      ) => holdsReplayed(covered, expression, getContext(tracing, state, undefined, scope));
      const isInModel = constraints.every((constraint, index) =>
        holdsConstraint(
          coveredConstraints[index],
          constraint.expression,
          getContext(tracing, state, undefined, constraint.scope),
        ),
      );
      if (isInModel) {
        trackPossible(statePossible, runtime, getContext(tracing, state, undefined));
        addFingerprint();
      }
      for (let index = 0; index < invariants.length; index++) {
        const invariant = invariants[index];
        if (holdsIn(coveredInvariants[index], invariant.expression, invariant.scope)) continue;
        onViolated({ status: "invariant-violation", name: invariant.name });
      }
      const predicate = properties.initialPredicates.find(
        (check, index) => !holdsIn(coveredInitialPredicates[index], check.expression, check.scope),
      );
      if (predicate) onViolated({ status: "liveness-violation", name: predicate.name });
    },
    isInReplayedModel,
    checkReplayedSuccessor: (state, next, tracing, addFingerprint, isGoingOnAfter) => {
      const isInModel = isInReplayedModel(state, next, tracing);
      // TLC checks the invariants of a successor it has not seen, even outside the model.
      const isUnseen = isInModel ? addFingerprint() : true;
      const invariant = isUnseen
        ? invariants.find(
            (predicate, index) =>
              !holdsReplayed(
                coveredInvariants[index],
                predicate.expression,
                getContext(tracing, next, undefined, predicate.scope),
              ),
          )
        : undefined;
      if (invariant && !isGoingOnAfter({ status: "invariant-violation", name: invariant.name })) {
        return false;
      }
      const property = properties.actionProperties.find(
        (candidate, index) =>
          !holdsReplayed(
            coveredActionProperties[index],
            candidate.expression,
            getContext(tracing, state, next, candidate.scope),
          ),
      );
      return !property || isGoingOnAfter({ status: "liveness-violation", name: property.name });
    },
    satisfiesConstraints: (state, parent) => {
      const covered = satisfiesCovered(coveredConstraints, state);
      if (covered !== undefined) return covered;
      for (let index = 0; index < constraints.length; index++) {
        const constraint = constraints[index];
        for (let position = 0; position < constraint.conjuncts.length; position++) {
          const conjunct = constraint.conjuncts[position];
          if (isUnchangedFor(conjunct, state, parent)) continue;
          if (
            !holdsLikeTlc(
              conjunct.expression,
              getContext(environment, state, undefined),
              constraint.expression,
            )
          )
            return false;
        }
      }
      return true;
    },
    findFailedInitialPredicate,
    findViolatedActionProperty: (state, next) => {
      for (let index = 0; index < properties.actionProperties.length; index++) {
        const property = properties.actionProperties[index];
        try {
          const covered =
            coverage && evaluateCovered(coverage, coveredActionProperties[index], state, next);
          if (covered === false) return property;
          if (covered === true) continue;
          const value = evaluate(
            property.action,
            getContext(environment, state, next, property.scope),
          );
          if (typeof value !== "boolean")
            throw new TlaEvaluationError(
              `Attempted to evaluate an expression of form [A]_e, but A was not a boolean.\n${describeRange(property.box)}`,
            );
          if (
            !value &&
            !holds(
              property.unchanged,
              getContext(environment, state, next, property.scope),
              "a subscript",
            )
          )
            return property;
        } catch (error) {
          throw withHeadline(
            setExitCode(error, EXIT_STATUS.livenessViolation),
            MESSAGE_CODE.actionPropertyEvaluationFailed,
            `Evaluating action property ${property.name} failed.`,
          );
        }
      }
      return undefined;
    },
    satisfiesActionConstraints: (state, next) => {
      const covered = satisfiesCovered(coveredActionConstraints, state, next);
      if (covered !== undefined) return covered;
      for (let index = 0; index < actionConstraints.length; index++) {
        if (
          !holdsLikeTlc(actionConstraints[index].expression, getContext(environment, state, next))
        )
          return false;
      }
      return true;
    },
    getExcludingConstraints: (state, next) =>
      [
        ...constraints.filter(
          (constraint, index) =>
            !holdsConstraint(
              coveredConstraints[index],
              constraint.expression,
              getContext(environment, next, undefined),
            ),
        ),
        ...actionConstraints.filter(
          (constraint, index) =>
            !holdsConstraint(
              coveredActionConstraints[index],
              constraint.expression,
              getContext(environment, state, next),
            ),
        ),
      ].map((constraint) => {
        const range = getBodyRange(getRootKey(constraint.name, environment), environment);
        return range ? formatRange(range) : constraint.name;
      }),
    trackStatePossible:
      statePossible.length === 0
        ? ignorePossible
        : (state) =>
            trackPossible(statePossible, runtime, getContext(environment, state, undefined)),
    trackActionPossible:
      actionPossible.length === 0
        ? ignorePossible
        : (state, next) =>
            trackPossible(actionPossible, runtime, getContext(environment, state, next)),
    findUnwitnessedPossible,
    getReward: (state, next, fallback) => {
      if (reward === undefined) return fallback;
      const value = evaluate(reward, getContext(environment, state, next));
      if (typeof value !== "number") {
        throw new TlaEvaluationError(getExpectedValue("integer", reward, environment));
      }
      return value;
    },
    findFalsePeriodic: () =>
      periodic !== undefined &&
      isEqualLikeTlc(false, evaluate(periodic, getContext(environment, PERIODIC_STATE, undefined)))
        ? periodic
        : undefined,
    findPostconditionViolation: (isAfterViolation = false) => {
      const modulePostconditions = getModuleOperators("postcondition");
      const rejection = config.postconditions
        .map((name) => {
          const key = environment.rootKeys.get(name);
          const definition =
            key === undefined ? undefined : getConfigNameDefinition(key, environment);
          if (
            key !== undefined &&
            (environment.constants.has(key) || getBuiltin(key, environment))
          ) {
            return `The post condition ${name} cannot be a constant.`;
          }
          if (!definition) {
            return `The post condition ${name} specified in the configuration file\nis not defined in the specification.`;
          }
          if (definition.kind === "Operator" && definition.params.length > 0) {
            return `TLC requires post condition not to take any argument, but one was given: ${name}`;
          }
          const isConstant =
            !hasBodyValue(definition, environment) && hasStartupValue(definition, environment);
          return isConstant ? `The post condition ${name} cannot be a constant.` : undefined;
        })
        .find((message) => message !== undefined);
      // Deviation from TLC: Tool#checkPostConditionWithContext looks the postconditions up outside its try, so TLC reports a rejected one as an unexpected exception with exit 255 after the run and exit 1 after a liveness violation.
      if (rejection !== undefined) {
        if (isAfterViolation) return undefined;
        throw setExitCode(new TlaEvaluationError(rejection), EXIT_STATUS.configParseError);
      }
      const findViolation = (name: string, key: string) => {
        const definition = getDefinition(key, environment);
        const body = definition && getOperatorDefinition(definition).body;
        const failure = getConstantFailure(
          (context) => holdsLikeTlc(body ?? createIdentifier(key), context),
          environment,
        );
        if (!failure) return undefined;
        const range = getBodyRange(key, environment);
        const location = range
          ? ` at ${body?.kind === "Number" ? describeNode(body) : formatRange(range)}`
          : "";
        return failure.message === undefined
          ? {
              name,
              code: MESSAGE_CODE.postconditionFalse,
              message: `Postcondition ${name}${location} is false.`,
            }
          : {
              name,
              code: MESSAGE_CODE.postconditionFailed,
              message: `Evaluating postcondition ${name}${location} failed.\n${failure.message}`,
            };
      };
      const tracePostconditions =
        linkTraceOperator === undefined || environment.runtime.counterExample === undefined
          ? []
          : [getOperatorKey(linkTraceOperator())];
      for (const operator of [...modulePostconditions, ...tracePostconditions]) {
        const violation = findViolation(operator.name, operator.key);
        if (violation) return violation;
      }
      const unwitnessed = findUnwitnessedPossible();
      if (unwitnessed) return unwitnessed;
      for (const name of config.postconditions) {
        const violation = findViolation(name, getRootKey(name, environment));
        if (violation) return violation;
      }
      return undefined;
    },
  };
};

export const withNextStateExitCode = (error: unknown) =>
  error instanceof TlaModuleError ? setExitCode(error, error.exitCode) : error;
