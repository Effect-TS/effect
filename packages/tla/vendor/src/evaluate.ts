import { getBodyModule, getLazyStoredBody } from "./lazy-body";
import { CODE_KINDS } from "./typescript/spec/code-store";
import {
  getChildren,
  getExceptAtExpression,
  getFunctionConstruction,
  getReferencedName,
  hasSameSetAsPrevious,
  isAssumeProve,
  isLocallyResolved,
  isRecursiveConstruction,
  type Bound,
  type BoundPattern,
  type DecimalExpression,
  type Declaration,
  type Definition,
  type Expression,
  type FunctionConstructionExpression,
  type FunctionDefinition,
  type NumberExpression,
  type OperatorParam,
  type RecordField,
  type SourceLocation,
  type SourceRange,
  type TuplePattern,
} from "./ast";
import { getKindString } from "./builtins";
import {
  TlaInvariantError,
  isVirtualMachineError,
  TlaAssertionError,
  TlaConfigError,
  TlaEvaluationError,
  TlaOutOfMemoryError,
  TlaSetBoundError,
  TlaUnassignedError,
  TlaWarningAsError,
  TlaWithheldValueError,
  formatRange,
} from "./errors";
import { EXIT_STATUS, setExitCode } from "./exit-codes";
import {
  chargeContexts,
  chargeFunctionConstruction,
  chargeIsFinite,
  chargeRandomSubset,
  chargeSetOperation,
  chargeRandomSetOfSubsets,
  costCoverage,
  countArgumentTuple,
  countSelectorTuple,
  countCoverage,
  createBoundEnumerator,
  createFilterBaseEnumerator,
  enterFrames,
  exitFrames,
  getChargedBound,
  getCoverageFrames,
  getCoverageNode,
  getLazyValueNode,
  getSubstitutionNode,
  isChargedSubset,
  runAtCoverageNode,
  runInCoverageFrames,
  type ChargedEnumerator,
  type Coverage,
  type NextStateMode,
} from "./coverage";
import { resolveSynonym } from "./tlc/jar-data";
import { isEvalException, MESSAGE_CODE } from "./tlc/messages";
import type { InstanceLevels, LevelAnalyzer, OperatorLevels, SectionMember } from "./levels";
import { EMPTY_STATE, type CheckerRuntime } from "./runtime";
import {
  hasEffectfulDefinition,
  hasShownExcept,
  isActionLevel,
  isBodyVarying,
  isConstantLevel,
  isDefinitionStreamed,
  isDefinitionTlcEval,
  isDefinitionVarying,
  isEvaluatedAtStartup,
  isExpressionImpure,
  isImpureDefinition,
  isNonconstant,
  isPureStateOperator,
  isReevaluationShown,
  type DefinitionFacts,
} from "./dependencies";
import {
  contextualApplications,
  frameSubstitutions,
  isCalledCopy,
  substitutedExpressions,
  substitutionFrames,
  type BoundSubstitutions,
  type Substitution,
} from "./instances";
import { prettyPrint } from "./pretty-print";
import { combineSets } from "./set-operations";
import { getKeyName, untracedExpressions } from "./resolve";
import type { Runner } from "./successors";
import type { isElementOf } from "./values";
import {
  applyFunction,
  applyFunctionWith,
  describeMissingArgument,
  compareValues,
  copyExceptPath,
  combineFunctions,
  createFunction,
  addBoundedElement,
  createNonIntegerKeyError,
  forEachElement,
  isBeyondSetBound,
  createRecord,
  createConstructedFunction,
  createEnumeratedSet,
  createFunctionSet,
  createParametersOverflowError,
  createProductSet,
  createRecordSet,
  createUnion,
  createSortedSet,
  EMPTY_SET,
  createSortedFunction,
  createSortedRecord,
  createNormalizedSet,
  markSortedSet,
  createWrittenRecord,
  createTuple,
  formatValue,
  getParametersSize,
  getCardinality,
  getFieldSlots,
  getRecordShape,
  getShape,
  getDomainLikeTlc,
  getFunctionDomain,
  getIntervalElements,
  getIntervalSize,
  getLazySubsetAt,
  getLazySubsetCount,
  getLazySubsets,
  getStreamedElements,
  getValueNode,
  hasSetCost,
  isCostedSet,
  hasLazyPart,
  normalizeShallowly,
  getFunctionClass,
  getNormalizedSetElements,
  getSequenceElements,
  getSequenceLength,
  hasLazyKeys,
  hasObservedPass,
  hasTypedModelValues,
  isReceiverEqual,
  isFunctionValue,
  isOverriddenSet,
  isReducibleSet,
  isSetValue,
  isSettledValue,
  isTlcEnumerable,
  isTlcInteger,
  sortLikeFcnRcdValue,
  stringToUnits,
  TextUnits,
  toBoundTuple,
  toFiniteFunction,
  toFiniteSet,
  toFunctionRecord,
  updateFunction,
  valuesEqual,
  type FilteredSetValue,
  type CountedLazyFunctionValue,
  type LazyFunctionValue,
  type ObjectValue,
  type OperatorValue,
  type SetOperationValue,
  type SetValue,
  type Value,
  markNormalized,
  markStreamedSet,
  normalizeDeeply,
  rebaseLazyFunction,
  setTrace,
  someSubset,
  stopFirstAttempt,
} from "./values";
import type { TlcOrder } from "./tlc/order";
import type { RandomInterval } from "./tlc/random";
import type { TlcVersion } from "./tlc/version";
import { describeRange, describeNode, describeLocation } from "./describe-expression";
import { withRangeEnd } from "./source-location";

export type State = (Value | undefined)[];

export const isComplete = (partial: State): partial is Value[] => {
  for (let index = 0; index < partial.length; index++) {
    if (partial[index] === undefined) return false;
  }
  return true;
};

export interface Builtin {
  kind: "Builtin";
  name: string;
  arity: number;
  evaluate: (args: Value[], context?: Context) => Value;
  evaluateUnary: ((value: Value) => Value) | undefined;
  evaluateBinary: ((left: Value, right: Value) => Value) | undefined;
  isStateLevel?: boolean;
  isLevelConstant?: boolean;
  isActionLevel?: boolean;
  isLazy?: boolean;
  isReplacedBodyAnalyzed?: boolean;
  evaluateLazy?: (args: Expression[], context: Context) => Value;
  kept?: KeptEvaluation;
  evaluateValues?: (args: Value[], context: Context) => Value | undefined;
  signature?: string;
}

export interface KeptEvaluation {
  accepts: (first: Value) => boolean;
  evaluate: (first: Value, second: Value, context: Context) => Value;
}

export interface Closure {
  kind: "Closure";
  name: string;
  params: OperatorParam[];
  body: Expression;
  scope: Scope | undefined;
  site: CodeSite | undefined;
  definition?: Definition;
}

type Operator = Closure | Builtin | OperatorValue;

interface CodeSite {
  expression: Expression;
  evaluator: Evaluator | undefined;
  tail: TailStep | null | undefined;
}

const createCodeSite = (expression: Expression): CodeSite => ({
  expression,
  evaluator: undefined,
  tail: undefined,
});

// LazyValue#getCachedValue ignores TLC's KeepLazy, Init and Const flags.
export type EvalControl = "Clear" | "Enabled" | "Primed";

export type StartupDeferral = "deferred" | "withheld";

export interface Thunk {
  kind: "Thunk";
  expression: Expression;
  site: CodeSite | undefined;
  scope: Scope | undefined;
  state: State | undefined;
  next: State | undefined;
  control: EvalControl;
  cache: Value | undefined;
  isStreamed: boolean;
  isRebuilt: boolean;
  isUncached: boolean;
  isReleased: boolean;
  isNamed: boolean;
  code: ((context: Context) => Value) | undefined;
}

// Every binding of a kind has the same fields in the same order, so V8 sees one shape per kind.
interface ValueBinding {
  kind: "Value";
  value: Value;
  argument: Expression | undefined;
  isSelf: boolean;
}

type Binding = ValueBinding | Thunk | { kind: "Operator"; operator: Operator };

export type ArgumentBinding = ValueBinding | Thunk;

export interface OperatorHead {
  reads: HeadRead[];
  isTotal: boolean;
}

interface HeadRead {
  index: number;
  isKeptLazy: boolean;
}

export type StrictArgument = Value | ArgumentBinding;

export interface OperatorCode {
  call: (context: Context, ...bindings: ArgumentBinding[]) => Value;
  strict: (context: Context, ...args: StrictArgument[]) => Value;
  head: OperatorHead | undefined;
  isInterpreted: boolean;
}

export interface Scope {
  name: string;
  binding: Binding;
  parent: Scope | undefined;
}

interface ExpressionCompiler {
  getEntryCode: (expression: Expression, environment: Environment) => Evaluator;
  generateOperator: (
    closure: Closure,
    environment: Environment,
  ) => OperatorCode["strict"] | undefined;
  compileEnabled: (action: Expression) => Evaluator;
  getNativeOperatorCode: (
    closure: Closure,
    environment: Environment,
    interpreted: (context: Context, ...bindings: ArgumentBinding[]) => Value,
    generated: OperatorCode,
  ) => OperatorCode | undefined;
  getNativeOperatorCount: () => number;
  holdsComposition: (first: Expression, second: Expression, context: Context) => boolean;
}

export const DEFERRED_NONE = 0;
export const DEFERRED_PENDING = 1;
export const DEFERRED_WITHHELD = 2;

export class DeferredStartupTable {
  readonly states: Uint8Array;
  readonly ids: ReadonlyMap<Definition, number>;
  count = 0;
  private fallback: Map<Definition, StartupDeferral> | undefined;

  constructor(ids: ReadonlyMap<Definition, number>) {
    this.ids = ids;
    this.states = new Uint8Array(ids.size);
  }

  get size(): number {
    return this.count + (this.fallback?.size ?? 0);
  }

  get(definition: Definition): StartupDeferral | undefined {
    const id = this.ids.get(definition);
    if (id !== undefined) {
      const code = this.states[id];
      return code === DEFERRED_NONE
        ? undefined
        : code === DEFERRED_PENDING
          ? "deferred"
          : "withheld";
    }
    return this.fallback?.get(definition);
  }

  has(definition: Definition): boolean {
    const id = this.ids.get(definition);
    if (id !== undefined) return this.states[id] !== DEFERRED_NONE;
    return this.fallback?.has(definition) ?? false;
  }

  set(definition: Definition, value: StartupDeferral): this {
    const id = this.ids.get(definition);
    if (id !== undefined) {
      const prev = this.states[id];
      this.states[id] = value === "deferred" ? DEFERRED_PENDING : DEFERRED_WITHHELD;
      if (prev === DEFERRED_NONE) this.count++;
      return this;
    }
    this.fallback ??= new Map();
    this.fallback.set(definition, value);
    return this;
  }

  delete(definition: Definition): boolean {
    const id = this.ids.get(definition);
    if (id !== undefined) {
      if (this.states[id] === DEFERRED_NONE) return false;
      this.states[id] = DEFERRED_NONE;
      this.count--;
      return true;
    }
    return this.fallback?.delete(definition) ?? false;
  }
}

export interface Environment {
  runtime: CheckerRuntime;
  compiler: ExpressionCompiler;
  definitions: Map<string, Definition>;
  theorems: Map<string, SourceRange>;
  rootKeys: Pick<ReadonlyMap<string, string>, "get" | "has">;
  builtins: Map<string, Builtin>;
  replacedDefinitions: ReadonlyMap<string, Definition>;
  constants: Map<string, Value>;
  bodyValues: WeakMap<Expression, Value>;
  substitutions: Map<string, string>;
  overriddenOperatorConstants: Map<string, Declaration>;
  reevaluatedSubstitutes: Map<string, Definition>;
  instanceNames: Map<string, string>;
  standardAliasBodies: Set<Expression>;
  variables: string[];
  variableIndex: Map<string, number>;
  originalNames: ReadonlyMap<string, string>;
  variableLocations: SourceLocation[];
  facts: DefinitionFacts;
  narrowDefinitions: Pick<ReadonlySet<Definition>, "has"> & {
    readonly hasModule?: (moduleName: string) => boolean;
  };
  startupValues: (Value | undefined)[];
  preparedStartup: (ReadonlyMap<Definition, Value> | undefined)[];
  releaseExportInput?: (definition: Definition) => void;
  deferredStartup: DeferredStartupTable;
  startupErrors: (TlaAssertionError | undefined)[];
  tlcEvalValues: WeakMap<Expression, Value>;
  substitutedDefinitions: Set<Definition>;
  enabledSubstitutions: WeakSet<Expression>;
  boundSubstitutions: BoundSubstitutions;
  instanceParams: Set<OperatorParam>;
  evaluators: WeakMap<Expression, Evaluator>;
  entryEvaluators: WeakMap<Expression, Evaluator>;
  operatorCodes: WeakMap<Expression, OperatorCode>;
  definitionEvaluators: WeakMap<Definition, Evaluator>;
  levelBounds: WeakMap<Definition, number>;
  initRunners: WeakMap<Expression, Runner>;
  nextRunners: WeakMap<Expression, Runner>;
  getOperatorLevels: (name: string) => OperatorLevels | undefined;
  getPreparedLevels: (name: string) => OperatorLevels | undefined;
  sanyLevels: LevelAnalyzer;
  instances: InstanceLevels;
  recursiveSections: WeakMap<Definition, SectionMember[]>;
  runtimeModules: ReadonlySet<string>;
  getLetOrder: TlcOrder["getLetOrder"];
  definitionThunks: WeakSet<Thunk>;
  recursiveLetBodies: WeakSet<Expression>;
  keptLazyExpressions: WeakSet<Expression>;
  unchangedWrappers: WeakMap<Expression, Expression>;
  enabledUnchangedWrappers: WeakMap<Expression, Expression>;
  isCodeGenerationAllowed: boolean;
  programCodeCacheKey?: string;
  recordedStartupIds?: number[];
  callStack?: CallStack;
  coverage?: Coverage;
}

export interface CallStack {
  expressions: Expression[];
  isFrozen: boolean;
  isSourcing: boolean;
  sources: WeakMap<ObjectValue, Expression>;
  childExpressions: Expression[];
  childValues: Value[];
  childStart: number;
  failures: WeakMap<Error, Expression>;
  fingerprint?: FingerprintFailure;
}

export interface FingerprintFailure {
  sources: Expression[];
  reason: string;
}

const SOURCED_OPERATORS = new Set(["SUBSET", "UNION", "DOMAIN", "\\cup", "\\cap", "\\"]);

const SOURCED_KINDS = new Set<Expression["kind"]>([
  "SetEnumeration",
  "SetFilter",
  "SetMap",
  "Tuple",
  "FunctionSet",
  "Record",
  "RecordSet",
  "Product",
]);

const isSourced = (expression: Expression) =>
  SOURCED_KINDS.has(expression.kind) ||
  (expression.kind === "Apply" && SOURCED_OPERATORS.has(expression.operator));

const setSource = (callStack: CallStack, value: Value, expression: Expression) => {
  if (callStack.isSourcing && typeof value === "object" && value.kind !== "FilteredSet") {
    callStack.sources.set(value, expression);
  }
};

const getChildValue = (callStack: CallStack, child: Expression) => {
  for (let index = callStack.childExpressions.length - 1; index >= callStack.childStart; index--) {
    if (callStack.childExpressions[index] === child) return callStack.childValues[index];
  }
  return undefined;
};

const getReceiver = (expression: Expression, callStack: CallStack, scope: Scope | undefined) => {
  if (expression.kind === "FunctionApplication") {
    const applied = getChildValue(callStack, expression.function);
    return applied !== undefined && isFunctionValue(applied) ? expression.function : undefined;
  }
  if (expression.kind === "Except") return expression.function;
  if (expression.kind !== "Apply" || expression.args.length !== 2) return undefined;
  const binding = lookupScope(scope, expression.operator);
  const operator =
    binding?.kind === "Operator" && binding.operator.kind === "Builtin"
      ? binding.operator.name
      : expression.operator;
  if (["=", "#", "\\"].includes(operator)) return expression.args[0];
  if (operator === "\\subseteq") {
    const left = getChildValue(callStack, expression.args[0]);
    return left !== undefined && isTlcEnumerable(left) ? expression.args[0] : undefined;
  }
  if (operator === "\\cap" || operator === "\\cup") {
    const left = getChildValue(callStack, expression.args[0]);
    return left !== undefined && isReducibleSet(left) ? expression.args[0] : expression.args[1];
  }
  return operator === "\\in" || operator === "\\notin" ? expression.args[1] : undefined;
};

export interface Context {
  environment: Environment;
  scope: Scope | undefined;
  state: State | undefined;
  next: State | undefined;
  isKeepLazy?: boolean;
  isNaming?: boolean;
  // Whether the context evaluates a primed expression, which TLC evaluates with no next state.
  isPrimed?: boolean;
}

export type Evaluator = (context: Context) => Value;

const evaluateAll = (evaluators: Evaluator[], context: Context) => {
  // eslint-disable-next-line unicorn/no-new-array
  const values = new Array<Value>(evaluators.length);
  for (let index = 0; index < evaluators.length; index++)
    values[index] = evaluators[index](context);
  return values;
};

type ArgumentBinder = (context: Context) => Binding;

interface CompiledStep {
  kind: "Field" | "Index";
  name: string;
  args: Evaluator[];
}

type GlobalName =
  | { kind: "Variable"; index: number }
  | { kind: "Value"; value: Value }
  | { kind: "Definition"; definition: Definition };

const EXCEPT_AT = "@";

const TEMPORAL_FORMS = {
  Always: "[]A",
  Eventually: "<>A",
  WeakFairness: "WF",
  StrongFairness: "SF",
};

const createTemporalFormulaError = (form: string, expression: Expression) =>
  new TlaEvaluationError(
    `TLC encountered a temporal formula (${form}) when evaluating a predicate or action.\n${describeRange(expression)}`,
  );

export const createConditionError = (expression: Expression, value: Value) =>
  new TlaEvaluationError(
    `A non-boolean expression (${getKindString(value)}) was used as the condition of an IF.\n${describeRange(expression)}`,
  );

export const createJunctionError = (
  expression: Expression & { kind: "And" | "Or" },
  index: number,
  value: Value,
) => {
  const range = expression.location.range;
  const isBulleted =
    range?.start.line === expression.location.line &&
    range.start.column === expression.location.column;
  if (isBulleted || !range) {
    return new TlaEvaluationError(
      `A non-boolean expression (${getKindString(value)}) was used as a formula in a ${expression.kind === "And" ? "conjunction" : "disjunction"}.\n${describeNode(expression.operands[index])}`,
    );
  }
  const end = expression.prefixEnds?.[Math.max(index, 1) - 1] ?? range.end;
  return new TlaEvaluationError(
    `Attempted to evaluate an expression of form P ${expression.kind === "And" ? "/\\" : "\\/"} Q when ${index === 0 ? "P" : "Q"} was\n${getKindString(value)}.\n${describeRange({ ...expression, location: { ...expression.location, range: withRangeEnd(range, end) } })}`,
  );
};

export const getFieldSelector = (expression: Expression & { kind: "FieldAccess" }) => {
  const field = expression.field;
  const slots = getFieldSlots(field);
  const describeMissing = (record: Value) =>
    `Attempted to select nonexistent field "${field}" from the record\n${prettyPrint(formatValue(record))}\n${describeRange(expression)}`;
  const describeNotInDomain = (functionValue: Value) =>
    `Attempted to apply function:\n${prettyPrint(formatValue(functionValue))}\nto argument "${field}", which is not in the domain of the function.`;
  return (value: Value) => {
    if (
      typeof value === "object" &&
      value.kind === "Function" &&
      value.functionClass === "record"
    ) {
      const slot = slots[getShape(value)];
      if (slot >= 0) return value.range[slot];
      const domain = value.domain;
      for (let index = 0; index < domain.length; index++) {
        if (domain[index] === field) return value.range[index];
      }
    }
    if (!isFunctionValue(value)) {
      throw new TlaEvaluationError(
        `Attempted to select field "${field}" from a non-record value ${prettyPrint(formatValue(value))}\n${describeRange(expression)}`,
      );
    }
    const functionClass = getFunctionClass(value);
    if (functionClass === "tuple") {
      toFunctionRecord(value);
      throw createNonIntegerKeyError(field);
    }
    return applyFunction(
      value.kind === "LazyFunction" ? toFiniteFunction(value) : value,
      field,
      functionClass === "record" ? describeMissing : describeNotInDomain,
    );
  };
};

export const getMissingArgumentDescriber = (version: TlcVersion | undefined) =>
  version === "1.7.4"
    ? (functionValue: Value, argument: Value) =>
        describeMissingArgument(functionValue, argument, version)
    : undefined;

export const getDomainOperator = (expression: Expression) => (value: Value) => {
  if (!isFunctionValue(value)) {
    throw new TlaEvaluationError(
      `Attempted to apply the operator DOMAIN to a non-function\n(${getKindString(value)})\n${describeRange(expression)}`,
    );
  }
  return getDomainLikeTlc(value);
};

const getCoveredSubset = (
  coverage: Coverage,
  subset: (left: Value, right: Value) => Value,
  leftValue: Value,
  rightValue: Value,
): Value => {
  // TLC's SubsetValue#isSubsetEq reduces SUBSET A \subseteq SUBSET B to A \subseteq B.
  if (
    typeof leftValue === "object" &&
    typeof rightValue === "object" &&
    leftValue.kind === "Subset" &&
    rightValue.kind === "Subset" &&
    isTlcEnumerable(leftValue.base)
  ) {
    return getCoveredSubset(coverage, subset, leftValue.base, rightValue.base);
  }
  if (
    typeof leftValue !== "object" ||
    (leftValue.kind !== "Set" &&
      leftValue.kind !== "RecordSet" &&
      leftValue.kind !== "ProductSet" &&
      leftValue.kind !== "FunctionSet" &&
      leftValue.kind !== "SetOperation" &&
      leftValue.kind !== "Union" &&
      leftValue.kind !== "FilteredSet") ||
    !hasSetCost(coverage, leftValue)
  ) {
    return subset(leftValue, rightValue);
  }
  if (leftValue.kind !== "Set") return isChargedSubset(coverage, leftValue, rightValue);
  const elements = leftValue.elements;
  let drawn = 0;
  // TLC's SetEnumValue enumerator charges each element it draws, also one whose membership test fails.
  try {
    while (drawn < elements.length && coverage.isMember(elements[drawn], rightValue)) drawn++;
  } finally {
    costCoverage(coverage, leftValue, drawn + 1);
  }
  return drawn === elements.length;
};

export const getSubsetOperator =
  (expression: Expression, subset: (left: Value, right: Value) => Value) =>
  (left: Value, right: Value) => {
    if (!isTlcEnumerable(left)) {
      throw new TlaEvaluationError(
        `Attempted to evaluate an expression of form S \\subseteq T, but S was not enumerable.\n${describeRange(expression)}`,
      );
    }
    return subset(left, right);
  };

export const createRealNumberError = (expression: DecimalExpression) =>
  setExitCode(
    new TlaEvaluationError(`TLC can't handle real numbers.\n${expression.text}`),
    EXIT_STATUS.configParseError,
  );

export const createBigNumberError = (expression: NumberExpression) =>
  setExitCode(
    new TlaEvaluationError(
      `TLC can't handle a number this big.\n${expression.text ?? expression.value}`,
    ),
    EXIT_STATUS.error,
  );

const createUndefinedError = (name: string, expression: Expression) =>
  new TlaEvaluationError(
    `In evaluation, the identifier ${getKeyName(name)} is either undefined or not an operator.\n${describeRange(expression)}`,
  );

export const createUnassignedError = (name: string, expression: Expression) =>
  new TlaUnassignedError(
    `In evaluation, the identifier ${getKeyName(name)} is either undefined or not an operator.\n${describeRange(expression)}`,
    name,
  );

export const toUnspecifiedSubscriptError = (error: unknown, version: TlcVersion | undefined) =>
  error instanceof TlaUnassignedError && version !== "1.7.4"
    ? new TlaEvaluationError(
        `The action formula A appearing in a WF_v(A) or SF_v(A) operator does not specify the primed value of the variable ${getKeyName(error.variable)} occurring in the state formula v.\n`,
      )
    : error;

export const lookupScope = (scope: Scope | undefined, name: string): Binding | undefined => {
  for (let current = scope; current; current = current.parent) {
    if (current.name === name) return current.binding;
  }
  return undefined;
};

export const getSubstituteClosure = (
  expression: Expression & { kind: "Apply" },
  scope: Scope | undefined,
) => {
  const binding = lookupScope(scope, expression.operator);
  return binding?.kind === "Operator" && binding.operator.kind === "Closure"
    ? binding.operator
    : undefined;
};

export const bindValue = (scope: Scope | undefined, name: string, value: Value): Scope => ({
  name,
  binding: { kind: "Value", value, argument: undefined, isSelf: false },
  parent: scope,
});

const bindSelf = (scope: Scope | undefined, name: string, value: Value): Scope => ({
  name,
  binding: { kind: "Value", value, argument: undefined, isSelf: true },
  parent: scope,
});

const describeArgumentMismatch = (pattern: TuplePattern) => {
  const range = pattern.ranges?.[0];
  return `Argument mismatch in operator application.${range ? formatRange(range) : ""}`;
};

const describeNonTupleFilterElement = (pattern: TuplePattern, element: Value) =>
  `Attempted to check if the value:\n${prettyPrint(formatValue(element))}\nis an element of a set of ${pattern.names.length}-tuples.`;

// Deviation from TLC: ContextEnumerator#nextElement rejects a function on 1..n bound to a tuple pattern, and Tool's {<<a, b>> \in S : P} and FcnLambdaValue#toFcnRcd fail to cast it to TupleValue.
const bindPattern = (
  scope: Scope | undefined,
  pattern: BoundPattern,
  value: Value,
  describeMismatch: (pattern: TuplePattern, value: Value) => string = describeArgumentMismatch,
) => {
  if (pattern.kind === "Name") return bindValue(scope, pattern.name, value);
  const elements = getSequenceElements(value);
  if (!elements || elements.length !== pattern.names.length) {
    throw new TlaEvaluationError(describeMismatch(pattern, value));
  }
  return pattern.names.reduce<Scope | undefined>(
    (current, name, index) => bindValue(current, name, elements[index]),
    scope,
  );
};

export const expectFunction = (value: Value, application: Expression) => {
  if (isFunctionValue(value)) return value;
  throw new TlaEvaluationError(
    `A non-function (${getKindString(value)}) was applied as a function.\n${describeRange(application)}`,
  );
};

export const toKeepLazyContext = (context: Context): Context =>
  context.isKeepLazy
    ? context
    : {
        environment: context.environment,
        scope: context.scope,
        state: context.state,
        next: context.next,
        isKeepLazy: true,
        isPrimed: context.isPrimed,
      };

const withScope = (context: Context, scope: Scope | undefined): Context => ({
  environment: context.environment,
  scope,
  state: context.state,
  next: context.next,
  isKeepLazy: context.isKeepLazy,
  isPrimed: context.isPrimed,
});

export const expectBoolean = (value: Value, description: string) => {
  if (typeof value !== "boolean") {
    throw new TlaEvaluationError(
      `Expected ${description} to be a boolean but found ${formatValue(value)}`,
    );
  }
  return value;
};

const createOperandError = (
  operator: string,
  side: "P" | "Q",
  value: Value,
  expression: Expression,
) =>
  new TlaEvaluationError(
    `Attempted to evaluate an expression of form P ${operator} Q when ${side} was\n${getKindString(value)}.\n${describeRange(expression)}`,
  );

export const expectImplication = (value: Value, expression: Expression, side: "P" | "Q") => {
  if (typeof value !== "boolean") throw createOperandError("=>", side, value, expression);
  return value;
};

export const negate = (value: Value, expression: Expression) => {
  if (typeof value !== "boolean") {
    throw new TlaEvaluationError(
      `Attempted to apply the operator ~ to a non-boolean\n(${getKindString(value)})\n${describeRange(expression)}`,
    );
  }
  return !value;
};

export const isEquivalent = (left: Value, right: Value, expression: Expression) => {
  if (typeof left !== "boolean" || typeof right !== "boolean") {
    throw new TlaEvaluationError(
      `Attempted to evaluate an expression of form P <=> Q when P or Q was not a boolean.\n${describeRange(expression)}`,
    );
  }
  return left === right;
};

export const expectBooleanBody = (value: Value, expression: Expression) => {
  if (typeof value !== "boolean") {
    throw new TlaEvaluationError(
      `TLC expected a boolean value, but did not find one. ${describeNode(expression)}`,
    );
  }
  return value;
};

export const isActionCompositionEnabled = (runtime: CheckerRuntime) =>
  runtime.properties.get("tlc2.tool.impl.Tool.cdot")?.toLowerCase() === "true";

export const getDefinition = (name: string, environment: Environment) =>
  environment.definitions.get(environment.substitutions.get(name) ?? name);

export const getZeroArityBody = (name: string, environment: Environment) => {
  if (environment.constants.has(name)) return undefined;
  const definition = getDefinition(name, environment);
  return definition?.kind === "Operator" && definition.params.length === 0 ? definition : undefined;
};

export const getStaticVariableIndex = (
  expression: Expression,
  environment: Environment,
  isPrimed: boolean,
  visited = new Set<Definition>(),
): number | undefined => {
  if (expression.kind === "Prime" && isPrimed) {
    return getStaticVariableIndex(expression.expression, environment, false, visited);
  }
  if (expression.kind === "Label") {
    return getStaticVariableIndex(expression.body, environment, isPrimed, visited);
  }
  if (expression.kind !== "Identifier" || isLocallyResolved(expression)) return undefined;
  const index = environment.variableIndex.get(expression.name);
  if (index !== undefined) return isPrimed ? undefined : index;
  const definition = getZeroArityBody(expression.name, environment);
  if (!definition || visited.has(definition)) return undefined;
  visited.add(definition);
  return getStaticVariableIndex(definition.body, environment, isPrimed, visited);
};

export interface UnchangedVariable {
  index: number;
  expression: Expression;
}

// TLC's enabledUnchanged conses a tuple's other elements first to last, so it checks them last to first.
export const toEnabledUnchangedOrder = <Item>(items: readonly Item[]) =>
  items.length > 2 ? [items[0], ...items.slice(1).reverse()] : items;

export const getUnchangedVariables = (
  expression: Expression,
  environment: Environment,
  isEnabled = false,
  visited = new Set<string>(),
  written = expression,
): UnchangedVariable[] | undefined => {
  if (expression.kind === "Tuple") {
    const variables = expression.elements.map((element) =>
      getUnchangedVariables(element, environment, isEnabled, visited),
    );
    if (!variables.every((item) => item !== undefined)) return undefined;
    return (isEnabled ? toEnabledUnchangedOrder(variables) : variables).flat();
  }
  if (expression.kind === "Label") {
    const index = getStaticVariableIndex(expression.body, environment, false);
    return index === undefined ? undefined : [{ index, expression: written }];
  }
  if (expression.kind !== "Identifier" || visited.has(expression.name)) return undefined;
  const index = environment.variableIndex.get(expression.name);
  if (index !== undefined) return [{ index, expression: written }];
  const definition = getZeroArityBody(expression.name, environment);
  if (!definition) return undefined;
  visited.add(expression.name);
  return getUnchangedVariables(definition.body, environment, isEnabled, visited, written);
};

export const isUnchangedState = (
  indexes: number[],
  state: State | undefined,
  next: State | undefined,
) => {
  if (state === undefined || next === undefined) return undefined;
  for (let index = 0; index < indexes.length; index++) {
    if (state[indexes[index]] === undefined || next[indexes[index]] === undefined) return undefined;
  }
  for (let index = 0; index < indexes.length; index++) {
    const value = state[indexes[index]];
    const nextValue = next[indexes[index]];
    if (value === undefined || nextValue === undefined) return undefined;
    if (!isReceiverEqual(value, nextValue)) return false;
  }
  return true;
};

// TLC's TLCStateMut#getUnassigned sorts the variables by name.
export const getUnassignedVariables = (state: State, variables: string[]) =>
  variables.filter((_name, index) => state[index] === undefined).sort();

export const getBuiltin = (name: string, environment: Environment) =>
  environment.builtins.get(environment.substitutions.get(name) ?? name);

export const getBuiltinName = (name: string, environment: Environment) =>
  getBuiltin(name, environment)?.name ?? name;

// TLC looks a configuration file's name up in defns, which holds no theorem or assumption.
export const getConfigNameDefinition = (key: string, environment: Environment) =>
  environment.theorems.has(key) ? undefined : getDefinition(key, environment);

const getBoundExplanation = (set: Value, text: string) => {
  const quantified = `universally (\\A) or existentially (\\E) quantify over ${text}, because this would require checking an\ninfinite number of cases.`;
  if (typeof set === "object" && set.kind === "SequenceSet") {
    return `In TLA+, Seq(S) represents the set of all finite sequences whose elements come from the set S. Even when S\nis a finite set, the number of possible sequences in Seq(S) is unbounded because sequences can have any\nfinite length (e.g., length 0, 1, 2, and so on). As a result, TLC cannot evaluate expressions that\n${quantified} Note that for a finite set of sequences s, TLC handles s \\subseteq Seq(S).\nSee https://explain.tlapl.us/seq-unenumerable for additional details.`;
  }
  if (
    typeof set === "object" &&
    set.kind === "InfiniteSet" &&
    set.name !== "STRING" &&
    set.name !== "Any"
  ) {
    return `The set ${set.name} contains infinitely many elements. As a result, TLC cannot evaluate expressions that\n${quantified} Note that TLC handles set membership like T \\subseteq ${set.name} for any finite set T.`;
  }
  return undefined;
};

const checkEnumerable = (set: Value, expression: Expression, version: TlcVersion) => {
  if (!isSetValue(set) || isOverriddenSet(set)) {
    const text = prettyPrint(formatValue(set));
    const explanation = version === "1.7.4" ? undefined : getBoundExplanation(set, text);
    throw new TlaEvaluationError(
      explanation === undefined
        ? `TLC encountered a non-enumerable quantifier bound\n${text}.\n${describeNode(expression)}`
        : `TLC encountered the non-enumerable quantifier bound\n${text}\n${describeNode(expression)}\n${explanation}`,
    );
  }
};

const getEnumeratedElements = (
  set: Value,
  expression: Expression,
  version: TlcVersion,
  isBounded = true,
) => {
  checkEnumerable(set, expression, version);
  if (typeof set === "object" && set.kind === "Interval") return getIntervalElements(set);
  return getLazySubsets(set) ?? getNormalizedSetElements(set, isBounded);
};

export const getContextElements = (set: Value, expression: Expression, version: TlcVersion) => {
  if (version !== "1.7.4") return getEnumeratedElements(set, expression, version);
  checkEnumerable(set, expression, version);
  return getLazySubsets(set) ?? getStreamedElements(set);
};

// Deviation from TLC: Tool#contexts walks a bound through IntervalValue#toSetEnum and runs out of memory on a large interval.
const getKeptInterval = (set: Value) => {
  if (typeof set !== "object" || set.kind !== "Interval") return undefined;
  getCardinality(set);
  return set;
};

export const getQuantifierElements = (set: Value, expression: Expression, version: TlcVersion) =>
  getKeptInterval(set) ?? getContextElements(set, expression, version);

const getNormalizedElements = (
  set: Value,
  expression: Expression,
  version: TlcVersion,
  isBounded = true,
) => getKeptInterval(set) ?? getEnumeratedElements(set, expression, version, isBounded);

type BoundElements = ReturnType<typeof getQuantifierElements> | RandomInterval;

const someElement = (elements: BoundElements, visit: (element: Value) => boolean) => {
  if (Array.isArray(elements)) return elements.some(visit);
  if (elements.kind === "RandomInterval") return elements.some(visit);
  if (elements.kind === "LazySubsets") return someSubset(elements.base, visit, elements.costNode);
  for (let element = elements.low; element <= elements.high; element++) {
    if (visit(element)) return true;
  }
  return false;
};

export const getElementCount = (elements: ReturnType<typeof getQuantifierElements>) =>
  Array.isArray(elements)
    ? elements.length
    : elements.kind === "LazySubsets"
      ? getLazySubsetCount(elements)
      : getIntervalSize(elements.low, elements.high);

export const getElementAt = (
  elements: ReturnType<typeof getQuantifierElements>,
  position: number,
): Value =>
  Array.isArray(elements)
    ? elements[position]
    : elements.kind === "LazySubsets"
      ? getLazySubsetAt(elements, position)
      : elements.low + position;

export const mapBoundSets = <Result>(
  bounds: Bound[],
  map: (set: Expression, index: number) => Result,
) => {
  let previous: Result;
  return bounds.map((bound, index) => {
    if (!hasSameSetAsPrevious(bounds, index)) previous = map(bound.set, index);
    return previous;
  });
};

export const getBoundElements = (bounds: Bound[], context: Context) =>
  mapBoundSets(bounds, (set) =>
    getQuantifierElements(evaluate(set, context), set, context.environment.runtime.version),
  );

export const forEachBoundElement = (
  bounds: Bound[],
  sets: BoundElements[],
  scope: Scope | undefined,
  visit: (scope: Scope | undefined) => boolean,
): boolean => {
  const visitBound = (index: number, bound: Scope | undefined): boolean => {
    if (index < 0) return visit(bound);
    return someElement(sets[index], (element) =>
      visitBound(index - 1, bindPattern(bound, bounds[index].pattern, element)),
    );
  };
  return visitBound(bounds.length - 1, scope);
};

const checkTuple = (pattern: TuplePattern, element: Value) => {
  if (getSequenceLength(element) !== pattern.names.length) {
    throw new TlaEvaluationError(describeArgumentMismatch(pattern));
  }
};

export const getBoundScopes = (
  bounds: Bound[],
  sets: ReturnType<typeof getQuantifierElements>[],
  scope: Scope | undefined,
  advance?: () => void,
) => {
  const sizes = sets.map((set) => getElementCount(set));
  const count = sizes.reduce((total, size) => total * size, 1);
  // TLC's ContextEnumerator binds every tuple before the first body, advancing the leftmost bound first.
  if (count > 0) {
    for (let index = 0; index < bounds.length; index++) {
      const pattern = bounds[index].pattern;
      if (pattern.kind === "Tuple") checkTuple(pattern, getElementAt(sets[index], 0));
    }
    let position = 0;
    let stride = 1;
    for (let index = 0; index < bounds.length; index++) {
      const pattern = bounds[index].pattern;
      if (pattern.kind === "Tuple") {
        for (let item = 1; item < sizes[index]; item++) {
          if (advance) {
            for (; position < item * stride; position++) advance();
          }
          checkTuple(pattern, getElementAt(sets[index], item));
        }
      }
      stride *= sizes[index];
    }
    if (advance) {
      for (; position < count; position++) advance();
    }
  }
  const getScopeAt = (position: number) => {
    let boundScope = scope;
    let divisor = count;
    for (let index = sets.length - 1; index >= 0; index--) {
      divisor /= sizes[index];
      const element = getElementAt(sets[index], Math.floor(position / divisor) % sizes[index]);
      boundScope = bindPattern(boundScope, bounds[index].pattern, element);
    }
    return boundScope;
  };
  return { count, getScopeAt };
};

export type BoundScopes = ReturnType<typeof getBoundScopes>;

export const forEachBinding = (
  bounds: Bound[],
  context: Context,
  visit: (scope: Scope | undefined) => boolean,
) => forEachBoundElement(bounds, getBoundElements(bounds, context), context.scope, visit);

export const getChargedBounds = (bounds: Bound[], context: Context, coverage: Coverage) => {
  const version = context.environment.runtime.version;
  return mapBoundSets(bounds, (set) => {
    const value = evaluate(set, context);
    return getChargedBound(coverage, value, version === "1.7.4" ? "Streamed" : "Normalized", () =>
      getQuantifierElements(value, set, version),
    );
  });
};

export const forEachChargedBinding = (
  bounds: Bound[],
  context: Context,
  coverage: Coverage,
  visit: (scope: Scope | undefined) => boolean,
  node?: number,
) => {
  const bounded =
    node === undefined
      ? getChargedBounds(bounds, context, coverage)
      : runAtCoverageNode(coverage, node, () => getChargedBounds(bounds, context, coverage));
  const charge = chargeContexts(coverage, bounded);
  const sets = bounded.map((item) => item.elements);
  return forEachBoundElement(bounds, sets, context.scope, (scope) => {
    charge();
    return visit(scope);
  });
};

const getBoundsDomain = (bounds: Bound[], context: Context): Value => {
  const sets = mapBoundSets(bounds, (set) => evaluate(set, context));
  return sets.length === 1 ? sets[0] : createProductSet(sets, undefined);
};

const getParameterDomains = (bounds: Bound[], domain: Value) =>
  bounds.length > 1 && typeof domain === "object" && domain.kind === "ProductSet"
    ? domain.factors
    : undefined;

const bindArgument = (bounds: Bound[], scope: Scope | undefined, argument: Value) => {
  if (bounds.length === 1) return bindPattern(scope, bounds[0].pattern, argument);
  const components = getSequenceElements(argument) ?? [];
  return bounds.reduce<Scope | undefined>(
    (current, bound, index) => bindPattern(current, bound.pattern, components[index]),
    scope,
  );
};

interface LazyFunction {
  value: LazyFunctionValue;
  bounds: Bound[];
  body: Expression;
  scope: Scope | undefined;
  construction: (Expression & { kind: "FunctionConstruction" }) | undefined;
  context: Context;
}

interface KeptLazyFunctionValue extends LazyFunctionValue {
  lambda: LazyFunction;
}

const isKeptLazyFunction = (value: Value): value is KeptLazyFunctionValue =>
  typeof value === "object" && value.kind === "LazyFunction" && "lambda" in value;

const keepLambda = (lambda: LazyFunction) => Object.assign(lambda.value, { lambda });

// TLC runs a FcnLambdaValue's body as an action only until toFcnRcd builds its record.
// Deviation from TLC: it also runs the body of a FcnLambdaValue that an EXCEPT changed, which drops the change (upstream issue 1515), but the copy has no lambda here.
export const getLazyFunction = (value: Value) =>
  isKeptLazyFunction(value) && value.enumerated === undefined ? value.lambda : undefined;

// SANY makes the arguments of f[a, b] a $Tuple at the application's location, which TLC's call stack holds while they evaluate.
export const getArgumentTuple = (
  expression: Expression & { kind: "FunctionApplication" },
): Expression => ({ kind: "Tuple", elements: expression.args, location: expression.location });

export const bindLazyArguments = (
  lambda: LazyFunction,
  expression: Expression & { kind: "FunctionApplication" },
  argument: Value,
  isMember: typeof isElementOf,
) => {
  const value = lambda.value;
  const describeArgument = (ordinal: string, element: Value, problem: string) =>
    `In applying the function\n${prettyPrint(formatValue(value))},\nthe ${ordinal} is:\n${prettyPrint(formatValue(element))}${problem}.\n${describeRange(expression.function)}`;
  const bounds = lambda.bounds;
  if (bounds.length === 1) {
    if (!isMember(argument, value.domain)) {
      throw new TlaEvaluationError(
        describeArgument("first argument", argument, "which is not in its domain"),
      );
    }
    return bindArgument(bounds, lambda.scope, argument);
  }
  const elements = getSequenceElements(argument);
  const domains = getParameterDomains(bounds, value.domain) ?? [];
  if (elements === undefined) {
    throw new TlaEvaluationError(
      `Attempted to apply a function to an argument not in its domain.\n${describeRange(expression.function)}`,
    );
  }
  // Deviation from TLC: Tool#getFcnContext indexes past an argument tuple shorter than the bounds and ignores a longer one.
  const createListError = () =>
    new TlaEvaluationError(
      `In applying the function\n${prettyPrint(formatValue(value))},\nthe argument list is:\n${prettyPrint(formatValue(argument))}\nwhich does not match its formal parameter.\n`,
    );
  let components = elements;
  for (let index = 0; index < bounds.length; index++) {
    const pattern = bounds[index].pattern;
    if (index >= elements.length) throw createListError();
    const element = elements[index];
    const ordinal = `argument number ${index + 1}`;
    if (!isMember(element, domains[index])) {
      throw new TlaEvaluationError(
        describeArgument(
          ordinal,
          element,
          `${pattern.kind === "Name" ? "" : "\n"}which is not in its domain`,
        ),
      );
    }
    if (pattern.kind === "Tuple") {
      const tupleElements = getSequenceElements(element);
      if (tupleElements === undefined || tupleElements.length !== pattern.names.length) {
        throw new TlaEvaluationError(
          describeArgument(ordinal, element, "which does not match its formal parameter"),
        );
      }
      const tuple = toBoundTuple(element, tupleElements);
      if (tuple !== element) {
        if (components === elements) components = [...elements];
        components[index] = tuple;
      }
    }
  }
  if (elements.length > bounds.length) throw createListError();
  return bindArgument(
    bounds,
    lambda.scope,
    components === elements ? toBoundTuple(argument, elements) : createTuple(components),
  );
};

interface LazyFunctionTemplate {
  parameters: { index: number; name: string }[];
  body: string;
}

const getLazyFunctionTemplate = (bounds: Bound[], body: Expression) => {
  const range = body.location.range;
  if (!range) return undefined;
  return {
    parameters: bounds.flatMap((bound, index) =>
      hasSameSetAsPrevious(bounds, index)
        ? []
        : [
            {
              index,
              name:
                bound.pattern.kind === "Name"
                  ? bound.pattern.name
                  : `<<${bound.pattern.names.join(", ")}>>`,
            },
          ],
    ),
    body: describeNode(body),
  };
};

const getLazyFunctionSource = (
  template: LazyFunctionTemplate | undefined,
  bounds: Bound[],
  domain: Value,
) => {
  if (!template) return undefined;
  const domains = getParameterDomains(bounds, domain);
  return {
    parameters: template.parameters.map((parameter) => ({
      name: parameter.name,
      domain: domains ? domains[parameter.index] : domain,
    })),
    body: template.body,
  };
};

// TLC's FcnLambdaValue#apply runs the body under its caller's control, and toFcnRcd under the control it was built in.
const withAppliedScope = (
  context: Context,
  scope: Scope | undefined,
  isKeepLazy: boolean | undefined,
): Context => ({
  environment: context.environment,
  scope,
  state: context.state,
  next: context.next,
  isKeepLazy: isKeepLazy ?? context.isKeepLazy,
  isPrimed: context.isPrimed,
});

const getLazyFunctionBuilder = (
  expression: FunctionDefinition | FunctionConstructionExpression,
  template: LazyFunctionTemplate | undefined,
  isVaryingBody: boolean,
) => {
  const bounds = expression.bounds;
  const isDefinition = expression.kind === "Function";
  const sharedLengths = isDefinition ? undefined : getBoundTupleLengths(bounds);
  return (
    environment: Environment,
    domain: Value,
    compute: (argument: Value, self: LazyFunctionValue, isKeepLazy: boolean | undefined) => Value,
  ) => {
    const coverage = environment.coverage;
    const node = coverage && !environment.callStack ? coverage.current : -1;
    const bodyNode = isDefinition && environment.runtime.version === "1.7.4" ? -1 : node;
    const frames = coverage && getCoverageFrames(coverage);
    const source = getLazyFunctionSource(template, bounds, domain);
    const boundTupleLengths = isDefinition ? getBoundTupleLengths(bounds) : sharedLengths;
    const costModel =
      coverage && shouldChargeFunction(coverage, getParameterDomains(bounds, domain) ?? domain)
        ? { node, charges: coverage, chargeConstruction: chargeFunctionConstruction }
        : undefined;
    const isApplicationObserved = isVaryingBody || coverage !== undefined;
    const self: LazyFunctionValue = {
      kind: "LazyFunction",
      domain,
      source,
      boundTupleLengths,
      isApplicationObserved,
      apply: isApplicationObserved
        ? (argument, isKeepLazy) => {
            stopFirstAttempt();
            return !coverage || (coverage.current === bodyNode && !frames)
              ? compute(argument, self, isKeepLazy)
              : runInCoverageFrames(coverage, bodyNode, frames, () =>
                  compute(argument, self, isKeepLazy),
                );
          }
        : (argument, isKeepLazy) => compute(argument, self, isKeepLazy),
    };
    return costModel
      ? (Object.assign(self, { costModel }) satisfies CountedLazyFunctionValue)
      : self;
  };
};

const getBoundTupleLengths = (bounds: Bound[]) =>
  bounds.length === 1
    ? undefined
    : bounds.map((bound) =>
        bound.pattern.kind === "Tuple" ? bound.pattern.names.length : undefined,
      );

const hasSetCosts = (coverage: Coverage, sets: Value[] | Value) => {
  if (!Array.isArray(sets)) return hasSetCost(coverage, sets);
  for (let index = 0; index < sets.length; index++) {
    if (hasSetCost(coverage, sets[index])) return true;
  }
  return false;
};

const shouldChargeFunction = (coverage: Coverage, domains: Value[] | Value) =>
  coverage.current >= 0 || hasSetCosts(coverage, domains);

const getRecursiveEvaluator = (
  definition: FunctionDefinition,
  environment: Environment,
): Evaluator => {
  const isVaryingBody = isBodyVarying([definition.body], definition.body, environment);
  const template = getLazyFunctionTemplate(definition.bounds, definition.body);
  const build = getLazyFunctionBuilder(definition, template, isVaryingBody);
  const createRecursiveFunction = (context: Context, domain: Value): RebindableLazyFunction => {
    const compute = (argument: Value, self: Value, isKeepLazy: boolean | undefined) =>
      evaluate(
        definition.body,
        withAppliedScope(
          context,
          bindArgument(definition.bounds, bindSelf(undefined, definition.name, self), argument),
          isKeepLazy,
        ),
      );
    const functionValue = build(context.environment, domain, compute);
    keepLambda({
      value: functionValue,
      bounds: definition.bounds,
      body: definition.body,
      scope: bindSelf(undefined, definition.name, functionValue),
      construction: undefined,
      context,
    });
    return Object.assign(functionValue, {
      rebind: (tracing: Environment) => {
        const rebound = createRecursiveFunction(
          { ...context, environment: tracing },
          functionValue.domain,
        );
        rebound.enumerated = functionValue.enumerated;
        return rebound;
      },
    });
  };
  return (context) => createRecursiveFunction(context, getBoundsDomain(definition.bounds, context));
};

const toStartupValue = (definition: Definition, value: Value): Value => {
  if (typeof value !== "object" || getFunctionClass(value) !== "lambda") return value;
  if (
    definition.kind === "Operator" ||
    definition.isSelfReferential ||
    value.kind !== "LazyFunction" ||
    !isReducibleSet(value.domain)
  ) {
    return value;
  }
  try {
    const finite = toFiniteFunction(value);
    return createSortedFunction(finite.domain, finite.range);
  } catch (error) {
    if (error instanceof TlaEvaluationError) return value;
    throw error;
  }
};

const compileDefinitionBody = (
  definition: Definition,
  environment: Environment,
  getEntry = getEntryEvaluator,
): Evaluator => {
  if (definition.kind === "Operator" && definition.params.length > 0) {
    return () => {
      throw new TlaEvaluationError(
        `Operator ${definition.name} requires ${definition.params.length} arguments`,
      );
    };
  }
  if (definition.kind !== "Function") return getEntry(definition.body, environment);
  const construction = getFunctionConstruction(definition);
  if (!definition.isSelfReferential) return getEntry(construction, environment);
  const evaluator = getRecursiveEvaluator(definition, environment);
  const coverage = environment.coverage;
  return coverage ? countEvaluator(construction, evaluator, coverage) : evaluator;
};

const CALLER_SCOPE: Scope = {
  name: "",
  binding: { kind: "Value", value: false, argument: undefined, isSelf: false },
  parent: undefined,
};

const getDefinitionEvaluator = (definition: Definition, environment: Environment): Evaluator => {
  const compiled = environment.definitionEvaluators.get(definition);
  if (compiled) return compiled;
  let body: Evaluator | undefined;
  const definitionId = environment.facts.ids.get(definition);
  const startupValues = environment.startupValues;
  const isInCallerContext =
    definition.kind === "Operator" &&
    definition.params.length === 0 &&
    isDefinitionTlcEval(definition, environment);
  const evaluator: Evaluator = isInCallerContext
    ? (context) =>
        (definitionId === undefined ? undefined : getStartupValue(definition, environment)) ??
        (body ??= compileDefinitionBody(definition, environment))(
          withScope(context, isTlcContextEmpty(context.scope) ? undefined : CALLER_SCOPE),
        )
    : definitionId === undefined
      ? (context) =>
          (body ??= compileDefinitionBody(definition, environment))(withScope(context, undefined))
      : (context) =>
          startupValues[definitionId] ??
          getDeferredValue(definition, definitionId, environment) ??
          (body ??= compileDefinitionBody(definition, environment))(withScope(context, undefined));
  environment.definitionEvaluators.set(definition, evaluator);
  return evaluator;
};

export const getStartupValue = (definition: Definition, environment: Environment) => {
  const definitionId = environment.facts.ids.get(definition);
  if (definitionId === undefined) return undefined;
  const value = environment.startupValues[definitionId];
  if (value !== undefined) return value;
  const prepared = environment.preparedStartup[definitionId];
  if (prepared !== undefined) {
    environment.preparedStartup[definitionId] = undefined;
    const decoded = prepared.get(definition);
    if (decoded !== undefined) {
      environment.startupValues[definitionId] = decoded;
      environment.recordedStartupIds?.push(definitionId);
      return decoded;
    }
  }
  const deferralCode = environment.deferredStartup.states[definitionId];
  if (deferralCode === DEFERRED_NONE) return value;
  if (deferralCode === DEFERRED_WITHHELD) throw new TlaWithheldValueError(definition.name);
  environment.deferredStartup.states[definitionId] = DEFERRED_NONE;
  environment.deferredStartup.count--;
  try {
    evaluateAtStartup(definition, definitionId, environment);
  } catch (error) {
    if (!(error instanceof TlaEvaluationError) && !isVirtualMachineError(error)) throw error;
    keepStartupError(definition, definitionId, environment, error);
  }
  return environment.startupValues[definitionId];
};

const isStartupErrorRethrown = (environment: Environment) =>
  environment.callStack === undefined && environment.coverage === undefined;

const keepStartupError = (
  definition: Definition,
  definitionId: number,
  environment: Environment,
  error: unknown,
) => {
  // TLC evaluates a failed constant again at each reference, where printing a value such as a recursive function can change the message; an Assert of a string fails the same way.
  if (
    error instanceof TlaAssertionError &&
    error.isStringMessage &&
    isStartupErrorRethrown(environment) &&
    !isImpureDefinition(definition, environment, "rethrown")
  ) {
    environment.startupErrors[definitionId] = error;
  }
};

export const getDeferredValue = (
  definition: Definition,
  definitionId: number,
  environment: Environment,
) => {
  const prepared = environment.preparedStartup[definitionId];
  if (prepared !== undefined) {
    environment.preparedStartup[definitionId] = undefined;
    const decoded = prepared.get(definition);
    if (decoded !== undefined) {
      environment.startupValues[definitionId] = decoded;
      environment.recordedStartupIds?.push(definitionId);
      return decoded;
    }
  }
  const value =
    environment.deferredStartup.states[definitionId] === DEFERRED_NONE
      ? undefined
      : getStartupValue(definition, environment);
  const failure = environment.startupErrors[definitionId];
  if (value === undefined && failure !== undefined && isStartupErrorRethrown(environment)) {
    throw failure;
  }
  return value;
};

export const getBodyLiteral = (body: Expression, environment: Environment): Value | undefined => {
  if (body.kind === "Let" && environment.boundSubstitutions.lets.has(body)) {
    return getBodyLiteral(body.body, environment);
  }
  return (body.kind === "Number" || body.kind === "String") && !substitutedExpressions.has(body)
    ? body.value
    : undefined;
};

export const getLookupValue = (definition: Definition, environment: Environment) =>
  getStartupValue(definition, environment) ??
  (definition.kind === "Operator" ? getBodyLiteral(definition.body, environment) : undefined);

export const hasStartupValue = (definition: Definition, environment: Environment) => {
  const definitionId = environment.facts.ids.get(definition);
  if (definitionId !== undefined) {
    if (environment.deferredStartup.states[definitionId] === DEFERRED_WITHHELD) return true;
    if (environment.preparedStartup[definitionId] !== undefined) return true;
  } else if (environment.deferredStartup.get(definition) === "withheld") {
    return true;
  }
  return getStartupValue(definition, environment) !== undefined;
};

export const hasLookupValue = (definition: Definition, environment: Environment) =>
  hasStartupValue(definition, environment) ||
  (definition.kind === "Operator" && getBodyLiteral(definition.body, environment) !== undefined);

export interface StartupSubstitute {
  key: string;
  target: string;
  definition: Definition;
}

export interface StartupDefinition {
  definition: Definition;
  isOverride: boolean;
}

export interface StartupModule {
  substitutes: StartupSubstitute[];
  definitions: StartupDefinition[];
  deferredIds?: readonly number[];
  getOrderedDefinitions?: () => StartupDefinition[];
}

const isStringUnitsChar = (code: number) =>
  (code >= 32 && code <= 126) || code === 9 || code === 10 || code === 12 || code === 13;

const evaluateStoredConstant = (
  definition: Definition,
  lazyStored: NonNullable<ReturnType<typeof getLazyStoredBody>>,
  environment: Environment,
): { value: Value; isDeep: boolean } | undefined => {
  const stored = lazyStored.stored;
  const code = stored.code;
  const accepted = stored.accepted;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const counts = code.counts;
  const operands = code.operands;
  const texts = code.texts;
  const hasSubstitutions = environment.substitutions.size > 0;
  const hasConstants = environment.constants.size > 0;
  let resolvedKeys = stored.resolvedKeys;
  if (resolvedKeys === undefined && accepted !== undefined) {
    // eslint-disable-next-line unicorn/no-new-array
    resolvedKeys = new Array<string | undefined>(texts.length);
    stored.resolvedKeys = resolvedKeys;
  }
  let isDeep = false;

  const resolveKey = (nameId: number, rawName: string): string => {
    if (accepted === undefined) return rawName;
    const cached = resolvedKeys![nameId];
    if (cached !== undefined) return cached;
    const isOwn =
      accepted.ownTextIds !== undefined
        ? accepted.ownTextIds[nameId] === 1 ||
          (accepted.extraOwn !== undefined &&
            accepted.extraOwn.size > 0 &&
            accepted.extraOwn.has(rawName))
        : accepted.own.has(rawName);
    const resolved = isOwn
      ? accepted.getKey(rawName)
      : (accepted.imported.get(rawName)?.key ?? rawName);
    resolvedKeys![nameId] = resolved;
    return resolved;
  };

  const evalNode = (node: number, depth: number): Value | undefined => {
    if (depth > 64) return undefined;
    const kind = kinds[node];
    if (kind === CODE_KINDS.Units) {
      return stringToUnits(texts[names[node]]);
    }
    if (kind === CODE_KINDS.String) {
      return texts[names[node]];
    }
    if (kind === CODE_KINDS.Number) {
      const numeric = Number(texts[names[node]]);
      return isTlcInteger(numeric) ? numeric : undefined;
    }
    if (kind === CODE_KINDS.Identifier) {
      const nameId = names[node];
      const rawName = texts[nameId];
      if (rawName === "TRUE") return true;
      if (rawName === "FALSE") return false;
      const key = resolveKey(nameId, rawName);
      if (hasConstants) {
        const constant = environment.constants.get(key);
        if (constant !== undefined) return constant;
      }
      const target = hasSubstitutions ? (environment.substitutions.get(key) ?? key) : key;
      const def = environment.definitions.get(target);
      if (
        def !== undefined &&
        def !== definition &&
        def.kind === "Operator" &&
        def.params.length === 0
      ) {
        return getStartupValue(def, environment);
      }
      return undefined;
    }
    if (kind === CODE_KINDS.Apply) {
      const count = counts[node];
      const nameId = names[node];
      const rawName = texts[nameId];
      if (count === 1) {
        if (rawName === "-.") {
          const arg = operands[firsts[node]];
          if (kinds[arg] !== CODE_KINDS.Number) return undefined;
          const numeric = -Number(texts[names[arg]]);
          return isTlcInteger(numeric) ? numeric : undefined;
        }
        if (rawName === "StringUnits") {
          const key = resolveKey(nameId, rawName);
          if (hasConstants && environment.constants.has(key)) return undefined;
          const target = hasSubstitutions ? (environment.substitutions.get(key) ?? key) : key;
          if (environment.builtins.get(target)?.name !== "StringUnits") return undefined;
          const arg = operands[firsts[node]];
          if (kinds[arg] !== CODE_KINDS.String) return undefined;
          const text = texts[names[arg]];
          for (let index = 0; index < text.length; index++) {
            if (!isStringUnitsChar(text.charCodeAt(index))) return undefined;
          }
          return stringToUnits(text);
        }
        return undefined;
      }
      if (count === 2) {
        if (rawName === "+") {
          const key = resolveKey(nameId, rawName);
          if (hasConstants && environment.constants.has(key)) return undefined;
          const target = hasSubstitutions ? (environment.substitutions.get(key) ?? key) : key;
          if (environment.builtins.get(target)?.name !== "+") return undefined;
          const first = firsts[node];
          const left = evalNode(operands[first], depth + 1);
          if (typeof left !== "number") return undefined;
          const right = evalNode(operands[first + 1], depth + 1);
          if (typeof right !== "number") return undefined;
          const sum = left + right;
          return isTlcInteger(sum) ? sum : undefined;
        }
        if (rawName === ":>") {
          const key = resolveKey(nameId, rawName);
          if (hasConstants && environment.constants.has(key)) return undefined;
          const target = hasSubstitutions ? (environment.substitutions.get(key) ?? key) : key;
          if (environment.builtins.get(target)?.name !== ":>") return undefined;
          const first = firsts[node];
          const domainKey = evalNode(operands[first], depth + 1);
          if (domainKey === undefined) return undefined;
          const rangeVal = evalNode(operands[first + 1], depth + 1);
          if (rangeVal === undefined) return undefined;
          isDeep = true;
          return createFunction([[domainKey, rangeVal]]);
        }
        if (rawName === "@@") {
          const key = resolveKey(nameId, rawName);
          if (hasConstants && environment.constants.has(key)) return undefined;
          const target = hasSubstitutions ? (environment.substitutions.get(key) ?? key) : key;
          if (environment.builtins.get(target)?.name !== "@@") return undefined;
          const first = firsts[node];
          const left = evalNode(operands[first], depth + 1);
          if (left === undefined || !isFunctionValue(left)) return undefined;
          const right = evalNode(operands[first + 1], depth + 1);
          if (right === undefined || !isFunctionValue(right)) return undefined;
          isDeep = true;
          return combineFunctions(toFunctionRecord(left), toFunctionRecord(right));
        }
        return undefined;
      }
      if (count === 3 && rawName === "SubSeq") {
        const key = resolveKey(nameId, rawName);
        if (hasConstants && environment.constants.has(key)) return undefined;
        const target = hasSubstitutions ? (environment.substitutions.get(key) ?? key) : key;
        if (environment.builtins.get(target)?.name !== "SubSeq") return undefined;
        const first = firsts[node];
        const seq = evalNode(operands[first], depth + 1);
        if (typeof seq !== "object" || !(seq instanceof TextUnits)) return undefined;
        const start = evalNode(operands[first + 1], depth + 1);
        const end = evalNode(operands[first + 2], depth + 1);
        if (typeof start !== "number" || typeof end !== "number") return undefined;
        if (start < 0 || end < 0) return undefined;
        if (start > end) return createTuple([]);
        if (start < 1 || end > seq.length) return undefined;
        return stringToUnits(seq.text.slice(start - 1, end));
      }
      return undefined;
    }
    if (kind === CODE_KINDS.Tuple) {
      const first = firsts[node];
      const count = counts[node];
      // eslint-disable-next-line unicorn/no-new-array
      const elements = new Array<Value>(count);
      for (let index = 0; index < count; index++) {
        const element = evalNode(operands[first + index], depth + 1);
        if (element === undefined) return undefined;
        if (typeof element === "object") isDeep = true;
        elements[index] = element;
      }
      return createTuple(elements);
    }
    if (kind === CODE_KINDS.SetEnumeration) {
      const first = firsts[node];
      const count = counts[node];
      if (count === 0) return EMPTY_SET;
      // eslint-disable-next-line unicorn/no-new-array
      const elements = new Array<Value>(count);
      for (let index = 0; index < count; index++) {
        const element = evalNode(operands[first + index], depth + 1);
        if (element === undefined) return undefined;
        if (typeof element === "object") isDeep = true;
        elements[index] = element;
      }
      return createEnumeratedSet(elements);
    }
    if (kind === CODE_KINDS.Record) {
      const first = firsts[node];
      const count = counts[node];
      // eslint-disable-next-line unicorn/no-new-array
      const entries = new Array<[string, Value]>(count);
      for (let index = 0; index < count; index++) {
        const fieldNode = operands[first + index];
        const fieldName = texts[names[fieldNode]];
        const fieldValue = evalNode(operands[firsts[fieldNode]], depth + 1);
        if (fieldValue === undefined) return undefined;
        if (typeof fieldValue === "object") isDeep = true;
        entries[index] = [fieldName, fieldValue];
      }
      return createRecord(entries);
    }
    return undefined;
  };

  const value = evalNode(stored.bodyNodes[lazyStored.tree], 0);
  return value === undefined ? undefined : { value, isDeep };
};

const evaluateAtStartup = (
  definition: Definition,
  definitionId: number,
  environment: Environment,
  enumerateCompiled?: StartupEnumerator,
  isOverride = false,
) => {
  if (
    definition.kind === "Operator" &&
    definition.params.length === 0 &&
    environment.coverage === undefined
  ) {
    const lazyStored = getLazyStoredBody(definition);
    if (lazyStored !== undefined) {
      const direct = evaluateStoredConstant(definition, lazyStored, environment);
      if (direct !== undefined) {
        if (direct.isDeep) normalizeDeeply(direct.value);
        markNormalized(direct.value);
        environment.startupValues[definitionId] = direct.value;
        environment.preparedStartup[definitionId] = undefined;
        environment.releaseExportInput?.(definition);
        return;
      }
    }
  }
  const context = { environment, scope: undefined, state: EMPTY_STATE, next: undefined };
  const value = environment.runtime.evaluateAtStartup(() => {
    const startup = toStartupValue(
      definition,
      compileDefinitionBody(definition, environment, getInterpretedEntryEvaluator)(context),
    );
    normalizeDeeply(startup);
    return startup;
  }, definition.name);
  const body = definition.kind === "Operator" ? definition.body : undefined;
  if (
    enumerateCompiled &&
    body?.kind === "SetFilter" &&
    typeof value === "object" &&
    value.kind === "FilteredSet" &&
    value.isPassObserved === undefined
  ) {
    value.enumerateCompiled = () => enumerateCompiled(body);
  }
  markNormalized(value);
  environment.startupValues[definitionId] = value;
  environment.preparedStartup[definitionId] = undefined;
  if (!isOverride) environment.recordedStartupIds?.push(definitionId);
  environment.releaseExportInput?.(definition);
};

const getPendingSubstitute = (substitute: StartupSubstitute, environment: Environment) => {
  const definitionId = environment.facts.ids.get(substitute.definition);
  return definitionId !== undefined &&
    environment.deferredStartup.states[definitionId] !== DEFERRED_WITHHELD &&
    ((environment.startupValues[definitionId] === undefined &&
      environment.preparedStartup[definitionId] === undefined) ||
      isReevaluationShown(substitute.definition, environment))
    ? definitionId
    : undefined;
};

const getPendingDefinition = (entry: StartupDefinition, environment: Environment) => {
  const definition = entry.definition;
  if (definition.kind === "Operator" && definition.params.length > 0) return undefined;
  if (!isEvaluatedAtStartup(definition, environment)) return undefined;
  const definitionId = environment.facts.ids.get(definition);
  return definitionId !== undefined &&
    environment.deferredStartup.states[definitionId] !== DEFERRED_WITHHELD &&
    ((environment.startupValues[definitionId] === undefined &&
      environment.preparedStartup[definitionId] === undefined) ||
      (entry.isOverride && isReevaluationShown(definition, environment)))
    ? definitionId
    : undefined;
};

const createStartupShown = (environment: Environment) => {
  const decided = new Map<Definition, boolean>();
  const walking = new Set<Definition>();
  let isCut = false;
  const isShown = (definition: Definition): boolean => {
    const known = decided.get(definition);
    if (known !== undefined) return known;
    const fastShown = hasShownExcept(definition, environment);
    if (fastShown !== undefined) {
      const result = fastShown || isImpureDefinition(definition, environment, "varying");
      decided.set(definition, result);
      return result;
    }
    if (walking.has(definition)) {
      isCut = true;
      return false;
    }
    walking.add(definition);
    const wasCut = isCut;
    isCut = false;
    const isReached = (expression: Expression): boolean => {
      if (expression.kind === "Except") return true;
      const name = getReferencedName(expression);
      if (name !== undefined && !isLocallyResolved(expression)) {
        const target = environment.substitutions.get(name) ?? name;
        const callee =
          environment.definitions.get(target) ?? environment.replacedDefinitions.get(target);
        if (callee !== undefined && isShown(callee)) return true;
      }
      return getChildren(expression).some(isReached);
    };
    const result =
      isImpureDefinition(definition, environment, "varying") || isReached(definition.body);
    walking.delete(definition);
    if (result || !isCut) decided.set(definition, result);
    isCut ||= wasCut;
    return result;
  };
  return isShown;
};

export type StartupEnumerator = (filter: Expression) => SetValue | undefined;

interface StartupOptions {
  enumerateCompiled?: StartupEnumerator;
  isDeferring?: boolean;
}

export const evaluateStartupDefinitions = (
  modules: StartupModule[],
  environment: Environment,
  options: StartupOptions = {},
) => {
  const isShown = createStartupShown(environment);
  const isDeferred = (definition: Definition) => {
    if (options.isDeferring === false) return false;
    const module = getBodyModule(definition) ?? "";
    return (
      (environment.runtimeModules.has(module) ||
        (module === "ProgramCode" && environment.runtimeModules.size > 0)) &&
      !isShown(definition)
    );
  };
  for (const module of modules) {
    for (const substitute of module.substitutes) {
      const definitionId = getPendingSubstitute(substitute, environment);
      if (definitionId === undefined) continue;
      const definition = substitute.definition;
      try {
        evaluateAtStartup(definition, definitionId, environment);
      } catch (error) {
        if (!(error instanceof TlaEvaluationError)) throw error;
        if (isEvaluatedAtStartup(definition, environment)) continue;
        const addendum = isEvalException(error) ? "" : ` - specifically: ${error.message}`;
        throw new TlaConfigError(
          `The configuration file substitutes constant ${getKeyName(substitute.key)} with non-constant ${getKeyName(substitute.target)}${addendum}`,
        );
      }
    }
    if (options.isDeferring !== false && module.deferredIds !== undefined) {
      const deferredIds = module.deferredIds;
      const states = environment.deferredStartup.states;
      const startupValues = environment.startupValues;
      const preparedStartup = environment.preparedStartup;
      let added = 0;
      for (let index = 0; index < deferredIds.length; index++) {
        const id = deferredIds[index];
        if (
          states[id] === DEFERRED_NONE &&
          startupValues[id] === undefined &&
          preparedStartup[id] === undefined
        ) {
          states[id] = DEFERRED_PENDING;
          added++;
        }
      }
      environment.deferredStartup.count += added;
    }
    const entries =
      options.isDeferring === false && module.getOrderedDefinitions !== undefined
        ? module.getOrderedDefinitions()
        : module.definitions;
    const deferredStates = environment.deferredStartup.states;
    for (const entry of entries) {
      const definitionId = getPendingDefinition(entry, environment);
      if (definitionId === undefined) continue;
      const definition = entry.definition;
      if (
        !entry.isOverride &&
        (deferredStates[definitionId] !== DEFERRED_NONE || isDeferred(definition))
      ) {
        if (deferredStates[definitionId] === DEFERRED_NONE) {
          deferredStates[definitionId] = DEFERRED_PENDING;
          environment.deferredStartup.count++;
        }
        continue;
      }
      try {
        evaluateAtStartup(
          definition,
          definitionId,
          environment,
          options.enumerateCompiled,
          entry.isOverride,
        );
      } catch (error) {
        // TLC swallows whatever the definition throws, a stack overflow or an OutOfMemoryError included.
        if (!(error instanceof TlaEvaluationError) && !isVirtualMachineError(error)) throw error;
        keepStartupError(definition, definitionId, environment, error);
      }
    }
  }
};

const isStateWithin = (state: State | undefined, cached: State | undefined) => {
  if (cached === undefined || state === cached) return true;
  try {
    for (let index = 0; index < cached.length; index++) {
      const value = cached[index];
      if (value === undefined) continue;
      if (state === undefined) return false;
      const current = state[index];
      if (current === undefined || !valuesEqual(current, value)) return false;
    }
    return true;
  } catch (error) {
    if (error instanceof TlaEvaluationError) return false;
    throw error;
  }
};

// TLC's LazyValue#getCachedValue, which getNextStatesAppl asks before it enters an operator argument.
export const hasCachedValue = (thunk: Thunk, context: Context) =>
  thunk.cache !== undefined &&
  thunk.control === context.environment.runtime.evalControl &&
  isStateWithin(context.state, thunk.state) &&
  isStateWithin(context.next, thunk.next);

// forceThunk keeps this code inline, since V8 runs it up to 2% slower on LetInv when it calls a helper.
const evaluateCoveredThunk = (thunk: Thunk, context: Context, coverage: Coverage) => {
  const node = coverage.values.get(thunk);
  return node === undefined
    ? evaluate(thunk.expression, withScope(context, thunk.scope))
    : runAtCoverageNode(coverage, node, () =>
        evaluate(thunk.expression, withScope(context, thunk.scope)),
      );
};

const evaluateThunkAfresh = (thunk: Thunk, context: Context) =>
  thunk.code === undefined
    ? evaluate(thunk.expression, withScope(context, thunk.scope))
    : thunk.code(context);

export const readBinding = (binding: ArgumentBinding, context: Context): Value => {
  if (binding.kind === "Value") return binding.value;
  const cache = binding.cache;
  if (
    binding.isReleased &&
    cache !== undefined &&
    binding.control === context.environment.runtime.evalControl &&
    isUnassigned(binding.state) &&
    isUnassigned(binding.next)
  ) {
    return cache;
  }
  return context.next === NULL_STATE && !binding.isReleased
    ? evaluateThunkAfresh(binding, context)
    : forceThunk(binding, context);
};

export const createCompiledThunk = (
  expression: Expression,
  code: (context: Context) => Value,
  context: Context,
): Thunk => ({
  kind: "Thunk",
  expression,
  site: undefined,
  scope: undefined,
  state: context.state,
  next: context.next,
  control: "Clear",
  cache: undefined,
  isStreamed: false,
  isRebuilt: false,
  isNamed: false,
  isUncached: false,
  isReleased: false,
  code,
});

export const getDetachedContext = (
  context: Context,
  names: string[],
  bindings: ArgumentBinding[],
  valueNames: string[],
  values: Value[],
): Context => {
  let scope: Scope | undefined;
  for (let index = 0; index < names.length; index++) {
    scope = { name: names[index], binding: bindings[index], parent: scope };
  }
  for (let index = 0; index < valueNames.length; index++) {
    scope = bindValue(scope, valueNames[index], values[index]);
  }
  return {
    environment: context.environment,
    scope,
    state: context.state,
    next: context.next,
    isKeepLazy: context.isKeepLazy,
    isPrimed: context.isPrimed,
  };
};

export const isUnassigned = (state: State | undefined) => {
  if (state === undefined) return true;
  for (let index = 0; index < state.length; index++) {
    if (state[index] !== undefined) return false;
  }
  return true;
};

const forceThunk = (thunk: Thunk, context: Context) => {
  const cache = thunk.cache;
  const control = context.environment.runtime.evalControl;
  if (
    cache !== undefined &&
    thunk.control === control &&
    (thunk.isReleased || context.isPrimed !== true) &&
    (context.state === thunk.state || isStateWithin(context.state, thunk.state)) &&
    (context.next === thunk.next || isStateWithin(context.next, thunk.next)) &&
    // TLC builds the function again at each reference, and outside KeepLazy evaluates each element.
    !(
      thunk.isRebuilt &&
      !context.isKeepLazy &&
      typeof cache === "object" &&
      cache.kind === "LazyFunction"
    )
  ) {
    return cache;
  }
  const isUncached = context.isPrimed === true && !thunk.isReleased;
  const environment = context.environment;
  const coverage = environment.coverage;
  const node = coverage?.values.get(thunk);
  const site = thunk.site;
  const value =
    thunk.code !== undefined
      ? thunk.code(context)
      : coverage && node !== undefined
        ? runAtCoverageNode(coverage, node, () =>
            evaluate(thunk.expression, withScope(context, thunk.scope)),
          )
        : site && !coverage && !environment.callStack
          ? (site.evaluator ??= getEntryEvaluator(site.expression, environment))(
              withScope(context, thunk.scope),
            )
          : evaluate(thunk.expression, withScope(context, thunk.scope));
  if (isUncached) return value;
  if (!thunk.isUncached && (!thunk.isStreamed || isSettledValue(value))) {
    thunk.cache = value;
    thunk.state = context.state;
    thunk.next = context.next;
    thunk.control = control;
  }
  if (
    thunk.cache !== undefined &&
    !thunk.isRebuilt &&
    ((thunk.state === undefined && thunk.next === undefined) ||
      (!thunk.isNamed && isUnassigned(thunk.state) && isUnassigned(thunk.next)))
  ) {
    thunk.isReleased = true;
  }
  return value;
};

// TLC reads a parameter again at each use, which evaluates its LazyValue again under a prime.
const isReadCached = (binding: Binding | undefined, value: Value, context: Context) =>
  binding?.kind === "Value" ||
  (binding?.kind === "Thunk" &&
    (binding.isReleased || (context.isPrimed !== true && context.next !== NULL_STATE)) &&
    binding.cache === value &&
    binding.control === context.environment.runtime.evalControl &&
    (binding.state === undefined || binding.state === context.state) &&
    (binding.next === undefined || binding.next === context.next));

class DefinitionClosure implements Closure {
  readonly kind = "Closure" as const;
  readonly name: string;
  readonly params: OperatorParam[];
  readonly scope: Scope | undefined = undefined;
  readonly site: CodeSite | undefined = undefined;
  readonly definition: Definition & { kind: "Operator" };

  constructor(definition: Definition & { kind: "Operator" }) {
    this.name = definition.name;
    this.params = definition.params;
    this.definition = definition;
  }

  get body(): Expression {
    return this.definition.body;
  }
}

export const getDefinitionClosure = (definition: Definition & { kind: "Operator" }): Closure =>
  new DefinitionClosure(definition);

export const resolveGlobalOperator = (
  name: string,
  environment: Environment,
): Operator | undefined => {
  const target = environment.substitutions.get(name);
  if (target !== undefined) return resolveGlobalOperator(target, environment);
  const definition = environment.definitions.get(name);
  if (definition?.kind === "Operator") return getDefinitionClosure(definition);
  return environment.builtins.get(name);
};

export const resolveApplyOperator = (
  expression: Expression & { kind: "Apply" },
  context: Context,
): Operator | undefined =>
  isLocallyResolved(expression)
    ? resolveOperator(expression.operator, context)
    : (resolveGlobalOperator(expression.operator, context.environment) ??
      resolveOperator(expression.operator, context));

export const resolveOperator = (name: string, context: Context): Operator | undefined => {
  const binding = lookupScope(context.scope, name);
  if (binding?.kind === "Operator") return binding.operator;
  if (binding) return undefined;
  return resolveGlobalOperator(name, context.environment);
};

const getArity = (operator: Operator) =>
  operator.kind === "Closure" ? operator.params.length : operator.arity;

const evaluateOperatorArgument = (expression: Expression, context: Context): Operator => {
  if (expression.kind === "Lambda" && (!expression.operator || expression.body.kind !== "Apply")) {
    return {
      kind: "Closure",
      name: "LAMBDA",
      params: expression.params.map((name) => ({ name, arity: 0 })),
      body: expression.body,
      scope: context.scope,
      site: undefined,
    };
  }
  const name =
    expression.kind === "OperatorReference"
      ? expression.operator
      : expression.kind === "Identifier"
        ? expression.name
        : expression.kind === "Lambda" && expression.body.kind === "Apply"
          ? expression.body.operator
          : undefined;
  const operator = name === undefined ? undefined : resolveOperator(name, context);
  if (!operator) {
    throw new TlaEvaluationError(
      `Expected an operator argument at ${describeLocation(expression)}`,
    );
  }
  const scope = context.scope;
  if (operator.kind !== "Closure" || scope === undefined) return operator;
  const called = getCalledBody(expression, operator.body, context.environment);
  return called === undefined
    ? operator
    : {
        kind: "Closure",
        name: operator.name,
        params: operator.params,
        body: called,
        scope,
        site: undefined,
      };
};

const callOperatorWithValues = (operator: Operator, args: Value[], context: Context): Value => {
  if (operator.kind === "Builtin" && operator.isLazy) {
    return operator.evaluate(
      args.map((value) => ({
        kind: "Operator",
        javaClass: "OpLambdaValue",
        name: "argument",
        arity: 0,
        call: () => value,
      })),
      context,
    );
  }
  if (operator.kind === "Builtin") return operator.evaluate(args, context);
  if (operator.kind === "Operator") return operator.call(args);
  const scope = operator.params.reduce<Scope | undefined>(
    (current, param, index) => bindValue(current, param.name, args[index]),
    operator.scope,
  );
  return evaluate(operator.body, withScope(context, scope));
};

// Deviation from TLC: OpLambdaValue#eval throws a NullPointerException on a built-in operator such as SUBSET, whose OpDefNode has no body.
const toOperatorValue = (operator: Operator, name: string, context: Context): OperatorValue => {
  if (operator.kind === "Operator") return operator;
  const coverage = context.environment.coverage;
  const arity = getArity(operator);
  // TLC's OpLambdaValue#eval, which a Java override or a split action calls, evaluates the operator's body without a cost model.
  const call = coverage
    ? (args: Value[]) =>
        runAtCoverageNode(coverage, -1, () => callOperatorWithValues(operator, args, context))
    : (args: Value[]) => callOperatorWithValues(operator, args, context);
  return operator.kind === "Builtin" && operator.signature !== undefined
    ? {
        kind: "Operator",
        javaClass: "MethodValue",
        name,
        arity,
        call,
        signature: operator.signature,
      }
    : { kind: "Operator", javaClass: "OpLambdaValue", name, arity, call };
};

export const evaluateOperatorValue = (expression: Expression, context: Context) => {
  const operator = evaluateOperatorArgument(expression, context);
  const symbol =
    expression.kind === "OperatorReference" || expression.kind === "Lambda"
      ? expression.operator
      : undefined;
  if (symbol !== undefined) return toOperatorValue(operator, resolveSynonym(symbol), context);
  const instanceName =
    expression.kind === "Identifier" && !isLocallyResolved(expression)
      ? context.environment.instanceNames.get(expression.name)
      : undefined;
  return toOperatorValue(operator, instanceName ?? operator.name, context);
};

const isOperatorArgument = (expression: Expression, context: Context) => {
  if (expression.kind === "Lambda" || expression.kind === "OperatorReference") return true;
  if (expression.kind !== "Identifier") return false;
  const operator = resolveOperator(expression.name, context);
  return operator !== undefined && getArity(operator) > 0;
};

// Deviation from TLC: SymbolNodeValueLookupProvider#lookup takes an operator whose body is a literal for that literal, so a Java override rejects it as an argument.
const evaluateBuiltinArgument = (argument: Expression, context: Context) =>
  isOperatorArgument(argument, context)
    ? evaluateOperatorValue(argument, context)
    : evaluate(argument, context);

const evaluateBuiltinArguments = (args: Expression[], context: Context) =>
  args.map((argument) => evaluateBuiltinArgument(argument, context));

const compileBuiltinArguments = (args: Expression[], environment: Environment) => {
  const isValue = args.map(
    (argument) =>
      argument.kind !== "Identifier" &&
      argument.kind !== "Lambda" &&
      argument.kind !== "OperatorReference",
  );
  const evaluators: (Evaluator | undefined)[] = args.map(() => undefined);
  return (context: Context): Value[] =>
    args.map((argument, index) =>
      isValue[index]
        ? (evaluators[index] ??= getEntryEvaluator(argument, environment))(context)
        : evaluateBuiltinArgument(argument, context),
    );
};

const createArityError = (closure: Closure, count: number) =>
  new TlaEvaluationError(
    `Operator ${closure.name} expects ${closure.params.length} arguments but received ${count}`,
  );

const createThunk = (
  expression: Expression,
  context: Context,
  site: CodeSite | undefined,
): Thunk => ({
  kind: "Thunk",
  expression,
  site,
  scope: context.scope,
  state: context.state,
  next: context.next,
  control: "Clear",
  cache: undefined,
  isStreamed: false,
  isRebuilt: false,
  isNamed: context.isNaming === true,
  isUncached: false,
  isReleased: false,
  code: undefined,
});

export const findGlobalName = (name: string, environment: Environment): GlobalName | undefined => {
  const variableIndex = environment.variableIndex.get(name);
  if (variableIndex !== undefined) return { kind: "Variable", index: variableIndex };
  const constant = environment.constants.get(name);
  if (constant !== undefined) return { kind: "Value", value: constant };
  const target = environment.substitutions.get(name);
  if (target !== undefined) {
    const substitute = environment.reevaluatedSubstitutes.get(name);
    return substitute
      ? { kind: "Definition", definition: substitute }
      : findGlobalName(target, environment);
  }
  const definition = environment.definitions.get(name);
  if (definition) return { kind: "Definition", definition };
  const builtin = environment.builtins.get(name);
  if (builtin && builtin.arity === 0 && !builtin.isStateLevel && !builtin.isLazy) {
    return { kind: "Value", value: builtin.evaluate([]) };
  }
  return undefined;
};

const isStoredSubstitute = (
  substitute: Expression | undefined,
  environment: Environment,
): substitute is Expression & { kind: "Identifier" } =>
  environment.coverage === undefined &&
  substitute?.kind === "Identifier" &&
  !isLocallyResolved(substitute) &&
  environment.substitutions.has(substitute.name) &&
  !environment.reevaluatedSubstitutes.has(substitute.name);

const getBoundDefinitions = (expression: Expression & { kind: "Let" }, environment: Environment) =>
  environment.boundSubstitutions.lets.has(expression)
    ? expression.definitions.filter(
        (definition) => !isStoredSubstitute(definition.body, environment),
      )
    : expression.definitions;

export const getCalledBody = (
  expression: Expression,
  body: Expression,
  environment: Environment,
): Expression | undefined => {
  if (body.kind !== "Let") return undefined;
  const owners = environment.boundSubstitutions.calls.get(expression);
  if (owners === undefined) return undefined;
  const owner = environment.boundSubstitutions.lets.get(body);
  const isOwned =
    owner !== undefined && (owners === owner || (Array.isArray(owners) && owners.includes(owner)));
  return isOwned ? (getCalledBody(expression, body.body, environment) ?? body.body) : undefined;
};

const compileArgumentBinder = (
  argument: Expression,
  environment: Environment,
): ((context: Context) => ArgumentBinding) => {
  const isLiteral =
    (argument.kind === "String" || (argument.kind === "Number" && isTlcInteger(argument.value))) &&
    !(environment.coverage && substitutedExpressions.has(argument));
  if (isLiteral) {
    const binding: ArgumentBinding = {
      kind: "Value",
      value: argument.value,
      argument,
      isSelf: false,
    };
    return () => binding;
  }
  const coverage = environment.coverage;
  if (coverage) {
    return (context) => {
      const thunk = createThunk(argument, context, undefined);
      if (coverage.current !== -1) coverage.values.set(thunk, coverage.current);
      return thunk;
    };
  }
  if (argument.kind === "Identifier" && !argument.resolution?.isSelf) {
    const substitute = environment.boundSubstitutions.references.get(argument);
    if (isStoredSubstitute(substitute, environment)) {
      return compileArgumentBinder(substitute, environment);
    }
    const global = isLocallyResolved(argument)
      ? undefined
      : findGlobalName(argument.name, environment);
    if (global?.kind === "Value") {
      const binding: ArgumentBinding = {
        kind: "Value",
        value: global.value,
        argument: environment.callStack ? argument : undefined,
        isSelf: false,
      };
      return () => binding;
    }
    if (global === undefined && !environment.callStack) {
      return (context) => {
        const binding = lookupScope(context.scope, argument.name);
        return binding?.kind === "Value" || binding?.kind === "Thunk"
          ? binding
          : createThunk(argument, context, undefined);
      };
    }
  }
  const site = environment.callStack ? undefined : createCodeSite(argument);
  return (context) => createThunk(argument, context, site);
};

export const bindOperatorArguments = (
  closure: Closure,
  args: Expression[],
  context: Context,
  binders?: ArgumentBinder[],
): Scope | undefined => {
  if (args.length !== closure.params.length) throw createArityError(closure, args.length);
  let scope = closure.scope;
  for (let index = 0; index < args.length; index++) {
    const param = closure.params[index];
    const binding: Binding =
      param.arity > 0
        ? { kind: "Operator", operator: evaluateOperatorArgument(args[index], context) }
        : (binders?.[index] ?? compileArgumentBinder(args[index], context.environment))(context);
    scope = { name: param.name, binding, parent: scope };
  }
  return scope;
};

export const createCaseConditionError = (condition: Expression, value: Value) =>
  new TlaEvaluationError(
    `A non-boolean expression (${getKindString(value)}) was used as a condition of a CASE. ${describeNode(condition)}`,
  );

export const createCaseExhaustedError = (expression: Expression) =>
  new TlaEvaluationError(
    `Attempted to evaluate a CASE with no conditions true.\n${describeRange(expression)}`,
  );

const bindArgumentValues = (
  callee: Closure,
  step: TailStep & { kind: "Call" },
  context: Context,
): Scope | undefined => {
  const args = step.expression.args;
  if (args.length !== callee.params.length) throw createArityError(callee, args.length);
  let scope = callee.scope;
  for (let index = 0; index < args.length; index++) {
    const param = callee.params[index];
    const argument = args[index];
    const binding: Binding =
      param.arity > 0
        ? { kind: "Operator", operator: evaluateOperatorArgument(argument, context) }
        : argument.kind === "Identifier" || argument.kind === "String" || argument.kind === "Number"
          ? step.binders[index](context)
          : {
              kind: "Value",
              value: (step.values[index] ??= getEntryEvaluator(argument, context.environment))(
                context,
              ),
              argument: undefined,
              isSelf: false,
            };
    scope = { name: param.name, binding, parent: scope };
  }
  return scope;
};

export const TAIL_CALL_LIMIT = 1 << 20;

type TailStep =
  | {
      kind: "If";
      expression: Expression;
      condition: Evaluator;
      consequent: TailStep;
      alternative: TailStep;
    }
  | {
      kind: "Case";
      expression: Expression & { kind: "Case" };
      arms: { source: Expression; condition: Evaluator; body: TailStep }[];
      other: TailStep | undefined;
    }
  | {
      kind: "Let";
      definitions: Definition[];
      sites: (CodeSite | undefined)[] | undefined;
      body: TailStep;
    }
  | {
      kind: "Call";
      expression: Expression & { kind: "Apply" };
      binders: ArgumentBinder[];
      values: (Evaluator | undefined)[];
      evaluator: Evaluator;
      entered: { body: Expression; step: TailStep } | undefined;
    }
  | { kind: "Other"; evaluator: Evaluator };

const EMPTY_TAIL_OPERATORS: ReadonlyMap<string, Definition> = new Map();

const hasLetDefinitionNamed = (definitions: readonly Definition[], name: string) => {
  for (let index = 0; index < definitions.length; index++) {
    if (definitions[index].name === name) return true;
  }
  return false;
};

const withLetOperators = (
  operators: ReadonlyMap<string, Definition>,
  expression: Expression & { kind: "Let" },
): ReadonlyMap<string, Definition> => {
  const definitions = expression.definitions;
  let updated: Map<string, Definition> | undefined;
  for (let index = 0; index < definitions.length; index++) {
    const definition = definitions[index];
    if (definition.kind === "Operator" && definition.params.length > 0) {
      updated ??= new Map(operators);
      updated.set(definition.name, definition);
    }
  }
  return updated ?? operators;
};

const collectTailOperators = (
  expression: Expression,
  name: string,
  operators: ReadonlyMap<string, Definition>,
  collected: Map<Definition, ReadonlyMap<string, Definition>>,
  visited: Set<Definition>,
) => {
  if (expression.kind === "If") {
    collectTailOperators(expression.consequent, name, operators, collected, visited);
    collectTailOperators(expression.alternative, name, operators, collected, visited);
    return;
  }
  if (expression.kind === "Case") {
    for (const arm of expression.arms)
      collectTailOperators(arm.body, name, operators, collected, visited);
    if (expression.other) {
      collectTailOperators(expression.other, name, operators, collected, visited);
    }
    return;
  }
  if (expression.kind === "Let") {
    if (hasLetDefinitionNamed(expression.definitions, name)) return;
    collectTailOperators(
      expression.body,
      name,
      withLetOperators(operators, expression),
      collected,
      visited,
    );
    return;
  }
  if (operators.size === 0 || expression.kind !== "Apply") return;
  const operator = operators.get(expression.operator);
  if (operator === undefined || visited.has(operator)) return;
  visited.add(operator);
  collectTailOperators(operator.body, name, operators, collected, visited);
  collected.set(operator, operators);
};

const compileTailStep = (
  expression: Expression,
  name: string,
  operators: ReadonlyMap<string, Definition>,
  environment: Environment,
  entries: ReadonlyMap<Definition, TailStep | undefined>,
  isRuntime: boolean,
): TailStep | undefined => {
  if (expression.kind === "If") {
    const consequent = compileTailStep(
      expression.consequent,
      name,
      operators,
      environment,
      entries,
      isRuntime,
    );
    const alternative = compileTailStep(
      expression.alternative,
      name,
      operators,
      environment,
      entries,
      isRuntime,
    );
    if (consequent === undefined && alternative === undefined) return undefined;
    return {
      kind: "If",
      expression,
      condition: getEntryEvaluator(expression.condition, environment),
      consequent: consequent ?? {
        kind: "Other",
        evaluator: getEntryEvaluator(expression.consequent, environment),
      },
      alternative: alternative ?? {
        kind: "Other",
        evaluator: getEntryEvaluator(expression.alternative, environment),
      },
    };
  }
  // A spec's CASE recursion nests as TLC's does, and overflows where the stack runs out.
  if (expression.kind === "Case" && isRuntime) {
    const compile = (body: Expression) =>
      compileTailStep(body, name, operators, environment, entries, isRuntime);
    const arms = expression.arms.map((arm) => compile(arm.body));
    const other = expression.other && compile(expression.other);
    if (arms.every((arm) => arm === undefined) && other === undefined) return undefined;
    const orOther = (step: TailStep | undefined, body: Expression): TailStep =>
      step ?? { kind: "Other", evaluator: getEntryEvaluator(body, environment) };
    return {
      kind: "Case",
      expression,
      arms: expression.arms.map((arm, index) => ({
        source: arm.condition,
        condition: getEntryEvaluator(arm.condition, environment),
        body: orOther(arms[index], arm.body),
      })),
      other: expression.other && orOther(other, expression.other),
    };
  }
  if (expression.kind === "Let") {
    if (hasLetDefinitionNamed(expression.definitions, name)) return undefined;
    const body = compileTailStep(
      expression.body,
      name,
      withLetOperators(operators, expression),
      environment,
      entries,
      isRuntime,
    );
    const definitions = getBoundDefinitions(expression, environment);
    return body && { kind: "Let", definitions, sites: getLetSites(definitions), body };
  }
  if (expression.kind !== "Apply") return undefined;
  const operator = operators.get(expression.operator);
  const entered = operator === undefined ? undefined : entries.get(operator);
  if (getKeyName(expression.operator) !== name && entered === undefined) return undefined;
  return {
    kind: "Call",
    expression,
    binders: expression.args.map((argument) => compileArgumentBinder(argument, environment)),
    values: expression.args.map(() => undefined),
    evaluator: getEntryEvaluator(expression, environment),
    entered:
      operator === undefined || entered === undefined
        ? undefined
        : { body: operator.body, step: entered },
  };
};

const EMPTY_TAIL_ENTRIES: ReadonlyMap<Definition, TailStep | undefined> = new Map();

const compileTailCalls = (name: string, body: Expression, environment: Environment) => {
  const kind = body.kind;
  if (kind !== "If" && kind !== "Case" && kind !== "Let" && kind !== "Apply") return undefined;
  const isRuntime = isRuntimeBody(body, environment);
  const collected = new Map<Definition, ReadonlyMap<string, Definition>>();
  collectTailOperators(body, name, EMPTY_TAIL_OPERATORS, collected, new Set());
  if (collected.size === 0) {
    return compileTailStep(
      body,
      name,
      EMPTY_TAIL_OPERATORS,
      environment,
      EMPTY_TAIL_ENTRIES,
      isRuntime,
    );
  }
  const entries = new Map<Definition, TailStep | undefined>();
  for (const [operator, operators] of collected)
    entries.set(
      operator,
      compileTailStep(operator.body, name, operators, environment, entries, isRuntime),
    );
  return compileTailStep(body, name, EMPTY_TAIL_OPERATORS, environment, entries, isRuntime);
};

export const isRuntimeBody = (body: Expression, environment: Environment) =>
  environment.runtimeModules.has(body.location.range?.module ?? "");

const evaluateTailCalls = (closure: Closure, body: TailStep, bodyContext: Context): Value => {
  let context = bodyContext;
  let step = body;
  const isRuntime = isRuntimeBody(closure.body, bodyContext.environment);
  const limit = isRuntime ? Infinity : TAIL_CALL_LIMIT;
  for (let turn = 0; turn < limit;) {
    if (step.kind === "If") {
      const value = step.condition(context);
      if (typeof value !== "boolean") throw createConditionError(step.expression, value);
      step = value ? step.consequent : step.alternative;
    } else if (step.kind === "Case") {
      const arm = step.arms.find((candidate) => {
        const value = candidate.condition(context);
        if (typeof value !== "boolean") throw createCaseConditionError(candidate.source, value);
        return value;
      });
      if (arm) step = arm.body;
      else if (step.other) step = step.other;
      else throw createCaseExhaustedError(step.expression);
    } else if (step.kind === "Let") {
      context = withScope(
        context,
        bindDefinitions(step.definitions, context, undefined, step.sites),
      );
      step = step.body;
    } else if (step.kind === "Call") {
      const callee = resolveApplyOperator(step.expression, context);
      const entered = step.entered;
      const isEntered =
        callee?.kind === "Closure" && callee.body === (entered?.body ?? closure.body);
      if (!isEntered) return step.evaluator(context);
      context = withScope(
        context,
        isRuntime
          ? bindArgumentValues(callee, step, context)
          : bindOperatorArguments(callee, step.expression.args, context, step.binders),
      );
      step = entered?.step ?? body;
      turn += entered === undefined ? 1 : 0;
    } else {
      return step.evaluator(context);
    }
  }
  throw createTailCallOverflow();
};

export const createTailCallOverflow = () => new RangeError("Maximum call stack size exceeded");

const getTailCalls = (closure: Closure, environment: Environment) => {
  if (environment.callStack || environment.coverage) return undefined;
  const site = closure.site;
  if (site) {
    if (site.tail === undefined) {
      site.tail = compileTailCalls(closure.name, closure.body, environment) ?? null;
    }
    return site.tail ?? undefined;
  }
  return closure.scope === undefined && closure.name !== "LAMBDA"
    ? compileTailCalls(closure.name, closure.body, environment)
    : undefined;
};

export const bindUncachedArguments = (closure: Closure, args: Expression[], context: Context) =>
  bindOperatorArguments(
    closure,
    args,
    context,
    args.map((argument) => (inner) => {
      const thunk = createThunk(argument, inner, undefined);
      thunk.isUncached = true;
      return thunk;
    }),
  );

const callOperator = (
  operator: Operator,
  args: Expression[],
  context: Context,
  binders: ArgumentBinder[],
) => {
  if (operator.kind === "Closure") {
    const bodyContext = withScope(context, bindOperatorArguments(operator, args, context, binders));
    const tail = getTailCalls(operator, context.environment);
    return tail
      ? evaluateTailCalls(operator, tail, bodyContext)
      : evaluate(operator.body, bodyContext);
  }
  if (operator.kind === "Operator")
    return operator.call(args.map((argument) => evaluate(argument, context)));
  if (operator.isLazy) {
    return operator.evaluateLazy
      ? operator.evaluateLazy(args, context)
      : operator.evaluate(getLazyArguments(args, context), context);
  }
  return operator.evaluate(evaluateBuiltinArguments(args, context), context);
};

interface ReevaluatedDefinitions {
  impure: ReadonlySet<Definition>;
  streamed: ReadonlySet<Definition>;
  isFunctionRebuilt?: boolean;
}

const isRecursiveOperator = (definition: Definition) =>
  definition.kind === "Operator" && definition.isRecursive && definition.params.length > 0;

export const getLetSites = (definitions: Definition[]) =>
  definitions.map((definition) =>
    createCodeSite(
      definition.kind === "Function" ? getFunctionConstruction(definition) : definition.body,
    ),
  );

// TLC finds a RECURSIVE operator with parameters by its definition, not in its context, so every definition reaches it.
const chainRecursiveOperatorsFirst = (
  definitions: Definition[],
  nodes: Scope[],
  outer: Scope | undefined,
) => {
  let scope = outer;
  for (let index = 0; index < definitions.length; index++) {
    if (isRecursiveOperator(definitions[index])) {
      nodes[index].parent = scope;
      scope = nodes[index];
    }
  }
  for (let index = 0; index < definitions.length; index++) {
    if (!isRecursiveOperator(definitions[index])) {
      nodes[index].parent = scope;
      scope = nodes[index];
    }
  }
  return scope;
};

const NO_PARAMS: OperatorParam[] = [];

export const bindDefinitions = (
  definitions: Definition[],
  context: Context,
  reevaluated?: ReevaluatedDefinitions,
  sites?: (CodeSite | undefined)[],
): Scope | undefined => {
  const nodes = definitions.map((definition): Scope => ({
    name: definition.name,
    binding: { kind: "Value", value: false, argument: undefined, isSelf: false },
    parent: undefined,
  }));
  let scope = context.scope;
  let hasRecursive = false;
  for (let index = 0; index < nodes.length; index++) {
    nodes[index].parent = scope;
    scope = nodes[index];
    hasRecursive ||= definitions[index].isRecursive;
  }
  if (hasRecursive) scope = chainRecursiveOperatorsFirst(definitions, nodes, context.scope);
  let isRecursiveValueAtOrAfter = false;
  for (let index = definitions.length - 1; index >= 0; index--) {
    const definition = definitions[index];
    isRecursiveValueAtOrAfter ||=
      definition.isRecursive && definition.kind === "Operator" && definition.params.length === 0;
    // TLC's LET evaluates an operator without parameters in the context before it, which TLCEval#tlcEval tells from an empty one.
    const ownScope =
      definition.kind === "Operator" && definition.params.length === 0 && !isRecursiveValueAtOrAfter
        ? nodes[index].parent
        : scope;
    const isReevaluated =
      (definition.kind === "Operator" && definition.params.length > 0) ||
      reevaluated?.impure.has(definition);
    const body =
      definition.kind === "Function" ? getFunctionConstruction(definition) : definition.body;
    nodes[index].binding = isReevaluated
      ? {
          kind: "Operator",
          operator: {
            kind: "Closure",
            name: definition.name,
            params: definition.kind === "Operator" ? definition.params : NO_PARAMS,
            body,
            scope: ownScope,
            site: sites?.[index],
          },
        }
      : {
          kind: "Thunk",
          expression: body,
          site: sites?.[index],
          scope: ownScope,
          state: context.state,
          next: context.next,
          control: "Clear",
          cache: undefined,
          isStreamed:
            definition.kind === "Operator" && (reevaluated?.streamed.has(definition) ?? false),
          isRebuilt:
            (definition.kind === "Operator" || !definition.isSelfReferential) &&
            reevaluated?.isFunctionRebuilt === true,
          isNamed: context.isNaming === true,
          isUncached: false,
          isReleased: false,
          code: undefined,
        };
  }
  const coverage = context.environment.coverage;
  if (coverage && coverage.current !== -1) {
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index];

      // TLC finds the definitions an instanced body calls as OpDefNodes, not as the LazyValues of a LET instance, so it evaluates them in the caller's CostModel.
      if (node.binding.kind === "Thunk" && !isCalledCopy(definitions[index])) {
        coverage.values.set(
          node.binding,
          getLazyValueNode(coverage, coverage.current, node.binding.expression),
        );
      }
    }
  }
  return scope;
};

const evaluateLocalIdentifier = (name: string, expression: Expression, context: Context): Value => {
  const binding = lookupScope(context.scope, name);
  if (binding?.kind === "Value") return binding.value;
  if (binding?.kind === "Thunk") {
    return context.next === NULL_STATE && !binding.isReleased
      ? evaluateThunkAfresh(binding, context)
      : forceThunk(binding, context);
  }
  if (binding?.kind === "Operator") {
    if (getArity(binding.operator) === 0) {
      return callOperatorWithValues(binding.operator, [], context);
    }
    throw new TlaEvaluationError(`Operator ${name} is used without arguments`);
  }
  const global = findGlobalName(name, context.environment);
  if (global?.kind === "Variable") {
    const value = context.state?.[global.index];
    if (value === undefined) throw createUnassignedError(name, expression);
    return value;
  }
  if (global?.kind === "Value") return global.value;
  if (global?.kind === "Definition") {
    return getDefinitionEvaluator(global.definition, context.environment)(context);
  }
  const builtin = context.environment.builtins.get(
    context.environment.substitutions.get(name) ?? name,
  );
  if (builtin?.arity === 0) return builtin.evaluate([], context);
  throw createUndefinedError(name, expression);
};

export const getReevaluatedDefinitions = (
  definitions: Definition[],
  environment: Environment,
): ReevaluatedDefinitions => ({
  impure: new Set(
    definitions.filter(
      (definition) =>
        environment.coverage !== undefined ||
        isImpureDefinition(definition, environment, "reevaluated") ||
        isDefinitionVarying(definition, environment),
    ),
  ),
  streamed: new Set(
    definitions.filter((definition) => isDefinitionStreamed(definition, environment)),
  ),
  isFunctionRebuilt: true,
});

// TLC's SubstInNode binds a LET instance's substitute to a new LazyValue at each entry, and TLC evaluates the OpDefNodes the instanced body calls at each call.
export const getUncachedDefinitions = (definitions: Definition[], environment: Environment) =>
  new Set(
    definitions.filter(
      (definition) =>
        isCalledCopy(definition) ||
        ("isLetSubstitute" in definition &&
          (environment.coverage !== undefined || isDefinitionVarying(definition, environment))),
    ),
  );

export const isImpure = (environment: Environment) =>
  [...environment.facts.ids.keys()].some((definition) =>
    isImpureDefinition(definition, environment),
  );

const isReplayed = (definition: Definition, environment: Environment) =>
  !hasStartupValue(definition, environment);

export const hasReplayedDefinition = (environment: Environment) =>
  environment.facts
    .getReplayedDefinitions()
    .some((definition) => isReplayed(definition, environment));

export const hasReplayedConstant = (environment: Environment) =>
  environment.facts
    .getReplayedDefinitions()
    .some(
      (definition) =>
        !(definition.kind === "Operator" && definition.params.length > 0) &&
        isConstantLevel(definition, environment) &&
        isReplayed(definition, environment),
    );

export const hasReplayedStartupValue = (environment: Environment) =>
  environment.facts.getReplayedDefinitions().some((definition) => {
    const startup = getStartupValue(definition, environment);
    return startup !== undefined && hasLazyPart(startup);
  });

export const hasRepeatedEffects = (environment: Environment) =>
  [...environment.facts.ids.keys()].some((definition) =>
    isImpureDefinition(definition, environment, "repeated"),
  );

interface RebindableFilteredSet extends FilteredSetValue {
  rebind: (environment: Environment) => Value;
}

interface RebindableLazyFunction extends LazyFunctionValue {
  rebind: (environment: Environment) => Value;
}

const rebindLazyConstruction = (value: LazyFunctionValue, tracing: Environment) => {
  if (!isKeptLazyFunction(value)) return undefined;
  const construction = value.lambda.construction;
  if (construction === undefined || value.lambda.context.environment === tracing) return undefined;
  const rebound = getFunctionBuilder(construction, tracing).createLazy(value.domain, {
    ...value.lambda.context,
    environment: tracing,
  });
  rebound.enumerated = value.enumerated;
  return rebound;
};

const isRebindable = (value: Value): value is RebindableFilteredSet | RebindableLazyFunction =>
  typeof value === "object" &&
  (value.kind === "FilteredSet" || value.kind === "LazyFunction") &&
  "rebind" in value;

// TLC's CallStackTool#eval hands out each FcnLambdaValue as a copy.
const getTracedValue = (computed: Value, tracing: Environment): Value => {
  if (isRebindable(computed)) return computed.rebind(tracing);
  if (typeof computed !== "object" || computed.kind !== "LazyFunction") return computed;
  return (
    rebaseLazyFunction(computed, (base) => rebindLazyConstruction(base, tracing)) ??
    (computed.isApplicationObserved ? { ...computed } : computed)
  );
};

// Holds undefined, as a state's slots do, so V8 gives it the states' elements kind.
export const NULL_STATE: State = [undefined];

// Deviation from TLC: a prime inside a primed expression, which SANY lets through when TLC's PrintT(out) == TRUE levels it constant, reads a null state, and TLC throws a NullPointerException.
export const toNextContext = (context: Context): Context => ({
  environment: context.environment,
  scope: context.scope,
  state: context.next,
  next: NULL_STATE,
  isKeepLazy: context.isKeepLazy,
  isPrimed: true,
});

// TLC evaluates the first side of UNCHANGED, [A]_e and <A>_e with s1 as TLCState.Empty.
export const toEmptyContext = (context: Context): Context => ({
  environment: context.environment,
  scope: context.scope,
  state: context.state,
  next: undefined,
  isKeepLazy: context.isKeepLazy,
});

const evaluateWithNextState = (
  coverage: Coverage,
  nextState: NextStateMode,
  evaluator: Evaluator,
  context: Context,
) => {
  const outer = coverage.nextState;
  coverage.nextState = nextState;
  try {
    return evaluator(context);
  } finally {
    coverage.nextState = outer;
  }
};

const compileUnchanged = (
  evaluator: Evaluator,
  expression: Expression,
  environment: Environment,
): Evaluator => {
  const coverage = environment.coverage;
  if (coverage) {
    return (context) =>
      isReceiverEqual(
        evaluateWithNextState(coverage, "empty", evaluator, toEmptyContext(context)),
        evaluator(toNextContext(context)),
      );
  }
  const evaluateUnchanged: Evaluator = (context) =>
    isReceiverEqual(evaluator(toEmptyContext(context)), evaluator(toNextContext(context)));
  // The tracing replay evaluates the subscript, whose tuple TLC names in the frames.
  const variables = environment.callStack
    ? undefined
    : getUnchangedVariables(expression, environment);
  if (!variables) return evaluateUnchanged;
  const indexes = variables.map((variable) => variable.index);
  return (context) =>
    isUnchangedState(indexes, context.state, context.next) ?? evaluateUnchanged(context);
};

const traceEvaluator =
  (
    expression: Expression,
    evaluator: Evaluator,
    environment: Environment,
    callStack: CallStack,
  ): Evaluator =>
  (context) => {
    callStack.expressions.push(expression);
    const outerChildStart = callStack.childStart;
    const childStart = callStack.childExpressions.length;
    callStack.childStart = childStart;
    const outerSets = setTrace.sets;
    const outerCallStack = setTrace.callStack;
    const sets = outerSets ?? [];
    const depth = sets.length;
    setTrace.sets = sets;
    setTrace.callStack = callStack;
    try {
      const computed = evaluator(context);
      const traced = getTracedValue(computed, environment);
      // TLC's CallStackTool#eval hands out a new value for \cap and \, so their source never lands on an operand they return whole.
      const value =
        traced === computed &&
        typeof computed === "object" &&
        expression.kind === "Apply" &&
        (expression.operator === "\\cap" || expression.operator === "\\") &&
        expression.args.some((argument) => getChildValue(callStack, argument) === computed)
          ? { ...computed }
          : traced;
      const coverage = environment.coverage;
      if (
        coverage &&
        value !== computed &&
        typeof value === "object" &&
        typeof computed === "object"
      ) {
        const node = coverage.values.get(computed);
        if (node !== undefined) coverage.values.set(value, node);
      }
      callStack.childExpressions.length = childStart;
      callStack.childValues.length = childStart;
      const last = childStart - 1;
      if (last >= outerChildStart && callStack.childExpressions[last] === expression) {
        callStack.childValues[last] = value;
      } else {
        callStack.childExpressions.push(expression);
        callStack.childValues.push(value);
      }
      if (isSourced(expression)) setSource(callStack, value, expression);
      return value;
    } catch (error) {
      const failed = error instanceof Error ? callStack.failures.get(error) : undefined;
      if (error instanceof Error) callStack.failures.set(error, expression);
      const receiver =
        error instanceof TlaWarningAsError
          ? undefined
          : getReceiver(expression, callStack, context.scope);
      const isChildFailure =
        getChildren(expression).some((child) => child === failed) ||
        (expression.kind === "FunctionApplication" &&
          failed?.kind === "Tuple" &&
          failed.elements === expression.args);
      const received = receiver && !isChildFailure ? getChildValue(callStack, receiver) : undefined;
      callStack.childExpressions.length = childStart;
      callStack.childValues.length = childStart;
      freezeCallStack(callStack, [received, ...sets.slice(depth)], error);
      throw error;
    } finally {
      if (!callStack.isFrozen) callStack.expressions.pop();
      callStack.childStart = outerChildStart;
      sets.length = depth;
      setTrace.sets = outerSets;
      setTrace.callStack = outerCallStack;
    }
  };

// TLC's value methods turn a RuntimeException or an OutOfMemoryError into a FingerprintException.
export const isFingerprintedError = (
  error: unknown,
): error is TlaEvaluationError | TlaOutOfMemoryError =>
  error instanceof TlaEvaluationError || error instanceof TlaOutOfMemoryError;

export const freezeCallStack = (
  callStack: CallStack,
  values: (Value | undefined)[],
  error: unknown,
) => {
  const sources = getValueSources(callStack, values);
  const isFingerprinted = sources.length > 0 && isFingerprintedError(error);
  // TLC's CallStackTool doesn't catch the WrongInvocationException of -maxSetSize or an OutOfMemoryError, so it pops the frames.
  if (
    !isFingerprinted &&
    (error instanceof TlaSetBoundError || error instanceof TlaOutOfMemoryError)
  ) {
    return;
  }
  if (isFingerprinted) {
    if (!callStack.isFrozen) callStack.expressions.push(...sources);
    const inner = callStack.fingerprint;
    callStack.fingerprint = {
      sources: [...sources, ...(inner?.sources ?? [])],
      reason: inner?.reason ?? error.message,
    };
  }
  callStack.isFrozen = true;
};

// Deviation from TLC: CallStackTool#setSource writes the source onto a shared value, such as a cached IntValue or BoolValue.TRUE, so TLC names the source of one 3 for every 3.
// TLC's FingerprintException#getNewHead adds a frame each time a value method catches, so a set that a method of another value re-enters repeats.
export const getValueSources = (callStack: CallStack, values: (Value | undefined)[]) =>
  values.flatMap((item, index) => {
    if (index > 0 && values[index - 1] === item) return [];
    const source = typeof item === "object" ? callStack.sources.get(item) : undefined;
    return source ? [source] : [];
  });

const headFingerprint = (
  callStack: CallStack,
  source: Expression,
  error: unknown,
  depth: number,
) => {
  if (!isFingerprintedError(error)) return;
  const sources = [source, ...getValueSources(callStack, setTrace.sets?.splice(depth) ?? [])];
  if (!callStack.isFrozen) callStack.expressions.push(...sources);
  callStack.isFrozen = true;
  const inner = callStack.fingerprint;
  callStack.fingerprint = {
    sources: [...sources, ...(inner?.sources ?? [])],
    reason: inner?.reason ?? error.message,
  };
};

export interface TracingEnvironment extends Environment {
  callStack: CallStack;
}

export const createTracingEnvironment = (environment: Environment): TracingEnvironment => ({
  ...environment,
  evaluators: new WeakMap(),
  entryEvaluators: new WeakMap(),
  definitionEvaluators: new WeakMap(),
  callStack: {
    expressions: [],
    isFrozen: false,
    isSourcing: true,
    sources: new WeakMap(),
    childExpressions: [],
    childValues: [],
    childStart: 0,
    failures: new WeakMap(),
  },
});

export const createViewTracingEnvironment = (tracing: TracingEnvironment): TracingEnvironment => ({
  ...createTracingEnvironment(tracing),
  callStack: {
    expressions: [],
    isFrozen: false,
    isSourcing: false,
    sources: tracing.callStack.sources,
    childExpressions: [],
    childValues: [],
    childStart: 0,
    failures: new WeakMap(),
  },
});

// TLC evaluates `a /\ b /\ c` as `(a /\ b) /\ c`, so its call stack holds each prefix.
const compileTracedJunction = (
  expression: Expression & { kind: "And" | "Or" },
  operands: Evaluator[],
  callStack: CallStack | undefined,
): Evaluator | undefined => {
  const range = expression.location.range;
  const prefixEnds = expression.prefixEnds;
  if (!callStack || expression.isBulleted || !range || !prefixEnds || operands.length < 3) {
    return undefined;
  }
  const prefixes = prefixEnds
    .slice(0, operands.length - 2)
    .map((end) => ({
      ...expression,
      location: { ...expression.location, range: withRangeEnd(range, end) },
    }))
    .reverse();
  const isAnd = expression.kind === "And";
  return (context) => {
    callStack.expressions.push(...prefixes);
    for (let index = 0; index < operands.length; index++) {
      if (index >= 2 && !callStack.isFrozen) callStack.expressions.pop();
      const value = operands[index](context);
      if (typeof value !== "boolean") throw createJunctionError(expression, index, value);
      if (value !== isAnd) {
        if (!callStack.isFrozen)
          callStack.expressions.length -= prefixes.length - Math.max(index - 1, 0);
        return value;
      }
    }
    return isAnd;
  };
};

const traceFrames =
  (
    expression: Expression,
    frames: Expression[],
    evaluator: Evaluator,
    callStack: CallStack,
  ): Evaluator =>
  (context) => {
    if (callStack.expressions.at(-1) === expression) return evaluator(context);
    callStack.expressions.push(...frames);
    try {
      return evaluator(context);
    } finally {
      if (!callStack.isFrozen) callStack.expressions.length -= frames.length;
    }
  };

const getTaggedValueTest = (expression: Expression): ((value: Value) => boolean) | undefined => {
  switch (expression.kind) {
    case "SetEnumeration":
      return () => true;
    case "SetMap":
      return isReducibleSet;
    case "SetFilter":
      return (value) =>
        isReducibleSet(value) || (typeof value === "object" && value.kind === "FilteredSet");
    default:
      return undefined;
  }
};

const getSetCost = (
  coverage: Coverage,
  expression: Expression,
  sets: Value[] | Value,
  domain?: Value,
) => {
  const node = coverage.expressions[coverage.current] === expression ? coverage.current : undefined;
  return node !== undefined ||
    hasSetCosts(coverage, sets) ||
    (domain !== undefined && isCostedSet(coverage, domain))
    ? { node, charges: coverage }
    : undefined;
};

const countEvaluator = (
  expression: Expression,
  evaluator: Evaluator,
  coverage: Coverage,
): Evaluator => {
  const isTagged = getTaggedValueTest(expression);
  const isCostModelled = expression.kind === "Tuple" || expression.kind === "Record";
  return (context) => {
    const outer = coverage.current;
    if (outer < 0 || !coverage.covered.has(expression)) return evaluator(context);
    const node = getCoverageNode(coverage, outer, expression);
    countCoverage(coverage, node);
    coverage.current = node;
    try {
      const value = evaluator(context);
      if (isCostModelled && typeof value === "object" && value.kind === "Function") {
        value.costModel = coverage.costModels[node];
      } else if (isTagged !== undefined && typeof value === "object" && isTagged(value)) {
        coverage.values.set(value, node);
      }
      return value;
    } finally {
      coverage.current = outer;
    }
  };
};

const countSubstitution =
  (substitution: Substitution, evaluator: Evaluator, coverage: Coverage): Evaluator =>
  (context) => {
    const outer = coverage.current;
    const node = getSubstitutionNode(coverage, substitution, context.next === NULL_STATE);
    coverage.current = node === -1 && outer < 0 ? outer : node;
    try {
      return evaluator(context);
    } finally {
      coverage.current = outer;
    }
  };

const enterEvaluator =
  (frames: Expression[], evaluator: Evaluator, coverage: Coverage): Evaluator =>
  (context) => {
    const entered = enterFrames(coverage, frames, coverage.current, true);
    if (entered === 0) return evaluator(context);
    try {
      return evaluator(context);
    } finally {
      exitFrames(coverage, entered);
    }
  };

const getCoverageEvaluator = (expression: Expression, evaluator: Evaluator, coverage: Coverage) => {
  const frames = substitutionFrames.get(expression);
  if (frames?.some((frame) => frameSubstitutions.has(frame))) {
    return enterEvaluator(frames, countEvaluator(expression, evaluator, coverage), coverage);
  }
  const substitution = substitutedExpressions.get(expression);
  if (!substitution) return countEvaluator(expression, evaluator, coverage);
  if (substitution.replacement === expression) {
    return countSubstitution(
      substitution,
      countEvaluator(expression, evaluator, coverage),
      coverage,
    );
  }
  const replaced = (frames ?? []).flatMap((frame) => {
    const outer = substitutedExpressions.get(frame);
    return outer && outer.replacement !== frame ? [outer] : [];
  });
  return countEvaluator(
    expression,
    [...replaced, substitution].reduceRight(
      (inner, item) =>
        countSubstitution(item, countEvaluator(item.replacement, inner, coverage), coverage),
      evaluator,
    ),
    coverage,
  );
};

export const getEvaluator = (expression: Expression, environment: Environment): Evaluator => {
  const cached = environment.evaluators.get(expression);
  if (cached) return cached;
  const compiled = compile(expression, environment);
  const callStack = environment.callStack;
  const frames = callStack && substitutionFrames.get(expression);
  const traced =
    callStack && !untracedExpressions.has(expression)
      ? traceEvaluator(expression, compiled, environment, callStack)
      : compiled;
  const framed = callStack && frames ? traceFrames(expression, frames, traced, callStack) : traced;
  const coverage = environment.coverage;
  const evaluator = coverage ? getCoverageEvaluator(expression, framed, coverage) : framed;
  environment.evaluators.set(expression, evaluator);
  return evaluator;
};

const getBoundEvaluator = (
  expression: Expression,
  environment: Environment,
  getBody: (entry: Expression, environment: Environment) => Evaluator,
): Evaluator => {
  const isBound = expression.kind === "Let" && environment.boundSubstitutions.lets.has(expression);
  const entry = isBound ? expression.body : expression;
  const body = getBody(entry, environment);
  const definitions = isBound ? getBoundDefinitions(expression, environment) : [];
  return definitions.length === 0
    ? body
    : (context) => body(withScope(context, bindDefinitions(definitions, context)));
};

export const getEntryEvaluator = (expression: Expression, environment: Environment) => {
  if (environment.callStack || environment.coverage) return getEvaluator(expression, environment);
  const compiled = environment.entryEvaluators.get(expression);
  if (compiled) return compiled;
  const evaluator = getBoundEvaluator(expression, environment, environment.compiler.getEntryCode);
  environment.entryEvaluators.set(expression, evaluator);
  return evaluator;
};

const getInterpretedEntryEvaluator = (expression: Expression, environment: Environment) =>
  environment.callStack || environment.coverage
    ? getEvaluator(expression, environment)
    : (environment.entryEvaluators.get(expression) ??
      getBoundEvaluator(expression, environment, getEvaluator));

export const evaluate = (expression: Expression, context: Context): Value =>
  getEntryEvaluator(expression, context.environment)(context);

const compileIdentifier = (
  expression: Expression & { kind: "Identifier" },
  environment: Environment,
): Evaluator => {
  const substitute = environment.boundSubstitutions.references.get(expression);
  if (isStoredSubstitute(substitute, environment))
    return compileIdentifier(substitute, environment);
  const name = expression.name;
  const global = isLocallyResolved(expression) ? undefined : findGlobalName(name, environment);
  if (global?.kind === "Variable") {
    const index = global.index;
    return (context) => {
      const value = context.state?.[index];
      if (value === undefined) throw createUnassignedError(name, expression);
      return value;
    };
  }
  if (global?.kind === "Value") {
    const value = global.value;
    return () => value;
  }
  if (global?.kind === "Definition") {
    const definition = global.definition;
    let compiled: Evaluator | undefined;
    const evaluateDefinition: Evaluator = (context) =>
      (compiled ??= getDefinitionEvaluator(definition, environment))(context);
    const called = getCalledBody(expression, definition.body, environment);
    if (called === undefined) return evaluateDefinition;
    let calledBody: Evaluator | undefined;
    return (context) =>
      context.scope === undefined
        ? evaluateDefinition(context)
        : (getStartupValue(definition, environment) ??
          (calledBody ??= getEntryEvaluator(called, environment))(context));
  }
  if (expression.resolution?.isSelf) {
    return (context) => {
      const binding = lookupScope(context.scope, name);
      if (binding?.kind === "Value" && binding.isSelf) return binding.value;
      throw createUndefinedError(name, expression);
    };
  }
  const coverage = environment.coverage;
  // TLC's Tool#evalAppl evaluates a LazyValue afresh where s1 is TLCState.Null.
  const local: Evaluator = coverage
    ? (context) => {
        const binding = lookupScope(context.scope, name);
        if (binding?.kind !== "Thunk" || binding.isReleased) {
          return evaluateLocalIdentifier(name, expression, context);
        }
        return context.next === NULL_STATE
          ? evaluateCoveredThunk(binding, context, coverage)
          : forceThunk(binding, context);
      }
    : (context) => evaluateLocalIdentifier(name, expression, context);
  if (!environment.boundSubstitutions.calls.has(expression)) return local;
  return (context) => {
    const binding = lookupScope(context.scope, name);
    const called =
      binding?.kind === "Thunk"
        ? getCalledBody(expression, binding.expression, environment)
        : binding?.kind === "Operator" && binding.operator.kind === "Closure"
          ? getCalledBody(expression, binding.operator.body, environment)
          : undefined;
    return called === undefined ? local(context) : evaluate(called, context);
  };
};

export const isValueArgument = (argument: Expression, environment: Environment) => {
  if (argument.kind === "Lambda" || argument.kind === "OperatorReference") return false;
  if (argument.kind !== "Identifier" || isLocallyResolved(argument)) return true;
  const operator = resolveGlobalOperator(argument.name, environment);
  return operator === undefined || getArity(operator) === 0;
};

export const getLazyArgument = (innerArgument: Expression, context: Context): OperatorValue => ({
  kind: "Operator",
  javaClass: "OpLambdaValue",
  name: "argument",
  arity: 0,
  call: () => evaluate(innerArgument, context),
  expression: innerArgument,
});

const getLazyArguments = (args: Expression[], context: Context) =>
  args.map((argument) => getLazyArgument(argument, context));

const compileBuiltinCall = (
  builtin: Builtin,
  args: Expression[],
  environment: Environment,
): Evaluator => {
  if (builtin.isLazy) {
    const evaluateLazy = builtin.evaluateLazy;
    return evaluateLazy
      ? (context) => evaluateLazy(args, context)
      : (context) => builtin.evaluate(getLazyArguments(args, context), context);
  }
  const unary = builtin.evaluateUnary;
  if (unary && args.length === 1 && isValueArgument(args[0], environment)) {
    const operand = getEvaluator(args[0], environment);
    return (context) => unary(operand(context));
  }
  const binary = builtin.evaluateBinary;
  const isBinary =
    args.length === 2 &&
    isValueArgument(args[0], environment) &&
    isValueArgument(args[1], environment);
  if (binary && isBinary) {
    const left = getEvaluator(args[0], environment);
    const right = getEvaluator(args[1], environment);
    return (context) => binary(left(context), right(context));
  }
  const evaluateArguments = compileBuiltinArguments(args, environment);
  return (context) => builtin.evaluate(evaluateArguments(context), context);
};

export const compileArgumentScope = (
  closure: Closure,
  args: Expression[],
  environment: Environment,
): ((context: Context, outer?: Scope) => Scope | undefined) => {
  if (args.length !== closure.params.length) {
    return () => {
      throw createArityError(closure, args.length);
    };
  }
  const params = closure.params;
  const binders = args.map((argument, index): ArgumentBinder | undefined => {
    if (params[index].arity === 0) return compileArgumentBinder(argument, environment);
    if (argument.kind !== "Identifier" || isLocallyResolved(argument)) return undefined;
    const operator = resolveGlobalOperator(argument.name, environment);
    if (operator?.kind !== "Closure" || getCalledBody(argument, operator.body, environment)) {
      return undefined;
    }
    const binding: Binding = {
      kind: "Operator",
      operator: { ...operator, body: operator.body, site: createCodeSite(operator.body) },
    };
    return () => binding;
  });
  return (context, outer = closure.scope) => {
    let scope = outer;
    for (let index = 0; index < args.length; index++) {
      const binder = binders[index];
      const binding: Binding = binder
        ? binder(context)
        : { kind: "Operator", operator: evaluateOperatorArgument(args[index], context) };
      scope = { name: params[index].name, binding, parent: scope };
    }
    return scope;
  };
};

const getInterpretedCall = (
  closure: Closure,
  environment: Environment,
  tail: TailStep | undefined = compileTailCalls(closure.name, closure.body, environment),
) => {
  const body: Evaluator = tail
    ? (bodyContext) => evaluateTailCalls(closure, tail, bodyContext)
    : getEntryEvaluator(closure.body, environment);
  const params = closure.params;
  const baseScope = closure.scope;
  if (params.length === 1) {
    const param0 = params[0].name;
    return (context: Context, binding0: ArgumentBinding) =>
      body({
        environment,
        scope: { name: param0, binding: binding0, parent: baseScope },
        state: context.state,
        next: context.next,
        isKeepLazy: context.isKeepLazy,
        isPrimed: context.isPrimed,
      });
  }
  if (params.length === 2) {
    const param0 = params[0].name;
    const param1 = params[1].name;
    return (context: Context, binding0: ArgumentBinding, binding1: ArgumentBinding) =>
      body({
        environment,
        scope: {
          name: param1,
          binding: binding1,
          parent: { name: param0, binding: binding0, parent: baseScope },
        },
        state: context.state,
        next: context.next,
        isKeepLazy: context.isKeepLazy,
        isPrimed: context.isPrimed,
      });
  }
  if (params.length === 3) {
    const param0 = params[0].name;
    const param1 = params[1].name;
    const param2 = params[2].name;
    return (
      context: Context,
      binding0: ArgumentBinding,
      binding1: ArgumentBinding,
      binding2: ArgumentBinding,
    ) =>
      body({
        environment,
        scope: {
          name: param2,
          binding: binding2,
          parent: {
            name: param1,
            binding: binding1,
            parent: { name: param0, binding: binding0, parent: baseScope },
          },
        },
        state: context.state,
        next: context.next,
        isKeepLazy: context.isKeepLazy,
        isPrimed: context.isPrimed,
      });
  }
  return (context: Context, ...bindings: ArgumentBinding[]) => {
    let scope = baseScope;
    for (let index = 0; index < bindings.length; index++) {
      scope = { name: params[index].name, binding: bindings[index], parent: scope };
    }
    return body({
      environment,
      scope,
      state: context.state,
      next: context.next,
      isKeepLazy: context.isKeepLazy,
      isPrimed: context.isPrimed,
    });
  };
};

const hasEnteredCall = (step: TailStep | undefined): boolean => {
  if (step === undefined) return false;
  if (step.kind === "If")
    return hasEnteredCall(step.consequent) || hasEnteredCall(step.alternative);
  if (step.kind === "Case") {
    return step.arms.some((arm) => hasEnteredCall(arm.body)) || hasEnteredCall(step.other);
  }
  if (step.kind === "Let") return hasEnteredCall(step.body);
  return step.kind === "Call" && step.entered !== undefined;
};

const isGeneratedOperator = (
  closure: Closure,
  environment: Environment,
  tail: TailStep | undefined = compileTailCalls(closure.name, closure.body, environment),
) =>
  isPureStateOperator(closure, environment) &&
  !environment.bodyValues.has(closure.body) &&
  !environment.boundSubstitutions.lets.has(closure.body) &&
  !hasEnteredCall(tail);

export const isArgumentBinding = (argument: StrictArgument): argument is ArgumentBinding =>
  typeof argument === "object" &&
  "kind" in argument &&
  (argument.kind === "Value" || argument.kind === "Thunk");

const createDirectHeadCall = (
  generated: OperatorCode["strict"],
  reads: OperatorHead["reads"],
  lazyIndexes: number[],
): OperatorCode["call"] => {
  const readCount = reads.length;
  const lazyCount = lazyIndexes.length;
  const total = readCount + lazyCount;
  if (total === 1) {
    return reads[0].isKeptLazy
      ? (headContext, binding0) =>
          generated(headContext, readBinding(binding0, toKeepLazyContext(headContext)))
      : (headContext, binding0) => generated(headContext, readBinding(binding0, headContext));
  }
  if (total === 2) {
    if (readCount === 2) {
      const readIndex0 = reads[0].index;
      const isLazy0 = reads[0].isKeptLazy;
      const isLazy1 = reads[1].isKeptLazy;
      if (!isLazy0 && !isLazy1) {
        return readIndex0 === 0
          ? (headContext, binding0, binding1) =>
              generated(
                headContext,
                readBinding(binding0, headContext),
                readBinding(binding1, headContext),
              )
          : (headContext, binding0, binding1) =>
              generated(
                headContext,
                readBinding(binding1, headContext),
                readBinding(binding0, headContext),
              );
      }
      return readIndex0 === 0
        ? (headContext, binding0, binding1) =>
            generated(
              headContext,
              readBinding(binding0, isLazy0 ? toKeepLazyContext(headContext) : headContext),
              readBinding(binding1, isLazy1 ? toKeepLazyContext(headContext) : headContext),
            )
        : (headContext, binding0, binding1) =>
            generated(
              headContext,
              readBinding(binding1, isLazy0 ? toKeepLazyContext(headContext) : headContext),
              readBinding(binding0, isLazy1 ? toKeepLazyContext(headContext) : headContext),
            );
    }
    const readIndex0 = reads[0].index;
    const isLazy0 = reads[0].isKeptLazy;
    return readIndex0 === 0
      ? (headContext, binding0, binding1) =>
          generated(
            headContext,
            readBinding(binding0, isLazy0 ? toKeepLazyContext(headContext) : headContext),
            binding1,
          )
      : (headContext, binding0, binding1) =>
          generated(
            headContext,
            readBinding(binding1, isLazy0 ? toKeepLazyContext(headContext) : headContext),
            binding0,
          );
  }
  if (
    total === 3 &&
    readCount === 3 &&
    !reads[0].isKeptLazy &&
    !reads[1].isKeptLazy &&
    !reads[2].isKeptLazy &&
    reads[0].index === 0 &&
    reads[1].index === 1 &&
    reads[2].index === 2
  ) {
    return (headContext, binding0, binding1, binding2) =>
      generated(
        headContext,
        readBinding(binding0, headContext),
        readBinding(binding1, headContext),
        readBinding(binding2, headContext),
      );
  }
  if (
    total === 4 &&
    readCount === 4 &&
    !reads[0].isKeptLazy &&
    !reads[1].isKeptLazy &&
    !reads[2].isKeptLazy &&
    !reads[3].isKeptLazy &&
    reads[0].index === 0 &&
    reads[1].index === 1 &&
    reads[2].index === 2 &&
    reads[3].index === 3
  ) {
    return (headContext, binding0, binding1, binding2, binding3) =>
      generated(
        headContext,
        readBinding(binding0, headContext),
        readBinding(binding1, headContext),
        readBinding(binding2, headContext),
        readBinding(binding3, headContext),
      );
  }
  return (headContext, ...headBindings) => {
    // eslint-disable-next-line unicorn/no-new-array
    const args = new Array<StrictArgument>(total);
    for (let position = 0; position < readCount; position++) {
      const read = reads[position];
      const readContext = read.isKeptLazy ? toKeepLazyContext(headContext) : headContext;
      args[position] = readBinding(headBindings[read.index], readContext);
    }
    for (let position = 0; position < lazyCount; position++) {
      args[readCount + position] = headBindings[lazyIndexes[position]];
    }
    return generated(headContext, ...args);
  };
};

export const getOperatorCode = (closure: Closure, environment: Environment): OperatorCode => {
  const known = environment.operatorCodes.get(closure.body);
  if (known !== undefined) return known;
  const getLazyIndexes = (head: OperatorHead) =>
    closure.params.flatMap((_param, index) =>
      head.reads.some((read) => read.index === index) ? [] : [index],
    );
  const code: OperatorCode = {
    call: (context, ...bindings) => {
      const tail = compileTailCalls(closure.name, closure.body, environment);
      const interpreted = getInterpretedCall(closure, environment, tail);
      code.call = (laterContext, ...laterBindings) => {
        const generated = isGeneratedOperator(closure, environment, tail)
          ? environment.compiler.generateOperator(closure, environment)
          : undefined;
        code.isInterpreted = generated === undefined;
        const reads = code.head?.reads ?? [];
        if (generated === undefined || reads.length === 0) {
          code.call = generated ?? interpreted;
          return code.call(laterContext, ...laterBindings);
        }
        const lazyIndexes = getLazyIndexes({ reads, isTotal: false });
        code.strict = generated;
        code.call = createDirectHeadCall(generated, reads, lazyIndexes);
        return code.call(laterContext, ...laterBindings);
      };
      return interpreted(context, ...bindings);
    },
    strict: (context, ...args) => {
      const reads = code.head?.reads ?? [];
      const lazyIndexes = getLazyIndexes({ reads, isTotal: false });
      const bindings: ArgumentBinding[] = [];
      for (let position = 0; position < reads.length; position++) {
        const read = reads[position];
        const argument = args[position];
        if (isArgumentBinding(argument))
          throw new TlaInvariantError("An operator's strict argument must be a value");
        bindings[read.index] = {
          kind: "Value",
          value: argument,
          argument: undefined,
          isSelf: false,
        };
      }
      for (let position = 0; position < lazyIndexes.length; position++) {
        const argument = args[reads.length + position];
        if (!isArgumentBinding(argument))
          throw new TlaInvariantError("An operator's lazy argument must be a binding");
        bindings[lazyIndexes[position]] = argument;
      }
      return code.call(context, ...bindings);
    },
    head: undefined,
    isInterpreted: false,
  };
  let interpretedCall: ReturnType<typeof getInterpretedCall> | undefined;
  const native = environment.compiler.getNativeOperatorCode(
    closure,
    environment,
    (context, ...bindings) =>
      (interpretedCall ??= getInterpretedCall(closure, environment))(context, ...bindings),
    code,
  );
  environment.operatorCodes.set(closure.body, native ?? code);
  return native ?? code;
};

const isGeneratedCall = (
  closure: Closure,
  args: Expression[],
  environment: Environment,
  called: Expression | undefined,
) =>
  called === undefined &&
  !environment.callStack &&
  !environment.coverage &&
  closure.scope === undefined &&
  args.length === closure.params.length &&
  closure.params.every((param) => param.arity === 0);

const compileGeneratedCall = (
  code: OperatorCode,
  args: Expression[],
  environment: Environment,
  call: Evaluator,
): Evaluator => {
  const binders = args.map((argument) => compileArgumentBinder(argument, environment));
  if (binders.length === 1) {
    const first = binders[0];
    return (context) => (code.isInterpreted ? call(context) : code.call(context, first(context)));
  }
  if (binders.length === 2) {
    const first = binders[0];
    const second = binders[1];
    return (context) =>
      code.isInterpreted ? call(context) : code.call(context, first(context), second(context));
  }
  if (binders.length === 3) {
    const first = binders[0];
    const second = binders[1];
    const third = binders[2];
    return (context) =>
      code.isInterpreted
        ? call(context)
        : code.call(context, first(context), second(context), third(context));
  }
  if (binders.length === 4) {
    const first = binders[0];
    const second = binders[1];
    const third = binders[2];
    const fourth = binders[3];
    return (context) =>
      code.isInterpreted
        ? call(context)
        : code.call(context, first(context), second(context), third(context), fourth(context));
  }
  return (context) =>
    code.isInterpreted
      ? call(context)
      : code.call(context, ...binders.map((binder) => binder(context)));
};

const compileClosureCall = (
  closure: Closure,
  args: Expression[],
  environment: Environment,
  called: Expression | undefined,
): Evaluator => {
  const bindArguments = compileArgumentScope(closure, args, environment);
  let body: Evaluator | undefined;
  const call: Evaluator = (context) => {
    if (body === undefined) {
      const tail =
        environment.callStack || environment.coverage
          ? undefined
          : compileTailCalls(closure.name, closure.body, environment);
      body = tail
        ? (bodyContext) => evaluateTailCalls(closure, tail, bodyContext)
        : getEntryEvaluator(closure.body, environment);
    }
    return body({
      environment,
      scope: bindArguments(context),
      state: context.state,
      next: context.next,
      isKeepLazy: context.isKeepLazy,
      isPrimed: context.isPrimed,
    });
  };
  if (isGeneratedCall(closure, args, environment, called)) {
    return compileGeneratedCall(getOperatorCode(closure, environment), args, environment, call);
  }
  if (called === undefined) return call;
  let calledBody: Evaluator | undefined;
  return (context) => {
    const scope = context.scope;
    if (scope === undefined) return call(context);
    calledBody ??= getEntryEvaluator(called, environment);
    return calledBody({
      environment,
      scope: bindArguments(context, scope),
      state: context.state,
      next: context.next,
      isKeepLazy: context.isKeepLazy,
      isPrimed: context.isPrimed,
    });
  };
};

// TLC's LET conses only its arity-0 definitions onto the context that TLCEval#tlcEval caches under when it is empty.
const isTlcContextEmpty = (scope: Scope | undefined) => {
  for (let node = scope; node !== undefined; node = node.parent) {
    const binding = node.binding;
    if (
      binding.kind !== "Operator" ||
      binding.operator.kind !== "Closure" ||
      binding.operator.params.length === 0
    ) {
      return false;
    }
    let letScope = binding.operator.scope;
    while (letScope !== undefined && letScope !== node) letScope = letScope.parent;
    if (letScope !== node) return false;
  }
  return true;
};

const isSetOperator = (operator: string): operator is SetOperationValue["operator"] =>
  operator === "\\cup" || operator === "\\cap" || operator === "\\";

const compileCoveredBuiltin = (
  builtin: Builtin,
  expression: Expression & { kind: "Apply" },
  coverage: Coverage,
  environment: Environment,
): Evaluator | undefined => {
  const args = expression.args;
  if (builtin.name === "\\subseteq" && builtin.evaluateBinary && args.length === 2) {
    const left = getEvaluator(args[0], environment);
    const right = getEvaluator(args[1], environment);
    const subset = getSubsetOperator(expression, builtin.evaluateBinary);
    return (context) => getCoveredSubset(coverage, subset, left(context), right(context));
  }
  if (
    (builtin.name === "\\in" || builtin.name === "\\notin") &&
    args.length === 2 &&
    isValueArgument(args[0], environment) &&
    isValueArgument(args[1], environment)
  ) {
    const element = getEvaluator(args[0], environment);
    const set = getEvaluator(args[1], environment);
    const isIn = builtin.name === "\\in";
    return (context) => coverage.isMember(element(context), set(context)) === isIn;
  }
  if (
    builtin.name === "RandomSetOfSubsets" &&
    args.length === 3 &&
    args.every((argument) => isValueArgument(argument, environment))
  ) {
    const picks = getEvaluator(args[0], environment);
    const size = getEvaluator(args[1], environment);
    const set = getEvaluator(args[2], environment);
    return (context) => {
      const values = [picks(context), size(context), set(context)];
      chargeRandomSetOfSubsets(coverage, values[0], values[1], values[2]);
      return builtin.evaluate(values, context);
    };
  }
  if (
    builtin.name === "IsFiniteSet" &&
    builtin.evaluateUnary &&
    args.length === 1 &&
    isValueArgument(args[0], environment)
  ) {
    const set = getEvaluator(args[0], environment);
    const isFinite = builtin.evaluateUnary;
    return (context) => {
      const value = set(context);
      const result = isFinite(value);
      chargeIsFinite(coverage, value);
      return result;
    };
  }
  if (
    builtin.name === "RandomSubset" &&
    builtin.evaluateBinary &&
    args.length === 2 &&
    isValueArgument(args[0], environment) &&
    isValueArgument(args[1], environment)
  ) {
    const count = getEvaluator(args[0], environment);
    const set = getEvaluator(args[1], environment);
    const randomSubset = builtin.evaluateBinary;
    const version = environment.runtime.version;
    return (context) => {
      const countValue = count(context);
      const value = set(context);
      const subset = randomSubset(countValue, value);
      if (typeof countValue === "number" && typeof subset === "object" && subset.kind === "Set") {
        chargeRandomSubset(coverage, value, countValue, subset, version);
      }
      return subset;
    };
  }
  if (builtin.name === "SUBSET" && args.length === 1 && isValueArgument(args[0], environment)) {
    const base = getEvaluator(args[0], environment);
    return (context): Value => {
      const set = base(context);
      return { kind: "Subset", base: set, cost: getSetCost(coverage, expression, set) };
    };
  }
  if (builtin.name === "UNION" && args.length === 1 && isValueArgument(args[0], environment)) {
    const base = getEvaluator(args[0], environment);
    return (context) => {
      const sets = base(context);
      const union = builtin.evaluate([sets], context);
      const node = getValueNode(coverage, sets);
      if (node === undefined || typeof union !== "object") return union;
      if (union.kind !== "Union") {
        const set = union === EMPTY_SET ? createSortedSet([]) : union;
        coverage.values.set(set, node);
        return set;
      }
      return markStreamedSet(createUnion(union.base, { node, charges: coverage }));
    };
  }
  if (isSetOperator(builtin.name) && args.length === 2) {
    const left = getEvaluator(args[0], environment);
    const right = getEvaluator(args[1], environment);
    const operator = builtin.name;
    const combineCharged = (
      leftValue: Value,
      rightValue: Value,
      onDraw: (() => void) | undefined,
    ) => combineSets(operator, leftValue, rightValue, onDraw);
    return (context) => {
      const leftValue = left(context);
      const rightValue = right(context);
      return chargeSetOperation(
        coverage,
        operator,
        leftValue,
        rightValue,
        combineCharged,
        coverage.expressions[coverage.current] === expression ? coverage.current : undefined,
      );
    };
  }
  return undefined;
};

// TLC evaluates a built-in passed as an operator argument through the same opcode case as an inline call.
const compileBuiltinApply = (
  builtin: Builtin,
  expression: Expression & { kind: "Apply" },
  environment: Environment,
): Evaluator => {
  const args = expression.args;
  // TLC's Tool#evalAppl returns a value the configuration substitutes for an operator, such as TRUE, without evaluating the arguments.
  if (builtin.arity === 0 && builtin.signature === undefined && args.length > 0) {
    const value = builtin.evaluate([]);
    return () => value;
  }
  if (builtin.name === "DOMAIN") {
    const operand = getEvaluator(args[0], environment);
    const domain = getDomainOperator(expression);
    return (context) => domain(operand(context));
  }
  const coverage = environment.coverage;
  const covered = coverage
    ? compileCoveredBuiltin(builtin, expression, coverage, environment)
    : undefined;
  if (covered) return covered;
  // TLC's Tool#evalAppl evaluates a connective that an operator argument names as that connective at the application.
  if (builtin.name === "=>" || builtin.name === "/\\" || builtin.name === "\\/") {
    const left = getEvaluator(args[0], environment);
    const right = getEvaluator(args[1], environment);
    const operator = builtin.name;
    const isDisjunction = operator === "\\/";
    return (context) => {
      const first = left(context);
      if (typeof first !== "boolean") throw createOperandError(operator, "P", first, expression);
      if (first === isDisjunction) return operator !== "/\\";
      const second = right(context);
      if (typeof second !== "boolean") throw createOperandError(operator, "Q", second, expression);
      return second;
    };
  }
  if (builtin.name === "<=>") {
    const left = getEvaluator(args[0], environment);
    const right = getEvaluator(args[1], environment);
    return (context) => isEquivalent(left(context), right(context), expression);
  }
  if (builtin.name === "\\subseteq" && builtin.evaluateBinary && args.length === 2) {
    const left = getEvaluator(args[0], environment);
    const right = getEvaluator(args[1], environment);
    const subset = getSubsetOperator(expression, builtin.evaluateBinary);
    return (context) => subset(left(context), right(context));
  }
  return compileBuiltinCall(builtin, args, environment);
};

const compileApply = (
  expression: Expression & { kind: "Apply" },
  environment: Environment,
): Evaluator => {
  const args = expression.args;
  if (isAssumeProve(expression)) {
    return () => {
      throw new TlaEvaluationError(
        `Attempted to evaluate an expression that cannot be evaluated.\n${describeRange(expression)}`,
      );
    };
  }
  if (expression.operator === "=>") {
    const left = getEvaluator(args[0], environment);
    const right = getEvaluator(args[1], environment);
    return (context) =>
      !expectImplication(left(context), expression, "P") ||
      expectImplication(right(context), expression, "Q");
  }
  if (expression.operator === "~" && args.length === 1) {
    const operand = getEvaluator(args[0], environment);
    return (context) => negate(operand(context), expression);
  }
  if (expression.operator === "<=>") {
    const left = getEvaluator(args[0], environment);
    const right = getEvaluator(args[1], environment);
    return (context) => isEquivalent(left(context), right(context), expression);
  }
  if (expression.operator === "~>" || expression.operator === "-+->") {
    return () => {
      throw createTemporalFormulaError(
        expression.operator === "~>" ? "a ~> b" : "a -+-> formula",
        expression,
      );
    };
  }
  const global = isLocallyResolved(expression)
    ? undefined
    : resolveGlobalOperator(expression.operator, environment);
  const called =
    global?.kind === "Closure" &&
    global.body.kind === "Apply" &&
    environment.standardAliasBodies.has(global.body)
      ? resolveGlobalOperator(global.body.operator, environment)
      : global;
  if (called?.kind === "Builtin" && called.name === "TLCEval" && args.length > 0) {
    // Deviation from TLC: Tool#evalAppl passes TLCEval an instance's arguments too, so through an instance with parameters it answers with the first.
    const forwarded = args.slice(args.length - 1);
    // Deviation from TLC: TLCEval#tlcEval evaluates an argument SANY takes for constant, such as Print(v, TRUE) or TLCGet("action"), once in an empty state.
    const isCached =
      !contextualApplications.has(expression) && !isNonconstant(forwarded[0], environment);
    const tlcEvalValues = environment.tlcEvalValues;
    return (context) => {
      if (!isCached || !isTlcContextEmpty(context.scope)) {
        return called.evaluate(getLazyArguments(forwarded, context), context);
      }
      const cached = tlcEvalValues.get(expression);
      if (cached !== undefined) return cached;
      // TLC's tlcEvalConst uses EvalControl.Clear, so an application around it keeps nothing lazy.
      const value = called.evaluate(
        getLazyArguments(forwarded, {
          environment: context.environment,
          scope: context.scope,
          state: context.state,
          next: context.next,
        }),
        undefined,
      );
      tlcEvalValues.set(expression, value);
      return value;
    };
  }
  if (global?.kind === "Closure") {
    return compileClosureCall(
      global,
      args,
      environment,
      getCalledBody(expression, global.body, environment),
    );
  }
  if (global?.kind === "Builtin") return compileBuiltinApply(global, expression, environment);
  if (expression.operator === "\\cdot" && args.length === 2) {
    return (context) => {
      if (isActionCompositionEnabled(environment.runtime)) {
        return environment.compiler.holdsComposition(args[0], args[1], context);
      }
      throw new TlaEvaluationError(
        environment.runtime.version === "1.7.4"
          ? "The current version of TLC does not support action composition."
          : "The current version of TLC does not support action composition.  An incomplete implementation can be enabled via the tlc2.tool.impl.Tool.cdot=true java property.",
      );
    };
  }
  const binders = args.map((argument) => compileArgumentBinder(argument, environment));
  const call: Evaluator = (context) => {
    const operator = resolveOperator(expression.operator, context);
    if (operator?.kind === "Builtin") {
      const value = compileBuiltinApply(operator, expression, environment)(context);
      const callStack = environment.callStack;
      if (callStack && SOURCED_OPERATORS.has(operator.name))
        setSource(callStack, value, expression);
      return value;
    }
    if (operator) return callOperator(operator, args, context, binders);
    const definition = environment.definitions.get(expression.operator);
    if (definition?.kind === "Function") {
      throw new TlaEvaluationError(`${definition.name} is a function; apply it with brackets`);
    }
    throw new TlaEvaluationError(
      `Unknown operator ${expression.operator} at ${describeLocation(expression)}`,
    );
  };
  if (!environment.boundSubstitutions.calls.has(expression)) return call;
  return (context) => {
    const binding = lookupScope(context.scope, expression.operator);
    const operator = binding?.kind === "Operator" ? binding.operator : undefined;
    if (operator?.kind !== "Closure") return call(context);
    const innerCalled = getCalledBody(expression, operator.body, environment);
    if (innerCalled === undefined) return call(context);
    return callOperator(
      {
        kind: "Closure",
        name: operator.name,
        params: operator.params,
        body: innerCalled,
        scope: context.scope,
        site: undefined,
      },
      args,
      context,
      binders,
    );
  };
};

const compileQuantifier = (
  expression: Expression & { kind: "Forall" | "Exists" },
  environment: Environment,
): Evaluator => {
  const isForall = expression.kind === "Forall";
  const body = getEvaluator(expression.body, environment);
  const bound = expression.bounds[0];
  const coverage = environment.coverage;
  if (coverage) {
    return (context) => {
      const isFound = forEachChargedBinding(
        expression.bounds,
        context,
        coverage,
        (scope) => expectBooleanBody(body(withScope(context, scope)), expression) !== isForall,
      );
      return isFound ? !isForall : isForall;
    };
  }
  if (expression.bounds.length === 1 && bound.pattern.kind === "Name") {
    const name = bound.pattern.name;
    const set = getEvaluator(bound.set, environment);
    return (context) => {
      const isFound = someElement(
        getQuantifierElements(set(context), bound.set, environment.runtime.version),
        (element) =>
          expectBooleanBody(
            body(withScope(context, bindValue(context.scope, name, element))),
            expression,
          ) !== isForall,
      );
      return isFound ? !isForall : isForall;
    };
  }
  const bounds = expression.bounds;
  if (bounds.every((item) => item.pattern.kind === "Name")) {
    const names = bounds.map((item) => (item.pattern.kind === "Name" ? item.pattern.name : ""));
    return (context) => {
      const lists = mapBoundSets(bounds, (set) =>
        getQuantifierElements(
          getEvaluator(set, environment)(context),
          set,
          environment.runtime.version,
        ),
      );
      const visit = (index: number, scope: Scope | undefined): boolean => {
        if (index < 0) {
          return expectBooleanBody(body(withScope(context, scope)), expression) !== isForall;
        }
        return someElement(lists[index], (element) =>
          visit(index - 1, bindValue(scope, names[index], element)),
        );
      };
      return visit(bounds.length - 1, context.scope) ? !isForall : isForall;
    };
  }
  return (context) => {
    const isFound = forEachBinding(
      bounds,
      context,
      (scope) => expectBooleanBody(body(withScope(context, scope)), expression) !== isForall,
    );
    return isFound ? !isForall : isForall;
  };
};

const getBoundValue = (pattern: BoundPattern, scope: Scope | undefined) => {
  if (pattern.kind === "Tuple") {
    return createTuple(
      pattern.names.map((name) => {
        const binding = lookupScope(scope, name);
        return binding?.kind === "Value" ? binding.value : false;
      }),
    );
  }
  const binding = lookupScope(scope, pattern.name);
  return binding?.kind === "Value" ? binding.value : undefined;
};

export const keepLazy = (expression: Expression, environment: Environment) => {
  if (expression.kind === "FunctionConstruction" || expression.kind === "Except") {
    environment.keptLazyExpressions.add(expression);
  }
};

const getScopeNames = (expression: Expression) => {
  const names = new Set<string>();
  const visit = (node: Expression): boolean => {
    if (node.kind === "Subexpression") return false;
    const name = getReferencedName(node);
    if (name !== undefined) names.add(name);
    if (node.kind === "ExceptAt") names.add(EXCEPT_AT);
    return getChildren(node).every(visit);
  };
  return visit(expression) ? [...names] : undefined;
};

const trimScope = (scope: Scope | undefined, names: string[] | undefined) =>
  names === undefined || scope === undefined
    ? scope
    : names.reduce<Scope>(
        (trimmed, name) => {
          const binding = lookupScope(scope, name);
          return binding ? { name, binding, parent: trimmed } : trimmed;
        },
        {
          name: "",
          binding: { kind: "Value", value: false, argument: undefined, isSelf: false },
          parent: undefined,
        },
      );

export const isKeptLazy = (expression: Expression, environment: Environment) =>
  environment.keptLazyExpressions.has(expression);

const evaluateUnreported = (coverage: Coverage, evaluator: Evaluator, context: Context) => {
  const outer = coverage.current;
  coverage.current = -1;
  try {
    return evaluator(context);
  } finally {
    coverage.current = outer;
  }
};

export const getFunctionBuilder = (
  expression: Expression & { kind: "FunctionConstruction" },
  environment: Environment,
) => {
  const isLazy = isKeptLazy(expression, environment) || isRecursiveConstruction(expression);
  const isVaryingBody = isBodyVarying([expression.body], expression.body, environment);
  const evaluateBody = getEvaluator(expression.body, environment);
  const coverage = environment.coverage;
  let drawn = 0;
  let isNormalizing = false;
  const body = coverage
    ? (context: Context) => {
        drawn++;
        return environment.runtime.version === "1.7.4"
          ? evaluateUnreported(coverage, evaluateBody, context)
          : evaluateBody(context);
      }
    : evaluateBody;
  const bounds = expression.bounds;
  const bound = bounds[0];
  const isSingleName = bounds.length === 1 && bound.pattern.kind === "Name";
  const construct = (domain: Value, context: Context) => {
    if (isSingleName && bound.pattern.kind === "Name") {
      const name = bound.pattern.name;
      const evaluateAt = (key: Value) =>
        body(withScope(context, bindValue(context.scope, name, key)));
      // TLC's FcnLambdaValue#toFcnRcd sizes its domain first, which sorts a set literal in place.
      getCardinality(domain);
      // TLC evaluates the body at each element of a domain too large to hold.
      if (isBeyondSetBound(domain)) {
        forEachElement(domain, evaluateAt);
        // Deviation from TLC: toFcnRcd allocates the function before it evaluates the body and runs out of memory past the heap, where tla-ts keeps it lazy.
        return createLazy(domain, context);
      }
      const keys = getFunctionDomain(domain, false);
      const values = keys.map(evaluateAt);
      isNormalizing = true;
      return createConstructedFunction(domain, keys, values);
    }
    const domains = getParameterDomains(bounds, domain);
    if (domains && getParametersSize(domains, context.environment.runtime.version) === undefined) {
      throw createParametersOverflowError(domains, getLazyFunctionSource(template, bounds, domain));
    }
    const pairs: [Value, Value][] = [];
    const sets = mapBoundSets(bounds, (set, index) =>
      getNormalizedElements(
        domains ? domains[index] : domain,
        set,
        context.environment.runtime.version,
        false,
      ),
    );
    forEachBoundElement(bounds, sets, context.scope, (scope) => {
      const key =
        bounds.length === 1
          ? (getBoundValue(bound.pattern, scope) ?? false)
          : createTuple(bounds.map((item) => getBoundValue(item.pattern, scope) ?? false));
      pairs.push([key, body(withScope(context, scope))]);
      return false;
    });
    isNormalizing = true;
    return hasLazyKeys(domain) || hasTypedModelValues()
      ? sortLikeFcnRcdValue(
          pairs.map((pair) => pair[0]),
          pairs.map((pair) => pair[1]),
        )
      : createFunction(pairs);
  };
  const template = getLazyFunctionTemplate(bounds, expression.body);
  const buildLazy = getLazyFunctionBuilder(expression, template, isVaryingBody);
  const bodyNames = getScopeNames(expression.body);
  const name = expression.definition?.isSelfReferential ? expression.definition.name : undefined;
  const createLazy = (domain: Value, context: Context) => {
    const outer = trimScope(context.scope, bodyNames);
    const lambdaContext = withScope(context, outer);
    let scope = outer;
    const compute = (argument: Value, _self: LazyFunctionValue, isKeepLazy: boolean | undefined) =>
      body(withAppliedScope(lambdaContext, bindArgument(bounds, scope, argument), isKeepLazy));
    const value = buildLazy(environment, domain, compute);
    if (name !== undefined) scope = bindSelf(outer, name, value);
    return keepLambda({
      value,
      bounds,
      body: expression.body,
      scope,
      construction: expression,
      context: lambdaContext,
    });
  };
  const callStack = environment.callStack;
  const build = (domain: Value, context: Context) => {
    const isReducibleDomain =
      bounds.length === 1
        ? isReducibleSet(domain)
        : getParameterDomains(bounds, domain)?.every(isReducibleSet);
    if (isLazy || context.isKeepLazy || !isReducibleDomain) return createLazy(domain, context);
    if (!callStack) return construct(domain, context);
    const depth = setTrace.sets?.length ?? 0;
    try {
      return construct(domain, context);
    } catch (error) {
      headFingerprint(callStack, expression, error, depth);
      throw error;
    }
  };
  // TLC's toFcnRcd charges each domain element it draws, so a body that fails keeps the charges before it, and it charges the whole function before it normalizes it.
  const buildCharged = (
    domain: Value,
    context: Context,
    chargeFailure: (drawn: number | undefined) => void,
  ) => {
    const outer = drawn;
    const outerNormalizing = isNormalizing;
    drawn = 0;
    isNormalizing = false;
    try {
      return build(domain, context);
    } catch (error) {
      if (drawn > 0) chargeFailure(isNormalizing ? undefined : drawn);
      throw error;
    } finally {
      drawn = outer;
      isNormalizing = outerNormalizing;
    }
  };
  return { build, createLazy, buildCharged };
};

const compileFunctionConstruction = (
  expression: Expression & { kind: "FunctionConstruction" },
  environment: Environment,
): Evaluator => {
  const builder = getFunctionBuilder(expression, environment);
  const build = builder.build;
  const bounds = expression.bounds;
  const coverage = environment.coverage;
  if (coverage) {
    return (context) => {
      const domain = getBoundsDomain(bounds, context);
      const node = coverage.covered.has(expression) ? coverage.current : -1;
      const charge = (drawn?: number) => {
        const domains = getParameterDomains(bounds, domain);
        if (shouldChargeFunction(coverage, domains ?? domain)) {
          chargeFunctionConstruction(coverage, node, domains ?? [domain], drawn);
        }
      };
      const value = builder.buildCharged(domain, context, charge);
      if (typeof value === "object" && value.kind === "Function") {
        if (node >= 0) value.costModel = coverage.costModels[node];
        charge();
      }
      return value;
    };
  }
  if (bounds.length === 1 && bounds[0].pattern.kind === "Name") {
    const set = getEvaluator(bounds[0].set, environment);
    return (context) => build(set(context), context);
  }
  return (context) => build(getBoundsDomain(bounds, context), context);
};

const hasExceptAt = (expression: Expression): boolean =>
  expression.kind === "ExceptAt" || getChildren(expression).some(hasExceptAt);

const bindExceptAt = (at: Expression, previous: Value, context: Context): Scope => {
  const thunk = createThunk(at, context, undefined);
  thunk.cache = previous;
  return { name: EXCEPT_AT, binding: thunk, parent: context.scope };
};

const getSelectorTupleEvaluator = (
  expression: Expression & { kind: "Except" },
  elements: Expression[],
  range: SourceRange,
  environment: Environment,
): Evaluator => {
  const evaluator = getEvaluator(
    {
      kind: "Tuple",
      elements,
      location: { line: range.start.line, column: range.start.column, range },
    },
    environment,
  );
  const coverage = environment.coverage;
  if (coverage === undefined) return evaluator;
  return (context) => {
    countSelectorTuple(coverage, coverage.current, expression, range);
    return evaluator(context);
  };
};

const compileExcept = (
  expression: Expression & { kind: "Except" },
  environment: Environment,
): Evaluator => {
  if (isKeptLazy(expression, environment)) keepLazy(expression.function, environment);
  const evaluateFunction = getEvaluator(expression.function, environment);
  const updates = expression.updates.map((update, position) => ({
    path: update.path.map((step): CompiledStep =>
      step.kind === "Field"
        ? { kind: "Field", name: step.name, args: [] }
        : {
            kind: "Index",
            name: "",
            args: [
              step.args.length === 1
                ? getEvaluator(step.args[0], environment)
                : getSelectorTupleEvaluator(expression, step.args, step.tupleRange, environment),
            ],
          },
    ),
    value: getEvaluator(update.value, environment),
    // Deviation from TLC: it binds @ to the value of f[d], so @' reads the current state, not (f[d])' (tlaplus/tlaplus#1521).
    at:
      hasExceptAt(update.value) && isActionLevel(update.value, environment)
        ? getExceptAtExpression(expression, position)
        : undefined,
  }));
  const getKey = (step: CompiledStep, context: Context) => {
    if (step.kind === "Field") return step.name;
    return step.args[0](context);
  };
  const isTraced = environment.callStack !== undefined;
  return (context) => {
    let current = evaluateFunction(context);
    for (const item of updates) {
      // eslint-disable-next-line unicorn/no-new-array
      const keys = new Array<Value>(item.path.length);
      for (let index = 0; index < keys.length; index++) {
        keys[index] = getKey(item.path[index], context);
      }
      let isFound = false;
      current = updateFunction(current, keys, 0, (previous) => {
        isFound = true;
        return item.value(
          withScope(
            context,
            item.at === undefined
              ? bindValue(context.scope, EXCEPT_AT, previous)
              : bindExceptAt(item.at, previous, context),
          ),
        );
      });
      if (!isFound) warnExceptMissed(expression, context);
      else if (isTraced) current = copyExceptPath(current, keys, 0);
    }
    return current;
  };
};

export const warnExceptMissed = (expression: Expression & { kind: "Except" }, context: Context) =>
  context.environment.runtime.warn(
    MESSAGE_CODE.exceptAppliedToUnknownField,
    `The EXCEPT was applied to non-existing fields of the value at\n${describeRange(expression.function)}`,
  );

export const getLazyFilter = (
  expression: Expression & { kind: "SetFilter" },
  environment: Environment,
) => {
  const predicate = getEvaluator(expression.predicate, environment);
  const pattern = expression.bound.pattern;
  const predicateNode = describeNode(expression.predicate);
  const source = expression.predicate.location.range && {
    names: pattern.kind === "Name" ? pattern.name : pattern.names.join(", "),
    predicate: predicateNode,
  };
  const coverage = environment.coverage;
  const isTestObserved =
    isBodyVarying(
      [expression.bound.set, expression.predicate],
      expression.predicate,
      environment,
    ) || coverage !== undefined;
  const hasEffects = hasEffectfulDefinition(environment);
  const createFiltered = (
    base: Value,
    context: Context,
    evaluator: Evaluator,
    node: number,
  ): RebindableFilteredSet => {
    const test = (element: Value, isMember: boolean) => {
      const bound = withScope(
        context,
        bindPattern(context.scope, pattern, element, describeNonTupleFilterElement),
      );
      const value =
        node < 0 && context.environment.coverage
          ? evaluateUnreported(context.environment.coverage, evaluator, bound)
          : evaluator(bound);
      if (typeof value !== "boolean") {
        throw new TlaEvaluationError(
          `${isMember ? "The evaluation of predicate" : "Evaluating predicate"} ${predicateNode} yielded non-Boolean value.`,
        );
      }
      return value;
    };
    const rebind = (tracing: Environment) => {
      const traced = getEvaluator(expression.predicate, tracing);
      return createFiltered(base, { ...context, environment: tracing }, traced, node);
    };
    if (!coverage || node < 0) {
      if (isTestObserved) {
        return {
          kind: "FilteredSet",
          base,
          test: (element, isMember) => {
            stopFirstAttempt();
            return test(element, isMember);
          },
          isPassObserved: true,
          source,
          rebind,
        };
      }
      return hasEffects && hasObservedPass(base)
        ? { kind: "FilteredSet", base, test, isPassObserved: true, source, rebind }
        : { kind: "FilteredSet", base, test, source, rebind };
    }
    return {
      kind: "FilteredSet",
      base,
      test: (element, isMember) => {
        stopFirstAttempt();
        return runAtCoverageNode(coverage, isMember ? -1 : node, () => test(element, isMember));
      },
      isPassObserved: true,
      startPass: (isMaterialized) => {
        stopFirstAttempt();
        const draws = createFilterBaseEnumerator(coverage, base, isMaterialized);
        return {
          test: (element) => {
            draws?.next();
            coverage.secondary[node]++;
            const value = runAtCoverageNode(coverage, node, () => test(element, false));
            if (isMaterialized && value) coverage.secondary[node]++;
            return value;
          },
          end: () => {
            draws?.next();
          },
        };
      },
      source,
      rebind,
    };
  };
  return (base: Value, context: Context, node = -1) =>
    markStreamedSet(createFiltered(base, context, predicate, node));
};

const hasLocalName = (expression: Expression): boolean =>
  isLocallyResolved(expression) ||
  expression.kind === "OperatorReference" ||
  getChildren(expression).some(hasLocalName);

export const isUniformPredicate = (
  pattern: BoundPattern,
  predicate: Expression,
  environment: Environment,
) =>
  pattern.kind === "Name" &&
  !environment.coverage &&
  !hasLocalName(predicate) &&
  !isExpressionImpure([predicate], environment, "varying");

export const expectFilterPredicate = (
  value: Value,
  expression: Expression & { kind: "SetFilter" },
) => {
  if (typeof value !== "boolean") {
    throw new TlaEvaluationError(
      `Attempted to evaluate an expression of form {x \\in S : P(x)} when P was ${getKindString(value)}.\n${describeNode(expression.predicate)}`,
    );
  }
  return value;
};

const normalizeChoices = (base: Value, expression: Expression & { kind: "Choose" }) => {
  if (!isSetValue(base) || isOverriddenSet(base)) {
    throw new TlaEvaluationError(
      `Attempted to compute the value of an expression of\nform CHOOSE x \\in S: P, but S was not enumerable.\n${describeRange(expression)}`,
    );
  }
  normalizeShallowly(base);
};

export const getChoiceElements = (
  base: Value,
  expression: Expression & { kind: "Choose" },
  set: Expression,
  version: TlcVersion,
) => {
  normalizeChoices(base, expression);
  // Deviation from TLC: Tool's OPCODE_bc takes elements(Ordering.NORMALIZED), and EnumerableValue's default answers an interval with a toSetEnum that allocates every element, so a large interval exhausts the heap.
  return getNormalizedElements(base, set, version);
};

export const createNoChoiceError = (expression: Expression & { kind: "Choose" }) =>
  new TlaEvaluationError(
    `Attempted to compute the value of an expression of form\nCHOOSE x \\in S: P, but no element of S satisfied P.\n${describeRange(expression)}`,
  );

const compileSetComprehension = (
  expression: Expression & { kind: "SetFilter" | "SetMap" | "Choose" },
  environment: Environment,
): Evaluator => {
  if (expression.kind === "SetFilter") {
    const predicate = getEvaluator(expression.predicate, environment);
    const set = getEvaluator(expression.bound.set, environment);
    const filterLazily = getLazyFilter(expression, environment);
    const pattern = expression.bound.pattern;
    const coverage = environment.coverage;
    const isUniform = isUniformPredicate(pattern, expression.predicate, environment);
    return (context) => {
      const base = set(context);
      if (!isReducibleSet(base)) return filterLazily(base, context, coverage?.current);
      const kept: Value[] = [];
      markSortedSet(base);
      const elements = base.kind === "Interval" ? base : toFiniteSet(base).elements;
      const size = Array.isArray(elements) ? elements.length : elements.high - elements.low + 1;
      for (let position = 0; position < size; position++) {
        const element = Array.isArray(elements) ? elements[position] : elements.low + position;
        if (coverage) costCoverage(coverage, base, 1);
        const value = predicate(withScope(context, bindPattern(context.scope, pattern, element)));
        if (expectFilterPredicate(value, expression)) addBoundedElement(kept, element);
        else if (isUniform) break;
      }
      if (coverage) costCoverage(coverage, base, 1);
      return createNormalizedSet(kept);
    };
  }
  if (expression.kind === "SetMap") {
    const mapped = getEvaluator(expression.expression, environment);
    const coverage = environment.coverage;
    return (context) => {
      const elements: Value[] = [];
      const add = (scope: Scope | undefined) => {
        addBoundedElement(elements, mapped(withScope(context, scope)));
        return false;
      };
      if (coverage) forEachChargedBinding(expression.bounds, context, coverage, add);
      else forEachBinding(expression.bounds, context, add);
      return createEnumeratedSet(elements);
    };
  }
  const set = expression.set;
  if (!set) {
    return () => {
      throw new TlaEvaluationError(
        `TLC attempted to evaluate an unbounded CHOOSE.\nMake sure that the expression is of form CHOOSE x \\in S: P(x).\n${describeRange(expression)}`,
      );
    };
  }
  const body = getEvaluator(expression.body, environment);
  const evaluateSet = getEvaluator(set, environment);
  const coverage = environment.coverage;
  const isUniform = isUniformPredicate(expression.pattern, expression.body, environment);
  const describeNonTupleChoice = () =>
    `Attempted to compute the value of an expression of form\nCHOOSE <<x1, ... , xN>> \\in S: P, but S was not a set\nof N-tuples.\n${describeRange(expression)}`;
  const choose = (
    context: Context,
    elements: ReturnType<typeof getQuantifierElements>,
    enumerator: ChargedEnumerator | undefined,
  ) => {
    let chosen: Value | undefined;
    const pattern = expression.pattern;
    someElement(elements, (element) => {
      enumerator?.next();
      const scope = bindPattern(context.scope, pattern, element, describeNonTupleChoice);
      if (!expectBooleanBody(body(withScope(context, scope)), expression)) return isUniform;
      chosen = element;
      return true;
    });
    if (chosen !== undefined) return chosen;
    enumerator?.next();
    throw createNoChoiceError(expression);
  };
  if (coverage) {
    return (context) => {
      const base = evaluateSet(context);
      normalizeChoices(base, expression);
      const bound = getChargedBound(coverage, base, "Normalized", () =>
        getNormalizedElements(base, set, context.environment.runtime.version),
      );
      return choose(context, bound.elements, createBoundEnumerator(coverage, bound));
    };
  }
  return (context) =>
    choose(
      context,
      getChoiceElements(evaluateSet(context), expression, set, context.environment.runtime.version),
      undefined,
    );
};

export const getSortedFields = (fields: RecordField[]) =>
  [...fields].sort((left, right) => compareValues(left.name, right.name));

export const hasDuplicateFields = (sortedFields: RecordField[]) =>
  sortedFields.some((field, index) => index > 0 && sortedFields[index - 1].name === field.name);

const compileRecord = (recordFields: RecordField[], environment: Environment): Evaluator => {
  const fields = getSortedFields(recordFields);
  const values = recordFields.map((field) => getEvaluator(field.value, environment));
  if (hasDuplicateFields(fields)) {
    return (context) =>
      createRecord(
        recordFields.map((field, index): [string, Value] => [field.name, values[index](context)]),
      );
  }
  const names = fields.map((field) => field.name);
  const shape = getRecordShape(names);
  const writtenNames = recordFields.map((field) => field.name);
  if (writtenNames.some((name, index) => name !== names[index])) {
    const writtenIndexes = fields.map((field) => recordFields.indexOf(field));
    return (context) =>
      createWrittenRecord(
        names,
        writtenIndexes,
        values.map((value) => value(context)),
        writtenNames,
        shape,
      );
  }
  return (context) =>
    createSortedRecord(
      names,
      values.map((value) => value(context)),
      shape,
    );
};

const getBoundTest = (expression: Expression, environment: Environment) => {
  if (expression.kind !== "If" || environment.bodyValues.has(expression)) return undefined;
  const condition = expression.condition;
  if (
    condition.kind !== "Apply" ||
    condition.operator !== "<=" ||
    condition.args.length !== 2 ||
    isLocallyResolved(condition)
  ) {
    return undefined;
  }
  const subject = condition.args[0];
  const bound = condition.args[1];
  return subject.kind === "Identifier" &&
    isLocallyResolved(subject) &&
    !subject.resolution?.isSelf &&
    environment.boundSubstitutions.references.get(subject) === undefined &&
    bound.kind === "Number" &&
    isTlcInteger(bound.value)
    ? {
        subject,
        bound: bound.value,
        consequent: expression.consequent,
        alternative: expression.alternative,
      }
    : undefined;
};

interface BoundRange {
  expression: Expression;
  low: number;
  high: number;
}

const compileBoundDispatch = (
  expression: Expression & { kind: "If" },
  environment: Environment,
): Evaluator | undefined => {
  if (environment.coverage || environment.callStack) return undefined;
  const test = getBoundTest(expression, environment);
  const lessOrEqual = resolveGlobalOperator("<=", environment);
  if (
    test === undefined ||
    lessOrEqual?.kind !== "Builtin" ||
    lessOrEqual.name !== "<=" ||
    lessOrEqual.isLazy ||
    lessOrEqual.evaluateBinary === undefined
  ) {
    return undefined;
  }
  const evaluateLessOrEqual = lessOrEqual.evaluateBinary;
  const name = test.subject.name;
  const uppers: number[] = [];
  const leaves: Evaluator[] = [];
  const pending: BoundRange[] = [{ expression, low: -Infinity, high: Infinity }];
  for (let range = pending.pop(); range !== undefined; range = pending.pop()) {
    const inner = getBoundTest(range.expression, environment);
    if (inner !== undefined && inner.subject.name === name) {
      pending.push(
        {
          expression: inner.alternative,
          low: Math.max(range.low, inner.bound + 1),
          high: range.high,
        },
        { expression: inner.consequent, low: range.low, high: Math.min(range.high, inner.bound) },
      );
    } else if (range.low <= range.high) {
      uppers.push(range.high);
      leaves.push(getEvaluator(range.expression, environment));
    }
  }
  const subject = getEvaluator(test.subject, environment);
  const bound = test.bound;
  let consequent: Evaluator | undefined;
  let alternative: Evaluator | undefined;
  return (context) => {
    const value = subject(context);
    if (
      typeof value === "number" &&
      isReadCached(lookupScope(context.scope, name), value, context)
    ) {
      let low = 0;
      let high = uppers.length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (uppers[middle] < value) low = middle + 1;
        else high = middle;
      }
      return leaves[low](context);
    }
    const condition = evaluateLessOrEqual(value, bound);
    if (typeof condition !== "boolean") throw createConditionError(expression, condition);
    return condition
      ? (consequent ??= getEvaluator(expression.consequent, environment))(context)
      : (alternative ??= getEvaluator(expression.alternative, environment))(context);
  };
};

const compile = (expression: Expression, environment: Environment): Evaluator => {
  const bodyValue = environment.bodyValues.get(expression);
  if (bodyValue !== undefined) return () => bodyValue;
  const getChildEvaluator = (node: Expression) => getEvaluator(node, environment);
  switch (expression.kind) {
    case "Number": {
      const value = expression.value;
      return isTlcInteger(value)
        ? () => value
        : () => {
            throw createBigNumberError(expression);
          };
    }
    case "Decimal":
      return () => {
        throw createRealNumberError(expression);
      };
    case "String": {
      const value = expression.value;
      return () => value;
    }
    case "Identifier":
      return compileIdentifier(expression, environment);
    case "Apply":
      return compileApply(expression, environment);
    case "Bracket":
      return () => {
        throw new TlaEvaluationError(
          `A bracket without a function or subscript is not an expression at ${describeLocation(expression)}`,
        );
      };
    case "OperatorReference":
    case "Lambda":
      return () => {
        throw new TlaEvaluationError(
          `An operator cannot be used as a value at ${describeLocation(expression)}`,
        );
      };
    case "And": {
      const operands = expression.operands.map(getChildEvaluator);
      return (
        compileTracedJunction(expression, operands, environment.callStack) ??
        ((context) => {
          for (let index = 0; index < operands.length; index++) {
            const value = operands[index](context);
            if (typeof value !== "boolean") throw createJunctionError(expression, index, value);
            if (!value) return false;
          }
          return true;
        })
      );
    }
    case "Or": {
      const operands = expression.operands.map(getChildEvaluator);
      return (
        compileTracedJunction(expression, operands, environment.callStack) ??
        ((context) => {
          for (let index = 0; index < operands.length; index++) {
            const value = operands[index](context);
            if (typeof value !== "boolean") throw createJunctionError(expression, index, value);
            if (value) return true;
          }
          return false;
        })
      );
    }
    case "Prime": {
      const inner = getChildEvaluator(expression.expression);
      return (context) => inner(toNextContext(context));
    }
    case "Unchanged":
      return compileUnchanged(
        getChildEvaluator(expression.expression),
        expression.expression,
        environment,
      );
    case "If": {
      const dispatch = compileBoundDispatch(expression, environment);
      if (dispatch !== undefined) return dispatch;
      const condition = getChildEvaluator(expression.condition);
      const consequent = getChildEvaluator(expression.consequent);
      const alternative = getChildEvaluator(expression.alternative);
      return (context) => {
        const value = condition(context);
        if (typeof value !== "boolean") throw createConditionError(expression, value);
        return value ? consequent(context) : alternative(context);
      };
    }
    case "Case": {
      const count = expression.arms.length;
      const sources: Expression[] = [];
      const conditions: Evaluator[] = [];
      const bodies: Evaluator[] = [];
      for (let index = 0; index < count; index++) {
        const arm = expression.arms[index];
        sources.push(arm.condition);
        conditions.push(getChildEvaluator(arm.condition));
        bodies.push(getChildEvaluator(arm.body));
      }
      const other = expression.other ? getChildEvaluator(expression.other) : undefined;
      return (context) => {
        for (let index = 0; index < count; index++) {
          const value = conditions[index](context);
          if (typeof value !== "boolean") {
            throw createCaseConditionError(sources[index], value);
          }
          if (value) return bodies[index](context);
        }
        if (other) return other(context);
        throw createCaseExhaustedError(expression);
      };
    }
    case "Let": {
      const body = getChildEvaluator(expression.body);
      const definitions = getBoundDefinitions(expression, environment);
      if (definitions.length === 0) return body;
      const sites = getLetSites(definitions);
      const impure = environment.boundSubstitutions.lets.has(expression)
        ? new Set<Definition>()
        : getUncachedDefinitions(definitions, environment);
      const reevaluated =
        impure.size === 0 ? undefined : { impure, streamed: new Set<Definition>() };
      return (context) =>
        body(withScope(context, bindDefinitions(definitions, context, reevaluated, sites)));
    }
    case "Forall":
    case "Exists":
      return compileQuantifier(expression, environment);
    case "UnboundedQuantifier":
      return () => {
        const operator = expression.quantifier === "Forall" ? "\\A" : "\\E";
        if (expression.isTemporal) {
          throw createTemporalFormulaError(
            expression.quantifier === "Forall" ? "\\AA" : "\\EE",
            expression,
          );
        }
        throw new TlaEvaluationError(
          `TLC attempted to evaluate an unbounded ${operator}.\nMake sure that the expression is of form ${operator} x \\in S: P(x).\n${describeRange(expression)}`,
        );
      };
    case "Choose":
    case "SetFilter":
    case "SetMap":
      return compileSetComprehension(expression, environment);
    case "SetEnumeration": {
      const elements = expression.elements.map(getChildEvaluator);
      return (context) => createEnumeratedSet(evaluateAll(elements, context));
    }
    case "Tuple": {
      const elements = expression.elements.map(getChildEvaluator);
      return (context) => createTuple(evaluateAll(elements, context));
    }
    case "FunctionConstruction":
      return compileFunctionConstruction(expression, environment);
    case "FunctionSet": {
      const domain = getChildEvaluator(expression.domain);
      const range = getChildEvaluator(expression.range);
      const coverage = environment.coverage;
      if (!coverage) {
        return (context) => createFunctionSet(domain(context), range(context), undefined);
      }
      return (context) => {
        const keys = domain(context);
        const values = range(context);
        return createFunctionSet(keys, values, getSetCost(coverage, expression, values, keys));
      };
    }
    case "Record":
      return compileRecord(expression.fields, environment);
    case "RecordSet": {
      const fields = getSortedFields(expression.fields);
      const names = fields.map((field) => field.name);
      const writtenIndexes = fields.map((field) => expression.fields.indexOf(field));
      const sets = expression.fields.map((field) => getChildEvaluator(field.value));
      const coverage = environment.coverage;
      const isWrittenSorted = writtenIndexes.every((writtenIndex, index) => writtenIndex === index);
      if (!coverage && isWrittenSorted) {
        return (context) => createRecordSet(names, evaluateAll(sets, context), undefined);
      }
      return (context) => {
        const writtenSets = evaluateAll(sets, context);
        return createRecordSet(
          names,
          isWrittenSorted ? writtenSets : writtenIndexes.map((index) => writtenSets[index]),
          coverage && getSetCost(coverage, expression, writtenSets),
        );
      };
    }
    case "Except":
      return compileExcept(expression, environment);
    case "ExceptAt":
      return (context) => {
        const binding = lookupScope(context.scope, EXCEPT_AT);
        if (binding?.kind === "Value") return binding.value;
        if (binding?.kind === "Thunk") return readBinding(binding, context);
        throw new TlaEvaluationError(
          `@ appears outside an EXCEPT at ${describeLocation(expression)}`,
        );
      };
    case "EnabledVariable": {
      const name = expression.name;
      const index = environment.variableIndex.get(name) ?? -1;
      const substitution = getChildEvaluator(expression.substitution);
      return (context) => {
        if (context.next !== NULL_STATE && context.environment.runtime.evalControl !== "Primed") {
          return substitution(context);
        }
        const value = context.state?.[index];
        if (value === undefined) throw createUnassignedError(name, expression);
        return value;
      };
    }
    case "FunctionApplication": {
      keepLazy(expression.function, environment);
      const evaluated = getChildEvaluator(expression.function);
      const evaluateFunction = (context: Context) =>
        expectFunction(evaluated(toKeepLazyContext(context)), expression);
      const args = expression.args.map(getChildEvaluator);
      const describeMissing = getMissingArgumentDescriber(environment.runtime.version);
      const coverage = environment.coverage;
      const callStack = environment.callStack;
      const traceArguments = (evaluator: Evaluator) =>
        callStack
          ? traceEvaluator(getArgumentTuple(expression), evaluator, environment, callStack)
          : evaluator;
      if (coverage) {
        const getArgument =
          args.length === 1
            ? args[0]
            : traceArguments((context) => {
                countArgumentTuple(coverage, coverage.current, expression);
                return createTuple(args.map((argument) => argument(context)));
              });
        return (context) =>
          applyFunctionWith(
            evaluateFunction(context),
            getArgument(context),
            describeMissing,
            coverage.isMember,
            context.isKeepLazy === true,
          );
      }
      if (args.length === 1) {
        const argument = args[0];
        return (context) =>
          applyFunction(
            evaluateFunction(context),
            argument(context),
            describeMissing,
            context.isKeepLazy === true,
          );
      }
      if (callStack) {
        const getArgument = traceArguments((context) =>
          createTuple(args.map((argument) => argument(context))),
        );
        return (context) =>
          applyFunction(
            evaluateFunction(context),
            getArgument(context),
            describeMissing,
            context.isKeepLazy === true,
          );
      }
      return (context) =>
        applyFunction(
          evaluateFunction(context),
          createTuple(args.map((argument) => argument(context))),
          describeMissing,
          context.isKeepLazy === true,
        );
    }
    case "FieldAccess": {
      const record = getChildEvaluator(expression.record);
      const select = getFieldSelector(expression);
      return (context) => select(record(context));
    }
    case "Product": {
      const factors = expression.factors.map(getChildEvaluator);
      const coverage = environment.coverage;
      if (!coverage) {
        return (context) =>
          createProductSet(
            factors.map((factor) => factor(context)),
            undefined,
          );
      }
      return (context) => {
        const sets = factors.map((factor) => factor(context));
        return createProductSet(sets, getSetCost(coverage, expression, sets));
      };
    }
    case "BoxAction":
    case "AngleAction": {
      const action = getChildEvaluator(expression.action);
      const unchanged = compileUnchanged(
        getChildEvaluator(expression.subscript),
        expression.subscript,
        environment,
      );
      const isBox = expression.kind === "BoxAction";
      const form = isBox ? "[A]_e" : "<A>_e";
      return (context) => {
        const value = action(context);
        if (typeof value !== "boolean") {
          throw new TlaEvaluationError(
            `Attempted to evaluate an expression of form ${form}, but A was not a boolean.\n${describeRange(expression)}`,
          );
        }
        return isBox ? value || unchanged(context) : value && !unchanged(context);
      };
    }
    case "Enabled":
      return environment.compiler.compileEnabled(expression.expression);
    case "Label":
      return getChildEvaluator(expression.body);
    case "Selection":
      return getChildEvaluator(expression.expression);
    case "Subexpression":
      return () => {
        throw new TlaEvaluationError(
          `The subexpression reference at ${describeLocation(expression)} does not name a subexpression`,
        );
      };
    case "Always":
    case "Eventually":
    case "WeakFairness":
    case "StrongFairness":
      return () => {
        throw createTemporalFormulaError(TEMPORAL_FORMS[expression.kind], expression);
      };
  }
};
