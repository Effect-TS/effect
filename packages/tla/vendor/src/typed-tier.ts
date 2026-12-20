import {
  getArgumentName,
  getChildren,
  getDefinitionExpressions,
  getExceptAtExpression,
  getReferencedName,
  isLocallyResolved,
  isRecursiveConstruction,
  type ApplyExpression,
  type Bound,
  type Definition,
  type Expression,
  type FunctionConstructionExpression,
  type FunctionDefinition,
  type LetExpression,
  type OperatorDefinition,
  type SourceLocation,
} from "./ast";
import {
  addPage,
  ATOM_BASE,
  configureTypedTierRuntime,
  countBits,
  createArena,
  DEOPT,
  fillRankByteTable,
  FN_WIDE,
  hashPlain,
  hashState,
  HELPERS,
  holdsInvariants,
  isInModel,
  isSame,
  MASK_BITS,
  MAXIMUM_INTEGER,
  MAXIMUM_MOVES_PER_ELEMENT,
  mixHash,
  REC_WIDE,
  RecPool,
  RESERVED_BYTES,
  runFingerprinter,
  runSource,
  SPARSE,
  UNSUPPORTED,
  WIDE,
  writeVarint,
  type CodeInputs,
  type CompiledSpec,
  type Cursor,
  type FingerprinterCode,
  type KeyPosition,
  type LiveBinding,
  type Plain,
  type StateTable,
  type TypedChunkResult,
} from "./typed-tier-runtime";
import {
  getDefinitionLevel,
  isConstantLevel,
  isExpressionImpure,
  isImpureDefinition,
  isNonconstant,
} from "./dependencies";
import { CONSTANT_LEVEL, VARIABLE_LEVEL } from "./levels";
import { getLevel } from "./liveness";
import { isStackOverflow, TlaError, TlaStoreLimitError } from "./errors";
import { getBoundNames } from "./resolve";
import {
  createLiveGraph,
  getLiveAtoms,
  getStepAtoms,
  getStepTakers,
  type Lasso,
  type LiveAtom,
  type LiveSuccessor,
  type PeriodicGraph,
} from "./liveness-checker";
import type { SpecAction } from "./spec-description";
import { permuteValue, type Images } from "./symmetry";
import type { Solution } from "./tableau";
import {
  bindValue,
  evaluate,
  findGlobalName,
  getBuiltin,
  getBuiltinName,
  getDefinition,
  getStartupValue,
  hasReplayedConstant,
  hasReplayedStartupValue,
  isActionCompositionEnabled,
  isUnassigned,
  isUniformPredicate,
  mapBoundSets,
  type Environment,
  type Scope,
} from "./evaluate";
import { getContext } from "./search";
import { forEachInitialState, hasBranches } from "./successors";
import { createTypedWorkers, type TypedWorkers } from "./typed-tier-workers";
import {
  combineExtensions,
  extendFingerprint,
  FINGERPRINT_CODE,
  getFingerprintTables,
  getExtension,
  getFunctionHeaderExtension,
  getPairExtension,
  getQuadExtension,
  getRecordHeaderExtension,
  getRecordHeaderValueExtension,
  getRecordTwoFieldExtension,
  getSetHeaderExtension,
  getZeroRunTable,
  getZeroRunTableBatch,
  getZeroRunTables,
} from "./tlc/fingerprint";
import { isActualProbabilityShown, OUT_DEGREE_BUCKETS } from "./tlc/summary";
import {
  compareValues,
  createFunction,
  createModelValue,
  createProductSet,
  createSet,
  createSortedFunction,
  createSortedRecord,
  createSortedSet,
  createTuple,
  getFunctionClass,
  getIntervalSize,
  getMaximumSetSize,
  getStreamedElements,
  isEnumerable,
  isSameValue,
  isSetValue,
  isSettledValue,
  isUnenumeratedSet,
  toFiniteFunction,
  toFiniteSet,
  type FunctionValue,
  type LazyFunctionValue,
  type ModelValue,
  type SetValue,
  type UnionValue,
  type Value,
} from "./values";

configureTypedTierRuntime({
  getMaximumSetSize,
  getIntervalSize,
  getZeroRunTable,
  getZeroRunTableBatch,
  getExtension: (value) => getExtension(value as Value),
  combineExtensions,
  getSetHeaderExtension,
});

interface IntType {
  kind: "Int";
  target: IntType | MixType | undefined;
  isSequenceKey: boolean;
}

interface BoolType {
  kind: "Bool";
  target: BoolType | OptType | undefined;
}

interface StrType {
  kind: "Str";
  target: Type | undefined;
  modelValueTypes: Set<string>;
  hasString: boolean;
  isStandIn: boolean;
}

interface MixType {
  kind: "Mix";
  target: MixType | undefined;
}

interface OptType {
  kind: "Opt";
  target: OptType | undefined;
}

interface TupType {
  kind: "Tup";
  elements: Type[];
  minimum: number;
  isNullable: boolean;
  isOpen: boolean;
  target: Type | undefined;
}

interface SeqType {
  kind: "Seq";
  element: Type;
  target?: SeqType | MapType;
}

interface RecType {
  kind: "Rec";
  shapes: string[][];
  fields: Map<string, Type>;
  target: RecType | undefined;
}

interface FnType {
  kind: "Fn";
  key: Type;
  domain: Value[];
  target: SeqType | MapType | FnType | undefined;
  range: Type;
}

interface MapType {
  kind: "Map";
  keys: SetType;
  values: SeqType;
}

interface EmptyType {
  kind: "Empty";
  target: SeqType | MapType | EmptyType | RecType | undefined;
}

interface SetType {
  kind: "Set";
  element: Type;
}

interface VarType {
  kind: "Var";
  target: Type | undefined;
}

interface LambdaType {
  kind: "Lambda";
  argument: Type;
  result: Type;
}

type Type =
  | IntType
  | BoolType
  | StrType
  | SeqType
  | TupType
  | RecType
  | FnType
  | MapType
  | EmptyType
  | SetType
  | VarType
  | LambdaType
  | MixType
  | OptType;

interface Compiled {
  type: Type;
  emit: () => string;
  isInfallible?: () => boolean;
  emitEqualTo?: (other: string) => string | undefined;
  recordParts?: () => { prefix: number[]; items: string[]; itemTypes: Type["kind"][] } | undefined;
}

const isInfallible = (compiled: Compiled) => compiled.isInfallible?.() === true;

interface CodeBinding {
  kind: "Code";
  compiled: Compiled;
  source: OperatorBinding | undefined;
  function?: {
    definition: FunctionDefinition;
    type: LambdaType;
    getScope: () => TierScope;
    isNext: boolean;
  };
  isSelf?: boolean;
  constant?: Value;
  domain?: Value;
  next?: { compiled: Compiled; variables: string[] };
}

interface OperatorBinding {
  kind: "Operator";
  definition: OperatorDefinition;
  scope: TierScope;
  // TLC applies an argument by name, but keeps its value once the body evaluates it.
  value?: Compiled;
}

type Binding = CodeBinding | OperatorBinding;

type TierScope = ReadonlyMap<string, Binding>;

interface TypedActionProperty {
  action: Expression;
  subscript: Expression;
  scope: Scope | undefined;
}

interface TypedCheck {
  invariants: Expression[];
  constraints: Expression[];
  actionConstraints: Expression[];
  holdsInitialPredicates: ((state: Value[]) => boolean) | undefined;
  actionProperties: TypedActionProperty[];
  init: Expression;
  initPredicates: ReadonlyMap<Expression, Expression>;
  next: Expression;
  scope: Scope | undefined;
  isDeadlockChecked: boolean;
  // Without the fingerprint distance, TLC's fingerprints of the states aren't taken.
  isFingerprinted: boolean;
  symmetry: Images[] | undefined;
  view: Expression | undefined;
  // The variables in the order TLC compares states in.
  variableOrder: number[];
  liveness: Solution[] | undefined;
  actions: SpecAction[] | undefined;
  livenessCheck: "default" | "final" | "off";
  workers: number;
  reportInitialStates: (
    initialStates: TypedResult["initialStates"],
    graph: PeriodicGraph | undefined,
  ) => void;
  reportProgress:
    | ((generated: number, distinct: number, queued: number, depth: number) => void)
    | undefined;
}

export interface TypedResult {
  generatedStates: number;
  distinctStates: number;
  queuedStates: number;
  depth: number;
  initialStates: { generated: number; distinct: number };
  outDegrees: number[];
  deadlock: TypedPath | undefined;
  violation: TypedPath | undefined;
  lasso: TypedLasso | undefined;
  // TLC's fingerprints of the states, in runs each below the next.
  forEachFingerprintRun: (visit: (run: BigInt64Array) => void) => void;
}

interface TypedPath {
  length: number;
  isPathState: (position: number, state: Value[]) => boolean;
}

interface TypedLasso extends Lasso {
  states: { index: number; parent: number; isState: (state: Value[]) => boolean }[];
}

const UNKNOWN = { reason: "unknown" };
const INIT = { reason: "init" };

const isRetried = (error: unknown) =>
  error === UNSUPPORTED || error === UNKNOWN || error === SPARSE || error === WIDE;

const createInt = (isSequenceKey = false): IntType => ({
  kind: "Int",
  target: undefined,
  isSequenceKey,
});
const createStr = (): StrType => ({
  kind: "Str",
  target: undefined,
  modelValueTypes: new Set(),
  hasString: false,
  isStandIn: false,
});

const checkAtoms = (type: StrType) => {
  if (type.modelValueTypes.size > 1 || (type.modelValueTypes.size === 1 && type.hasString)) {
    throw UNSUPPORTED;
  }
};

const addAtom = (type: StrType, plains: Plains, value: Value) => {
  if (typeof value === "string") type.hasString = true;
  if (typeof value === "object" && value.kind === "ModelValue" && value.type !== undefined) {
    type.modelValueTypes.add(value.type);
  }
  checkAtoms(type);
  return getAtom(plains, value);
};
const createMix = (): MixType => ({ kind: "Mix", target: undefined });

const createOption = (): OptType => ({ kind: "Opt", target: undefined });
const NULL_FIELD = "\u0000";
const MAXIMUM_COMPARISONS = 8;
const MAXIMUM_INSERTION_SORT = 32;
const MAXIMUM_SCANNED_KEYS = 16;
const MAXIMUM_INLINES = 10_000;
const MAXIMUM_CONSTANT_SET = 100000;
const MAXIMUM_TABLE = 1024;
const MAXIMUM_OPENED_TUPLE = 1024;
const MINIMUM_ZERO_RUN = 8;
const MAXIMUM_ZERO_RUN = 256;

const createVar = (): VarType => ({ kind: "Var", target: undefined });

const createBool = (): BoolType => ({ kind: "Bool", target: undefined });

const typing = { isSparse: false, isVaried: false };

const resolveType = (type: Type): Type => {
  if (
    type.kind === "Map" ||
    type.kind === "Set" ||
    type.kind === "Lambda" ||
    type.target === undefined
  ) {
    return type;
  }
  const target = resolveType(type.target);
  if (type.kind === "Var") type.target = target;
  if (type.kind === "Rec" && target.kind === "Rec") type.target = target;
  return target;
};

const createTupleType = (elements: Type[]): TupType => ({
  kind: "Tup",
  elements,
  minimum: elements.length,
  isNullable: false,
  isOpen: false,
  target: undefined,
});

const openTuple = (type: Type, length: number) => {
  if (type.kind === "Var") {
    unify(type, { ...createTupleType(Array.from({ length }, createVar)), isOpen: true });
    return;
  }
  if (type.kind !== "Tup" || !type.isOpen) return;
  while (type.elements.length < length) type.elements.push(createVar());
  type.minimum = type.elements.length;
};

const isFixedTuple = (type: TupType) => type.minimum === type.elements.length && !type.isNullable;

const createRecord = (names: string[], fields: Type[]): RecType => ({
  kind: "Rec",
  shapes: [names],
  fields: new Map(names.map((name, index) => [name, fields[index]])),
  target: undefined,
});

const isSequenceKeys = (keys: Value[]) => keys.every((key, index) => key === index + 1);

const isSequenceDomain = (type: FnType) => isSequenceKeys(type.domain);

const createMap = (): MapType => ({
  kind: "Map",
  keys: { kind: "Set", element: createVar() },
  values: { kind: "Seq", element: createVar() },
});

const expectMap = (type: Type) => {
  if (resolveType(type).kind === "Empty") unify(type, createMap());
  return getMap(type);
};

const getMap = (type: Type) => {
  const resolved = resolveType(type);
  return resolved.kind === "Map" ? resolved : undefined;
};

const getShapeIndex = (record: RecType, names: string[]) =>
  record.shapes.findIndex(
    (shape) =>
      shape === names ||
      (shape.length === names.length && shape.every((name, index) => name === names[index])),
  );

const isStructure = (type: Type) => ["Seq", "Tup", "Empty", "Fn", "Map", "Set"].includes(type.kind);

const unify = (left: Type, right: Type): void => {
  const leftType = resolveType(left);
  const rightType = resolveType(right);
  if (leftType === rightType) return;
  if (leftType.kind === "Var") {
    leftType.target = rightType;
    return;
  }
  if (rightType.kind === "Var") {
    rightType.target = leftType;
    return;
  }
  if (typing.isVaried && leftType.kind === "Str" && rightType.kind === "Tup") {
    return unify(rightType, leftType);
  }
  // TLC finds an untyped model value unequal to and less than any tuple.
  if (typing.isVaried && leftType.kind === "Tup" && rightType.kind === "Str") {
    if (rightType.hasString || rightType.modelValueTypes.size > 0) throw UNSUPPORTED;
    leftType.isNullable = true;
    rightType.target = leftType;
    return;
  }
  if (rightType.kind === "Str" && rightType.isStandIn && isStructure(leftType)) {
    rightType.target = leftType;
    return;
  }
  if (leftType.kind === "Str" && leftType.isStandIn && isStructure(rightType)) {
    return unify(rightType, leftType);
  }
  if (leftType.kind === "Tup" || rightType.kind === "Tup") {
    if (
      leftType.kind === "Tup" &&
      rightType.kind === "Tup" &&
      (leftType.isOpen || rightType.isOpen)
    ) {
      const [open, other] = leftType.isOpen ? [leftType, rightType] : [rightType, leftType];
      if (!other.isOpen && open.elements.length > other.elements.length) throw UNSUPPORTED;
      openTuple(other, open.elements.length);
      open.target = other;
      for (let index = 0; index < open.elements.length; index++)
        unify(other.elements[index], open.elements[index]);
      return;
    }
    if (
      leftType.kind === "Tup" &&
      rightType.kind === "Tup" &&
      (leftType.elements.length === rightType.elements.length || typing.isVaried)
    ) {
      const [longer, shorter] =
        leftType.elements.length >= rightType.elements.length
          ? [leftType, rightType]
          : [rightType, leftType];
      shorter.target = longer;
      longer.minimum = Math.min(longer.minimum, shorter.minimum);
      longer.isNullable ||= shorter.isNullable;
      for (let index = 0; index < shorter.elements.length; index++)
        unify(longer.elements[index], shorter.elements[index]);
      return;
    }
    return unify(toSequence(leftType), toSequence(rightType));
  }
  if (leftType.kind === "Empty" && rightType.kind !== "Empty") return unify(rightType, leftType);
  if (rightType.kind === "Empty") {
    if (leftType.kind === "Fn") {
      const target: Type = isSequenceDomain(leftType)
        ? { kind: "Seq", element: createVar() }
        : createMap();
      rightType.target = target;
      return unify(target, leftType);
    }
    // TLC's empty function is also the record without fields.
    if (leftType.kind === "Rec") {
      if (getShapeIndex(leftType, []) === -1) leftType.shapes.push([]);
      rightType.target = leftType;
      return;
    }
    if (leftType.kind !== "Seq" && leftType.kind !== "Map" && leftType.kind !== "Empty") {
      throw UNSUPPORTED;
    }
    rightType.target = leftType;
    return;
  }
  const isLeftScalar =
    leftType.kind === "Int" || leftType.kind === "Str" || leftType.kind === "Mix";
  const isRightScalar =
    rightType.kind === "Int" || rightType.kind === "Str" || rightType.kind === "Mix";
  if (isLeftScalar && isRightScalar) {
    const mix: MixType =
      leftType.kind === "Mix" ? leftType : rightType.kind === "Mix" ? rightType : createMix();
    if (leftType.kind === "Str" && rightType.kind === "Str") {
      for (const type of rightType.modelValueTypes) leftType.modelValueTypes.add(type);
      leftType.hasString ||= rightType.hasString;
      leftType.isStandIn &&= rightType.isStandIn;
      checkAtoms(leftType);
    }
    if (leftType.kind === "Int" && rightType.kind === "Int") {
      leftType.isSequenceKey ||= rightType.isSequenceKey;
    }
    if (leftType.kind === rightType.kind) {
      rightType.target = leftType;
      return;
    }
    for (const type of [leftType, rightType]) {
      if (type.kind === "Str" && (type.hasString || type.modelValueTypes.size > 0))
        throw UNSUPPORTED;
      if (type !== mix) type.target = mix;
    }
    return;
  }
  const isLeftOption =
    leftType.kind === "Bool" || leftType.kind === "Opt" || leftType.kind === "Str";
  const isRightOption =
    rightType.kind === "Bool" || rightType.kind === "Opt" || rightType.kind === "Str";
  if (
    isLeftOption &&
    isRightOption &&
    [leftType.kind, rightType.kind].some((kind) => kind === "Bool" || kind === "Opt")
  ) {
    if (leftType.kind === rightType.kind) {
      rightType.target = leftType;
      return;
    }
    const option: OptType =
      leftType.kind === "Opt" ? leftType : rightType.kind === "Opt" ? rightType : createOption();
    for (const type of [leftType, rightType]) {
      if (type.kind === "Str" && (type.hasString || type.modelValueTypes.size > 0))
        throw UNSUPPORTED;
      if (type !== option) type.target = option;
    }
    return;
  }
  if (leftType.kind === "Str" && rightType.kind === "Rec") return unify(rightType, leftType);
  if (leftType.kind === "Rec" && rightType.kind === "Str") {
    if (rightType.hasString || rightType.modelValueTypes.size > 0) throw UNSUPPORTED;
    if (getShapeIndex(leftType, [NULL_FIELD]) === -1) leftType.shapes.push([NULL_FIELD]);
    if (!leftType.fields.has(NULL_FIELD)) leftType.fields.set(NULL_FIELD, createStr());
    rightType.target = leftType;
    return;
  }
  if (leftType.kind === "Fn" && rightType.kind === "Seq") return unify(rightType, leftType);
  if (leftType.kind === "Seq" && rightType.kind === "Fn") {
    if (!isSequenceDomain(rightType)) {
      if (!typing.isSparse) throw SPARSE;
      const map = createMap();
      unify(map, rightType);
      return unify(leftType, map);
    }
    rightType.target = leftType;
    return unify(leftType.element, rightType.range);
  }
  if (leftType.kind === "Fn" && rightType.kind === "Map") return unify(rightType, leftType);
  if (leftType.kind === "Map" && rightType.kind === "Fn") {
    rightType.target = leftType;
    unify(leftType.keys.element, rightType.key);
    return unify(leftType.values.element, rightType.range);
  }
  const kinds = [leftType.kind, rightType.kind];
  if (leftType.kind === "Map" && rightType.kind === "Seq") return unify(rightType, leftType);
  if (leftType.kind === "Seq" && rightType.kind === "Map" && typing.isSparse) {
    leftType.target = rightType;
    unify(rightType.keys.element, createInt());
    return unify(rightType.values.element, leftType.element);
  }
  if (kinds.includes("Seq") && (kinds.includes("Map") || kinds.includes("Rec"))) throw SPARSE;
  if ([leftType, rightType].some((type) => type.kind === "Int" && type.isSequenceKey)) throw SPARSE;
  if (leftType.kind !== rightType.kind) throw UNSUPPORTED;
  if (leftType.kind === "Map" && rightType.kind === "Map") {
    unify(leftType.keys, rightType.keys);
    return unify(leftType.values, rightType.values);
  }
  if (leftType.kind === "Seq" && rightType.kind === "Seq") {
    rightType.target = leftType;
    return unify(leftType.element, rightType.element);
  }
  if (leftType.kind === "Set" && rightType.kind === "Set") {
    return unify(leftType.element, rightType.element);
  }
  if (leftType.kind === "Fn" && rightType.kind === "Fn") {
    // TLC's functions on 1..n are sequences, so functions on two such domains share a sequence type.
    if (!isSameDomain(leftType.domain, rightType.domain)) {
      const sequence: Type = { kind: "Seq", element: createVar() };
      unify(sequence, leftType);
      return unify(sequence, rightType);
    }
    rightType.target = leftType;
    unify(leftType.key, rightType.key);
    return unify(leftType.range, rightType.range);
  }
  if (leftType.kind === "Lambda" && rightType.kind === "Lambda") {
    unify(leftType.argument, rightType.argument);
    return unify(leftType.result, rightType.result);
  }
  if (leftType.kind === "Rec" && rightType.kind === "Rec") {
    rightType.target = leftType;
    for (let index = 0; index < rightType.shapes.length; index++) {
      const shape = rightType.shapes[index];
      if (getShapeIndex(leftType, shape) === -1) leftType.shapes.push(shape);
    }
    for (const [name, field] of rightType.fields) {
      const known = leftType.fields.get(name);
      if (known) unify(known, field);
      if (!known) leftType.fields.set(name, field);
    }
  }
};

const toSequence = (type: Type): Type => {
  if (type.kind !== "Tup") return type;
  if (type.isNullable) throw UNSUPPORTED;
  const sequence: SeqType = { kind: "Seq", element: createVar() };
  type.target = sequence;
  for (let index = 0; index < type.elements.length; index++)
    unify(sequence.element, type.elements[index]);
  return sequence;
};

const getInnerTypes = (type: Type): Type[] => {
  switch (type.kind) {
    case "Seq":
    case "Set":
      return [type.element];
    case "Tup":
      return type.elements;
    case "Map":
      return [type.keys, type.values];
    case "Fn":
      return [type.range];
    case "Rec":
      return [...type.fields.values()];
    default:
      return [];
  }
};

const isRecursive = (record: RecType) => {
  const visited = new Set<Type>();
  const isReaching = (type: Type): boolean => {
    const resolved = resolveType(type);
    if (resolved === record) return true;
    if (visited.has(resolved)) return false;
    visited.add(resolved);
    return getInnerTypes(resolved).some(isReaching);
  };
  return record.shapes.length > 1 && getInnerTypes(record).some(isReaching);
};

const isMixedKeyed = (type: Type): type is MapType =>
  type.kind === "Map" && resolveType(type.keys.element).kind === "Mix";

const rejectMixedKeys = (type: Type) => {
  const visited = new Set<Type>();
  const visit = (inner: Type) => {
    const resolved = resolveType(inner);
    if (visited.has(resolved)) return;
    visited.add(resolved);
    if (isMixedKeyed(resolved)) throw UNSUPPORTED;
    for (const innerType of getInnerTypes(resolved)) visit(innerType);
  };
  visit(type);
};

const MAXIMUM_TYPE_DEPTH = 100;

const closeType = (type: Type, path: Type[] = []): Type => {
  const resolved = resolveType(type);
  if (resolved.kind === "Lambda") throw UNSUPPORTED;
  if (resolved.kind === "Rec" && resolved.shapes.length === 0) throw UNSUPPORTED;
  if (resolved.kind === "Var") {
    const integer = createInt();
    resolved.target = integer;
    return integer;
  }
  if (resolved.kind === "Empty") {
    const sequence: SeqType = { kind: "Seq", element: createInt() };
    resolved.target = sequence;
    return sequence;
  }
  const index = path.indexOf(resolved);
  if (index !== -1) {
    if (path.slice(index).some((inner) => inner.kind === "Rec" && inner.shapes.length > 1))
      return resolved;
    throw UNSUPPORTED;
  }
  // V8 compiles the code nested as deep as a type in time quadratic in its depth, and overflows its stack near 1,000 levels.
  if (path.length === MAXIMUM_TYPE_DEPTH) throw UNSUPPORTED;
  path.push(resolved);
  for (const inner of getInnerTypes(resolved)) closeType(inner, path);
  path.pop();
  return resolved;
};

const getFieldNames = (value: FunctionValue) => value.domain.map(String).sort();

const getFieldType = (record: RecType, name: string) => {
  const known = record.fields.get(name);
  if (known) return known;
  const type: Type = createVar();
  record.fields.set(name, type);
  return type;
};

const getField = (value: FunctionValue, name: string) => value.range[value.domain.indexOf(name)];

const getIntervalBounds = (elements: Value[]) => {
  if (elements.length === 0) return undefined;
  const low = elements[0];
  if (typeof low !== "number") return undefined;
  const isInterval = elements.every((element, index) => element === low + index);
  return isInterval ? { low, high: low + elements.length - 1 } : undefined;
};

const unifyElements = (elements: Type[], element: Type) => {
  for (const inner of elements) unify(element, inner);
};

const getValueType = (value: Value, plains: Plains): Type => {
  if (typeof value === "number") return createInt();
  if (typeof value === "boolean") return createBool();
  if (typeof value === "string" || value.kind === "ModelValue") {
    const type = createStr();
    addAtom(type, plains, value);
    return type;
  }
  if (value.kind === "LazyFunction") return getValueType(toFiniteFunction(value), plains);
  if (value.kind === "Interval") return { kind: "Set", element: createInt() };
  if (value.kind !== "Function") {
    const element: Type = createVar();
    for (const inner of getElements(value)) unify(element, getValueType(inner, plains));
    return { kind: "Set", element };
  }
  if (value.domain.length === 0 && plains.isSparse) return { kind: "Empty", target: undefined };
  if (value.functionClass === "tuple" || value.domain.length === 0) {
    const elements = value.range.map((inner) => getValueType(inner, plains));
    if (plains.isTupled && elements.length > 0) return createTupleType(elements);
    const element: Type = createVar();
    unifyElements(elements, element);
    return { kind: "Seq", element };
  }
  if (value.functionClass === "record") {
    const names = getFieldNames(value);
    return createRecord(
      names,
      names.map((name) => getValueType(getField(value, name), plains)),
    );
  }
  const range: Type = createVar();
  for (const inner of value.range) unify(range, getValueType(inner, plains));
  return createFnType(value.domain, range, plains);
};

const isSameDomain = (left: Value[], right: Value[]) =>
  left === right ||
  (left.length === right.length && left.every((key, index) => isSameValue(key, right[index])));

const unifyValue = (type: Type, value: Value, plains: Plains): void => {
  if (typeof value === "object" && value.kind === "LazyFunction") {
    return unifyValue(type, toFiniteFunction(value), plains);
  }
  const resolved = resolveType(type);
  const isMatch =
    (resolved.kind === "Int" && typeof value === "number") ||
    (resolved.kind === "Bool" && typeof value === "boolean") ||
    (resolved.kind === "Str" && typeof value === "string" && plains.ids.has(value)) ||
    (resolved.kind === "Mix" && typeof value === "number");
  if (isMatch) return;
  if (resolved.kind === "Set" && typeof value === "object" && value.kind !== "Function") {
    const elements = getElements(value);
    for (let index = 0; index < elements.length; index++)
      unifyValue(resolved.element, elements[index], plains);
    return;
  }
  if (typeof value !== "object" || value.kind !== "Function" || value.domain.length === 0) {
    return unify(resolved, getValueType(value, plains));
  }
  if (resolved.kind === "Seq" && value.functionClass === "tuple") {
    for (let index = 0; index < value.range.length; index++)
      unifyValue(resolved.element, value.range[index], plains);
    return;
  }
  if (resolved.kind === "Rec" && value.functionClass === "record") {
    const names = getFieldNames(value);
    if (getShapeIndex(resolved, names) === -1) return unify(resolved, getValueType(value, plains));
    for (let index = 0; index < names.length; index++) {
      const name = names[index];
      unifyValue(getFieldType(resolved, name), getField(value, name), plains);
    }
    return;
  }
  const isSameFunction =
    resolved.kind === "Fn" &&
    value.functionClass !== "tuple" &&
    value.functionClass !== "record" &&
    isSameDomain(resolved.domain, value.domain);
  if (!isSameFunction) return unify(resolved, getValueType(value, plains));
  for (const inner of value.range) unifyValue(resolved.range, inner, plains);
};

const createFnType = (domain: Value[], range: Type, plains: Plains): FnType => {
  const key: Type = createVar();
  for (const element of domain) unify(key, getValueType(element, plains));
  return {
    kind: "Fn",
    key,
    domain,
    range,
    target: undefined,
  };
};

interface Plains {
  ids: Map<string | ModelValue, number>;
  values: (string | ModelValue)[];
  isMaskUsed: boolean;
  isStrMaskUsed: boolean;
  isRecMaskUsed: boolean;
  isPackedFnUsed: boolean;
  recPools: Map<RecType, RecPool>;
  recPoolList: RecPool[];
  isSparse: boolean;
  isTupled: boolean;
  isVaried: boolean;
  isGuessed: boolean;
  isInitCompiled: boolean;
}

const createRecComparator = (
  type: RecType,
  values: (string | ModelValue)[],
): ((left: Plain[], right: Plain[]) => number) => {
  const offset = type.shapes.length === 1 ? 0 : 1;
  const orders = type.shapes.map((shape) =>
    shape.toSorted((left, right) => compareValues(left, right)),
  );
  const shapeCount = orders.length;
  const shapeOrder = orders.flatMap((left) => orders.map((right) => compareShapes(left, right)));
  const fieldPositions = type.shapes.map((shape, tag) =>
    orders[tag].map((field) => offset + shape.indexOf(field)),
  );
  const fieldIsStr = type.shapes.map((_shape, tag) =>
    orders[tag].map((field) => closeType(getFieldType(type, field)).kind === "Str"),
  );
  return (left, right) => {
    if (left === right) return 0;
    let tag = 0;
    if (offset === 1) {
      const leftTag = Number(left[0]);
      const rightTag = Number(right[0]);
      if (leftTag !== rightTag) return shapeOrder[leftTag * shapeCount + rightTag];
      tag = leftTag;
    }
    const positions = fieldPositions[tag];
    const isStrs = fieldIsStr[tag];
    for (let index = 0; index < positions.length; index++) {
      const position = positions[index];
      const cmp = isStrs[index]
        ? compareAtoms(values[Number(left[position])], values[Number(right[position])])
        : Number(left[position]) - Number(right[position]);
      if (cmp !== 0) return cmp;
    }
    return 0;
  };
};

const isScalarRecType = (type: RecType) =>
  !isRecursive(type) &&
  type.shapes.length > 0 &&
  getShapeIndex(type, [NULL_FIELD]) === -1 &&
  type.shapes.every((shape) =>
    shape.every((field) => {
      const kind = closeType(getFieldType(type, field)).kind;
      return kind === "Int" || kind === "Str" || kind === "Bool";
    }),
  );

const getRecPool = (type: Type, plains: Plains): RecPool => {
  const resolved = resolveType(type);
  const element = resolved.kind === "Set" ? closeType(resolved.element) : closeType(resolved);
  if (element.kind !== "Rec") throw UNSUPPORTED;
  const existing = plains.recPools.get(element);
  if (existing !== undefined) return existing;
  const offset = element.shapes.length === 1 ? 0 : 1;
  let maxLen = offset;
  for (let index = 0; index < element.shapes.length; index++) {
    const len = offset + element.shapes[index].length;
    if (len > maxLen) maxLen = len;
  }
  const pool = new RecPool(maxLen, createRecComparator(element, plains.values));
  plains.recPools.set(element, pool);
  plains.recPoolList.push(pool);
  return pool;
};

const getRecPoolIndex = (type: Type, plains: Plains): number => {
  const pool = getRecPool(type, plains);
  return plains.recPoolList.indexOf(pool);
};

const getAtom = (plains: Plains, value: Value) => {
  if (typeof value !== "string" && (typeof value !== "object" || value.kind !== "ModelValue")) {
    throw UNSUPPORTED;
  }
  const known = plains.ids.get(value);
  if (known !== undefined) return known;
  // TLC's fingerprint keeps only the low byte of each character, so it merges such strings.
  if (typeof value === "string" && Array.from(value).some((item) => item.charCodeAt(0) > 0xff)) {
    throw UNSUPPORTED;
  }
  plains.ids.set(value, plains.values.push(value) - 1);
  return plains.values.length - 1;
};

const compareAtoms = (left: string | ModelValue, right: string | ModelValue) => {
  if (typeof left === "object" && left.kind === "ModelValue") {
    return typeof right === "object" && right.kind === "ModelValue" ? left.rank - right.rank : -1;
  }
  return typeof right === "string" ? compareValues(left, right) : 1;
};

const getOptionAtom = (plains: Plains, value: Value) => {
  if (typeof value === "object" && value.kind === "ModelValue" && value.type === undefined) {
    return getAtom(plains, value);
  }
  throw UNSUPPORTED;
};

const getMixedAtom = (plains: Plains, value: Value) => {
  if (typeof value === "object" && value.kind === "ModelValue" && value.type === undefined) {
    return ATOM_BASE + getAtom(plains, value);
  }
  throw UNSUPPORTED;
};

const isIntMask = (type: Type, plains: Plains) => {
  const resolved = resolveType(type);
  if (resolved.kind !== "Set") throw UNSUPPORTED;
  return closeType(resolved.element).kind === "Int" && plains.isMaskUsed;
};

const isStrMask = (type: Type, plains: Plains) => {
  const resolved = resolveType(type);
  if (resolved.kind !== "Set") throw UNSUPPORTED;
  return closeType(resolved.element).kind === "Str" && plains.isStrMaskUsed;
};

const isRecMask = (type: Type, plains: Plains) => {
  const resolved = resolveType(type);
  if (resolved.kind !== "Set") throw UNSUPPORTED;
  if (!plains.isRecMaskUsed) return false;
  const element = closeType(resolved.element);
  return element.kind === "Rec" && isScalarRecType(element);
};

const isMask = (type: Type, plains: Plains) =>
  isIntMask(type, plains) || isStrMask(type, plains) || isRecMask(type, plains);

interface FnPack {
  len: number;
  bits: number;
  mask: number;
  isBool: boolean;
}

const getFnPack = (type: Type, plains: Plains): FnPack | undefined => {
  if (!plains.isPackedFnUsed) return undefined;
  const resolved = resolveType(type);
  if (resolved.kind !== "Fn") return undefined;
  const len = resolved.domain.length;
  if (len < 2) return undefined;
  const range = closeType(resolved.range);
  if (range.kind === "Bool") {
    if (len > MASK_BITS) return undefined;
    return { len, bits: 1, mask: 1, isBool: true };
  }
  if (range.kind === "Int" || range.kind === "Str") {
    if (len > 15) return undefined;
    const bits = Math.min(8, Math.floor(MASK_BITS / len));
    if (bits < 2) return undefined;
    return { len, bits, mask: (1 << bits) - 1, isBool: false };
  }
  return undefined;
};

const isMapKeyMask = (type: Type, plains: Plains) => {
  if (isStrMask(type, plains)) throw WIDE;
  if (isRecMask(type, plains)) throw REC_WIDE;
  return isIntMask(type, plains);
};

const getMaskBitIdsCode = (type: Type, plains: Plains, code: string) =>
  isRecMask(type, plains)
    ? `RP[${getRecPoolIndex(type, plains)}].bitIds(${code})`
    : isStrMask(type, plains)
      ? `H.strBits(R, RI, ${code})`
      : `H.bits(${code})`;

const getMaskElementsCode = (type: Type, plains: Plains, code: string) =>
  isRecMask(type, plains)
    ? `RP[${getRecPoolIndex(type, plains)}].elements(${code})`
    : isStrMask(type, plains)
      ? `H.strBits(R, RI, ${code})`
      : `H.bits(${code})`;

const parseSmallNonNegInt = (code: string, limit: number): number | undefined => {
  if (!/^\d+$/.test(code)) return undefined;
  const value = Number(code);
  return value < limit ? value : undefined;
};

const isNumericTypeKind = (kind: Type["kind"]) => kind === "Int" || kind === "Str";

const isSimpleIdent = (code: string) => /^[a-zA-Z_$]\w*$/.test(code);

const getIndexRange = (
  program: Program,
  expression: string,
): readonly [number, number] | undefined => {
  const direct = program.intRanges.get(expression);
  if (direct !== undefined) return direct;
  const match = /^\(?([a-zA-Z_$]\w*)\)?(?:\s*-\s*(\d+))?$/.exec(expression);
  if (match === null) return undefined;
  const range = program.intRanges.get(match[1]);
  if (range === undefined) return undefined;
  const offset = match[2] === undefined ? 0 : Number(match[2]);
  return [range[0] - offset, range[1] - offset];
};

const getMaskBitExpr = (program: Program, setType: Type, item: Compiled): string => {
  if (!isRecMask(setType, program.plains)) {
    const code = item.emit();
    const small = parseSmallNonNegInt(code, MASK_BITS);
    if (small !== undefined) return String(1 << small);
    const range = getIndexRange(program, code);
    if (range !== undefined && range[0] >= 0 && range[1] < MASK_BITS) return `(1 << (${code}))`;
    return `H.bit(${code})`;
  }
  const poolIndex = getRecPoolIndex(setType, program.plains);
  const parts = item.recordParts?.();
  if (parts !== undefined) {
    const all = [...parts.prefix.map(String), ...parts.items];
    const allNumeric = [...parts.prefix.map(() => true), ...parts.itemTypes.map(isNumericTypeKind)];
    if (all.length === 2) {
      const first = parseSmallNonNegInt(all[0], 4);
      const second = parseSmallNonNegInt(all[1], 32);
      if (first !== undefined && second !== undefined) {
        return `(RP[${poolIndex}].fast2[${(first << 5) | second}] || RP[${poolIndex}].bit2(${first}, ${second}))`;
      }
      return `RP[${poolIndex}].bit2(${all[0]}, ${all[1]})`;
    }
    if (all.length === 3) {
      const first = parseSmallNonNegInt(all[0], 4);
      const third = parseSmallNonNegInt(all[2], 16);
      if (first !== undefined && third !== undefined) {
        const second = parseSmallNonNegInt(all[1], 16);
        if (second !== undefined) {
          return `(RP[${poolIndex}].fast3[${(first << 8) | (second << 4) | third}] || RP[${poolIndex}].bit3(${first}, ${second}, ${third}))`;
        }
        if (allNumeric[1] && isSimpleIdent(all[1])) {
          const base = (first << 8) | third;
          const range = program.intRanges.get(all[1]);
          if (range !== undefined && range[0] >= 0 && range[1] < 16) {
            return `(RP[${poolIndex}].fast3[${base} | ((${all[1]}) << 4)] || RP[${poolIndex}].bit3(${first}, ${all[1]}, ${third}))`;
          }
          return `(((${all[1]}) >>> 0) < 16 ? (RP[${poolIndex}].fast3[${base} | ((${all[1]}) << 4)] || RP[${poolIndex}].bit3(${first}, ${all[1]}, ${third})) : RP[${poolIndex}].bit3(${first}, ${all[1]}, ${third}))`;
        }
      }
      return `RP[${poolIndex}].bit3(${all[0]}, ${all[1]}, ${all[2]})`;
    }
  }
  return `RP[${poolIndex}].bit(${item.emit()})`;
};

const getMaskExcludeExpr = (program: Program, setType: Type, item: Compiled): string => {
  if (!isRecMask(setType, program.plains)) {
    const code = item.emit();
    const small = parseSmallNonNegInt(code, MASK_BITS);
    if (small !== undefined) return String(1 << small);
    const range = getIndexRange(program, code);
    if (range !== undefined && range[0] >= 0 && range[1] < MASK_BITS) return `(1 << (${code}))`;
    return `H.bit(${code})`;
  }
  const poolIndex = getRecPoolIndex(setType, program.plains);
  const parts = item.recordParts?.();
  if (parts !== undefined) {
    const all = [...parts.prefix.map(String), ...parts.items];
    const allNumeric = [...parts.prefix.map(() => true), ...parts.itemTypes.map(isNumericTypeKind)];
    if (all.length === 2) {
      const first = parseSmallNonNegInt(all[0], 4);
      const second = parseSmallNonNegInt(all[1], 32);
      if (first !== undefined && second !== undefined) {
        return `RP[${poolIndex}].fast2[${(first << 5) | second}]`;
      }
      return `RP[${poolIndex}].maskOf2(${all[0]}, ${all[1]})`;
    }
    if (all.length === 3) {
      const first = parseSmallNonNegInt(all[0], 4);
      const third = parseSmallNonNegInt(all[2], 16);
      if (first !== undefined && third !== undefined) {
        const second = parseSmallNonNegInt(all[1], 16);
        if (second !== undefined) {
          return `RP[${poolIndex}].fast3[${(first << 8) | (second << 4) | third}]`;
        }
        if (allNumeric[1] && isSimpleIdent(all[1])) {
          const base = (first << 8) | third;
          const range = program.intRanges.get(all[1]);
          if (range !== undefined && range[0] >= 0 && range[1] < 16) {
            return `RP[${poolIndex}].fast3[${base} | ((${all[1]}) << 4)]`;
          }
          return `(((${all[1]}) >>> 0) < 16 ? RP[${poolIndex}].fast3[${base} | ((${all[1]}) << 4)] : RP[${poolIndex}].maskOf3(${first}, ${all[1]}, ${third}))`;
        }
      }
      return `RP[${poolIndex}].maskOf3(${all[0]}, ${all[1]}, ${all[2]})`;
    }
  }
  return `RP[${poolIndex}].maskOf(${item.emit()})`;
};

const getMaskHasExpr = (
  program: Program,
  setType: Type,
  setCode: string,
  item: Compiled,
): string => {
  if (!isRecMask(setType, program.plains)) {
    const code = item.emit();
    const small = parseSmallNonNegInt(code, MASK_BITS);
    if (small !== undefined) return `(((${setCode}) & ${1 << small}) !== 0)`;
    const range = getIndexRange(program, code);
    if (range !== undefined && range[0] >= 0 && range[1] < MASK_BITS) {
      return `(((${setCode}) & (1 << (${code}))) !== 0)`;
    }
    return `H.has(${setCode}, ${code})`;
  }
  const poolIndex = getRecPoolIndex(setType, program.plains);
  const parts = item.recordParts?.();
  if (parts !== undefined) {
    const all = [...parts.prefix.map(String), ...parts.items];
    const allNumeric = [...parts.prefix.map(() => true), ...parts.itemTypes.map(isNumericTypeKind)];
    if (all.length === 2) {
      const first = parseSmallNonNegInt(all[0], 4);
      const second = parseSmallNonNegInt(all[1], 32);
      if (first !== undefined && second !== undefined) {
        return `(((${setCode}) & RP[${poolIndex}].fast2[${(first << 5) | second}]) !== 0)`;
      }
      return `RP[${poolIndex}].has2(${setCode}, ${all[0]}, ${all[1]})`;
    }
    if (all.length === 3) {
      const first = parseSmallNonNegInt(all[0], 4);
      const third = parseSmallNonNegInt(all[2], 16);
      if (first !== undefined && third !== undefined) {
        const second = parseSmallNonNegInt(all[1], 16);
        if (second !== undefined) {
          return `(((${setCode}) & RP[${poolIndex}].fast3[${(first << 8) | (second << 4) | third}]) !== 0)`;
        }
        if (allNumeric[1] && isSimpleIdent(all[1])) {
          const base = (first << 8) | third;
          const range = program.intRanges.get(all[1]);
          if (range !== undefined && range[0] >= 0 && range[1] < 16) {
            return `(((${setCode}) & RP[${poolIndex}].fast3[${base} | ((${all[1]}) << 4)]) !== 0)`;
          }
          return `(((${all[1]}) >>> 0) < 16 ? (((${setCode}) & RP[${poolIndex}].fast3[${base} | ((${all[1]}) << 4)]) !== 0) : RP[${poolIndex}].has3(${setCode}, ${first}, ${all[1]}, ${third}))`;
        }
      }
      return `RP[${poolIndex}].has3(${setCode}, ${all[0]}, ${all[1]}, ${all[2]})`;
    }
  }
  return `RP[${poolIndex}].has(${setCode}, ${item.emit()})`;
};

const getElements = (value: Value) => {
  if (isEnumerable(value) && getSize(value) <= getMaximumSetSize()) {
    return toFiniteSet(value).elements;
  }
  throw UNSUPPORTED;
};

const getSize = (value: Value): number => {
  if (typeof value !== "object") throw UNSUPPORTED;
  switch (value.kind) {
    case "Interval":
      return Math.max(0, value.high - value.low + 1);
    case "Subset":
      return 2 ** getSize(value.base);
    case "FunctionSet":
      return getSize(value.range) ** getSize(value.domain);
    case "RecordSet":
      return value.sets.reduce((size: number, set) => size * getSize(set), 1);
    case "ProductSet":
      return value.factors.reduce((size: number, set) => size * getSize(set), 1);
    case "Union":
      if (getSize(value.base) > getMaximumSetSize()) throw UNSUPPORTED;
      break;
    case "SetOperation":
      if (
        value.operator === "\\cup" &&
        Math.max(getSize(value.left), getSize(value.right)) > getMaximumSetSize()
      ) {
        throw UNSUPPORTED;
      }
      break;
  }
  if (isEnumerable(value)) return toFiniteSet(value).elements.length;
  throw UNSUPPORTED;
};

const getConstantElements = (value: Value) => {
  if (getSize(value) > MAXIMUM_CONSTANT_SET) throw UNSUPPORTED;
  return getElements(value);
};

const getEmptyRecordCode = (program: Program, record: RecType) =>
  record.shapes.length === 1 ? "H.EMPTY" : addConstant(program, [getShapeIndex(record, [])]);

const getEmptyMap = (map: MapType, plains: Plains) => [isMapKeyMask(map.keys, plains) ? 0 : [], []];

const toPlain = (value: Value, type: Type, plains: Plains): Plain => {
  if (typeof value === "object" && value.kind === "LazyFunction") {
    return toPlain(toFiniteFunction(value), type, plains);
  }
  const resolved = resolveType(type);
  if (resolved.kind === "Int") {
    if (typeof value === "number") return value;
    throw UNSUPPORTED;
  }
  if (resolved.kind === "Bool") {
    if (typeof value === "boolean") return value;
    throw UNSUPPORTED;
  }
  if (resolved.kind === "Opt")
    return typeof value === "boolean" ? value : getOptionAtom(plains, value);
  if (resolved.kind === "Str") return addAtom(resolved, plains, value);
  if (resolved.kind === "Mix")
    return typeof value === "number" ? value : getMixedAtom(plains, value);
  if (resolved.kind === "Set") {
    if (!isMask(resolved, plains)) {
      return getElements(value).map((inner) => toPlain(inner, resolved.element, plains));
    }
    if (isRecMask(resolved, plains)) {
      const pool = getRecPool(resolved, plains);
      return getElements(value).reduce<number>((mask, element) => {
        const plainRec = toPlain(element, resolved.element, plains);
        if (!Array.isArray(plainRec)) throw UNSUPPORTED;
        return mask | pool.bit(plainRec);
      }, 0);
    }
    if (isStrMask(resolved, plains)) {
      const elementType = closeType(resolved.element);
      if (elementType.kind !== "Str") throw UNSUPPORTED;
      return getElements(value).reduce<number>((mask, element) => {
        const atom = addAtom(elementType, plains, element);
        if (atom >= 0 && atom < MASK_BITS) return mask | (1 << atom);
        throw WIDE;
      }, 0);
    }
    return getElements(value).reduce<number>((mask, element) => {
      if (typeof element === "number" && element >= 0 && element < MASK_BITS) {
        return mask | (1 << element);
      }
      throw WIDE;
    }, 0);
  }
  if (resolved.kind === "Rec" && typeof value === "object" && value.kind === "ModelValue") {
    const tag = getShapeIndex(resolved, [NULL_FIELD]);
    if (tag === -1 || value.type !== undefined) throw UNSUPPORTED;
    const atom = getAtom(plains, value);
    return resolved.shapes.length === 1 ? [atom] : [tag, atom];
  }
  if (resolved.kind === "Tup" && typeof value === "object" && value.kind === "ModelValue") {
    if (resolved.isNullable && value.type === undefined) return getAtom(plains, value);
    throw UNSUPPORTED;
  }
  if (typeof value !== "object" || value.kind !== "Function") throw UNSUPPORTED;
  if (resolved.kind === "Map") {
    return [
      toPlain(createSet(value.domain), resolved.keys, plains),
      value.range.map((inner) => toPlain(inner, resolved.values.element, plains)),
    ];
  }
  if (resolved.kind === "Seq") {
    return value.range.map((inner) => toPlain(inner, resolved.element, plains));
  }
  if (resolved.kind === "Tup") {
    if (
      value.functionClass !== "tuple" ||
      value.range.length < resolved.minimum ||
      value.range.length > resolved.elements.length
    ) {
      throw UNSUPPORTED;
    }
    return value.range.map((inner, index) => toPlain(inner, resolved.elements[index], plains));
  }
  if (resolved.kind === "Rec") {
    const names = getFieldNames(value);
    const tag = getShapeIndex(resolved, names);
    if (tag === -1) throw UNSUPPORTED;
    const fields = names.map((name) =>
      toPlain(getField(value, name), getFieldType(resolved, name), plains),
    );
    return resolved.shapes.length === 1 ? fields : [tag, ...fields];
  }
  if (resolved.kind === "Fn") {
    unify(resolved, createFnType(value.domain, resolved.range, plains));
    const pack = getFnPack(resolved, plains);
    if (pack !== undefined) {
      let packed = 0;
      for (let index = 0; index < value.range.length; index++) {
        const item = toPlain(value.range[index], resolved.range, plains);
        if (pack.isBool) {
          if (item) packed |= 1 << index;
        } else {
          const scalar = Number(item);
          if (scalar < 0 || scalar > pack.mask) throw FN_WIDE;
          packed |= scalar << (index * pack.bits);
        }
      }
      return packed;
    }
    return value.range.map((inner) => toPlain(inner, resolved.range, plains));
  }
  throw UNSUPPORTED;
};

const getMaskElements = (mask: number) => {
  const elements: number[] = [];
  for (let rest = mask; rest !== 0; rest &= rest - 1) elements.push(31 - Math.clz32(rest & -rest));
  return elements;
};

const getItems = (plain: Plain) => (Array.isArray(plain) ? plain : []);

const createValueReader = (type: Type, plains: Plains): ((plain: Plain) => Value) => {
  const resolved = resolveType(type);
  if (resolved.kind === "Int" || resolved.kind === "Bool")
    return (plain) => {
      if (Array.isArray(plain)) throw UNSUPPORTED;
      return plain;
    };
  if (resolved.kind === "Str") return (plain) => plains.values[Number(plain)];
  if (resolved.kind === "Opt") {
    return (plain) => (typeof plain === "boolean" ? plain : plains.values[Number(plain)]);
  }
  if (resolved.kind === "Mix") {
    return (plain) => {
      const scalar = Number(plain);
      return scalar < ATOM_BASE ? scalar : plains.values[scalar - ATOM_BASE];
    };
  }
  if (resolved.kind === "Set") {
    if (isIntMask(resolved, plains))
      return (plain) => createSortedSet(getMaskElements(Number(plain)));
    if (isStrMask(resolved, plains)) {
      return (plain) =>
        createSet(getMaskElements(Number(plain)).map((atom) => plains.values[atom]));
    }
    if (isRecMask(resolved, plains)) {
      const pool = getRecPool(resolved, plains);
      const readElement = createValueReader(resolved.element, plains);
      return (plain) =>
        createSet(getMaskElements(Number(plain)).map((id) => readElement(pool.records[id])));
    }
    const readElement = createValueReader(resolved.element, plains);
    return (plain) => createSet(getItems(plain).map(readElement));
  }
  if (resolved.kind === "Seq") {
    const readElement = createValueReader(resolved.element, plains);
    return (plain) => createTuple(getItems(plain).map(readElement));
  }
  if (resolved.kind === "Tup") {
    const readers = resolved.elements.map((element) => createValueReader(element, plains));
    return (plain) =>
      resolved.isNullable && typeof plain === "number"
        ? plains.values[plain]
        : createTuple(getItems(plain).map((item, index) => readers[index](item)));
  }
  if (resolved.kind === "Fn") {
    const readRange = createValueReader(resolved.range, plains);
    const pack = getFnPack(resolved, plains);
    if (pack !== undefined) {
      return (plain) => {
        const packed = Number(plain);
        // eslint-disable-next-line unicorn/no-new-array
        const range = new Array<Value>(pack.len);
        for (let index = 0; index < pack.len; index++) {
          range[index] = readRange(
            pack.isBool
              ? ((packed >>> index) & 1) !== 0
              : (packed >>> (index * pack.bits)) & pack.mask,
          );
        }
        return createSortedFunction(resolved.domain, range);
      };
    }
    return (plain) => createSortedFunction(resolved.domain, getItems(plain).map(readRange));
  }
  if (resolved.kind === "Map") {
    const readKey = createValueReader(resolved.keys.element, plains);
    const readValue = createValueReader(resolved.values.element, plains);
    const isMasked = isMapKeyMask(resolved.keys, plains);
    return (plain) => {
      const [keys, values] = getItems(plain);
      const domain = isMasked ? getMaskElements(Number(keys)) : getItems(keys).map(readKey);
      const range = getItems(values);
      return createFunction(domain.map((key, index) => [key, readValue(range[index])]));
    };
  }
  if (resolved.kind !== "Rec") throw UNSUPPORTED;
  const getShapes = () =>
    getRecordShapes(resolved).map((shape) => ({
      ...shape,
      readers: shape.types.map((field) => createValueReader(field, plains)),
    }));
  let shapes: ReturnType<typeof getShapes> | undefined;
  const isTagged = resolved.shapes.length > 1;
  return (plain) => {
    const items = getItems(plain);
    shapes ??= getShapes();
    const shape = shapes[isTagged ? Number(items[0]) : 0];
    const fields = isTagged ? items.slice(1) : items;
    if (shape.isNull) return plains.values[Number(fields[0])];
    return createSortedRecord(
      shape.names,
      shape.order.map((field, index) => shape.readers[index](fields[field])),
    );
  };
};

// A shape lists its fields by name, but TLC orders a record's fields as it first saw the names.
const getRecordShapes = (resolved: RecType) =>
  resolved.shapes.map((names) => {
    const order = names
      .map((_value, index) => index)
      .sort((left, right) => compareValues(names[left], names[right]));
    return {
      names: order.map((index) => names[index]),
      order,
      isNull: names.length === 1 && names[0] === NULL_FIELD,
      types: order.map((index) => getFieldType(resolved, names[index])),
    };
  });

const createStateFingerprinter = (types: Type[], order: Projection[], plains: Plains) => {
  if (plains.isStrMaskUsed && plains.values.length > MASK_BITS) throw WIDE;
  const ranks = getRanks(plains.values);
  const rankOrder = getRankOrder(ranks);
  const atoms = Int32Array.from(plains.values.flatMap(getExtension));
  const domains: Int32Array[] = [];
  const fallbacks: ((plain: Plain) => void)[] = [];
  const words = new Int32Array(2);
  const functions = new Map<string, string>();
  const runs = new Set<number>();
  let longest = MAXIMUM_ZERO_RUN;
  const addZeroRun = (length: number) => {
    if (length > longest) longest = length;
    const isRun = length >= MINIMUM_ZERO_RUN && length <= MAXIMUM_ZERO_RUN;
    if (isRun) runs.add(length);
    return isRun;
  };
  const inspectExtensions = (extensions: Int32Array, start = 0) => {
    let isAllRuns = extensions.length > start;
    let hasRuns = false;
    let isUniformLength = extensions.length > start;
    const firstLength = extensions.length > start ? extensions[start] : 0;
    for (let index = start; index < extensions.length; index += 3) {
      const length = extensions[index];
      if (length !== firstLength) isUniformLength = false;
      if (addZeroRun(length)) hasRuns = true;
      else isAllRuns = false;
    }
    return { isAllRuns, hasRuns, isUniformLength, firstLength };
  };
  let count = 0;
  let inlinedChars = 0;
  const code = FINGERPRINT_CODE;
  const atomInfo = inspectExtensions(atoms);
  const getExtensionCode = (
    info: ReturnType<typeof inspectExtensions>,
    lengthCode: string,
    highCode: string,
    lowCode: string,
    uniformRunTable?: string,
  ) => {
    if (info.isUniformLength && info.hasRuns) {
      return code.scalarRun(uniformRunTable ?? `Z[${info.firstLength}]`, highCode, lowCode);
    }
    if (info.isUniformLength) return code.scalarFixed(info.firstLength, highCode, lowCode);
    if (info.isAllRuns) return code.scalarLookupRun(lengthCode, highCode, lowCode);
    if (info.hasRuns) return code.scalarLookup(lengthCode, highCode, lowCode);
    return code.scalar(lengthCode, highCode, lowCode);
  };
  const getAtomCode = (atom: string) =>
    `${atom} *= 3; ${getExtensionCode(atomInfo, `A[${atom}]`, `A[${atom} + 1]`, `A[${atom} + 2]`)}`;
  const isInlineableRecord = (resolved: Type): resolved is RecType => {
    if (resolved.kind !== "Rec" || isRecursive(resolved) || resolved.shapes.length > 4) {
      return false;
    }
    for (let shapeIndex = 0; shapeIndex < resolved.shapes.length; shapeIndex++) {
      const shape = resolved.shapes[shapeIndex];
      if (shape.length > 4) return false;
      for (let fieldIndex = 0; fieldIndex < shape.length; fieldIndex++) {
        const fieldName = shape[fieldIndex];
        if (fieldName === NULL_FIELD) continue;
        const kind = resolveType(getFieldType(resolved, fieldName)).kind;
        if (kind !== "Str" && kind !== "Bool" && kind !== "Int") return false;
      }
    }
    return true;
  };
  const isInlineableComposite = (resolved: Type): boolean => {
    if (isInlineableRecord(resolved)) return true;
    if (inlinedChars >= 6000) return false;
    if (
      resolved.kind === "Set" &&
      (isIntMask(resolved, plains) || isStrMask(resolved, plains) || isRecMask(resolved, plains))
    ) {
      return true;
    }
    if (
      resolved.kind === "Fn" &&
      resolveType(resolved.range).kind === "Str" &&
      resolved.domain.length <= 8
    ) {
      return true;
    }
    return false;
  };
  const getCode = (type: Type, plain: string): string => {
    const resolved = resolveType(type);
    const name = `p${count++}`;
    if (resolved.kind === "Int") return code.integer(plain);
    if (resolved.kind === "Bool") return code.boolean(plain);
    if (resolved.kind === "Str") return `{ let ${name} = ${plain}; ${getAtomCode(name)} }`;
    if (resolved.kind === "Opt") {
      return `{ let ${name} = ${plain}; if (typeof ${name} === "boolean") { ${code.boolean(name)} } else { ${getAtomCode(name)} } }`;
    }
    if (resolved.kind === "Mix") {
      return `{ let ${name} = ${plain}; if (${name} < ${ATOM_BASE}) { ${code.integer(name)} } else { ${name} -= ${ATOM_BASE}; ${getAtomCode(name)} } }`;
    }
    if (isInlineableComposite(resolved)) {
      const inlineBody = getCompositeCode(resolved, name);
      if (inlineBody !== undefined) {
        inlinedChars += inlineBody.length;
        return `{ const ${name} = ${plain}; ${inlineBody} }`;
      }
    }
    // V8 won't optimize a function as large as a big state's fingerprint, so each type has one.
    const outer = count;
    count = 0;
    const body = getCompositeCode(resolved, "q");
    count = outer;
    if (body === undefined) {
      const read = createValueReader(type, plains);
      const fallback = fallbacks.push((item) => extendFingerprint(words, read(item))) - 1;
      return `W[0] = l; W[1] = h; X[${fallback}](${plain}); l = W[0]; h = W[1];`;
    }
    const call = functions.get(body) ?? `f${functions.size}`;
    functions.set(body, call);
    return `W[0] = l; W[1] = h; ${call}(${plain}); l = W[0]; h = W[1];`;
  };
  const getCompositeCode = (resolved: Type, name: string): string | undefined => {
    // A mask's bits are its elements, in TLC's order for Int and rank-remapped for Str.
    if (resolved.kind === "Set" && isIntMask(resolved, plains)) {
      return `${code.set(`H.count(${name})`)} for (let r${name} = ${name}; r${name} !== 0; r${name} &= r${name} - 1) { ${code.integer(`(31 - Math.clz32(r${name} & -r${name}))`)} }`;
    }
    if (resolved.kind === "Set" && isStrMask(resolved, plains)) {
      const atomCount = plains.values.length;
      if (atomCount === 0) return code.set("0");
      const rankedAtoms = new Int32Array(atomCount * 3);
      for (let rank = 0; rank < atomCount; rank++) {
        const atomBase = rankOrder[rank] * 3;
        rankedAtoms[rank * 3] = atoms[atomBase];
        rankedAtoms[rank * 3 + 1] = atoms[atomBase + 1];
        rankedAtoms[rank * 3 + 2] = atoms[atomBase + 2];
      }
      if (atomCount <= 8) {
        const size = 1 << atomCount;
        const rankedTable = new Int32Array(size * 3);
        const distinct = new Set<number>();
        let maxLen = 5;
        for (let rm = 1; rm < size; rm++) {
          const highBit = 31 - Math.clz32(rm);
          const prev = rm ^ (1 << highBit);
          const elemBase = highBit * 3;
          if (prev === 0) {
            rankedTable[rm * 3] = rankedAtoms[elemBase];
            rankedTable[rm * 3 + 1] = rankedAtoms[elemBase + 1];
            rankedTable[rm * 3 + 2] = rankedAtoms[elemBase + 2];
          } else {
            const ext = combineExtensions(
              rankedTable[prev * 3],
              rankedTable[prev * 3 + 1],
              rankedTable[prev * 3 + 2],
              rankedAtoms[elemBase],
              rankedAtoms[elemBase + 1],
              rankedAtoms[elemBase + 2],
            );
            rankedTable[rm * 3] = ext[0];
            rankedTable[rm * 3 + 1] = ext[1];
            rankedTable[rm * 3 + 2] = ext[2];
          }
          const total = 5 + rankedTable[rm * 3];
          distinct.add(total);
          if (total > maxLen) maxLen = total;
        }
        if (distinct.size <= 32 && maxLen <= MAXIMUM_ZERO_RUN) {
          const rankByte = new Int32Array(256);
          fillRankByteTable(rankByte, ranks, atomCount, 0);
          const headers = Array.from({ length: atomCount + 1 }, (_v, bits) =>
            getSetHeaderExtension(bits),
          );
          const fullTable = new Int32Array(size * 3);
          for (let raw = 0; raw < size; raw++) {
            const header = headers[countBits(raw)];
            const rm = rankByte[raw];
            if (rm === 0) {
              fullTable[raw * 3] = header[0];
              fullTable[raw * 3 + 1] = header[1];
              fullTable[raw * 3 + 2] = header[2];
            } else {
              const ext = combineExtensions(
                header[0],
                header[1],
                header[2],
                rankedTable[rm * 3],
                rankedTable[rm * 3 + 1],
                rankedTable[rm * 3 + 2],
              );
              fullTable[raw * 3] = ext[0];
              fullTable[raw * 3 + 1] = ext[1];
              fullTable[raw * 3 + 2] = ext[2];
            }
          }
          const fullDomain = domains.push(fullTable) - 1;
          const fullInfo = inspectExtensions(fullTable);
          const fullEntry = getExtensionCode(
            fullInfo,
            `d${name}[o${name}]`,
            `d${name}[o${name} + 1]`,
            `d${name}[o${name} + 2]`,
          );
          return `const d${name} = D[${fullDomain}]; const o${name} = 3 * ${name}; ${fullEntry}`;
        }
      }
      const groups = Math.max(1, (atomCount + 7) >> 3);
      const rankTables = new Int32Array(groups * 256);
      for (let group = 0; group < groups; group++) {
        const slice = new Int32Array(256);
        fillRankByteTable(slice, ranks, atomCount, group * 8);
        rankTables.set(slice, group * 256);
      }
      const rankTableDomain = domains.push(rankTables) - 1;
      const rankMaskExpr =
        groups === 1
          ? `rt${name}[${name} & 255]`
          : groups === 2
            ? `(rt${name}[${name} & 255] | rt${name}[256 | (${name} >>> 8)])`
            : `(rt${name}[${name} & 255] | rt${name}[256 | ((${name} >>> 8) & 255)] | rt${name}[512 | ((${name} >>> 16) & 255)]${groups > 3 ? ` | rt${name}[768 | (${name} >>> 24)]` : ""})`;
      const chunkCodes: string[] = [];
      for (let bitOffset = 0, chunkIdx = 0; bitOffset < atomCount; chunkIdx++) {
        let width = Math.min(8, atomCount - bitOffset);
        if (width > 5) {
          const checkDistinct = new Set<number>();
          let checkMax = 0;
          const limit = 1 << width;
          const lens = new Int32Array(limit);
          for (let mask = 1; mask < limit; mask++) {
            const highBit = 31 - Math.clz32(mask);
            const sum = lens[mask ^ (1 << highBit)] + rankedAtoms[(bitOffset + highBit) * 3];
            lens[mask] = sum;
            checkDistinct.add(sum);
            if (sum > checkMax) checkMax = sum;
          }
          if (checkDistinct.size > 20 || checkMax > MAXIMUM_ZERO_RUN) {
            width = Math.min(4, atomCount - bitOffset);
          }
        }
        const limit = 1 << width;
        const chunkTable = new Int32Array(limit * 3);
        for (let mask = 1; mask < limit; mask++) {
          const highBit = 31 - Math.clz32(mask);
          const prev = mask ^ (1 << highBit);
          const elemBase = (bitOffset + highBit) * 3;
          if (prev === 0) {
            chunkTable[mask * 3] = rankedAtoms[elemBase];
            chunkTable[mask * 3 + 1] = rankedAtoms[elemBase + 1];
            chunkTable[mask * 3 + 2] = rankedAtoms[elemBase + 2];
          } else {
            const ext = combineExtensions(
              chunkTable[prev * 3],
              chunkTable[prev * 3 + 1],
              chunkTable[prev * 3 + 2],
              rankedAtoms[elemBase],
              rankedAtoms[elemBase + 1],
              rankedAtoms[elemBase + 2],
            );
            chunkTable[mask * 3] = ext[0];
            chunkTable[mask * 3 + 1] = ext[1];
            chunkTable[mask * 3 + 2] = ext[2];
          }
        }
        const chunkDomain = domains.push(chunkTable) - 1;
        const chunkInfo = inspectExtensions(chunkTable, 3);
        const chunkRun =
          chunkInfo.isUniformLength && chunkInfo.hasRuns
            ? `const z${name}_${chunkIdx} = Z[${chunkInfo.firstLength}];`
            : "";
        const chunkEntry = getExtensionCode(
          chunkInfo,
          `dc${name}_${chunkIdx}[oc${name}_${chunkIdx}]`,
          `dc${name}_${chunkIdx}[oc${name}_${chunkIdx} + 1]`,
          `dc${name}_${chunkIdx}[oc${name}_${chunkIdx} + 2]`,
          `z${name}_${chunkIdx}`,
        );
        const maskExpr =
          bitOffset === 0
            ? `(rm${name} & ${limit - 1})`
            : bitOffset + width >= atomCount
              ? `(rm${name} >>> ${bitOffset})`
              : `((rm${name} >>> ${bitOffset}) & ${limit - 1})`;
        chunkCodes.push(
          `{ const c${name}_${chunkIdx} = ${maskExpr}; if (c${name}_${chunkIdx} !== 0) { const dc${name}_${chunkIdx} = D[${chunkDomain}]; ${chunkRun} const oc${name}_${chunkIdx} = 3 * c${name}_${chunkIdx}; ${chunkEntry} } }`,
        );
        bitOffset += width;
      }
      return `const rt${name} = D[${rankTableDomain}]; ${code.set(`H.count(${name})`)} const rm${name} = ${rankMaskExpr}; ${chunkCodes.join(" ")}`;
    }
    if (resolved.kind === "Set" && isRecMask(resolved, plains)) {
      const poolIndex = getRecPoolIndex(resolved, plains);
      const pool = plains.recPoolList[poolIndex];
      const readElement = createValueReader(resolved.element, plains);
      longest = Math.max(longest, pool.ensureFingerprints(readElement, runs));
      return `const rp${name} = RP[${poolIndex}]; if (rp${name}.fpDirty) rp${name}.ensureChunkTables(); if (rp${name}.fpChunkMode === 1) { const fl${name} = rp${name}.fullLen; const fe${name} = rp${name}.fullExt; const fr${name} = rp${name}.fullRuns; ${code.scalarMaybeRun(`fr${name}[${name}]`, `fl${name}[${name}]`, `fe${name}[${name} << 1]`, `fe${name}[(${name} << 1) | 1]`)} } else if (rp${name}.fpChunkMode === 2) { ${code.set(`H.count(${name})`)} const nl${name} = rp${name}.nibLen; const ne${name} = rp${name}.nibExt; const nr${name} = rp${name}.nibRuns; for (let rm${name} = rp${name}.rankMask(${name}), nb${name} = 0; rm${name} !== 0; rm${name} >>>= 4, nb${name} += 16) { const ni${name} = rm${name} & 15; if (ni${name} !== 0) { const nk${name} = nb${name} | ni${name}; ${code.scalarMaybeRun(`nr${name}[nk${name}]`, `nl${name}[nk${name}]`, `ne${name}[nk${name} << 1]`, `ne${name}[(nk${name} << 1) | 1]`)} } } } else if (rp${name}.fpChunkMode === 0) { ${code.set("0")} } else { const fp${name} = rp${name}.rankFpExt; const fl${name} = rp${name}.rankFpLen; const rr${name} = rp${name}.rankRuns; ${code.set(`H.count(${name})`)} for (let rm${name} = rp${name}.rankMask(${name}); rm${name} !== 0; rm${name} &= rm${name} - 1) { const r${name} = 31 - Math.clz32(rm${name} & -rm${name}); ${code.scalarMaybeRun(`rr${name}[r${name}]`, `fl${name}[r${name}]`, `fp${name}[r${name} << 1]`, `fp${name}[(r${name} << 1) | 1]`)} } }`;
    }
    if (resolved.kind === "Seq") {
      return `${code.function(`${name}.length`)} for (let i${name} = 0; i${name} < ${name}.length; i${name}++) { ${code.integer(`(i${name} + 1)`)} ${getCode(resolved.element, `${name}[i${name}]`)} }`;
    }
    // Sets, and the keys of functions, are kept sorted in TLC's order.
    if (resolved.kind === "Set") {
      return `${code.set(`${name}.length`)} for (let i${name} = 0; i${name} < ${name}.length; i${name}++) { ${getCode(resolved.element, `${name}[i${name}]`)} }`;
    }
    if (resolved.kind === "Map" && isMapKeyMask(resolved.keys, plains)) {
      return `const k${name} = ${name}[0]; const v${name} = ${name}[1]; ${code.function(`H.count(k${name})`)} for (let r${name} = k${name}, i${name} = 0; r${name} !== 0; r${name} &= r${name} - 1, i${name}++) { ${code.integer(`(31 - Math.clz32(r${name} & -r${name}))`)} ${getCode(resolved.values.element, `v${name}[i${name}]`)} }`;
    }
    if (resolved.kind === "Map") {
      return `const k${name} = ${name}[0]; const v${name} = ${name}[1]; ${code.function(`k${name}.length`)} for (let i${name} = 0; i${name} < k${name}.length; i${name}++) { ${getCode(resolved.keys.element, `k${name}[i${name}]`)} ${getCode(resolved.values.element, `v${name}[i${name}]`)} }`;
    }
    if (resolved.kind === "Tup" && isFixedTuple(resolved)) {
      const items = resolved.elements.map(
        (element, index) =>
          `${code.integer(String(index + 1))} ${getCode(element, `${name}[${index}]`)}`,
      );
      return `${code.function(String(items.length))} ${items.join(" ")}`;
    }
    if (resolved.kind === "Tup") {
      const items = resolved.elements.map((element, index) => {
        const item = `${code.integer(String(index + 1))} ${getCode(element, `${name}[${index}]`)}`;
        return index < resolved.minimum ? item : `if (${name}.length > ${index}) { ${item} }`;
      });
      const tuple = `${code.function(`${name}.length`)} ${items.join(" ")}`;
      return resolved.isNullable
        ? `if (typeof ${name} === "number") { let n${name} = ${name}; ${getAtomCode(`n${name}`)} } else { ${tuple} }`
        : tuple;
    }
    if (resolved.kind === "Fn") {
      const rangeType = resolveType(resolved.range);
      const pack = getFnPack(resolved, plains);
      if (
        rangeType.kind === "Str" &&
        plains.values.length > 0 &&
        plains.values.length <= 16 &&
        resolved.domain.length >= 3 &&
        Math.floor(resolved.domain.length / 3) *
          plains.values.length *
          plains.values.length *
          plains.values.length <=
          8192
      ) {
        const atomCount = plains.values.length;
        const tripleCount = Math.floor(resolved.domain.length / 3);
        const fnHeader = getFunctionHeaderExtension(resolved.domain.length);
        const pairExts: number[][][] = [];
        for (let dIndex = 0; dIndex < resolved.domain.length; dIndex++) {
          const domainKey = resolved.domain[dIndex];
          const row: number[][] = [];
          for (let aIndex = 0; aIndex < atomCount; aIndex++) {
            row.push(getPairExtension(domainKey, plains.values[aIndex]));
          }
          pairExts.push(row);
        }
        const parts: string[] = [];
        const getElemExpr = (dIndex: number) =>
          pack !== undefined
            ? dIndex === 0
              ? `(${name} & ${pack.mask})`
              : `((${name} >>> ${dIndex * pack.bits}) & ${pack.mask})`
            : `${name}[${dIndex}]`;
        for (let tIndex = 0; tIndex < tripleCount; tIndex++) {
          const baseD = tIndex * 3;
          const row0 = pairExts[baseD];
          const row1 = pairExts[baseD + 1];
          const row2 = pairExts[baseD + 2];
          const table = new Int32Array(atomCount * atomCount * atomCount * 3);
          let offset = 0;
          for (let a0 = 0; a0 < atomCount; a0++) {
            const p0 =
              tIndex === 0
                ? combineExtensions(
                    fnHeader[0],
                    fnHeader[1],
                    fnHeader[2],
                    row0[a0][0],
                    row0[a0][1],
                    row0[a0][2],
                  )
                : row0[a0];
            for (let a1 = 0; a1 < atomCount; a1++) {
              const p01 = combineExtensions(
                p0[0],
                p0[1],
                p0[2],
                row1[a1][0],
                row1[a1][1],
                row1[a1][2],
              );
              for (let a2 = 0; a2 < atomCount; a2++) {
                const p012 = combineExtensions(
                  p01[0],
                  p01[1],
                  p01[2],
                  row2[a2][0],
                  row2[a2][1],
                  row2[a2][2],
                );
                table[offset] = p012[0];
                table[offset + 1] = p012[1];
                table[offset + 2] = p012[2];
                offset += 3;
              }
            }
          }
          const domainIdx = domains.push(table) - 1;
          const info = inspectExtensions(table);
          const run =
            info.isUniformLength && info.hasRuns
              ? `const z${name}_${tIndex} = Z[${info.firstLength}];`
              : "";
          const entry = getExtensionCode(
            info,
            `dt${name}_${tIndex}[ot${name}_${tIndex}]`,
            `dt${name}_${tIndex}[ot${name}_${tIndex} + 1]`,
            `dt${name}_${tIndex}[ot${name}_${tIndex} + 2]`,
            `z${name}_${tIndex}`,
          );
          const e0 = getElemExpr(baseD);
          const e1 = getElemExpr(baseD + 1);
          const e2 = getElemExpr(baseD + 2);
          parts.push(
            `{ const dt${name}_${tIndex} = D[${domainIdx}]; ${run} const ot${name}_${tIndex} = 3 * ((${e0} * ${atomCount} + ${e1}) * ${atomCount} + ${e2}); ${entry} }`,
          );
        }
        const remStart = tripleCount * 3;
        const rem = resolved.domain.length - remStart;
        if (rem === 2) {
          const row0 = pairExts[remStart];
          const row1 = pairExts[remStart + 1];
          const table = new Int32Array(atomCount * atomCount * 3);
          let offset = 0;
          for (let a0 = 0; a0 < atomCount; a0++) {
            for (let a1 = 0; a1 < atomCount; a1++) {
              const p01 = combineExtensions(
                row0[a0][0],
                row0[a0][1],
                row0[a0][2],
                row1[a1][0],
                row1[a1][1],
                row1[a1][2],
              );
              table[offset] = p01[0];
              table[offset + 1] = p01[1];
              table[offset + 2] = p01[2];
              offset += 3;
            }
          }
          const domainIdx = domains.push(table) - 1;
          const info = inspectExtensions(table);
          const run =
            info.isUniformLength && info.hasRuns ? `const zt${name} = Z[${info.firstLength}];` : "";
          const entry = getExtensionCode(
            info,
            `dt${name}[ot${name}]`,
            `dt${name}[ot${name} + 1]`,
            `dt${name}[ot${name} + 2]`,
            `zt${name}`,
          );
          parts.push(
            `{ const dt${name} = D[${domainIdx}]; ${run} const ot${name} = 3 * (${getElemExpr(remStart)} * ${atomCount} + ${getElemExpr(remStart + 1)}); ${entry} }`,
          );
        } else if (rem === 1) {
          const row0 = pairExts[remStart];
          const table = new Int32Array(atomCount * 3);
          for (let a0 = 0; a0 < atomCount; a0++) {
            table[a0 * 3] = row0[a0][0];
            table[a0 * 3 + 1] = row0[a0][1];
            table[a0 * 3 + 2] = row0[a0][2];
          }
          const domainIdx = domains.push(table) - 1;
          const info = inspectExtensions(table);
          const run =
            info.isUniformLength && info.hasRuns ? `const zt${name} = Z[${info.firstLength}];` : "";
          const entry = getExtensionCode(
            info,
            `dt${name}[ot${name}]`,
            `dt${name}[ot${name} + 1]`,
            `dt${name}[ot${name} + 2]`,
            `zt${name}`,
          );
          parts.push(
            `{ const dt${name} = D[${domainIdx}]; ${run} const ot${name} = 3 * ${getElemExpr(remStart)}; ${entry} }`,
          );
        }
        return parts.join(" ");
      }
      if (
        rangeType.kind === "Str" &&
        plains.values.length > 0 &&
        plains.values.length <= 32 &&
        resolved.domain.length >= 2 &&
        Math.floor(resolved.domain.length / 2) * plains.values.length * plains.values.length <= 4096
      ) {
        const atomCount = plains.values.length;
        const pairCount = Math.floor(resolved.domain.length / 2);
        const pairStride = atomCount * atomCount * 3;
        const fnHeader = getFunctionHeaderExtension(resolved.domain.length);
        const firstPaired = new Int32Array(pairStride);
        let firstOffset = 0;
        for (let firstAtom = 0; firstAtom < atomCount; firstAtom++) {
          const firstValue = plains.values[firstAtom];
          for (let secondAtom = 0; secondAtom < atomCount; secondAtom++) {
            const quad = getQuadExtension(
              resolved.domain[0],
              firstValue,
              resolved.domain[1],
              plains.values[secondAtom],
            );
            const combined = combineExtensions(
              fnHeader[0],
              fnHeader[1],
              fnHeader[2],
              quad[0],
              quad[1],
              quad[2],
            );
            firstPaired[firstOffset] = combined[0];
            firstPaired[firstOffset + 1] = combined[1];
            firstPaired[firstOffset + 2] = combined[2];
            firstOffset += 3;
          }
        }
        const firstDomain = domains.push(firstPaired) - 1;
        const firstInfo = inspectExtensions(firstPaired);
        const firstRun =
          firstInfo.isUniformLength && firstInfo.hasRuns
            ? `const z0${name} = Z[${firstInfo.firstLength}];`
            : "";
        const firstEntry = getExtensionCode(
          firstInfo,
          `d0${name}[o0${name}]`,
          `d0${name}[o0${name} + 1]`,
          `d0${name}[o0${name} + 2]`,
          `z0${name}`,
        );
        const firstExpr =
          pack !== undefined
            ? `3 * ((${name} & ${pack.mask}) * ${atomCount} + ((${name} >>> ${pack.bits}) & ${pack.mask}))`
            : `3 * (${name}[0] * ${atomCount} + ${name}[1])`;
        const firstCode = `{ const d0${name} = D[${firstDomain}]; ${firstRun} const o0${name} = ${firstExpr}; ${firstEntry} }`;
        let restCode = "";
        if (pairCount > 1) {
          const restCount = pairCount - 1;
          const paired = new Int32Array(restCount * pairStride);
          let offset = 0;
          for (let pairIndex = 1; pairIndex < pairCount; pairIndex++) {
            const firstKey = resolved.domain[pairIndex * 2];
            const secondKey = resolved.domain[pairIndex * 2 + 1];
            for (let firstAtom = 0; firstAtom < atomCount; firstAtom++) {
              const firstValue = plains.values[firstAtom];
              for (let secondAtom = 0; secondAtom < atomCount; secondAtom++) {
                const quad = getQuadExtension(
                  firstKey,
                  firstValue,
                  secondKey,
                  plains.values[secondAtom],
                );
                paired[offset] = quad[0];
                paired[offset + 1] = quad[1];
                paired[offset + 2] = quad[2];
                offset += 3;
              }
            }
          }
          const pairDomain = domains.push(paired) - 1;
          const pairInfo = inspectExtensions(paired);
          const pairRun =
            pairInfo.isUniformLength && pairInfo.hasRuns
              ? `const z${name} = Z[${pairInfo.firstLength}];`
              : "";
          const pairEntry = getExtensionCode(
            pairInfo,
            `d${name}[o${name}]`,
            `d${name}[o${name} + 1]`,
            `d${name}[o${name} + 2]`,
            `z${name}`,
          );
          if (pack !== undefined) {
            if (restCount <= 3) {
              const steps: string[] = [];
              for (let r = 0; r < restCount; r++) {
                const shift0 = (r + 1) * 2 * pack.bits;
                const shift1 = shift0 + pack.bits;
                steps.push(
                  `{ const o${name} = ${r * pairStride} + 3 * (((${name} >>> ${shift0}) & ${pack.mask}) * ${atomCount} + ((${name} >>> ${shift1}) & ${pack.mask})); ${pairEntry} }`,
                );
              }
              restCode = `{ const d${name} = D[${pairDomain}]; ${pairRun} ${steps.join(" ")} }`;
            } else {
              restCode = `{ const d${name} = D[${pairDomain}]; ${pairRun} let pv${name} = ${name} >>> ${pack.bits * 2}; for (let b${name} = 0; b${name} < ${restCount * pairStride}; b${name} += ${pairStride}) { const o${name} = b${name} + 3 * ((pv${name} & ${pack.mask}) * ${atomCount} + ((pv${name} >>> ${pack.bits}) & ${pack.mask})); pv${name} >>>= ${pack.bits * 2}; ${pairEntry} } }`;
            }
          } else {
            restCode = `{ const d${name} = D[${pairDomain}]; ${pairRun} for (let i${name} = 2, b${name} = 0; i${name} < ${pairCount * 2}; i${name} += 2, b${name} += ${pairStride}) { const o${name} = b${name} + 3 * (${name}[i${name}] * ${atomCount} + ${name}[i${name} + 1]); ${pairEntry} } }`;
          }
        }
        const pairEnd = pairCount * 2;
        let tailCode = "";
        if (pairEnd < resolved.domain.length) {
          const lastKey = resolved.domain[pairEnd];
          const lastTable = new Int32Array(atomCount * 3);
          for (let atomIndex = 0; atomIndex < atomCount; atomIndex++) {
            const pair = getPairExtension(lastKey, plains.values[atomIndex]);
            lastTable[atomIndex * 3] = pair[0];
            lastTable[atomIndex * 3 + 1] = pair[1];
            lastTable[atomIndex * 3 + 2] = pair[2];
          }
          const lastDomain = domains.push(lastTable) - 1;
          const lastInfo = inspectExtensions(lastTable);
          const lastRun =
            lastInfo.isUniformLength && lastInfo.hasRuns
              ? `const zt${name} = Z[${lastInfo.firstLength}];`
              : "";
          const lastEntry = getExtensionCode(
            lastInfo,
            `dt${name}[ot${name}]`,
            `dt${name}[ot${name} + 1]`,
            `dt${name}[ot${name} + 2]`,
            `zt${name}`,
          );
          const tailItem =
            pack !== undefined
              ? `((${name} >>> ${pairEnd * pack.bits}) & ${pack.mask})`
              : `${name}[${pairEnd}]`;
          tailCode = `{ const dt${name} = D[${lastDomain}]; ${lastRun} const ot${name} = 3 * ${tailItem}; ${lastEntry} }`;
        }
        return `${firstCode} ${restCode} ${tailCode}`;
      }
      if (
        rangeType.kind === "Str" &&
        plains.values.length > 0 &&
        resolved.domain.length * plains.values.length <= 4096
      ) {
        const atomCount = plains.values.length;
        const combined = new Int32Array(resolved.domain.length * atomCount * 3);
        let offset = 0;
        for (let domainIndex = 0; domainIndex < resolved.domain.length; domainIndex++) {
          const domainKey = resolved.domain[domainIndex];
          for (let atomIndex = 0; atomIndex < atomCount; atomIndex++) {
            const pair = getPairExtension(domainKey, plains.values[atomIndex]);
            combined[offset] = pair[0];
            combined[offset + 1] = pair[1];
            combined[offset + 2] = pair[2];
            offset += 3;
          }
        }
        const domain = domains.push(combined) - 1;
        const info = inspectExtensions(combined);
        const run =
          info.isUniformLength && info.hasRuns ? `const z${name} = Z[${info.firstLength}];` : "";
        const stride = atomCount * 3;
        const entry = getExtensionCode(
          info,
          `d${name}[o${name}]`,
          `d${name}[o${name} + 1]`,
          `d${name}[o${name} + 2]`,
          `z${name}`,
        );
        if (pack !== undefined) {
          return `const d${name} = D[${domain}]; ${run} ${code.function(String(pack.len))} let pv${name} = ${name}; for (let b${name} = 0; b${name} < ${pack.len * stride}; b${name} += ${stride}, pv${name} >>>= ${pack.bits}) { const o${name} = b${name} + 3 * (pv${name} & ${pack.mask}); ${entry} }`;
        }
        return `const d${name} = D[${domain}]; ${run} ${code.function(`${name}.length`)} for (let i${name} = 0, b${name} = 0; i${name} < ${name}.length; i${name}++, b${name} += ${stride}) { const o${name} = b${name} + 3 * ${name}[i${name}]; ${entry} }`;
      }
      if (
        rangeType.kind === "Bool" &&
        resolved.domain.length > 0 &&
        resolved.domain.length <= 2048
      ) {
        const combined = new Int32Array(resolved.domain.length * 6);
        let offset = 0;
        for (let domainIndex = 0; domainIndex < resolved.domain.length; domainIndex++) {
          const domainKey = resolved.domain[domainIndex];
          const falsePair = getPairExtension(domainKey, false);
          const truePair = getPairExtension(domainKey, true);
          combined[offset] = falsePair[0];
          combined[offset + 1] = falsePair[1];
          combined[offset + 2] = falsePair[2];
          combined[offset + 3] = truePair[0];
          combined[offset + 4] = truePair[1];
          combined[offset + 5] = truePair[2];
          offset += 6;
        }
        const domain = domains.push(combined) - 1;
        const info = inspectExtensions(combined);
        const run =
          info.isUniformLength && info.hasRuns ? `const z${name} = Z[${info.firstLength}];` : "";
        const entry = getExtensionCode(
          info,
          `d${name}[o${name}]`,
          `d${name}[o${name} + 1]`,
          `d${name}[o${name} + 2]`,
          `z${name}`,
        );
        if (pack !== undefined) {
          return `const d${name} = D[${domain}]; ${run} ${code.function(String(pack.len))} let pv${name} = ${name}; for (let b${name} = 0; b${name} < ${pack.len * 6}; b${name} += 6, pv${name} >>>= 1) { const o${name} = b${name} + ((pv${name} & 1) !== 0 ? 3 : 0); ${entry} }`;
        }
        return `const d${name} = D[${domain}]; ${run} ${code.function(`${name}.length`)} for (let i${name} = 0, b${name} = 0; i${name} < ${name}.length; i${name}++, b${name} += 6) { const o${name} = b${name} + (${name}[i${name}] ? 3 : 0); ${entry} }`;
      }
      const extensions = Int32Array.from(resolved.domain.flatMap(getExtension));
      const domain = domains.push(extensions) - 1;
      const index = `3 * i${name}`;
      const info = inspectExtensions(extensions);
      const run =
        info.isUniformLength && info.hasRuns ? `const z${name} = Z[${info.firstLength}];` : "";
      const key = getExtensionCode(
        info,
        `d${name}[${index}]`,
        `d${name}[${index} + 1]`,
        `d${name}[${index} + 2]`,
        `z${name}`,
      );
      if (pack !== undefined) {
        const item = pack.isBool ? `((pv${name} & 1) !== 0)` : `(pv${name} & ${pack.mask})`;
        return `const d${name} = D[${domain}]; ${run} ${code.function(String(pack.len))} let pv${name} = ${name}; for (let i${name} = 0; i${name} < ${pack.len}; i${name}++, pv${name} >>>= ${pack.bits}) { ${key} ${getCode(resolved.range, item)} }`;
      }
      return `const d${name} = D[${domain}]; ${run} ${code.function(`${name}.length`)} for (let i${name} = 0; i${name} < ${name}.length; i${name}++) { ${key} ${getCode(resolved.range, `${name}[i${name}]`)} }`;
    }
    if (resolved.kind === "Rec" && !isRecursive(resolved)) {
      const offset = resolved.shapes.length > 1 ? 1 : 0;
      const cases = getRecordShapes(resolved).map((shape) => {
        if (shape.isNull)
          return `{ let n${name} = ${name}[${offset}]; ${getAtomCode(`n${name}`)} }`;
        if (shape.order.length === 0) return code.function("0");
        if (shape.order.length === 2) {
          const firstType = resolveType(shape.types[0]);
          const secondType = resolveType(shape.types[1]);
          const firstValueCode = `${name}[${shape.order[0] + offset}]`;
          const secondValueCode = `${name}[${shape.order[1] + offset}]`;
          if (
            firstType.kind === "Str" &&
            secondType.kind === "Str" &&
            plains.values.length > 0 &&
            plains.values.length <= 64
          ) {
            const atomCount = plains.values.length;
            const combined = new Int32Array(atomCount * atomCount * 3);
            let tableOffset = 0;
            for (let firstAtom = 0; firstAtom < atomCount; firstAtom++) {
              const firstValue = plains.values[firstAtom];
              for (let secondAtom = 0; secondAtom < atomCount; secondAtom++) {
                const pair = getRecordTwoFieldExtension(
                  2,
                  shape.names[0],
                  firstValue,
                  shape.names[1],
                  plains.values[secondAtom],
                );
                combined[tableOffset] = pair[0];
                combined[tableOffset + 1] = pair[1];
                combined[tableOffset + 2] = pair[2];
                tableOffset += 3;
              }
            }
            const table = domains.push(combined) - 1;
            const info = inspectExtensions(combined);
            const entry = getExtensionCode(
              info,
              `t${name}[o${name}]`,
              `t${name}[o${name} + 1]`,
              `t${name}[o${name} + 2]`,
            );
            return `{ const t${name} = D[${table}]; const o${name} = 3 * (${firstValueCode} * ${atomCount} + ${secondValueCode}); ${entry} }`;
          }
          if (
            ((firstType.kind === "Str" && secondType.kind === "Bool") ||
              (firstType.kind === "Bool" && secondType.kind === "Str")) &&
            plains.values.length > 0 &&
            plains.values.length <= 512
          ) {
            const isFirstStr = firstType.kind === "Str";
            const atomCount = plains.values.length;
            const combined = new Int32Array(atomCount * 6);
            let tableOffset = 0;
            for (let atomIndex = 0; atomIndex < atomCount; atomIndex++) {
              const atomValue = plains.values[atomIndex];
              const falsePair = isFirstStr
                ? getRecordTwoFieldExtension(2, shape.names[0], atomValue, shape.names[1], false)
                : getRecordTwoFieldExtension(2, shape.names[0], false, shape.names[1], atomValue);
              const truePair = isFirstStr
                ? getRecordTwoFieldExtension(2, shape.names[0], atomValue, shape.names[1], true)
                : getRecordTwoFieldExtension(2, shape.names[0], true, shape.names[1], atomValue);
              combined[tableOffset] = falsePair[0];
              combined[tableOffset + 1] = falsePair[1];
              combined[tableOffset + 2] = falsePair[2];
              combined[tableOffset + 3] = truePair[0];
              combined[tableOffset + 4] = truePair[1];
              combined[tableOffset + 5] = truePair[2];
              tableOffset += 6;
            }
            const table = domains.push(combined) - 1;
            const info = inspectExtensions(combined);
            const entry = getExtensionCode(
              info,
              `t${name}[o${name}]`,
              `t${name}[o${name} + 1]`,
              `t${name}[o${name} + 2]`,
            );
            const strCode = isFirstStr ? firstValueCode : secondValueCode;
            const boolCode = isFirstStr ? secondValueCode : firstValueCode;
            return `{ const t${name} = D[${table}]; const o${name} = 6 * ${strCode} + (${boolCode} ? 3 : 0); ${entry} }`;
          }
        }
        const fields = shape.order.map((field, index) => {
          const fieldType = resolveType(shape.types[index]);
          const valueCode = `${name}[${field + offset}]`;
          if (fieldType.kind === "Str" && plains.values.length > 0 && plains.values.length <= 512) {
            const combined = new Int32Array(plains.values.length * 3);
            let tableOffset = 0;
            for (let atomIndex = 0; atomIndex < plains.values.length; atomIndex++) {
              const pair =
                index === 0
                  ? getRecordHeaderValueExtension(
                      shape.order.length,
                      shape.names[0],
                      plains.values[atomIndex],
                    )
                  : getPairExtension(shape.names[index], plains.values[atomIndex]);
              combined[tableOffset] = pair[0];
              combined[tableOffset + 1] = pair[1];
              combined[tableOffset + 2] = pair[2];
              tableOffset += 3;
            }
            const table = domains.push(combined) - 1;
            const info = inspectExtensions(combined);
            const entry = getExtensionCode(
              info,
              `t${name}[o${name}]`,
              `t${name}[o${name} + 1]`,
              `t${name}[o${name} + 2]`,
            );
            return `{ const t${name} = D[${table}]; const o${name} = 3 * ${valueCode}; ${entry} }`;
          }
          if (fieldType.kind === "Bool") {
            const falsePair =
              index === 0
                ? getRecordHeaderValueExtension(shape.order.length, shape.names[0], false)
                : getPairExtension(shape.names[index], false);
            const truePair =
              index === 0
                ? getRecordHeaderValueExtension(shape.order.length, shape.names[0], true)
                : getPairExtension(shape.names[index], true);
            const length = falsePair[0];
            const isRun = addZeroRun(length);
            const highCode = `(${valueCode} ? ${truePair[1]} : ${falsePair[1]})`;
            const lowCode = `(${valueCode} ? ${truePair[2]} : ${falsePair[2]})`;
            return isRun
              ? code.scalarRun(`Z[${length}]`, highCode, lowCode)
              : code.scalarFixed(length, highCode, lowCode);
          }
          const extension =
            index === 0
              ? getRecordHeaderExtension(shape.order.length, shape.names[0])
              : getExtension(shape.names[index]);
          const scalar = addZeroRun(extension[0])
            ? code.scalarRun(`Z[${extension[0]}]`, String(extension[1]), String(extension[2]))
            : code.scalarFixed(extension[0], String(extension[1]), String(extension[2]));
          return `${scalar} ${getCode(shape.types[index], valueCode)}`;
        });
        return fields.join(" ");
      });
      return offset === 0
        ? cases[0]
        : `switch (${name}[0]) { ${cases.map((item, tag) => `case ${tag}: ${item} break;`).join(" ")} }`;
    }
    return undefined;
  };
  const getProjectionCode = (projection: Projection): string =>
    typeof projection === "number"
      ? getCode(types[projection], `s[${projection}]`)
      : `${code.function(String(projection.length))} ${projection.map((item, index) => `${code.integer(String(index + 1))} ${getProjectionCode(item)}`).join(" ")}`;
  const body = order.map(getProjectionCode).join("\n");
  const tables = getFingerprintTables();
  const fingerprinterCode: FingerprinterCode = {
    source: `${[...functions].map((entry) => `const ${entry[1]} = (q) => { let h = W[1], l = W[0], m, g; ${entry[0]} W[0] = l; W[1] = h; };`).join("\n")} return (s) => { let h = ${tables.initialHigh}, l = ${tables.initialLow}, m, g; ${body} W[0] = l; W[1] = h; };`,
    tables,
    atoms,
    domains,
    zeroRuns: getZeroRunTables(runs, longest),
    ranks,
    rankOrder,
  };
  return {
    fingerprint: runFingerprinter(fingerprinterCode, fallbacks, words, plains.recPoolList),
    words,
    code: fallbacks.length === 0 ? fingerprinterCode : undefined,
  };
};

interface Program {
  environment: Environment;
  plains: Plains;
  constants: Plain[];
  constantSets: Map<number, Plain[]>[];
  bitmaps: Uint8Array[];
  comparers: {
    names: Map<Type, string>;
    equalities: Map<Type, string>;
    helpers: Map<ComparerHelper, Map<Type, string>>;
    functions: string[];
  };
  permuters: Map<Type, string>;
  indexes: Int32Array[];
  lookups: Map<number, KeyPosition[]>[];
  variableTypes: Type[];
  enabledTypes: Type[];
  names: { count: number };
  inlining: Definition[];
  inlineCount: number;
  recursions: Map<Definition, Recursion>;
  hoisted: Map<Definition, HoistedRecursion>;
  ways: Map<Definition, string>;
  isGuessing: boolean;
  level: { value: number };
  isRunOnce: boolean;
  intRanges: Map<string, readonly [number, number]>;
  isScalarEmit: boolean;
}

interface Recursion {
  name: string;
  params: Type[];
  result: Type;
  isPassed: boolean[];
  isHoisted: boolean;
}

interface HoistedRecursion {
  recursion: Recursion;
  declare: () => void;
}

type UnreservedPrefix =
  | "a"
  | "b"
  | "e"
  | "f"
  | "g"
  | "h"
  | "i"
  | "j"
  | "k"
  | "kw"
  | "l"
  | "m"
  | "n"
  | "o"
  | "p"
  | "q"
  | "r"
  | "s"
  | "t"
  | "u"
  | "w"
  | "x"
  | "y"
  | "z";

const getName = (owner: Pick<Program, "names">, prefix: UnreservedPrefix) =>
  `${prefix}${owner.names.count++}`;

const addConstant = (program: Program, plain: Plain) => {
  program.constants.push(plain);
  return `K[${program.constants.length - 1}]`;
};

// TLC streams a lazy set's duplicates, and binds a bound variable again to each.
const hasStreamedDuplicates = (value: Value): boolean => {
  if (typeof value === "object" && value.kind === "FilteredSet" && value.isCached !== true) {
    return hasStreamedDuplicates(value.base);
  }
  if (typeof value === "object" && (value.kind === "Interval" || value.kind === "Subset")) {
    return false;
  }
  return getStreamedElements(value).length !== getElements(value).length;
};

const getConstantType = (program: Program, value: Value) => {
  const type = getValueType(value, program.plains);
  if (type.kind === "Str" && typeof value === "object") type.isStandIn = true;
  return type;
};

const compileConstant = (program: Program, value: Value): Compiled => {
  if (isSetValue(value) && getSize(value) > MAXIMUM_CONSTANT_SET) throw UNSUPPORTED;
  const type = getConstantType(program, value);
  if (type.kind === "Str" && type.isStandIn) {
    return {
      type,
      emit: once(() => {
        const resolved = resolveType(type);
        return isStructure(resolved) && !(resolved.kind === "Tup" && resolved.isNullable)
          ? "H.deopt()"
          : getPlainCode(program, toPlain(value, type, program.plains));
      }),
    };
  }
  if (type.kind === "Set" && hasStreamedDuplicates(value)) throw UNSUPPORTED;
  if (type.kind === "Set" && getElements(value).length === 0) {
    return {
      type,
      emit: () => (isMask(type, program.plains) ? "0" : "H.EMPTY"),
      isInfallible: () => true,
    };
  }
  return {
    type,
    emit: once(() => getPlainCode(program, toPlain(value, type, program.plains))),
    isInfallible: () => true,
  };
};

const getPlainCode = (program: Program, plain: Plain) =>
  Array.isArray(plain) ? addConstant(program, plain) : String(plain);

const getDomainCode = (program: Program, map: MapType, domain: Value[]) =>
  getPlainCode(program, toPlain(createSet(domain), map.keys, program.plains));

const once = <Built>(build: () => Built) => {
  const built: Built[] = [];
  return () => {
    if (built.length === 0) built.push(build());
    return built[0];
  };
};

const getCompareCode = (program: Program, type: Type, left: string, right: string): string => {
  const resolved = closeType(type);
  if (resolved.kind === "Int" || resolved.kind === "Bool") return `(${left}) - (${right})`;
  if (resolved.kind === "Str") return `R[${left}] - R[${right}]`;
  if (resolved.kind === "Mix") return `H.compareMixed(R, ${left}, ${right})`;
  if (resolved.kind === "Opt") return `H.compareOption(R, ${left}, ${right})`;
  if (resolved.kind === "Set" && isIntMask(resolved, program.plains)) {
    return `H.compareMasks(${left}, ${right})`;
  }
  if (resolved.kind === "Set" && isStrMask(resolved, program.plains)) {
    return `H.compareStrMasks(R, ${left}, ${right})`;
  }
  if (resolved.kind === "Set" && isRecMask(resolved, program.plains)) {
    return `RP[${getRecPoolIndex(resolved, program.plains)}].compareMasks(${left}, ${right})`;
  }
  return `${getComparerCode(program, resolved)}(${left}, ${right})`;
};

interface Slot {
  type: Type;
  position: number;
}

const getSameCode = (program: Program, type: Type, left: string, right: string) => {
  const resolved = closeType(type);
  if (isScalarType(resolved, program.plains)) return `(${left}) === (${right})`;
  if (isMixedKeyed(resolved)) {
    rejectMixedKeys(resolved.values);
    return `H.sameMixedKeyed(${left}, ${right})`;
  }
  rejectMixedKeys(resolved);
  const element =
    resolved.kind === "Fn"
      ? resolved.range
      : resolved.kind === "Seq" || resolved.kind === "Set"
        ? resolved.element
        : undefined;
  return element !== undefined && isScalarType(closeType(element), program.plains)
    ? `H.sameScalars(${left}, ${right})`
    : `${getEqualityCode(program, resolved)}(${left}, ${right})`;
};

const getEqualityCode = (program: Program, type: Type): string => {
  const known = program.comparers.equalities.get(type);
  if (known) return known;
  const name = `same${program.comparers.equalities.size}`;
  program.comparers.equalities.set(type, name);
  const getChain = (fields: Slot[]) =>
    fields
      .map((field) =>
        getSameCode(program, field.type, `l[${field.position}]`, `r[${field.position}]`),
      )
      .join(" && ") || "true";
  const getBody = (): string => {
    if (type.kind === "Seq" || type.kind === "Set" || type.kind === "Fn") {
      const element = type.kind === "Fn" ? type.range : type.element;
      return `if (l.length !== r.length) return false; for (let i = 0; i < l.length; i++) { if (!(${getSameCode(program, element, "l[i]", "r[i]")})) return false; } return true;`;
    }
    if (type.kind === "Tup" && isFixedTuple(type)) {
      return `return ${getChain(type.elements.map((innerType, position) => ({ type: innerType, position })))};`;
    }
    if (type.kind === "Map") {
      return `return ${getChain([
        { type: type.keys, position: 0 },
        { type: type.values, position: 1 },
      ])};`;
    }
    if (type.kind !== "Rec") return "return H.same(l, r);";
    const offset = type.shapes.length === 1 ? 0 : 1;
    const chains = type.shapes.map((shape) =>
      getChain(
        shape.map((field, index) => ({
          type: getFieldType(type, field),
          position: offset + index,
        })),
      ),
    );
    if (offset === 0) return `return ${chains[0]};`;
    const cases = chains.map((chain, tag) => `case ${tag}: return ${chain};`);
    return `if (l[0] !== r[0]) return false; switch (l[0]) { ${cases.join(" ")} } return false;`;
  };
  program.comparers.functions.push(
    `const ${name} = (l, r) => { if (l === r) return true; ${getBody()} };`,
  );
  return name;
};

const isScalarType = (type: Type, plains: Plains) =>
  type.kind === "Int" ||
  type.kind === "Bool" ||
  type.kind === "Str" ||
  type.kind === "Mix" ||
  type.kind === "Opt" ||
  (type.kind === "Set" && isMask(type, plains)) ||
  getFnPack(type, plains) !== undefined;

// TLC orders records of different fields by their number of fields, then by their names.
const compareShapes = (left: string[], right: string[]) => {
  if (left.length !== right.length) return Math.sign(left.length - right.length);
  const index = left.findIndex((field, position) => field !== right[position]);
  return index === -1 ? 0 : Math.sign(compareValues(left[index], right[index]));
};

const getComparerCode = (program: Program, type: Type): string => {
  const resolved = closeType(type);
  if (resolved.kind === "Set" && isIntMask(resolved, program.plains)) return "H.compareMasks";
  if (resolved.kind === "Set" && isStrMask(resolved, program.plains)) {
    const known = program.comparers.names.get(resolved);
    if (known) return known;
    const name = `c${program.comparers.names.size}`;
    program.comparers.names.set(resolved, name);
    program.comparers.functions.push(`const ${name} = (l, r) => H.compareStrMasks(R, l, r);`);
    return name;
  }
  if (resolved.kind === "Set" && isRecMask(resolved, program.plains)) {
    const known = program.comparers.names.get(resolved);
    if (known) return known;
    const name = `c${program.comparers.names.size}`;
    program.comparers.names.set(resolved, name);
    const poolIndex = getRecPoolIndex(resolved, program.plains);
    program.comparers.functions.push(
      `const ${name} = (l, r) => RP[${poolIndex}].compareMasks(l, r);`,
    );
    return name;
  }
  if (resolved.kind === "Fn") {
    const pack = getFnPack(resolved, program.plains);
    if (pack !== undefined) {
      const known = program.comparers.names.get(resolved);
      if (known) return known;
      const name = `c${program.comparers.names.size}`;
      program.comparers.names.set(resolved, name);
      const leftItem = pack.isBool
        ? "((l >>> i) & 1)"
        : `((l >>> (i * ${pack.bits})) & ${pack.mask})`;
      const rightItem = pack.isBool
        ? "((r >>> i) & 1)"
        : `((r >>> (i * ${pack.bits})) & ${pack.mask})`;
      const compare =
        closeType(resolved.range).kind === "Str"
          ? `R[${leftItem}] - R[${rightItem}]`
          : `${leftItem} - ${rightItem}`;
      program.comparers.functions.push(
        `const ${name} = (l, r) => { if (l === r) return 0; for (let i = 0; i < ${pack.len}; i++) { const c = ${compare}; if (c !== 0) return c; } return 0; };`,
      );
      return name;
    }
  }
  const known = program.comparers.names.get(resolved);
  if (known) return known;
  const name = `c${program.comparers.names.size}`;
  program.comparers.names.set(resolved, name);
  const getChain = (fields: Slot[]) =>
    `${fields
      .map(
        (field) =>
          `c = ${getCompareCode(program, field.type, `l[${field.position}]`, `r[${field.position}]`)}; if (c !== 0) return c;`,
      )
      .join(" ")} return 0;`;
  const getBody = (): string => {
    if (resolved.kind === "Seq" || resolved.kind === "Set" || resolved.kind === "Fn") {
      const element = resolved.kind === "Fn" ? resolved.range : resolved.element;
      const length =
        resolved.kind === "Fn" ? "" : "if (l.length !== r.length) return l.length - r.length; ";
      return `${length}for (let i = 0; i < l.length; i++) { c = ${getCompareCode(program, element, "l[i]", "r[i]")}; if (c !== 0) return c; } return 0;`;
    }
    // TLC orders tuples of one length by their elements.
    if (resolved.kind === "Tup" && isFixedTuple(resolved)) {
      return getChain(
        resolved.elements.map((innerType, position) => ({ type: innerType, position })),
      );
    }
    // TLC orders untyped model values before tuples, and tuples by their lengths first.
    if (resolved.kind === "Tup") {
      const atoms = resolved.isNullable
        ? `if (typeof l === "number") return typeof r === "number" ? R[l] - R[r] : -1; if (typeof r === "number") return 1; `
        : "";
      const elements = resolved.elements.map(
        (innerType, position) =>
          `${position < resolved.minimum ? "" : `if (l.length === ${position}) return 0; `}c = ${getCompareCode(program, innerType, `l[${position}]`, `r[${position}]`)}; if (c !== 0) return c;`,
      );
      return `${atoms}if (l.length !== r.length) return l.length - r.length; ${elements.join(" ")} return 0;`;
    }
    // TLC orders functions by their domains, which it orders as sets, and then by their values.
    if (resolved.kind === "Map") {
      return `${isMixedKeyed(resolved) ? "if (H.isKeyClash(l[0], r[0])) H.deopt(); " : ""}${getChain(
        [
          { type: resolved.keys, position: 0 },
          { type: resolved.values, position: 1 },
        ],
      )}`;
    }
    if (resolved.kind !== "Rec") return `return ${getCompareCode(program, resolved, "l", "r")};`;
    const offset = resolved.shapes.length === 1 ? 0 : 1;
    const orders = resolved.shapes.map((shape) =>
      shape.toSorted((left, right) => compareValues(left, right)),
    );
    const chains = resolved.shapes.map((shape, tag) =>
      getChain(
        orders[tag].map((field) => ({
          type: getFieldType(resolved, field),
          position: offset + shape.indexOf(field),
        })),
      ),
    );
    if (offset === 0) return chains[0];
    const shapeOrder = orders.flatMap((left) => orders.map((right) => compareShapes(left, right)));
    const cases = chains.map((chain, tag) => `case ${tag}: ${chain}`);
    program.comparers.functions.push(`const ${name}s = [${shapeOrder.join(", ")}];`);
    return `if (l[0] !== r[0]) return ${name}s[l[0] * ${orders.length} + r[0]]; switch (l[0]) { ${cases.join(" ")} } return 0;`;
  };
  program.comparers.functions.push(
    `const ${name} = (l, r) => { let c; ${isScalarType(resolved, program.plains) ? "" : "if (l === r) return 0; "}${getBody()} };`,
  );
  return name;
};

type CompareCode = (left: string, right: string) => string;

const getSearchCode = (compare: CompareCode) =>
  `for (let high = set.length; low < high;) { const middle = (low + high) >>> 1; if (${compare("set[middle]", "element")} < 0) low = middle + 1; else high = middle; }`;

const getAddCode = (compare: CompareCode) =>
  `let low = 0; ${getSearchCode(compare)} if (low < set.length && ${compare("set[low]", "element")} === 0) return set; if (set.length === H.maximumSetSize()) H.deopt(); const result = new Array(set.length + 1); for (let index = 0; index < low; index++) result[index] = set[index]; result[low] = element; for (let index = low; index < set.length; index++) result[index + 1] = set[index]; return result;`;

const getRemoveCode = (compare: CompareCode) =>
  `let low = 0; if (set.length === 0 || set[0] !== element) { ${getSearchCode(compare)} if (low === set.length || ${compare("set[low]", "element")} !== 0) return set; } const result = new Array(set.length - 1); for (let index = 0; index < low; index++) result[index] = set[index]; for (let index = low + 1; index < set.length; index++) result[index - 1] = set[index]; return result;`;

interface Kept {
  isCommonKept: boolean;
  isLeftKept: boolean;
  isRightKept: boolean;
}

const UNION: Kept = { isCommonKept: true, isLeftKept: true, isRightKept: true };
const INTERSECTION: Kept = { isCommonKept: true, isLeftKept: false, isRightKept: false };
const DIFFERENCE: Kept = { isCommonKept: false, isLeftKept: true, isRightKept: false };

const getKeySearchCode = (compare: CompareCode) =>
  `for (let low = 0, high = keys.length - 1; low <= high;) { const middle = (low + high) >>> 1; const comparison = ${compare("keys[middle]", "key")}; if (comparison === 0) return middle; if (comparison < 0) low = middle + 1; else high = middle - 1; } return -1;`;

const getMergeCode = (compare: CompareCode, kept: Kept) =>
  `const result = []; let leftIndex = 0; let rightIndex = 0; while (leftIndex < left.length && rightIndex < right.length) { const comparison = ${compare("left[leftIndex]", "right[rightIndex]")}; if (comparison === 0) { ${kept.isCommonKept ? "result.push(left[leftIndex]); " : ""}leftIndex++; rightIndex++; continue; } if (comparison < 0) { ${kept.isLeftKept ? "result.push(left[leftIndex]); " : ""}leftIndex++; continue; } ${kept.isRightKept ? "result.push(right[rightIndex]); " : ""}rightIndex++; } ${kept.isLeftKept ? "for (; leftIndex < left.length; leftIndex++) result.push(left[leftIndex]); " : ""}${kept.isRightKept ? "for (; rightIndex < right.length; rightIndex++) result.push(right[rightIndex]); " : ""}return result;`;

const COMPARER_HELPERS = {
  member: (name: string, compare: CompareCode) =>
    `const ${name} = (items, item) => { for (let low = 0, high = items.length - 1; low <= high;) { const middle = (low + high) >>> 1; const comparison = ${compare("items[middle]", "item")}; if (comparison === 0) return true; if (comparison < 0) low = middle + 1; else high = middle - 1; } return false; };`,
  subset: (name: string, compare: CompareCode) =>
    `const ${name} = (left, right) => { let position = 0; for (let index = 0; index < left.length; index++) { const item = left[index]; while (position < right.length && ${compare("right[position]", "item")} < 0) position++; if (position === right.length || ${compare("right[position]", "item")} !== 0) return false; position++; } return true; };`,
  union: (name: string, compare: CompareCode) =>
    `const ${name}Add = (set, element) => { ${getAddCode(compare)} }; const ${name} = (left, right) => { if (left.length + right.length > H.maximumSetSize()) H.deopt(); if (right.length === 1) return ${name}Add(left, right[0]); if (left.length === 1) return ${name}Add(right, left[0]); ${getMergeCode(compare, UNION)} };`,
  intersect: (name: string, compare: CompareCode) =>
    `const ${name} = (left, right) => { ${getMergeCode(compare, INTERSECTION)} };`,
  difference: (name: string, compare: CompareCode) =>
    `const ${name}Remove = (set, element) => { ${getRemoveCode(compare)} }; const ${name} = (left, right) => { if (right.length === 1) return ${name}Remove(left, right[0]); ${getMergeCode(compare, DIFFERENCE)} };`,
  exclude: (name: string, compare: CompareCode) =>
    `const ${name} = (set, element) => { ${getRemoveCode(compare)} };`,
  pair: (name: string, compare: CompareCode) =>
    `const ${name} = (left, right) => { const comparison = ${compare("right", "left")}; return comparison === 0 ? [left] : comparison > 0 ? [left, right] : [right, left]; };`,
  normalize: (name: string, compare: CompareCode, getComparer: () => string) =>
    `const ${name} = (items) => { if (items.length > H.maximumSetSize()) H.deopt(); if (items.length > ${MAXIMUM_INSERTION_SORT}) { let ascending = 1; while (ascending < items.length && ${compare("items[ascending - 1]", "items[ascending]")} < 0) ascending++; if (ascending === items.length) return items; items.sort(${getComparer()}); let kept = 1; for (let index = 1; index < items.length; index++) { if (${compare("items[index - 1]", "items[index]")} !== 0) items[kept++] = items[index]; } items.length = kept; return items; } let size = 0; for (let index = 0; index < items.length; index++) { const item = items[index]; let position = size; let comparison = 1; for (; position > 0; position--) { comparison = ${compare("item", "items[position - 1]")}; if (comparison >= 0) break; } if (comparison === 0) continue; for (let moved = size; moved > position; moved--) items[moved] = items[moved - 1]; items[position] = item; size++; } items.length = size; return items; };`,
  sortImage: (name: string, compare: CompareCode, getComparer: () => string) =>
    `const ${name} = (set) => { let moves = 0; for (let index = 1; index < set.length; index++) { if (moves > set.length * ${MAXIMUM_MOVES_PER_ELEMENT}) return set.sort(${getComparer()}); const element = set[index]; let position = index; for (; position > 0 && ${compare("element", "set[position - 1]")} < 0; position--) set[position] = set[position - 1]; set[position] = element; moves += index - position; } return set; };`,
  sortMap: (name: string, compare: CompareCode) =>
    `const ${name} = (keys, values) => { if (keys.length > ${MAXIMUM_INSERTION_SORT}) { const order = keys.map((_value, index) => index).sort((left, right) => ${compare("keys[left]", "keys[right]")}); return [order.map((index) => keys[index]), order.map((index) => values[index])]; } const sorted = values.slice(); for (let index = 1; index < keys.length; index++) { const key = keys[index]; const value = sorted[index]; let position = index; for (; position > 0 && ${compare("key", "keys[position - 1]")} < 0; position--) { keys[position] = keys[position - 1]; sorted[position] = sorted[position - 1]; } keys[position] = key; sorted[position] = value; } return [keys, sorted]; };`,
  findKey: (name: string, compare: CompareCode) =>
    `const ${name} = (keys, key) => { ${getKeySearchCode(compare)} };`,
  findScannedKey: (name: string, compare: CompareCode) =>
    `const ${name} = (keys, key) => { if (keys.length <= ${MAXIMUM_SCANNED_KEYS}) return keys.indexOf(key); ${getKeySearchCode(compare)} };`,
  lookup: (name: string, compare: CompareCode) =>
    `const ${name}Find = (keys, key) => { ${getKeySearchCode(compare)} }; const ${name} = (map, key) => { const index = ${name}Find(map[0], key); if (index === -1) H.deopt(); return map[1][index]; };`,
  lookupScanned: (name: string, compare: CompareCode) =>
    `const ${name}Find = (keys, key) => { if (keys.length <= ${MAXIMUM_SCANNED_KEYS}) return keys.indexOf(key); ${getKeySearchCode(compare)} }; const ${name} = (map, key) => { const index = ${name}Find(map[0], key); if (index === -1) H.deopt(); return map[1][index]; };`,
  combine: (name: string, compare: CompareCode) =>
    `const ${name} = (left, right) => { const keys = []; const values = []; let leftIndex = 0; let rightIndex = 0; while (leftIndex < left[0].length || rightIndex < right[0].length) { const comparison = leftIndex === left[0].length ? 1 : rightIndex === right[0].length ? -1 : ${compare("left[0][leftIndex]", "right[0][rightIndex]")}; if (comparison <= 0) { keys.push(left[0][leftIndex]); values.push(left[1][leftIndex++]); if (comparison === 0) rightIndex++; } else { keys.push(right[0][rightIndex]); values.push(right[1][rightIndex++]); } } if (keys.length > H.maximumSetSize()) H.deopt(); return [keys, values]; };`,
};

type ComparerHelper = keyof typeof COMPARER_HELPERS;

// Each type gets its own functions that compare its values, so V8 sees one comparator at each call.
const getComparerHelperCode = (program: Program, type: Type, helper: ComparerHelper) => {
  const resolved = closeType(type);
  const names = program.comparers.helpers.get(helper) ?? new Map<Type, string>();
  const known = names.get(resolved);
  if (known) return known;
  const name = `${helper}${names.size}`;
  program.comparers.helpers.set(helper, names.set(resolved, name));
  program.comparers.functions.push(
    COMPARER_HELPERS[helper](
      name,
      (left, right) => getCompareCode(program, resolved, left, right),
      () => getComparerCode(program, resolved),
    ),
  );
  return name;
};

const expectRecord = (type: Type) => {
  const unresolved = resolveType(type);
  const kind = unresolved.kind;
  if (
    kind === "Var" ||
    kind === "Str" ||
    kind === "Empty" ||
    (unresolved.kind === "Int" && unresolved.isSequenceKey)
  ) {
    unify(type, { kind: "Rec", shapes: [], fields: new Map(), target: undefined });
  }
  const resolved = resolveType(type);
  if (resolved.kind === "Rec") return resolved;
  throw UNSUPPORTED;
};

const getBinding = (program: Program, prefix: UnreservedPrefix, code: string) => {
  if (/^[A-Za-z_$][\w$]*(\[\d+\])*$/.test(code))
    return { name: code, wrap: (body: string) => `(${body})` };
  const name = getName(program, prefix);
  return { name, wrap: (body: string) => `((${name}) => ${body})(${code})` };
};

const getFieldCountCode = (program: Program, type: Type, code: string) => {
  const record = expectRecord(type);
  if (record.shapes.length === 1) return `((${code}), ${record.shapes[0].length})`;
  const counts = Int32Array.from(record.shapes, (shape) => shape.length);
  return `D[${program.indexes.push(counts) - 1}][(${code})[0]]`;
};

const getFieldIndexCode = (program: Program, type: Type, field: string, code: string) => {
  const record = resolveType(type);
  if (record.kind !== "Rec" || record.shapes.length === 0) throw UNSUPPORTED;
  if (record.shapes.length === 1) return String(record.shapes[0].indexOf(field));
  const positions = Int32Array.from(record.shapes, (shape) =>
    shape.includes(field) ? shape.indexOf(field) + 1 : -1,
  );
  return `D[${program.indexes.push(positions) - 1}][${code}[0]]`;
};

const getKeys = (program: Program, type: FnType) =>
  type.domain.map((element) => toPlain(element, type.key, program.plains));

const isBooleanHeld = (type: Type): boolean => {
  const resolved = resolveType(type);
  if (resolved.kind === "Tup") return resolved.elements.some(isBooleanHeld);
  return resolved.kind === "Opt" || (resolved.kind === "Seq" && isBooleanHeld(resolved.element));
};

const getIndexCode = (program: Program, type: FnType, code: string) => {
  const keys = getKeys(program, type);
  const isArithmetic = !isBooleanHeld(type.key);
  if (isArithmetic && keys.every((key) => typeof key === "number")) {
    const least = Math.min(...keys);
    if (keys.every((key, index) => key === least + index)) return `(${code}) - ${least}`;
  }
  const rows = keys.map((key) => (Array.isArray(key) ? key : [key]));
  const isBoxed = rows.every((row) => row.length === rows[0].length && row.every(Number.isInteger));
  const columns = rows[0].map((_value, column) => {
    const values = rows.map((row) => Number(row[column]));
    return { low: Math.min(...values), size: Math.max(...values) - Math.min(...values) + 1 };
  });
  const strides = columns.map((_value, column) =>
    columns.slice(column + 1).reduce((product, next) => product * next.size, 1),
  );
  if (!isArithmetic || !isBoxed || strides[0] * columns[0].size > MAXIMUM_BITMAP) {
    const lookup = new Map<number, KeyPosition[]>();
    for (let position = 0; position < keys.length; position++) {
      const key = keys[position];

      const hash = hashPlain(key);
      lookup.set(hash, [...(lookup.get(hash) ?? []), { key, position }]);
    }
    return `H.position(L[${program.lookups.push(lookup) - 1}], ${code})`;
  }
  const index = new Int32Array(strides[0] * columns[0].size).fill(-1);
  for (let position = 0; position < rows.length; position++) {
    const row = rows[position];

    index[
      row.reduce<number>(
        (sum, item, column) => sum + (Number(item) - columns[column].low) * strides[column],
        0,
      )
    ] = position;
  }
  const table = `D[${program.indexes.push(index) - 1}]`;
  if (!Array.isArray(keys[0])) return `H.index(${table}, (${code}) - ${columns[0].low})`;
  const key = getBinding(program, "k", code);
  const isInBox = columns.map(
    (column, position) =>
      `${key.name}[${position}] >= ${column.low} && ${key.name}[${position}] < ${column.low + column.size}`,
  );
  const offset = columns.map(
    (column, position) => `(${key.name}[${position}] - ${column.low}) * ${strides[position]}`,
  );
  return key.wrap(
    `${key.name}.length === ${columns.length} && ${isInBox.join(" && ")} ? ${table}[${offset.join(" + ")}] : -1`,
  );
};

const evaluateConstant = (program: Program, expression: Expression, scope: TierScope) =>
  evaluate(
    expression,
    getContext(
      program.environment,
      undefined,
      undefined,
      [...scope].reduce<Scope | undefined>(
        (bound, entry) =>
          entry[1].kind === "Code" && entry[1].constant !== undefined
            ? bindValue(bound, entry[0], entry[1].constant)
            : bound,
        undefined,
      ),
    ),
  );

const isConstantExpression = (
  program: Program,
  expression: Expression,
  scope: TierScope,
  bound: ReadonlySet<string> = new Set(),
) => {
  const visit = (inner: Expression): boolean => {
    if (inner.kind === "Prime" || inner.kind === "Unchanged" || inner.kind === "ExceptAt") {
      return false;
    }
    if (inner.kind === "Identifier" && bound.has(inner.name)) return true;
    if (inner.kind === "Apply" && bound.has(inner.operator)) return false;
    if (inner.kind === "Identifier" || inner.kind === "Apply") {
      const name = inner.kind === "Identifier" ? inner.name : inner.operator;
      const binding = scope.get(name);
      if (binding) {
        return (
          inner.kind === "Identifier" && binding.kind === "Code" && binding.constant !== undefined
        );
      }
      if (inner.resolution?.kind === "Local") return false;
      const global = findGlobalName(name, program.environment);
      if (global?.kind === "Variable") return false;
      if (global?.kind === "Definition") {
        if (!isConstantLevel(global.definition, program.environment)) return false;
      }
      if (global === undefined && program.environment.builtins.get(name)?.isStateLevel) {
        return false;
      }
    }
    if (
      inner.kind === "Forall" ||
      inner.kind === "Exists" ||
      inner.kind === "FunctionConstruction" ||
      inner.kind === "SetMap" ||
      inner.kind === "SetFilter" ||
      inner.kind === "Choose" ||
      inner.kind === "Let" ||
      inner.kind === "Lambda"
    ) {
      return false;
    }
    return getChildren(inner).every(visit);
  };
  return visit(expression);
};

const FOLDED_OPERATORS = ["\\cup", "\\cap", "\\"];

const SIZED_SET_KINDS = new Set([
  "Set",
  "Interval",
  "Subset",
  "FunctionSet",
  "RecordSet",
  "ProductSet",
]);

const hasOperatorCall = (program: Program, expression: Expression): boolean =>
  (expression.kind === "Apply" &&
    expression.args.length > 0 &&
    getBuiltin(expression.operator, program.environment) === undefined) ||
  getChildren(expression).some((child) => hasOperatorCall(program, child));

const isCheapConstant = (
  program: Program,
  expression: Expression,
  frame: Frame,
  bound?: ReadonlySet<string>,
) =>
  isConstantExpression(program, expression, frame.scope, bound) &&
  !hasOperatorCall(program, expression);

const getCheapSize = (program: Program, set: Expression, frame: Frame) => {
  if (!isCheapConstant(program, set, frame)) return Infinity;
  const value = evaluateConstant(program, set, frame.scope);
  return typeof value === "object" && SIZED_SET_KINDS.has(value.kind) ? getSize(value) : Infinity;
};

const isFoldedKind = (program: Program, expression: Expression, frame: Frame) =>
  expression.kind === "FunctionConstruction" ||
  expression.kind === "SetMap" ||
  expression.kind === "SetFilter" ||
  (expression.kind === "SetEnumeration" && expression.elements.length > 1) ||
  (expression.kind === "Apply" &&
    expression.args.length === 2 &&
    FOLDED_OPERATORS.some((operator) => isBuiltin(program, frame, expression.operator, operator)));

// Folding evaluates at compile time what TLC evaluates only when a state reaches it, so it takes only work bounded by small constant sets.
const isCheapFold = (program: Program, expression: Expression, frame: Frame) => {
  if (expression.kind === "SetEnumeration") {
    return expression.elements.every((element) => isCheapConstant(program, element, frame));
  }
  if (expression.kind === "Apply") {
    return expression.args.every(
      (operand) => getCheapSize(program, operand, frame) <= MAXIMUM_TABLE,
    );
  }
  if (
    expression.kind !== "FunctionConstruction" &&
    expression.kind !== "SetMap" &&
    expression.kind !== "SetFilter"
  ) {
    return false;
  }
  const bounds = expression.kind === "SetFilter" ? [expression.bound] : expression.bounds;
  let size = 1;
  for (const bound of bounds) size *= getCheapSize(program, bound.set, frame);
  const body =
    expression.kind === "SetFilter"
      ? expression.predicate
      : expression.kind === "SetMap"
        ? expression.expression
        : expression.body;
  return (
    size <= MAXIMUM_TABLE && isCheapConstant(program, body, frame, new Set(getBoundNames(bounds)))
  );
};

const foldConstant = (program: Program, expression: Expression, frame: Frame) => {
  if (
    isExpressionImpure([expression], program.environment, "reevaluated") ||
    isExpressionImpure([expression], program.environment, "replayed")
  ) {
    return undefined;
  }
  try {
    if (!isCheapFold(program, expression, frame)) return undefined;
    const value = evaluateConstant(program, expression, frame.scope);
    return isTableValue(value) ? compileConstant(program, value) : undefined;
  } catch (error) {
    if (error instanceof TlaError) return undefined;
    throw error;
  }
};

interface Frame {
  scope: TierScope;
  primed: (string | undefined)[];
  variables: string[];
  isNext: boolean;
  isLevelKnown?: boolean;
  isCompiledTwice?: boolean;
  isEnumerated?: boolean;
  // TLC's operators of an INSTANCE read the substitutions that their caller in the instance bound.
  substitutions?: ReadonlyMap<Expression, Binding>;
  stateFunctions?: StateFunctionBindings[];
  isInit?: boolean;
  loop?: Loop;
}

interface Loop {
  outer: ReadonlySet<Binding>;
  names: LazyDefinition[];
  parent: Loop | undefined;
  isAction: boolean;
}

interface SetLoop {
  element: Type;
  header: (name: string) => string;
  isBounded: boolean;
  domain?: Value;
  getSizeCode?: () => string;
}

interface StateFunctionBindings {
  variables: string[];
  names: LazyDefinition[];
  bindings: Map<Definition, Compiled>;
}

const getVariableCodes = (program: Program) =>
  program.variableTypes.map((_value, index) => `v${index}`);

const getVariableType = (program: Program, index: number) =>
  index < program.variableTypes.length
    ? program.variableTypes[index]
    : program.enabledTypes[index - program.variableTypes.length];

const getEnabledPrimed = (program: Program) =>
  [...program.variableTypes, ...program.enabledTypes].map(() => undefined);

const UNASSIGNED_CODE = "H.deopt()";

const getNextFrame = (frame: Frame): Frame => ({
  scope: frame.scope,
  primed: frame.primed.map(() => undefined),
  variables: frame.primed.map((code) => code ?? UNASSIGNED_CODE),
  isNext: true,
  isCompiledTwice: frame.isCompiledTwice,
  stateFunctions: frame.stateFunctions,
});

const withBinding = (scope: TierScope, name: string, binding: Binding): TierScope =>
  new Map(scope).set(name, binding);

const getLazyCode = (name: string) => `(${name} ??= ${name}f())`;

interface LazyDefinition {
  name: string;
  value: Compiled;
  isInline?: boolean;
}

const getDeclarations = (definitions: LazyDefinition[]) =>
  definitions
    .map((item) =>
      item.isInline
        ? `let ${item.name};`
        : `let ${item.name}; const ${item.name}f = () => ${item.value.emit()};`,
    )
    .join(" ");

const getDeclarationHeader = (program: Program, definitions: LazyDefinition[]) => {
  if (definitions.length === 0) return "";
  const pass = getName(program, "o");
  return `for (let ${definitions
    .map((item) =>
      item.isInline ? item.name : `${item.name}, ${item.name}f = () => ${item.value.emit()}`,
    )
    .join(", ")}, ${pass} = true; ${pass}; ${pass} = false) `;
};

const isBuiltin = (program: Program, frame: Frame, operator: string, name: string) =>
  getBuiltinName(operator, program.environment) === name && !frame.scope.has(operator);

const bindCode = (scope: TierScope, name: string, type: Type, code: string, domain?: Value) =>
  withBinding(scope, name, {
    kind: "Code",
    compiled: { type, emit: () => code, isInfallible: () => true },
    source: undefined,
    domain,
  });

const bindDefinition = (
  scope: TierScope,
  definition: OperatorDefinition,
  value: Compiled,
  name: string,
  frame: Frame,
) =>
  withBinding(scope, definition.name, {
    kind: "Code",
    compiled: { type: value.type, emit: () => getLazyCode(name) },
    source: frame.isNext ? undefined : { kind: "Operator", definition, scope },
  });

const compileRecursion = (
  program: Program,
  definition: OperatorDefinition,
  scope: TierScope,
  frame: Frame,
): Compiled => {
  const known = program.recursions.get(definition);
  const isNested = known !== undefined && program.inlining.includes(definition);
  const isPassed = isNested
    ? known.isPassed
    : definition.params.map((param, index) => {
        const named = getNamedFunction(program, param.name, scope);
        return (
          named !== undefined &&
          isLazyFunction(program, named) &&
          isPassedOn(program, definition, index)
        );
      });
  const params = definition.params.filter((_param, index) => !isPassed[index]);
  const args = params.map((param) => {
    const binding = scope.get(param.name);
    if (binding?.kind === "Code") return binding.compiled;
    if (binding?.kind === "Operator" && binding.definition.params.length === 0)
      return (
        binding.value ??
        compileValue(program, binding.definition.body, { ...frame, scope: binding.scope })
      );
    throw UNSUPPORTED;
  });
  const getCall = (name: string) =>
    `${name}(${args.map((argument) => argument.emit()).join(", ")})`;
  if (isNested) {
    for (let index = 0; index < args.length; index++) {
      const argument = args[index];
      unify(known.params[index], argument.type);
    }
    return { type: known.result, emit: () => getCall(known.name) };
  }
  const isHoisted =
    !isPassed.includes(true) &&
    [...scope.keys()].every((name) => definition.params.some((param) => param.name === name)) &&
    frame.substitutions === undefined &&
    isConstantLevel(definition, program.environment) &&
    program.inlining.every((inlined) => program.recursions.get(inlined)?.isHoisted !== false);
  const shared = program.hoisted.get(definition);
  if (
    isHoisted &&
    shared &&
    !isImpureDefinition(definition, program.environment) &&
    isIntOrBool(shared.recursion.result) &&
    args.every(
      (argument, index) =>
        isIntOrBool(argument.type) &&
        resolveType(shared.recursion.params[index]).kind === resolveType(argument.type).kind,
    )
  ) {
    return {
      type: shared.recursion.result,
      emit: () => {
        shared.declare();
        return getCall(shared.recursion.name);
      },
    };
  }
  const recursion = {
    name: getName(program, "r"),
    params: args.map((argument) => argument.type),
    result: createVar(),
    isPassed,
    isHoisted,
  };
  program.recursions.set(definition, recursion);
  const names = args.map(() => getName(program, "p"));
  const bodyScope = params.reduce(
    (inner, param, index) => bindCode(inner, param.name, recursion.params[index], names[index]),
    scope,
  );
  const body = inline(program, definition, () =>
    expectType(
      compileValue(program, definition.body, {
        ...frame,
        scope: bodyScope,
        loop: isHoisted ? undefined : frame.loop,
      }),
      recursion.result,
    ),
  );
  if (!isHoisted) {
    return {
      type: recursion.result,
      emit: () =>
        `((${recursion.name}) => ((${recursion.name} = (${names.join(", ")}) => (${body.emit()})), ${getCall(recursion.name)}))()`,
    };
  }
  let isDeclared = false;
  const declare = () => {
    if (isDeclared) return;
    isDeclared = true;
    program.comparers.functions.push(
      `const ${recursion.name} = (${names.join(", ")}) => (${body.emit()});`,
    );
  };
  program.hoisted.set(definition, { recursion, declare });
  return {
    type: recursion.result,
    emit: () => {
      declare();
      return getCall(recursion.name);
    },
  };
};

const isIntOrBool = (type: Type) => {
  const kind = resolveType(type).kind;
  return kind === "Int" || kind === "Bool";
};

const isLazyFunction = (program: Program, definition: Definition) => {
  if (isConstantLevel(definition, program.environment)) return false;
  if (definition.kind === "Function") {
    return !definition.isSelfReferential && definition.bounds.length === 1;
  }
  const body = definition.body;
  return (
    definition.params.length === 0 &&
    body.kind === "FunctionConstruction" &&
    !isRecursiveConstruction(body) &&
    body.bounds.length === 1
  );
};

const isPassedOn = (program: Program, definition: OperatorDefinition, index: number) => {
  const name = definition.params[index].name;
  const visit = (inner: Expression): boolean => {
    if (inner.kind === "Identifier") return inner.name !== name;
    if (
      inner.kind === "FunctionApplication" &&
      inner.function.kind === "Identifier" &&
      inner.function.name === name
    ) {
      return inner.args.every(visit);
    }
    if (
      inner.kind === "Apply" &&
      (inner.operator === definition.name ||
        resolveDefinition(program, inner.operator) === definition)
    ) {
      const passed = inner.args[index];
      return (
        passed?.kind === "Identifier" &&
        passed.name === name &&
        inner.args.every((argument, position) => position === index || visit(argument))
      );
    }
    return getChildren(inner).every(visit);
  };
  return visit(definition.body);
};

const inline = <Result>(program: Program, definition: Definition, compile: () => Result) => {
  const isInnerRecursive =
    definition.isRecursive || (definition.kind === "Function" && definition.isSelfReferential);
  if (isInnerRecursive && program.inlining.includes(definition)) throw UNSUPPORTED;
  program.inlineCount++;
  if (program.inlineCount > MAXIMUM_INLINES) throw UNSUPPORTED;
  program.inlining.push(definition);
  const result = compile();
  program.inlining.pop();
  return result;
};

const isBranching = (
  program: Program,
  expression: Expression,
  scope: TierScope,
  visited = new Set<Definition>(),
): boolean => {
  const visit = (inner: Expression): boolean => {
    const name =
      inner.kind === "Identifier"
        ? inner.name
        : inner.kind === "Apply"
          ? inner.operator
          : undefined;
    const binding = name === undefined ? undefined : scope.get(name);
    if (binding?.kind === "Operator" && !visited.has(binding.definition)) {
      visited.add(binding.definition);
      if (isBranching(program, binding.definition.body, binding.scope, visited)) return true;
    }
    return getChildren(inner).some(visit);
  };
  return hasBranches(expression, program.environment, new Set()) || visit(expression);
};

const isAction = (
  program: Program,
  expression: Expression,
  scope: TierScope,
  visited = new Set<Definition>(),
): boolean => {
  const visit = (inner: Expression): boolean => {
    if (inner.kind === "Prime" || inner.kind === "Unchanged" || inner.kind === "Enabled")
      return true;
    const name =
      inner.kind === "Identifier"
        ? inner.name
        : inner.kind === "Apply"
          ? inner.operator
          : undefined;
    const binding = name === undefined ? undefined : scope.get(name);
    if (binding?.kind === "Operator" && !visited.has(binding.definition)) {
      visited.add(binding.definition);
      if (isAction(program, binding.definition.body, binding.scope, visited)) return true;
    }
    const definition =
      name === undefined || binding || isLocallyResolved(inner)
        ? undefined
        : getDefinition(name, program.environment);
    if (definition && !visited.has(definition)) {
      visited.add(definition);
      if (isAction(program, definition.body, new Map(), visited)) return true;
    }
    return getChildren(inner).some(visit);
  };
  return visit(expression);
};

const isCurrentScoped = (
  program: Program,
  expression: Expression,
  scope: TierScope,
  visited = new Set<Definition>(),
): boolean => {
  const visit = (inner: Expression): boolean => {
    const name =
      inner.kind === "Identifier"
        ? inner.name
        : inner.kind === "Apply"
          ? inner.operator
          : undefined;
    const binding = name === undefined ? undefined : scope.get(name);
    if (binding?.kind === "Operator" && !visited.has(binding.definition)) {
      visited.add(binding.definition);
      if (!isCurrentScoped(program, binding.definition.body, binding.scope, visited)) return false;
    }
    if (
      binding?.kind === "Code" &&
      binding.constant === undefined &&
      (binding.source === undefined ||
        isAction(program, binding.source.definition.body, binding.source.scope))
    ) {
      return false;
    }
    return getChildren(inner).every(visit);
  };
  return visit(expression);
};

const getLeadingParams = (program: Program, definition: OperatorDefinition, scope: TierScope) => {
  const params = definition.params.map((param) => param.name);
  const reads: string[] = [];
  const isStrict = (operator: string) =>
    !scope.has(operator) &&
    !params.includes(operator) &&
    !resolveDefinition(program, operator) &&
    !program.environment.substitutions.has(operator) &&
    STRICT_OPERATORS.has(getBuiltinName(operator, program.environment));
  const visit = (inner: Expression): boolean => {
    if (inner.kind === "Number" || inner.kind === "String") return true;
    if (inner.kind === "Identifier") {
      const position = params.indexOf(inner.name);
      if (reads.includes(inner.name)) return true;
      if (position < 0 || position < params.indexOf(reads.at(-1) ?? "")) return false;
      reads.push(inner.name);
      return true;
    }
    if (inner.kind === "If") visit(inner.condition);
    if (inner.kind === "Apply" && isStrict(inner.operator)) inner.args.every(visit);
    return false;
  };
  visit(definition.body);
  return reads;
};

const bindArguments = (
  program: Program,
  definition: OperatorDefinition,
  args: Expression[],
  frame: Frame,
  names?: LazyDefinition[],
  eager?: { names: LazyDefinition[]; params: string[] },
): TierScope => {
  let nextLeading = 0;
  return definition.params.reduce<TierScope>((scope, param, index) => {
    const innerArgument = args[index];
    if (param.arity > 0)
      return withBinding(
        scope,
        param.name,
        getOperatorArgument(program, innerArgument, frame, param.arity),
      );
    const source: OperatorBinding = {
      kind: "Operator",
      definition: {
        kind: "Operator",
        name: param.name,
        params: [],
        body: innerArgument,
        isLocal: true,
        isRecursive: false,
        location: innerArgument.location,
      },
      scope: frame.scope,
    };
    const isByName =
      isBranching(program, innerArgument, frame.scope) ||
      hasUnassignedPrime(program, innerArgument, frame);
    if (isByName && (!names || frame.isNext || isAction(program, innerArgument, frame.scope))) {
      return withBinding(scope, param.name, source);
    }
    const value = compileValue(program, innerArgument, frame);
    const current = frame.isNext ? undefined : source;
    const isName = isNameOrLiteral(innerArgument);
    const isLeading = eager?.params[nextLeading] === param.name;
    if (isLeading) {
      nextLeading = isByName || (isName && !isInfallible(value)) ? Infinity : nextLeading + 1;
    }
    if (!names || (!isByName && isName)) {
      return withBinding(scope, param.name, { kind: "Code", compiled: value, source: current });
    }
    // TLC evaluates an argument where the body uses it, and keeps its value, as for a LET.
    const name = getName(program, "l");
    if (eager && isLeading && !isByName) {
      eager.names.push({ name, value });
      const compiled = { type: value.type, emit: () => name };
      return withBinding(scope, param.name, { kind: "Code", compiled, source: current });
    }
    names.push({ name, value });
    const compiled = { type: value.type, emit: () => getLazyCode(name) };
    return withBinding(
      scope,
      param.name,
      isByName ? { ...source, value: compiled } : { kind: "Code", compiled, source: current },
    );
  }, new Map());
};

// TLC applies an operator argument by name, in the scope of the caller.
const getOperatorArgument = (
  program: Program,
  argument: Expression,
  frame: Frame,
  arity: number,
): OperatorBinding => {
  if (argument.kind === "OperatorReference") {
    const names = Array.from({ length: arity }, (_value, index) => getArgumentName(index));
    return {
      kind: "Operator",
      definition: {
        kind: "Operator",
        name: argument.operator,
        params: names.map((name) => ({ name, arity: 0 })),
        body: {
          kind: "Apply",
          operator: argument.operator,
          args: names.map((name) => ({ kind: "Identifier", name, location: argument.location })),
          location: argument.location,
        },
        isLocal: true,
        isRecursive: false,
        location: argument.location,
      },
      scope: new Map(),
    };
  }
  if (argument.kind === "Lambda") {
    return {
      kind: "Operator",
      definition: {
        kind: "Operator",
        name: "LAMBDA",
        params: argument.params.map((name) => ({ name, arity: 0 })),
        body: argument.body,
        isLocal: true,
        isRecursive: false,
        location: argument.location,
      },
      scope: frame.scope,
    };
  }
  if (argument.kind !== "Identifier") throw UNSUPPORTED;
  const binding = frame.scope.get(argument.name);
  if (binding?.kind === "Operator") return binding;
  const definition = binding ? undefined : resolveDefinition(program, argument.name);
  if (definition) return { kind: "Operator", definition, scope: new Map() };
  throw UNSUPPORTED;
};

const resolveDefinition = (program: Program, name: string) => {
  if (program.environment.constants.has(name)) return undefined;
  const definition = getDefinition(name, program.environment);
  return definition?.kind === "Operator" ? definition : undefined;
};

const getExpansion = (
  program: Program,
  expression: Expression & { kind: "Apply" },
  frame: Frame,
  names?: LazyDefinition[],
  eager?: LazyDefinition[],
) => {
  const binding = frame.scope.get(expression.operator);
  if (binding?.kind === "Code") throw UNSUPPORTED;
  const getEager = (definition: OperatorDefinition, scope: TierScope) =>
    eager && !definition.isRecursive
      ? { names: eager, params: getLeadingParams(program, definition, scope) }
      : undefined;
  const getNames = (definition: OperatorDefinition) =>
    eager && definition.isRecursive ? undefined : names;
  if (binding) {
    const definition = binding.definition;
    const scope = new Map([
      ...binding.scope,
      ...bindArguments(
        program,
        definition,
        expression.args,
        frame,
        getNames(definition),
        getEager(definition, binding.scope),
      ),
    ]);
    return { definition, scope };
  }
  const definition = resolveDefinition(program, expression.operator);
  if (definition)
    return {
      definition,
      scope: bindArguments(
        program,
        definition,
        expression.args,
        frame,
        getNames(definition),
        getEager(definition, new Map()),
      ),
    };
  if (
    program.environment.definitions.has(expression.operator) &&
    !program.environment.substitutions.has(expression.operator)
  )
    throw UNSUPPORTED;
  return undefined;
};

const compileIdentifier = (program: Program, name: string, frame: Frame): Compiled => {
  const code = frame.scope.get(name);
  const next = code?.kind === "Code" ? code.next : undefined;
  if (
    next &&
    frame.isNext &&
    frame.variables.every((variable, index) => variable === next.variables[index])
  ) {
    return next.compiled;
  }
  if (code?.kind === "Code" && frame.isNext && code.function?.isNext === false) throw UNSUPPORTED;
  const binding = code?.kind === "Code" && frame.isNext ? (code.source ?? code) : code;
  if (binding?.kind === "Code") return binding.compiled;
  if (binding?.kind === "Operator") {
    if (binding.definition.params.length > 0) throw UNSUPPORTED;
    if (binding.value && !frame.isNext) return binding.value;
    return inline(program, binding.definition, () =>
      compileValue(program, binding.definition.body, { ...frame, scope: binding.scope }),
    );
  }
  const global = findGlobalName(name, program.environment);
  if (global?.kind === "Variable") {
    return {
      type: getVariableType(program, global.index),
      emit: () => frame.variables[global.index],
      isInfallible: () => frame.variables[global.index] !== UNASSIGNED_CODE,
    };
  }
  if (global?.kind === "Value") return compileConstant(program, global.value);
  if (global?.kind === "Definition") {
    const definition = global.definition;
    const startup = getStartupValue(definition, program.environment);
    if (definition.kind === "Function") {
      if (startup !== undefined && getFunctionClass(startup) !== "lambda") {
        return compileConstant(program, startup);
      }
      return inline(program, definition, () =>
        compileValue(
          program,
          {
            kind: "FunctionConstruction",
            bounds: definition.bounds,
            body: definition.body,
            location: definition.location,
            isRecursive: definition.isSelfReferential,
          },
          { ...frame, scope: new Map() },
        ),
      );
    }
    if (definition.params.length > 0) throw UNSUPPORTED;
    if (
      isConstantLevel(definition, program.environment) &&
      (startup !== undefined || !program.environment.theorems.has(name))
    ) {
      const value = startup ?? evaluateConstant(program, definition.body, new Map());
      if (!isSettledValue(value) && isImpureDefinition(definition, program.environment)) {
        throw UNSUPPORTED;
      }
      return compileConstant(program, value);
    }
    const shared =
      frame.isEnumerated || frame.isCompiledTwice
        ? undefined
        : frame.stateFunctions?.find((candidate) =>
            candidate.variables.every((variable, index) => variable === frame.variables[index]),
          );
    if (
      shared &&
      definition.kind === "Operator" &&
      !definition.isRecursive &&
      getDefinitionLevel(definition, program.environment) === VARIABLE_LEVEL &&
      !isImpureDefinition(definition, program.environment)
    ) {
      const bound = shared.bindings.get(definition);
      if (bound) return bound;
      const value = inline(program, definition, () =>
        compileValue(program, definition.body, { ...frame, scope: new Map(), loop: undefined }),
      );
      const innerName = getName(program, "l");
      shared.names.push({ name: innerName, value });
      const compiled = { type: value.type, emit: () => getLazyCode(innerName) };
      shared.bindings.set(definition, compiled);
      return compiled;
    }
    return inline(program, definition, () =>
      compileValue(program, definition.body, { ...frame, scope: new Map() }),
    );
  }
  throw UNSUPPORTED;
};

const expectBool = (compiled: Compiled): Compiled => {
  unify(compiled.type, createBool());
  return {
    type: compiled.type,
    emit: () =>
      resolveType(compiled.type).kind === "Opt" ? `H.bool(${compiled.emit()})` : compiled.emit(),
    isInfallible: () => resolveType(compiled.type).kind !== "Opt" && isInfallible(compiled),
  };
};

const expectInt = (compiled: Compiled): Compiled => {
  unify(compiled.type, createInt());
  return {
    type: compiled.type,
    emit: () =>
      resolveType(compiled.type).kind === "Mix" ? `H.int(${compiled.emit()})` : compiled.emit(),
  };
};

const expectType = (compiled: Compiled, type: Type) => {
  unify(compiled.type, type);
  return compiled;
};

const binary = (
  left: Compiled,
  right: Compiled,
  type: Type,
  format: (left: string, right: string) => string,
): Compiled => ({ type, emit: () => format(left.emit(), right.emit()) });

const getSetElement = (compiled: Compiled) => {
  const element: Type = createVar();
  unify(compiled.type, { kind: "Set", element });
  return element;
};

const getConstantBound = (program: Program, elements: Value[], isBounded = true): SetLoop => {
  const element: Type = createVar();
  for (const inner of elements) unify(element, getValueType(inner, program.plains));
  const getCode = once(() =>
    addConstant(
      program,
      elements.map((inner) => toPlain(inner, element, program.plains)),
    ),
  );
  return { element, header: (name) => getIndexedLoop(program, name, getCode()), isBounded };
};

// TLC's SubsetValue#elements enumerates the subsets in normalized order.
const getSubsetsCode = (program: Program, base: Compiled) =>
  isRecMask(base.type, program.plains)
    ? `RP[${getRecPoolIndex(base.type, program.plains)}].subsetMasks(${base.emit()})`
    : isStrMask(base.type, program.plains)
      ? `H.subsetStrMasks(R, RI, ${base.emit()})`
      : `H.${isIntMask(base.type, program.plains) ? "subsetMasks" : "subsets"}(${base.emit()})`;

const getSubsetBound = (program: Program, base: Compiled): SetLoop => {
  getSetElement(base);
  return {
    element: base.type,
    header: (name) => {
      const isMasked = isMask(base.type, program.plains);
      const items = getName(program, "a");
      const count = getName(program, "u");
      const all = getName(program, "m");
      const size = getName(program, "k");
      const selection = getName(program, "s");
      const last = getName(program, "l");
      return `for (let ${items} = ${isMasked ? getMaskBitIdsCode(base.type, program.plains, base.emit()) : base.emit()}, ${count} = H.selectionCount(${items}), ${all} = (1 << ${count}) - 1, ${size} = 0, ${selection} = 0, ${last} = 0, ${name}; ${size} <= ${count} && ((${name} = H.${isMasked ? "subsetMask" : "subsetOf"}(${items}, ${selection})), true); ${selection} === ${last} ? (${size}++, ${last} = (1 << ${size}) - 1, ${selection} = ${last} << (${count} - ${size})) : (${selection} = H.nextSelection(${selection}, ${all})))`;
    },
    isBounded: false,
  };
};

const compileInitialBound = (
  program: Program,
  setExpression: Expression,
  frame: Frame,
  isFiltered = false,
): SetLoop => {
  if (
    setExpression.kind === "FunctionSet" &&
    isConstantExpression(program, setExpression.domain, frame.scope)
  ) {
    const keys = getElements(evaluateConstant(program, setExpression.domain, frame.scope));
    if (keys.length === 0) throw UNSUPPORTED;
    const range = compileValue(program, setExpression.range, frame);
    const element = getSetElement(range);
    const type = isSequenceKeys(keys)
      ? ({ kind: "Seq", element } satisfies SeqType)
      : createFnType(keys, element, program.plains);
    return getFunctionSetBound(program, range, type, () => `1, ${keys.length}`);
  }
  if (setExpression.kind === "SetFilter" && setExpression.bound.pattern.kind === "Name") {
    const base = compileInitialBound(program, setExpression.bound.set, frame, true);
    const element = getName(program, "q");
    const predicate = expectBool(
      compileValue(program, setExpression.predicate, {
        ...frame,
        scope: bindCode(frame.scope, setExpression.bound.pattern.name, base.element, element),
      }),
    );
    const pass = getName(program, "o");
    return {
      element: base.element,
      header: (name) =>
        `${base.header(element)} if (${predicate.emit()}) for (let ${name} = ${element}, ${pass} = true; ${pass}; ${pass} = false)`,
      isBounded: base.isBounded,
    };
  }
  if (
    setExpression.kind === "Apply" &&
    isBuiltin(program, frame, setExpression.operator, "SUBSET")
  ) {
    const base = setExpression.args[0];
    return getSubsetBound(
      program,
      isConstantExpression(program, base, frame.scope)
        ? compileConstant(program, evaluateConstant(program, base, frame.scope))
        : compileValue(program, base, frame),
    );
  }
  if (!isConstantExpression(program, setExpression, frame.scope)) {
    return compileBound(program, setExpression, frame);
  }
  const value = evaluateConstant(program, setExpression, frame.scope);
  if (
    typeof value !== "object" ||
    value.kind === "Set" ||
    value.kind === "Interval" ||
    !isEnumerable(value)
  ) {
    return compileBound(program, setExpression, frame);
  }
  const isStreamed = isUnenumeratedSet(value) && value.isCached !== true;
  const union = isStreamed && value.kind === "Union" ? getUnionBound(program, value) : undefined;
  if (union) return union;
  const definition = isStreamed ? getConstantDefinition(program, setExpression, frame) : undefined;
  if (definition) {
    return inline(program, definition.definition, () =>
      compileInitialBound(
        program,
        definition.definition.body,
        { ...frame, scope: definition.scope },
        isFiltered,
      ),
    );
  }
  if (isFiltered) throw UNSUPPORTED;
  return getConstantBound(program, getStreamedElements(value), false);
};

const getUnionBound = (program: Program, union: UnionValue): SetLoop | undefined => {
  const sets =
    typeof union.base === "object" && union.base.kind === "Set" ? union.base.elements : [];
  const first = sets[0];
  if (
    typeof first !== "object" ||
    first.kind !== "FunctionSet" ||
    typeof first.range !== "object" ||
    (first.range.kind !== "Set" && first.range.kind !== "Interval")
  ) {
    return undefined;
  }
  const lengths: number[] = [];
  for (const set of sets) {
    if (
      typeof set !== "object" ||
      set.kind !== "FunctionSet" ||
      !isSameValue(set.range, first.range) ||
      typeof set.domain !== "object" ||
      set.domain.kind !== "Interval" ||
      (set.domain.low !== 1 && set.domain.high >= set.domain.low)
    ) {
      return undefined;
    }
    lengths.push(Math.max(0, set.domain.high - set.domain.low + 1));
  }
  const range = toFiniteSet(first.range).elements;
  const element: Type = createVar();
  for (const inner of range) unify(element, getValueType(inner, program.plains));
  const getRange = once(() =>
    addConstant(
      program,
      range.map((inner) => toPlain(inner, element, program.plains)),
    ),
  );
  const getLengths = once(() => addConstant(program, lengths));
  return {
    element: { kind: "Seq", element } satisfies SeqType,
    header: (name) => {
      const length = getName(program, "n");
      return `${getIndexedLoop(program, length, getLengths())} ${getSequenceLoop(program, name, getRange(), `1, ${length}`)}`;
    },
    isBounded: false,
  };
};

const getConstantDefinition = (program: Program, expression: Expression, frame: Frame) => {
  if (expression.kind === "Apply") return getExpansion(program, expression, frame);
  if (expression.kind !== "Identifier" || frame.scope.has(expression.name)) return undefined;
  const definition = resolveDefinition(program, expression.name);
  return definition?.params.length === 0 ? { definition, scope: new Map() } : undefined;
};

const getFunctionSetBound = (
  program: Program,
  range: Compiled,
  type: SeqType | FnType,
  getLimits: () => string,
): SetLoop => {
  const getRangeCode = () =>
    isMask(range.type, program.plains)
      ? getMaskElementsCode(range.type, program.plains, range.emit())
      : range.emit();
  return {
    element: type,
    header: (name: string) => {
      const elements = getRangeCode();
      const map = getMap(type);
      if (map && type.kind === "Fn") throw UNSUPPORTED;
      if (!map) {
        const pack = getFnPack(type, program.plains);
        if (pack !== undefined) {
          const items = getName(program, "a");
          const positions = getName(program, "p");
          return `for (let ${items} = ${elements}, ${positions} = H.odometer(${items}, ${getLimits()}), ${name}; ${positions} !== undefined && ((${name} = H.packPick(${items}, ${positions}, ${pack.bits}, ${pack.mask}, ${pack.isBool})), true); ${positions} = H.advance(${positions}, ${items}.length))`;
        }
        return getSequenceLoop(program, name, elements, getLimits());
      }
      const functions = isMapKeyMask(map.keys, program.plains) ? "functionsMask" : "functions";
      return getIndexedLoop(program, name, `H.${functions}(${elements}, ${getLimits()})`);
    },
    isBounded: true,
    getSizeCode: () => `H.countFunctions(${getRangeCode()}, ${getLimits()})`,
  };
};

const getSequenceLoop = (program: Program, name: string, elements: string, limits: string) => {
  const items = getName(program, "a");
  const positions = getName(program, "p");
  return `for (let ${items} = ${elements}, ${positions} = H.odometer(${items}, ${limits}), ${name}; ${positions} !== undefined && ((${name} = H.pick(${items}, ${positions})), true); ${positions} = H.advance(${positions}, ${items}.length))`;
};

const compileBound = (program: Program, setExpression: Expression, frame: Frame): SetLoop => {
  if (
    !(program.isRunOnce && setExpression.kind === "FunctionSet") &&
    isConstantExpression(program, setExpression, frame.scope)
  ) {
    const value = evaluateConstant(program, setExpression, frame.scope);
    if (typeof value === "object" && value.kind === "Interval") {
      const end = value.low + getIntervalSize(value.low, value.high);
      return {
        element: createInt(),
        header: (name) => {
          if (value.low < end) program.intRanges.set(name, [value.low, end - 1]);
          return `for (let ${name} = ${value.low}; ${name} < ${end}; ${name}++)`;
        },
        isBounded: end - value.low <= getMaximumSetSize(),
        domain: value,
      };
    }
    if (
      typeof value === "object" &&
      value.kind === "Subset" &&
      getSize(value) > MAXIMUM_CONSTANT_SET
    ) {
      return getSubsetBound(program, compileConstant(program, value.base));
    }
    const isStreamedOnce =
      program.isRunOnce &&
      typeof value === "object" &&
      value.kind === "FilteredSet" &&
      getSize(value.base) > MAXIMUM_CONSTANT_SET;
    if (!isStreamedOnce) {
      if (getSize(value) > MAXIMUM_CONSTANT_SET || hasStreamedDuplicates(value)) throw UNSUPPORTED;
      return { ...getConstantBound(program, getElements(value)), domain: value };
    }
  }
  const table =
    setExpression.kind === "Apply" ? compileTable(program, setExpression, frame) : undefined;
  if (table) return getSetBound(program, table, true);
  const names: LazyDefinition[] = [];
  const expansion =
    setExpression.kind === "Apply" ? getExpansion(program, setExpression, frame, names) : undefined;
  if (expansion) {
    const loop = inline(program, expansion.definition, () =>
      compileBound(program, expansion.definition.body, { ...frame, scope: expansion.scope }),
    );
    return names.length === 0
      ? loop
      : {
          ...loop,
          header: (name) => `${getDeclarationHeader(program, names)}${loop.header(name)}`,
        };
  }
  // TLC enumerates a set of records with its fields in TLC's order of names, the last one varying fastest.
  if (setExpression.kind === "RecordSet") {
    const fields = [...setExpression.fields].sort((left, right) =>
      left.name < right.name ? -1 : 1,
    );
    const fieldNames = fields.map((field) => field.name);
    const loops = fields.map((field) => ({
      name: getName(program, "q"),
      ...compileBound(program, field.value, frame),
    }));
    const element = createRecord(
      fieldNames,
      loops.map((loop) => loop.element),
    );
    const nested = fieldNames
      .toSorted((left, right) => compareValues(left, right))
      .map((name) => loops[fieldNames.indexOf(name)]);
    return {
      element,
      header: (name) => {
        const resolved = resolveType(element);
        if (resolved.kind !== "Rec") throw UNSUPPORTED;
        const shape = getShapeIndex(resolved, fieldNames);
        const values = resolved.shapes[shape].map((field) => loops[fieldNames.indexOf(field)].name);
        const record = resolved.shapes.length === 1 ? values : [shape, ...values];
        const innerOnce = getName(program, "o");
        const counted = getName(program, "o");
        const sizes = loops.map((loop) => {
          if (loop.domain !== undefined) return String(getSize(loop.domain));
          if (loop.getSizeCode) return loop.getSizeCode();
          const count = getName(program, "j");
          return `(() => { let ${count} = 0; ${loop.header(getName(program, "e"))} ${count}++; return ${count}; })()`;
        });
        // TLC's Tool#contexts builds a set of records with toSetEnum, which fails past -maxSetSize before any record is tried.
        return `for (let ${counted} = ${sizes.join(" * ")} <= ${getMaximumSetSize()} || H.deopt(); ${counted}; ${counted} = false) ${nested.map((loop) => loop.header(loop.name)).join(" ")} for (let ${name} = [${record.join(", ")}], ${innerOnce} = true; ${innerOnce}; ${innerOnce} = false)`;
      },
      isBounded: false,
    };
  }
  if (setExpression.kind === "Apply" && isBuiltin(program, frame, setExpression.operator, "..")) {
    const [low, high] = setExpression.args.map((argument) =>
      expectInt(compileValue(program, argument, frame)),
    );
    return {
      element: createInt(),
      header: (name) => {
        const end = getName(program, "e");
        return `for (let ${name} = ${low.emit()}, ${end} = ${name} + H.intervalSize(${name}, ${high.emit()}); ${name} < ${end}; ${name}++)`;
      },
      isBounded: false,
    };
  }
  if (
    setExpression.kind === "Apply" &&
    isBuiltin(program, frame, setExpression.operator, "SUBSET")
  ) {
    return getSubsetBound(program, compileValue(program, setExpression.args[0], frame));
  }
  const isInterval =
    setExpression.kind === "FunctionSet" &&
    setExpression.domain.kind === "Apply" &&
    isBuiltin(program, frame, setExpression.domain.operator, "..");
  if (
    setExpression.kind === "FunctionSet" &&
    !isInterval &&
    program.plains.isSparse &&
    !isConstantExpression(program, setExpression.domain, frame.scope)
  ) {
    const keys = compileValue(program, setExpression.domain, frame);
    const range = compileValue(program, setExpression.range, frame);
    const map = createMap();
    unify(map.keys, keys.type);
    unify(map.values.element, getSetElement(range));
    return {
      element: map,
      header: (name) => {
        isMapKeyMask(map.keys, program.plains);
        const elements = isMask(range.type, program.plains)
          ? getMaskElementsCode(range.type, program.plains, range.emit())
          : range.emit();
        return getIndexedLoop(program, name, `H.functionsOn(${elements}, ${keys.emit()})`);
      },
      isBounded: true,
    };
  }
  if (
    setExpression.kind === "FunctionSet" &&
    (isInterval || !isConstantExpression(program, setExpression.domain, frame.scope))
  ) {
    const domain = setExpression.domain;
    const getLimits = (): (() => string) => {
      if (isInterval && domain.kind === "Apply") {
        const [low, high] = domain.args.map((argument) =>
          expectInt(compileValue(program, argument, frame)),
        );
        return () => `${low.emit()}, ${high.emit()}`;
      }
      const set = compileValue(program, domain, frame);
      unify(getSetElement(set), createInt());
      return () =>
        `1, H.intervalEnd(${isMask(set.type, program.plains) ? `H.bits(${set.emit()})` : set.emit()})`;
    };
    const limits = getLimits();
    const range = compileValue(program, setExpression.range, frame);
    return getFunctionSetBound(
      program,
      range,
      { kind: "Seq", element: getSetElement(range) },
      limits,
    );
  }
  if (setExpression.kind === "Apply" && setExpression.operator === "DOMAIN") {
    const target = compileValue(program, setExpression.args[0], frame);
    const keys = compileKeys(target);
    if (keys) return getSetBound(program, keys, false);
    const type = resolveType(target.type);
    if (type.kind === "Var") {
      guessFunction(program, type);
      return compileBound(program, setExpression, frame);
    }
    if (type.kind !== "Seq" && type.kind !== "Fn") throw UNSUPPORTED;
    return {
      element: type.kind === "Seq" ? createInt(true) : type.key,
      header: (name) => {
        const resolved = resolveType(type);
        if (resolved.kind === "Map") {
          return getSetHeader(
            program,
            { type: resolved.keys, emit: () => `(${target.emit()})[0]` },
            name,
          );
        }
        if (resolved.kind === "Fn") {
          return getIndexedLoop(
            program,
            name,
            `(${target.emit()}, ${addConstant(program, getKeys(program, resolved))})`,
          );
        }
        const end = getName(program, "e");
        return `for (let ${name} = 1, ${end} = (${target.emit()}).length; ${name} <= ${end}; ${name}++)`;
      },
      isBounded: false,
    };
  }
  const target = getInvariantLoop(program, setExpression, frame);
  if (!target) return getSetBound(program, compileValue(program, setExpression, frame), true);
  const value = compileValue(program, setExpression, {
    ...frame,
    scope: getByNameScope(frame.scope, target.outer, new Map()),
    loop: target.parent,
  });
  const name = getName(program, "l");
  target.names.push({ name, value });
  return getSetBound(program, { type: value.type, emit: () => getLazyCode(name) }, true);
};

const isNameOrLiteral = (expression: Expression) =>
  expression.kind === "Identifier" || expression.kind === "Number" || expression.kind === "String";

const getInvariantLoop = (program: Program, expression: Expression, frame: Frame) => {
  if (
    expression.kind === "FunctionApplication" ||
    expression.kind === "FieldAccess" ||
    (expression.kind === "Identifier" && frame.scope.get(expression.name)?.kind !== "Operator") ||
    frame.isEnumerated ||
    frame.isInit ||
    frame.isNext ||
    frame.isCompiledTwice ||
    (frame.substitutions?.size ?? 0) > 0
  ) {
    return undefined;
  }
  let target: Loop | undefined;
  for (let loop = frame.loop; loop; loop = loop.parent) {
    if (
      (loop.isAction && !isEnumerating(program, expression, frame.scope)) ||
      !isLoopInvariant(program, expression, frame.scope, loop, new Set())
    ) {
      break;
    }
    target = loop;
  }
  return target;
};

const ENUMERATING_KINDS = new Set<Expression["kind"]>([
  "Forall",
  "Exists",
  "Choose",
  "SetFilter",
  "SetMap",
  "FunctionConstruction",
  "FunctionSet",
  "RecordSet",
  "Product",
]);

const isEnumerating = (
  program: Program,
  expression: Expression,
  scope: TierScope,
  visited = new Set<Definition>(),
): boolean => {
  const visit = (inner: Expression): boolean => {
    if (ENUMERATING_KINDS.has(inner.kind)) return true;
    const name = getReferencedName(inner);
    const binding = name === undefined ? undefined : scope.get(name);
    if (binding?.kind === "Operator" && !visited.has(binding.definition)) {
      visited.add(binding.definition);
      if (isEnumerating(program, binding.definition.body, binding.scope, visited)) return true;
    }
    const definition =
      name === undefined ||
      binding ||
      isLocallyResolved(inner) ||
      getBuiltin(name, program.environment) !== undefined
        ? undefined
        : getDefinition(name, program.environment);
    if (definition && !visited.has(definition)) {
      visited.add(definition);
      if (isEnumerating(program, definition.body, new Map(), visited)) return true;
    }
    return getChildren(inner).some(visit);
  };
  return visit(expression);
};

const isLoopInvariant = (
  program: Program,
  expression: Expression,
  scope: TierScope,
  loop: Loop,
  visited: Set<Binding>,
): boolean => {
  const visit = (inner: Expression): boolean => {
    if (inner.kind === "ExceptAt" || inner.kind === "Subexpression" || inner.kind === "Selection") {
      return false;
    }
    const name = getReferencedName(inner);
    const binding = name === undefined ? undefined : scope.get(name);
    if (
      binding &&
      !visited.has(binding) &&
      (binding.kind === "Operator" || (!loop.outer.has(binding) && binding.constant === undefined))
    ) {
      visited.add(binding);
      const source = binding.kind === "Operator" ? binding : binding.source;
      if (
        !source ||
        (binding.kind === "Code" && loop.isAction && !isNameOrLiteral(source.definition.body)) ||
        !isLoopInvariant(program, source.definition.body, source.scope, loop, visited)
      ) {
        return false;
      }
    }
    return getChildren(inner).every(visit);
  };
  return (
    visit(expression) &&
    !isExpressionImpure([expression], program.environment, "reevaluated") &&
    !isAction(program, expression, scope)
  );
};

const getByNameScope = (
  scope: TierScope,
  outer: ReadonlySet<Binding>,
  converted: Map<TierScope, TierScope>,
): TierScope => {
  const known = converted.get(scope);
  if (known) return known;
  const result = new Map<string, Binding>();
  converted.set(scope, result);
  for (const [name, binding] of scope) {
    const source = binding.kind === "Operator" ? binding : binding.source;
    result.set(
      name,
      outer.has(binding) || !source || (binding.kind === "Code" && binding.constant !== undefined)
        ? binding
        : {
            kind: "Operator",
            definition: source.definition,
            scope: getByNameScope(source.scope, outer, converted),
          },
    );
  }
  return result;
};

const getIndexedLoop = (program: Program, name: string, array: string) => {
  const match = /^K\[(\d+)\]$/.exec(array);
  if (match !== null) {
    const constant = program.constants[Number(match[1])];
    if (Array.isArray(constant) && constant.length > 0) {
      const first = constant[0];
      if (typeof first === "number" && Number.isInteger(first)) {
        let isContiguous = true;
        for (let offset = 1; offset < constant.length; offset++) {
          if (constant[offset] !== first + offset) {
            isContiguous = false;
            break;
          }
        }
        if (isContiguous) {
          const last = first + constant.length - 1;
          program.intRanges.set(name, [first, last]);
          return `for (let ${name} = ${first}; ${name} <= ${last}; ${name}++)`;
        }
      }
    }
  }
  const index = getName(program, "i");
  const items = getName(program, "a");
  return `for (let ${index} = 0, ${items} = ${array}, ${name}; ${index} < ${items}.length && ((${name} = ${items}[${index}]), true); ${index}++)`;
};

// TLC's ValueVec fails as it adds the element past -maxSetSize, before it drops any duplicates.
const getBoundedPush = (result: string, element: string) =>
  `${result}.length === ${getMaximumSetSize()} ? H.deopt() : ${result}.push(${element})`;

const getSetHeader = (program: Program, set: Compiled, name: string) => {
  if (!isMask(set.type, program.plains)) return getIndexedLoop(program, name, set.emit());
  const mask = getName(program, "m");
  if (isRecMask(set.type, program.plains)) {
    const pool = `RP[${getRecPoolIndex(set.type, program.plains)}]`;
    const id = getName(program, "j");
    return `for (let ${mask} = ${set.emit()}, ${id}, ${name}; ${mask} !== 0 && ((${id} = ${pool}.getFirstId(${mask})), (${name} = ${pool}.records[${id}]), true); ${mask} ^= 1 << ${id})`;
  }
  if (isStrMask(set.type, program.plains)) {
    return `for (let ${mask} = H.rankMask(R, ${set.emit()}), ${name}; ${mask} !== 0 && ((${name} = RI[31 - Math.clz32(${mask} & -${mask})]), true); ${mask} &= ${mask} - 1)`;
  }
  return `for (let ${mask} = ${set.emit()}, ${name} = 0; ${mask} !== 0; ${mask} >>>= 1, ${name}++) if ((${mask} & 1) !== 0)`;
};

const getSetBound = (program: Program, set: Compiled, isBounded: boolean): SetLoop => ({
  element: getSetElement(set),
  header: (name: string) => getSetHeader(program, set, name),
  isBounded,
});

const compileKeys = (target: Compiled): Compiled | undefined => {
  const map = expectMap(target.type);
  return map && { type: map.keys, emit: () => `(${target.emit()})[0]` };
};

const isCollectedSet = (
  expression: Expression,
  environment: Environment,
  seen = new Set<Definition>(),
): boolean => {
  switch (expression.kind) {
    case "SetMap":
    case "SetEnumeration":
      return true;
    case "Let":
    case "Label":
      return isCollectedSet(expression.body, environment, seen);
    case "If":
      return (
        isCollectedSet(expression.consequent, environment, seen) &&
        isCollectedSet(expression.alternative, environment, seen)
      );
    case "Case":
      return (
        expression.arms.every((arm) => isCollectedSet(arm.body, environment, seen)) &&
        (expression.other === undefined || isCollectedSet(expression.other, environment, seen))
      );
    case "Identifier":
    case "Apply": {
      if (isLocallyResolved(expression)) return false;
      const global = findGlobalName(
        expression.kind === "Identifier" ? expression.name : expression.operator,
        environment,
      );
      if (global?.kind !== "Definition" || global.definition.kind !== "Operator") return false;
      if (seen.has(global.definition)) return false;
      seen.add(global.definition);
      return isCollectedSet(global.definition.body, environment, seen);
    }
    default:
      return false;
  }
};

const isStreamedFirst = (
  expression: Expression,
  environment: Environment,
  seen = new Set<Definition>(),
): boolean => {
  switch (expression.kind) {
    case "And":
      return (
        expression.operands.length > 0 && isStreamedFirst(expression.operands[0], environment, seen)
      );
    case "Or":
      return expression.operands.some((operand) => isStreamedFirst(operand, environment, seen));
    case "Exists":
    case "Label":
      return isStreamedFirst(expression.body, environment, seen);
    case "Identifier":
    case "Apply": {
      const set =
        expression.kind === "Apply" && expression.operator === "\\in"
          ? expression.args[1]
          : undefined;
      const target = expression.kind === "Apply" ? expression.args[0] : undefined;
      if (
        set !== undefined &&
        target?.kind === "Prime" &&
        target.expression.kind === "Identifier" &&
        environment.variableIndex.has(target.expression.name)
      ) {
        const isStateful = (node: Expression): boolean =>
          (node.kind === "Identifier" && environment.variableIndex.has(node.name)) ||
          getChildren(node).some(isStateful);
        return (
          isStateful(set) &&
          !isCollectedSet(set, environment) &&
          isExpressionImpure([set], environment, "streamed")
        );
      }
      const name = expression.kind === "Identifier" ? expression.name : expression.operator;
      if (isLocallyResolved(expression)) return false;
      const global = findGlobalName(name, environment);
      if (global?.kind !== "Definition" || global.definition.kind !== "Operator") return false;
      if (seen.has(global.definition)) return false;
      seen.add(global.definition);
      return isStreamedFirst(global.definition.body, environment, seen);
    }
    default:
      return false;
  }
};

const rejectStreamedBound = (program: Program, set: Expression, scope: TierScope) => {
  if (isConstantExpression(program, set, scope)) return;
  // TLC's SubsetValue#elements normalizes the base before it enumerates subsets, so none repeats.
  if (set.kind === "Apply" && set.operator === "SUBSET") return;
  if (isCollectedSet(set, program.environment)) return;
  const visited = new Set<OperatorDefinition>();
  const check = (root: Expression, inner: TierScope) => {
    if (isExpressionImpure([root], program.environment, "streamed")) throw UNSUPPORTED;
    const findLocals = (expression: Expression): void => {
      const name =
        expression.kind === "Identifier" || expression.kind === "Apply"
          ? expression.kind === "Identifier"
            ? expression.name
            : expression.operator
          : undefined;
      const binding = name === undefined ? undefined : inner.get(name);
      const local = binding?.kind === "Code" ? binding.source : binding;
      if (local && !visited.has(local.definition)) {
        visited.add(local.definition);
        check(local.definition.body, local.scope);
      }
      for (const item of getChildren(expression)) findLocals(item);
    };
    findLocals(root);
  };
  check(set, scope);
};

// TLC enumerates the bounds of an action's \E with the first varying fastest.
const compileBounds = (program: Program, bounds: Bound[], frame: Frame, isFirstFastest = false) => {
  const loops: (SetLoop & { name: string })[] = [];
  const scope = bounds.reduce<TierScope>((current, bound) => {
    const loop = compileBound(
      program,
      bound.set,
      isFirstFastest ? frame : { ...frame, scope: current },
    );
    const name = getName(program, "q");
    const pattern = bound.pattern;
    if (pattern.kind === "Name") {
      loops.push({ name, ...loop });
      return bindCode(current, pattern.name, loop.element, name, loop.domain);
    }
    // TLC fails to bind a tuple pattern to a value that isn't a tuple of its length.
    const element = createVar();
    unify(loop.element, { kind: "Seq", element });
    loops.push({
      name,
      element: loop.element,
      header: (loopName) =>
        `${loop.header(loopName)} if ((${readSequence(program, loop.element, loopName)}).length === ${pattern.names.length} || H.deopt())`,
      isBounded: loop.isBounded,
    });
    return bindPattern(program, current, pattern.names, element, loop.element, name);
  }, frame.scope);
  const loop: Loop = {
    outer: new Set(frame.scope.values()),
    names: [],
    parent: frame.loop,
    isAction: isFirstFastest,
  };
  const getHeaders = () =>
    `${getDeclarationHeader(program, loop.names)}${(isFirstFastest ? loops.toReversed() : loops).map((inner) => inner.header(inner.name)).join(" ")}`;
  return { scope, loops, getHeaders, frame: { ...frame, scope, loop } };
};

const bindPattern = (
  program: Program,
  scope: TierScope,
  names: string[],
  element: Type,
  tuple: Type,
  code: string,
) =>
  names.reduce(
    (inner, name, index) =>
      withBinding(inner, name, {
        kind: "Code",
        compiled: {
          type: element,
          emit: () => `(${readSequence(program, tuple, code)})[${index}]`,
        },
        source: undefined,
      }),
    scope,
  );

const hasNonEmptyConstantBounds = (program: Program, bounds: readonly Bound[], scope: TierScope) =>
  bounds.every((bound) => {
    if (!isConstantExpression(program, bound.set, scope)) return false;
    try {
      return getSize(evaluateConstant(program, bound.set, scope)) > 0;
    } catch {
      return false;
    }
  });

const compileQuantifier = (
  program: Program,
  expression: Expression & { kind: "Forall" | "Exists" },
  frame: Frame,
): Compiled => {
  const isForall = expression.kind === "Forall";
  if (
    expression.bounds.length >= 2 &&
    hasNonEmptyConstantBounds(program, expression.bounds.slice(1), frame.scope)
  ) {
    const firstBounds = compileBounds(program, [expression.bounds[0]], frame);
    const restBounds = compileBounds(program, expression.bounds.slice(1), firstBounds.frame);
    const innerLoop = restBounds.frame.loop;
    const isOuterOnly = (candidate: Expression) =>
      innerLoop !== undefined &&
      isLoopInvariant(program, candidate, restBounds.frame.scope, innerLoop, new Set());
    const bodyExpr = expression.body;
    let hoisted:
      | { guard: Expression; isNegatedGuard: boolean; rest: Expression; isNegatedRest: boolean }
      | undefined;
    if (isForall) {
      if (
        bodyExpr.kind === "Apply" &&
        bodyExpr.args.length === 1 &&
        (isBuiltin(program, restBounds.frame, bodyExpr.operator, "~") ||
          isBuiltin(program, restBounds.frame, bodyExpr.operator, "\\lnot") ||
          isBuiltin(program, restBounds.frame, bodyExpr.operator, "\\neg")) &&
        bodyExpr.args[0].kind === "And" &&
        bodyExpr.args[0].operands.length === 2 &&
        isOuterOnly(bodyExpr.args[0].operands[0])
      ) {
        hoisted = {
          guard: bodyExpr.args[0].operands[0],
          isNegatedGuard: false,
          rest: bodyExpr.args[0].operands[1],
          isNegatedRest: true,
        };
      } else if (
        bodyExpr.kind === "Apply" &&
        bodyExpr.args.length === 2 &&
        isBuiltin(program, restBounds.frame, bodyExpr.operator, "=>") &&
        isOuterOnly(bodyExpr.args[0])
      ) {
        hoisted = {
          guard: bodyExpr.args[0],
          isNegatedGuard: false,
          rest: bodyExpr.args[1],
          isNegatedRest: false,
        };
      } else if (
        bodyExpr.kind === "Or" &&
        bodyExpr.operands.length === 2 &&
        isOuterOnly(bodyExpr.operands[0])
      ) {
        hoisted = {
          guard: bodyExpr.operands[0],
          isNegatedGuard: true,
          rest: bodyExpr.operands[1],
          isNegatedRest: false,
        };
      }
    } else if (
      bodyExpr.kind === "And" &&
      bodyExpr.operands.length === 2 &&
      isOuterOnly(bodyExpr.operands[0])
    ) {
      hoisted = {
        guard: bodyExpr.operands[0],
        isNegatedGuard: false,
        rest: bodyExpr.operands[1],
        isNegatedRest: false,
      };
    }
    if (hoisted !== undefined) {
      const guard = expectBool(compileValue(program, hoisted.guard, firstBounds.frame));
      const rest = expectBool(compileValue(program, hoisted.rest, restBounds.frame));
      const isNegatedGuard = hoisted.isNegatedGuard;
      const isCheckFailNegated = isForall ? !hoisted.isNegatedRest : hoisted.isNegatedRest;
      const outerLoop = firstBounds.frame.loop;
      const isRestIndependent =
        outerLoop !== undefined &&
        isLoopInvariant(program, hoisted.rest, restBounds.frame.scope, outerLoop, new Set());
      return {
        type: createBool(),
        emit: () =>
          `(() => { ${firstBounds.getHeaders()} { if (${isNegatedGuard ? "!" : ""}(${guard.emit()})) { ${restBounds.getHeaders()} { if (${isCheckFailNegated ? "!" : ""}(${rest.emit()})) return ${!isForall}; }${isRestIndependent ? ` return ${isForall};` : ""} } } return ${isForall}; })()`,
      };
    }
  }
  const bounds = compileBounds(program, expression.bounds, frame);
  const body = expectBool(compileValue(program, expression.body, bounds.frame));
  return {
    type: createBool(),
    emit: () =>
      `(() => { ${bounds.getHeaders()} { if (${isForall ? "!" : ""}(${body.emit()})) return ${!isForall}; } return ${isForall}; })()`,
  };
};

const getDefinitionBody = (program: Program, expression: Expression, frame: Frame) => {
  if (expression.kind !== "Identifier") return undefined;
  const binding = frame.scope.get(expression.name);
  if (binding) {
    return binding.kind === "Operator" && binding.definition.params.length === 0
      ? { body: binding.definition.body, scope: binding.scope }
      : undefined;
  }
  const global = findGlobalName(expression.name, program.environment);
  return global?.kind === "Definition" &&
    global.definition.kind === "Operator" &&
    global.definition.params.length === 0 &&
    !program.environment.bodyValues.has(global.definition.body)
    ? { body: global.definition.body, scope: new Map<string, Binding>() }
    : undefined;
};

const isUnion = (program: Program, expression: Expression & { kind: "Apply" }, frame: Frame) =>
  expression.args.length === 2 && isBuiltin(program, frame, expression.operator, "\\cup");

const getApplied = (program: Program, expression: Expression, frame: Frame) =>
  expression.kind === "Apply" && !frame.scope.has(expression.operator)
    ? resolveDefinition(program, expression.operator)
    : undefined;

const isTableValue = (value: Value): boolean => {
  if (typeof value !== "object" || value.kind === "ModelValue") return true;
  if (value.kind === "Function") return value.range.every(isTableValue);
  if (value.kind === "LazyFunction" || !isEnumerable(value)) return false;
  if (getSize(value) > MAXIMUM_CONSTANT_SET) return false;
  const elements = getElements(value);
  const streamed = getStreamedElements(value);
  return (
    streamed.length === elements.length &&
    streamed.every((element, index) => isSameValue(element, elements[index])) &&
    elements.every(isTableValue)
  );
};

const compileTable = (
  program: Program,
  expression: Expression & { kind: "Apply" },
  frame: Frame,
): Compiled | undefined => {
  const argument = expression.args[0];
  const binding = argument?.kind === "Identifier" ? frame.scope.get(argument.name) : undefined;
  const definition = getApplied(program, expression, frame);
  if (
    program.isRunOnce ||
    expression.args.length !== 1 ||
    argument.kind !== "Identifier" ||
    binding?.kind !== "Code" ||
    binding.domain === undefined ||
    frame.substitutions !== undefined ||
    !definition ||
    definition.isRecursive ||
    definition.params[0].arity !== 0 ||
    !isConstantLevel(definition, program.environment) ||
    isExpressionImpure([expression], program.environment, "any") ||
    isExpressionImpure([expression], program.environment, "replayed") ||
    getSize(binding.domain) > MAXIMUM_TABLE
  ) {
    return undefined;
  }
  const keys = getElements(binding.domain);
  const values: Value[] = [];
  for (const key of keys) {
    try {
      values.push(
        evaluateConstant(
          program,
          expression,
          withBinding(new Map(), argument.name, { ...binding, constant: key }),
        ),
      );
    } catch (error) {
      if (error instanceof TlaError) return undefined;
      throw error;
    }
  }
  if (!values.every(isTableValue)) return undefined;
  return compileApplication(
    program,
    compileConstant(program, createSortedFunction(keys, values)),
    binding.compiled,
  );
};

const isUnenumerableConstant = (
  program: Program,
  expression: Expression,
  frame: Frame,
): boolean => {
  const binding = expression.kind === "Identifier" ? frame.scope.get(expression.name) : undefined;
  if (binding?.kind === "Operator" && binding.definition.params.length === 0) {
    return isUnenumerableConstant(program, binding.definition.body, {
      ...frame,
      scope: binding.scope,
    });
  }
  if (!isConstantExpression(program, expression, frame.scope)) return false;
  const value = evaluateConstant(program, expression, frame.scope);
  return typeof value === "object" && !isEnumerable(value);
};

const isInfiniteConstant = (program: Program, expression: Expression, frame: Frame) => {
  if (!isConstantExpression(program, expression, frame.scope)) return false;
  const value = evaluateConstant(program, expression, frame.scope);
  return typeof value === "object" && value.kind === "InfiniteSet";
};

const isStructural = (program: Program, expression: Expression, frame: Frame): boolean => {
  const definition = getDefinitionBody(program, expression, frame);
  if (definition) {
    return isStructural(program, definition.body, { ...frame, scope: definition.scope });
  }
  const applied = getApplied(program, expression, frame);
  if (applied) return isStructural(program, applied.body, { ...frame, scope: new Map() });
  if (expression.kind === "Apply" && isUnion(program, expression, frame)) {
    return expression.args.some((set) => isStructural(program, set, frame));
  }
  if (expression.kind === "If") {
    return (
      isStructural(program, expression.consequent, frame) ||
      isStructural(program, expression.alternative, frame)
    );
  }
  if (expression.kind === "Let") {
    const operators = expression.definitions.filter(
      (innerDefinition) => innerDefinition.kind === "Operator",
    );
    return (
      expression.instances === undefined &&
      operators.length === expression.definitions.length &&
      isStructural(program, expression.body, {
        ...frame,
        scope: operators.reduce(bindOperator, frame.scope),
      })
    );
  }
  // TLC filters an enumerated set as it builds the filter, and any other set lazily.
  if (expression.kind === "SetFilter") {
    const base = expression.bound.set;
    return (
      isStructural(program, base, frame) ||
      base.kind === "Product" ||
      isInfiniteConstant(program, base, frame)
    );
  }
  if (
    expression.kind === "Apply" &&
    expression.args.length === 2 &&
    isBuiltin(program, frame, expression.operator, "\\")
  ) {
    return (
      isStructural(program, expression.args[0], frame) &&
      isConstantExpression(program, expression.args[1], frame.scope)
    );
  }
  return (
    expression.kind === "RecordSet" ||
    expression.kind === "FunctionSet" ||
    (expression.kind === "Apply" &&
      (expression.operator === "SUBSET" ||
        getBuiltinName(expression.operator, program.environment) === "Seq" ||
        (expression.args.length === 1 &&
          expression.args[0].kind === "SetMap" &&
          isStructural(program, expression.args[0].expression, frame) &&
          isBuiltin(program, frame, expression.operator, "UNION"))))
  );
};

interface HoistedValue {
  name: string;
  value: Compiled;
}

// TLC builds a set's parts with the set, so a part whose test may be skipped is built up front.
const hoistValue = (
  program: Program,
  value: Compiled,
  expression: Expression,
  frame: Frame,
  hoisted: HoistedValue[] | undefined,
): Compiled => {
  if (!hoisted) return value;
  if (isConstantExpression(program, expression, frame.scope)) {
    evaluateConstant(program, expression, frame.scope);
    return value;
  }
  const name = getName(program, "s");
  hoisted.push({ name, value });
  return { type: value.type, emit: () => name, isInfallible: () => true };
};

const compileHoisting = (
  hoisted: HoistedValue[] | undefined,
  compile: (inner: HoistedValue[]) => Compiled,
): Compiled => {
  if (hoisted) return compile(hoisted);
  const values: HoistedValue[] = [];
  const test = compile(values);
  return values.length === 0
    ? test
    : {
        type: createBool(),
        emit: () =>
          `((${values.map((value) => value.name).join(", ")}) => ${test.emit()})(${values.map((value) => value.value.emit()).join(", ")})`,
      };
};

const compileMembership = (
  program: Program,
  element: Compiled,
  setExpression: Expression,
  frame: Frame,
  hoisted?: HoistedValue[],
): Compiled => {
  if (
    frame.isEnumerated &&
    !["FunctionSet", "If", "Identifier", "Apply"].includes(setExpression.kind)
  ) {
    return compileSetMembership(
      program,
      element,
      hoistValue(
        program,
        compileValue(program, setExpression, frame),
        setExpression,
        frame,
        hoisted,
      ),
    );
  }
  // TLC tests membership in the set an IF chooses.
  if (setExpression.kind === "If" && !hoisted) {
    const condition = expectBool(compileValue(program, setExpression.condition, frame));
    const [consequent, alternative] = [setExpression.consequent, setExpression.alternative].map(
      (branch) => compileMembership(program, element, branch, frame),
    );
    return {
      type: createBool(),
      emit: () => `(${condition.emit()} ? ${consequent.emit()} : ${alternative.emit()})`,
    };
  }
  if (
    setExpression.kind === "Apply" &&
    isBuiltin(program, frame, setExpression.operator, "..") &&
    !hoisted
  ) {
    const value = expectInt(element);
    const [low, high] = setExpression.args.map((argument) =>
      expectInt(compileValue(program, argument, frame)),
    );
    return {
      type: createBool(),
      emit: () => `H.isInInterval(${value.emit()}, ${low.emit()}, ${high.emit()})`,
    };
  }
  if (
    setExpression.kind === "FunctionSet" &&
    !isConstantExpression(program, setExpression.domain, frame.scope)
  ) {
    const domain = setExpression.domain;
    if (domain.kind !== "Apply" || !isBuiltin(program, frame, domain.operator, "..")) {
      throw UNSUPPORTED;
    }
    const [low, high] = domain.args.map((argument) =>
      expectInt(
        hoistValue(program, compileValue(program, argument, frame), argument, frame, hoisted),
      ),
    );
    const range: Type = createVar();
    unify(element.type, { kind: "Seq", element: range });
    const name = getName(program, "e");
    const [sequence, first, last] = (["s", "l", "h"] satisfies UnreservedPrefix[]).map((prefix) =>
      getName(program, prefix),
    );
    return compileHoisting(hoisted, (values) => {
      const inner = compileMembership(
        program,
        { type: range, emit: () => name },
        setExpression.range,
        frame,
        values,
      );
      return {
        type: createBool(),
        emit: () => {
          const map = getMap(element.type);
          if (map) {
            const keys = isMapKeyMask(map.keys, program.plains) ? "range" : "interval";
            return `((${sequence}, ${first}, ${last}) => H.same(${sequence}[0], H.${keys}(${first}, ${last})) && ${sequence}[1].every((${name}) => ${inner.emit()}))(${element.emit()}, ${low.emit()}, ${high.emit()})`;
          }
          return `((${sequence}, ${first}, ${last}) => (${last} < ${first} ? ${sequence}.length === 0 : ${first} === 1 && ${sequence}.length === ${last}) && ${sequence}.every((${name}) => ${inner.emit()}))(${element.emit()}, ${low.emit()}, ${high.emit()})`;
        },
      };
    });
  }
  if (setExpression.kind === "FunctionSet") {
    const range: Type = createVar();
    const domain = getConstantElements(
      evaluateConstant(program, setExpression.domain, frame.scope),
    );
    if (domain.length === 0) throw UNSUPPORTED;
    unify(element.type, createFnType(domain, range, program.plains));
    const name = getName(program, "e");
    return compileHoisting(hoisted, (values) => {
      const inner = compileMembership(
        program,
        { type: range, emit: () => name },
        setExpression.range,
        frame,
        values,
      );
      return {
        type: createBool(),
        emit: () => {
          const map = getMap(element.type);
          if (!map && resolveType(element.type).kind === "Seq") {
            const sequence = getName(program, "s");
            return `((${sequence}) => ${sequence}.length === ${domain.length} && ${sequence}.every((${name}) => ${inner.emit()}))(${element.emit()})`;
          }
          if (!map) {
            const innerCode = inner.emit();
            const pack = getFnPack(element.type, program.plains);
            const hasPrefix = "H.has(";
            const hasSuffix = `, ${name})`;
            if (innerCode.startsWith(hasPrefix) && innerCode.endsWith(hasSuffix)) {
              const maskExpr = innerCode.slice(hasPrefix.length, -hasSuffix.length);
              if (!maskExpr.includes(name)) {
                return pack !== undefined && !pack.isBool
                  ? `H.allPackedInMask(${element.emit()}, ${pack.len}, ${pack.bits}, ${pack.mask}, ${maskExpr})`
                  : `H.allInMask(${element.emit()}, ${maskExpr})`;
              }
            }
            const stripped =
              innerCode.startsWith("(") && innerCode.endsWith(")")
                ? innerCode.slice(1, -1)
                : innerCode;
            const eqPrefix = `${name} === `;
            const clauses = stripped.split(" || ");
            let constMask = 0;
            let isSmallConstMask = clauses.length > 0;
            for (let clauseIndex = 0; clauseIndex < clauses.length; clauseIndex++) {
              const clause = clauses[clauseIndex];
              if (!clause.startsWith(eqPrefix)) {
                isSmallConstMask = false;
                break;
              }
              const literal = clause.slice(eqPrefix.length);
              if (!/^\d+$/.test(literal)) {
                isSmallConstMask = false;
                break;
              }
              const value = Number(literal);
              if (value < 0 || value >= MASK_BITS) {
                isSmallConstMask = false;
                break;
              }
              constMask |= 1 << value;
            }
            if (isSmallConstMask) {
              if (pack !== undefined && !pack.isBool) {
                const elemCode = element.emit();
                if (/^v\d+$/.test(elemCode) && pack.len <= 8 && pack.mask <= 30) {
                  const checks: string[] = [];
                  for (let slot = 0; slot < pack.len; slot++) {
                    const shift = slot * pack.bits;
                    const item =
                      shift === 0
                        ? `(${elemCode} & ${pack.mask})`
                        : `((${elemCode} >>> ${shift}) & ${pack.mask})`;
                    checks.push(`(((${constMask} >>> ${item}) & 1) !== 0)`);
                  }
                  return `(${checks.join(" && ")})`;
                }
                return `H.allPackedInMask(${elemCode}, ${pack.len}, ${pack.bits}, ${pack.mask}, ${constMask})`;
              }
              return `H.allInMask(${element.emit()}, ${constMask})`;
            }
            if (pack !== undefined) {
              if (innerCode === "true") return `((${element.emit()}), true)`;
              const packedVar = getName(program, "p");
              const index = getName(program, "i");
              const read = pack.isBool
                ? `(((${packedVar} >>> ${index}) & 1) !== 0)`
                : `((${packedVar} >>> (${index} * ${pack.bits})) & ${pack.mask})`;
              return `((${packedVar}) => { for (let ${index} = 0; ${index} < ${pack.len}; ${index}++) { const ${name} = ${read}; if (!(${innerCode})) return false; } return true; })(${element.emit()})`;
            }
            return `${element.emit()}.every((${name}) => ${innerCode})`;
          }
          const pair = getName(program, "p");
          return `((${pair}) => H.same(${pair}[0], ${getDomainCode(program, map, domain)}) && ${pair}[1].every((${name}) => ${inner.emit()}))(${element.emit()})`;
        },
      };
    });
  }
  // TLC tests a tuple's membership in a product by its length and then by each of its elements.
  if (setExpression.kind === "Product") {
    const types = setExpression.factors.map((): Type => createVar());
    const inner: Type = createVar();
    if (!program.plains.isTupled) unifyElements(types, inner);
    unify(
      element.type,
      program.plains.isTupled ? createTupleType(types) : { kind: "Seq", element: inner },
    );
    const name = getName(program, "e");
    return compileHoisting(hoisted, (values) => {
      const tests = setExpression.factors.map((factor, index) =>
        compileMembership(
          program,
          { type: types[index], emit: () => `${name}[${index}]` },
          factor,
          frame,
          values,
        ),
      );
      return {
        type: createBool(),
        emit: () =>
          `((${name}) => ${name}.length === ${tests.length}${tests.map((test) => ` && ${test.emit()}`).join("")})(${readSequence(program, element.type, element.emit())})`,
      };
    });
  }
  const definition = getDefinitionBody(program, setExpression, frame);
  if (definition && isStructural(program, definition.body, { ...frame, scope: definition.scope })) {
    return compileMembership(
      program,
      element,
      definition.body,
      { ...frame, scope: definition.scope },
      hoisted,
    );
  }
  const table =
    setExpression.kind === "Apply" ? compileTable(program, setExpression, frame) : undefined;
  if (table) return compileSetMembership(program, element, table);
  const applied = getApplied(program, setExpression, frame);
  if (
    setExpression.kind === "Apply" &&
    applied &&
    isStructural(program, applied.body, { ...frame, scope: new Map() })
  ) {
    const expansion = getExpansion(program, setExpression, frame);
    if (expansion) {
      return inline(program, expansion.definition, () =>
        compileMembership(
          program,
          element,
          expansion.definition.body,
          { ...frame, scope: expansion.scope },
          hoisted,
        ),
      );
    }
  }
  if (setExpression.kind === "SetFilter" && isStructural(program, setExpression, frame)) {
    return compileFilterTest(program, element, setExpression, frame, hoisted).test;
  }
  // TLC tests membership in the set a LET's body is, its definitions bound lazily.
  if (setExpression.kind === "Let" && isStructural(program, setExpression, frame)) {
    const bindings = bindLet(program, setExpression, frame);
    const test = compileMembership(program, element, setExpression.body, {
      ...frame,
      scope: bindings.scope,
      substitutions: bindings.substitutions,
    });
    return {
      type: test.type,
      emit: () => `(() => { ${getDeclarations(bindings.names)} return ${test.emit()}; })()`,
    };
  }
  const sets =
    setExpression.kind !== "Apply"
      ? undefined
      : isUnion(program, setExpression, frame) &&
          (isStructural(program, setExpression, frame) ||
            setExpression.args.some((set) => isInfiniteConstant(program, set, frame)))
        ? setExpression.args
        : setExpression.args.length === 1 &&
            isBuiltin(program, frame, setExpression.operator, "UNION") &&
            setExpression.args[0].kind === "SetEnumeration" &&
            setExpression.args[0].elements.length < 2
          ? setExpression.args[0].elements
          : undefined;
  if (sets) {
    return compileMemberships(
      program,
      element,
      sets,
      frame,
      (tests) => (tests.length === 0 ? "false" : tests.join(" || ")),
      hoisted,
    );
  }
  // TLC tests membership in a set less another in the first set, then in the other.
  if (
    setExpression.kind === "Apply" &&
    setExpression.args.length === 2 &&
    isBuiltin(program, frame, setExpression.operator, "\\") &&
    (isConstantExpression(program, setExpression.args[1], frame.scope) ||
      isInfiniteConstant(program, setExpression.args[0], frame))
  ) {
    return compileMemberships(
      program,
      element,
      setExpression.args,
      frame,
      (tests) => `${tests[0]} && !${tests[1]}`,
      hoisted,
    );
  }
  // TLC tests membership in a set of records field by field, without enumerating it.
  if (setExpression.kind === "RecordSet") {
    const fields = [...setExpression.fields].sort((left, right) =>
      left.name < right.name ? -1 : 1,
    );
    const names = fields.map((field) => field.name);
    const types = fields.map((): Type => createVar());
    unify(element.type, createRecord(names, types));
    const record = getName(program, "r");
    const getShape = () => {
      const resolved = resolveType(element.type);
      if (resolved.kind === "Rec") return resolved;
      throw UNSUPPORTED;
    };
    return compileHoisting(hoisted, (values) => {
      const tests = fields.map((field, index) =>
        compileMembership(
          program,
          {
            type: types[index],
            emit: () => {
              const resolved = getShape();
              const offset = resolved.shapes.length === 1 ? 0 : 1;
              return `${record}[${resolved.shapes[getShapeIndex(resolved, names)].indexOf(field.name) + offset}]`;
            },
          },
          field.value,
          frame,
          values,
        ),
      );
      return {
        type: createBool(),
        emit: () => {
          const resolved = getShape();
          const isShape =
            resolved.shapes.length === 1
              ? []
              : [`${record}[0] === ${getShapeIndex(resolved, names)}`];
          const checks = [...isShape, ...tests.map((test) => test.emit())];
          return `((${record}) => ${checks.join(" && ")})(${element.emit()})`;
        },
      };
    });
  }
  if (setExpression.kind === "Apply" && setExpression.args.length === 1) {
    const operator = setExpression.operator;
    const isInnerBuiltin = resolveDefinition(program, operator) === undefined;
    if (
      isInnerBuiltin &&
      getBuiltinName(operator, program.environment) === "Seq" &&
      !frame.isEnumerated
    ) {
      const inner: Type = createVar();
      unify(element.type, { kind: "Seq", element: inner });
      const name = getName(program, "e");
      return compileHoisting(hoisted, (values) => {
        const test = compileMembership(
          program,
          { type: inner, emit: () => name },
          setExpression.args[0],
          frame,
          values,
        );
        return {
          type: createBool(),
          emit: () => {
            const seqCode = readSequence(program, element.type, element.emit());
            const testCode = test.emit();
            const stripped =
              testCode.startsWith("(") && testCode.endsWith(")") ? testCode.slice(1, -1) : testCode;
            const eqPrefix = `${name} === `;
            const clauses = stripped.split(" || ");
            let constMask = 0;
            let isSmallConstMask = clauses.length > 0;
            for (let clauseIndex = 0; clauseIndex < clauses.length; clauseIndex++) {
              const clause = clauses[clauseIndex];
              if (!clause.startsWith(eqPrefix)) {
                isSmallConstMask = false;
                break;
              }
              const literal = clause.slice(eqPrefix.length);
              const value = parseSmallNonNegInt(literal, MASK_BITS);
              if (value === undefined) {
                isSmallConstMask = false;
                break;
              }
              constMask |= 1 << value;
            }
            if (isSmallConstMask) return `H.allInMask(${seqCode}, ${constMask})`;
            return `${seqCode}.every((${name}) => ${testCode})`;
          },
        };
      });
    }
    if (isInnerBuiltin && operator === "DOMAIN") {
      const target = compileValue(program, setExpression.args[0], frame);
      const keys = compileKeys(target);
      if (keys)
        return compileSetMembership(
          program,
          element,
          hoistValue(program, keys, setExpression.args[0], frame, hoisted),
        );
      const type = resolveType(target.type);
      const name = getName(program, "e");
      if (type.kind === "Seq") {
        if (!["Var", "Int", "Mix"].includes(resolveType(element.type).kind)) throw SPARSE;
        const index = expectInt(element);
        const sequence = hoistValue(program, target, setExpression.args[0], frame, hoisted);
        return {
          type: createBool(),
          emit: () => {
            const code = readSequence(program, target.type, sequence.emit());
            if (isInfallible(sequence)) {
              const bound = getBinding(program, "e", index.emit());
              return bound.wrap(`${bound.name} >= 1 && ${bound.name} <= (${code}).length`);
            }
            return `((${name}, ${name}s) => ${name} >= 1 && ${name} <= ${name}s.length)(${index.emit()}, ${code})`;
          },
        };
      }
      const known = resolveType(element.type);
      if (type.kind === "Var" && (known.kind !== "Str" || !known.hasString)) {
        guessFunction(program, type);
        return compileMembership(program, element, setExpression, frame, hoisted);
      }
      expectRecord(type);
      const atom = createStr();
      unify(element.type, atom);
      const recordValue = hoistValue(program, target, setExpression.args[0], frame, hoisted);
      return {
        type: createBool(),
        emit: () => {
          const record = resolveType(type);
          if (record.kind !== "Rec") throw UNSUPPORTED;
          const names = addConstant(
            program,
            record.shapes.map((shape) =>
              shape.map((field) => toPlain(field, atom, program.plains)),
            ),
          );
          const shape = record.shapes.length > 1 ? `${name}r[0]` : "0";
          const test = `${names}[${shape}].includes(${name})`;
          // TLC fails to take the domain of a model value.
          const tag = getShapeIndex(record, [NULL_FIELD]);
          const guarded = tag === -1 ? test : `${shape} === ${tag} ? H.deopt() : ${test}`;
          return `((${name}r, ${name}) => ${guarded})(${recordValue.emit()}, ${element.emit()})`;
        },
      };
    }
    // TLC tests membership in SUBSET S as membership in S of each element.
    if (
      isInnerBuiltin &&
      operator === "SUBSET" &&
      !frame.isEnumerated &&
      isStructural(program, setExpression.args[0], frame)
    ) {
      const inner: Type = createVar();
      unify(element.type, { kind: "Set", element: inner });
      const name = getName(program, "e");
      return compileHoisting(hoisted, (values) => {
        const test = compileMembership(
          program,
          { type: inner, emit: () => name },
          setExpression.args[0],
          frame,
          values,
        );
        return {
          type: createBool(),
          emit: () => {
            if (isMask(element.type, program.plains)) throw UNSUPPORTED;
            return `${element.emit()}.every((${name}) => ${test.emit()})`;
          },
        };
      });
    }
    if (isInnerBuiltin && operator === "SUBSET" && !frame.isEnumerated) {
      const base = hoistValue(
        program,
        compileValue(program, setExpression.args[0], frame),
        setExpression.args[0],
        frame,
        hoisted,
      );
      getSetElement(base);
      unify(element.type, base.type);
      return compileSubset(program, element, base);
    }
  }
  if (isConstantExpression(program, setExpression, frame.scope)) {
    const value = evaluateConstant(program, setExpression, frame.scope);
    if (typeof value === "object" && value.kind === "InfiniteSet") {
      if ((value.name !== "Nat" && value.name !== "Int") || frame.isEnumerated) {
        throw UNSUPPORTED;
      }
      unify(element.type, createInt());
      // TLC's Int and Nat hold no untyped model value.
      return {
        type: createBool(),
        emit: () => {
          const bound = getBinding(program, "e", element.emit());
          const checks = [
            ...(resolveType(element.type).kind === "Mix" ? [`${bound.name} < ${ATOM_BASE}`] : []),
            ...(value.name === "Nat" ? [`${bound.name} >= 0`] : []),
          ];
          return bound.wrap(checks.length === 0 ? "true" : checks.join(" && "));
        },
      };
    }
    if (typeof value === "object" && value.kind === "Interval") {
      unify(element.type, createInt());
      return {
        type: createBool(),
        emit: () => {
          const bound = getBinding(program, "e", element.emit());
          return bound.wrap(`${bound.name} >= ${value.low} && ${bound.name} <= ${value.high}`);
        },
      };
    }
    const elements = getConstantElements(value);
    // TLC evaluates the element before it finds that the empty set holds nothing.
    if (elements.length === 0) {
      return {
        type: createBool(),
        emit: () => (isInfallible(element) ? "false" : `(${element.emit()}, false)`),
      };
    }
    for (const inner of elements) unify(element.type, getValueType(inner, program.plains));
    const bounds = getIntervalBounds(elements);
    if (bounds) {
      return {
        type: createBool(),
        emit: () => {
          const bound = getBinding(program, "e", element.emit());
          return bound.wrap(`${bound.name} >= ${bounds.low} && ${bound.name} <= ${bounds.high}`);
        },
      };
    }
    const getTest = once((): ((name: string) => string) => {
      const type = closeType(element.type);
      const plains = elements.map((inner) => toPlain(inner, type, program.plains));
      const bitmap = getRecordBitmap(type, plains);
      if (bitmap) {
        const code = `B[${program.bitmaps.push(bitmap.bits) - 1}]`;
        return (name) => {
          const fields = bitmap.fields.map((field, position) => ({
            ...field,
            code: `${name}[${position}]${field.isBool ? " ? 1 : 0" : ""}`,
          }));
          const isInRange = fields.map(
            (field) => `${field.code} >= ${field.low} && ${field.code} <= ${field.high}`,
          );
          const offset = fields.map((field) => `(${field.code} - ${field.low}) * ${field.stride}`);
          return `${isInRange.join(" && ")} && ${code}[${offset.join(" + ")}] === 1`;
        };
      }
      const isScalar =
        type.kind === "Int" ||
        type.kind === "Str" ||
        type.kind === "Mix" ||
        type.kind === "Bool" ||
        (type.kind === "Set" && isMask(type, program.plains));
      if (isScalar && plains.length <= MAXIMUM_COMPARISONS) {
        return (name) => plains.map((plain) => `${name} === ${plain}`).join(" || ");
      }
      const buckets = new Map<number, Plain[]>();
      for (const plain of plains) {
        const hash = hashPlain(plain);
        buckets.set(hash, [...(buckets.get(hash) ?? []), plain]);
      }
      const code = `S[${program.constantSets.push(buckets) - 1}]`;
      return isScalar ? (name) => `${code}.has(${name})` : (name) => `H.isIn(${code}, ${name})`;
    });
    return {
      type: createBool(),
      emit: () => {
        const bound = getBinding(program, "e", element.emit());
        return bound.wrap(getTest()(bound.name));
      },
    };
  }
  // TLC tests membership in UNION S in each set of S.
  if (
    setExpression.kind === "Apply" &&
    setExpression.args.length === 1 &&
    isBuiltin(program, frame, setExpression.operator, "UNION")
  ) {
    const images = setExpression.args[0];
    // TLC builds each set of {e : v \in T} before it tests any, and enumerates each to normalize them.
    if (images.kind === "SetMap" && !hoisted) {
      const bounds = compileBounds(program, images.bounds, frame);
      const test = compileMembership(program, element, images.expression, {
        ...frame,
        scope: bounds.scope,
        isEnumerated: true,
      });
      const found = getName(program, "f");
      return {
        type: createBool(),
        emit: () =>
          `(() => { let ${found} = false; ${bounds.getHeaders()} { if (${test.emit()}) ${found} = true; } return ${found}; })()`,
      };
    }
    const innerSets = hoistValue(
      program,
      compileValue(program, setExpression.args[0], frame),
      setExpression.args[0],
      frame,
      hoisted,
    );
    const name = getName(program, "u");
    const test = compileSetMembership(program, element, {
      type: getSetElement(innerSets),
      emit: () => name,
    });
    return {
      type: createBool(),
      emit: () => `(${innerSets.emit()}).some((${name}) => ${test.emit()})`,
    };
  }
  if (hoisted || frame.isCompiledTwice || !isFilter(program, setExpression, frame)) {
    return compileSetMembership(
      program,
      element,
      hoistValue(
        program,
        compileValue(program, setExpression, frame),
        setExpression,
        frame,
        hoisted,
      ),
    );
  }
  const twice = { ...frame, isCompiledTwice: true };
  const built = compileSetMembership(program, element, compileValue(program, setExpression, twice));
  const filter = compileFilter(program, element, setExpression, twice);
  return filter
    ? {
        type: createBool(),
        emit: () => (isInfallible(filter.predicate) ? filter.test : built).emit(),
      }
    : built;
};

interface FilterTest {
  test: Compiled;
  predicate: Compiled;
}

const compileFilterTest = (
  program: Program,
  element: Compiled,
  filter: Expression & { kind: "SetFilter" },
  frame: Frame,
  hoisted?: HoistedValue[],
): FilterTest => {
  const name = getName(program, "e");
  const isInSet = compileMembership(
    program,
    { type: element.type, emit: () => name },
    filter.bound.set,
    frame,
    hoisted,
  );
  const pattern = filter.bound.pattern;
  const item = createVar();
  if (pattern.kind === "Tuple") unify(element.type, { kind: "Seq", element: item });
  const predicate = expectBool(
    compileValue(program, filter.predicate, {
      ...frame,
      scope:
        pattern.kind === "Name"
          ? bindCode(frame.scope, pattern.name, element.type, name)
          : bindPattern(program, frame.scope, pattern.names, item, element.type, name),
    }),
  );
  const getMatch = () =>
    pattern.kind === "Name"
      ? ""
      : ` && ((${readSequence(program, element.type, name)}).length === ${pattern.names.length} || H.deopt())`;
  return {
    test: {
      type: createBool(),
      emit: () =>
        `((${name}) => ${isInSet.emit()}${getMatch()} && ${predicate.emit()})(${element.emit()})`,
    },
    predicate,
  };
};

const isFilter = (program: Program, expression: Expression, frame: Frame): boolean => {
  const definition = getDefinitionBody(program, expression, frame);
  if (definition) return isFilter(program, definition.body, { ...frame, scope: definition.scope });
  const applied = getApplied(program, expression, frame);
  if (applied && !applied.isRecursive) {
    return isFilter(program, applied.body, { ...frame, scope: new Map() });
  }
  return expression.kind === "SetFilter" && expression.bound.pattern.kind === "Name";
};

const compileFilter = (
  program: Program,
  element: Compiled,
  setExpression: Expression,
  frame: Frame,
): FilterTest | undefined => {
  const definition = getDefinitionBody(program, setExpression, frame);
  if (definition) {
    return compileFilter(program, element, definition.body, { ...frame, scope: definition.scope });
  }
  const expansion =
    setExpression.kind === "Apply" && getApplied(program, setExpression, frame)
      ? getExpansion(program, setExpression, frame)
      : undefined;
  if (expansion) {
    return inline(program, expansion.definition, () =>
      compileFilter(program, element, expansion.definition.body, {
        ...frame,
        scope: expansion.scope,
      }),
    );
  }
  return setExpression.kind === "SetFilter" && setExpression.bound.pattern.kind === "Name"
    ? compileFilterTest(program, element, setExpression, frame)
    : undefined;
};

// TLC builds each of the sets that isn't lazy before it tests membership in any of them.
const compileMemberships = (
  program: Program,
  element: Compiled,
  sets: Expression[],
  frame: Frame,
  format: (tests: string[]) => string,
  hoisted?: HoistedValue[],
): Compiled => {
  const name = getName(program, "e");
  const named = { type: element.type, emit: () => name };
  const built: HoistedValue[] = [];
  const values = hoisted ?? built;
  const tests = sets.map((set) =>
    isStructural(program, set, frame) || isConstantExpression(program, set, frame.scope)
      ? compileMembership(program, named, set, frame, values)
      : compileSetMembership(
          program,
          named,
          hoistValue(program, compileValue(program, set, frame), set, frame, values),
        ),
  );
  return {
    type: createBool(),
    emit: () => {
      const parameters = [name, ...built.map((value) => value.name)];
      const codes = [element.emit(), ...built.map((value) => value.value.emit())];
      return `((${parameters.join(", ")}) => ${format(tests.map((test) => test.emit()))})(${codes.join(", ")})`;
    },
  };
};

const SIMPLE_EXPR = /^(?:[A-Za-z_$][A-Za-z0-9_$]*|-?\d+|true|false)$/;

const compileSetMembership = (program: Program, element: Compiled, set: Compiled): Compiled => {
  unify(set.type, { kind: "Set", element: element.type });
  return {
    type: createBool(),
    emit: () => {
      if (isMask(set.type, program.plains)) {
        return getMaskHasExpr(program, set.type, set.emit(), element);
      }
      const memberFn = getComparerHelperCode(program, element.type, "member");
      const setCode = set.emit();
      const parts =
        element.recordParts && SIMPLE_EXPR.test(setCode) ? element.recordParts() : undefined;
      if (parts !== undefined && parts.items.every((item) => SIMPLE_EXPR.test(item))) {
        const init: string[] = parts.prefix.map(String);
        const updates: string[] = [];
        const scratch = getName(program, "m");
        for (let index = 0; index < parts.items.length; index++) {
          const item = parts.items[index];
          if (item === "true" || item === "false" || /^-?\d+$/.test(item)) {
            init.push(item);
          } else {
            init.push("0");
            updates.push(`${scratch}[${parts.prefix.length + index}] = ${item}`);
          }
        }
        if (updates.length > 0) {
          program.comparers.functions.push(`const ${scratch} = [${init.join(", ")}];`);
          return `(${updates.join(", ")}, ${memberFn}(${setCode}, ${scratch}))`;
        }
      }
      return `${memberFn}(${setCode}, ${element.emit()})`;
    },
    isInfallible: () => isInfallible(element) && isInfallible(set),
  };
};

const compileSubset = (program: Program, left: Compiled, right: Compiled): Compiled => ({
  type: createBool(),
  emit: () =>
    isMask(left.type, program.plains)
      ? `((${left.emit()}) & ~(${right.emit()})) === 0`
      : `${getComparerHelperCode(program, getSetElement(left), "subset")}(${left.emit()}, ${right.emit()})`,
});

const MAXIMUM_BITMAP = 1 << 20;

const getRecordBitmap = (type: Type, plains: Plain[]) => {
  if (type.kind !== "Rec" || type.shapes.length !== 1 || plains.length === 0) return undefined;
  const isScalar = type.shapes[0].every((name) => {
    const kind = resolveType(getFieldType(type, name)).kind;
    return kind === "Int" || kind === "Str" || kind === "Bool";
  });
  if (!isScalar) return undefined;
  const rows = plains.map((plain) => {
    if (Array.isArray(plain)) return plain.map(Number);
    throw UNSUPPORTED;
  });
  const fields = type.shapes[0].map((name, position) => {
    const values = rows.map((row) => row[position]);
    return {
      isBool: resolveType(getFieldType(type, name)).kind === "Bool",
      low: Math.min(...values),
      high: Math.max(...values),
      stride: 1,
    };
  });
  const size = fields.reduce((product, field) => {
    field.stride = product;
    return product * (field.high - field.low + 1);
  }, 1);
  if (size > MAXIMUM_BITMAP) return undefined;
  const bits = new Uint8Array(size);
  for (const row of rows) {
    bits[
      row.reduce(
        (index, value, position) =>
          index + (value - fields[position].low) * fields[position].stride,
        0,
      )
    ] = 1;
  }
  return { fields, bits };
};

const isPrimitive = (type: Type) =>
  ["Int", "Mix", "Str", "Bool", "Opt"].includes(resolveType(type).kind);

const getLookupCode = (program: Program, map: MapType, code: string, key: string) => {
  if (isMapKeyMask(map.keys, program.plains)) return `H.lookupMask(${code}, ${key})`;
  const helper = isPrimitive(map.keys.element) ? "lookupScanned" : "lookup";
  return `${getComparerHelperCode(program, map.keys.element, helper)}(${code}, ${key})`;
};

const readSequence = (program: Program, type: Type, code: string) => {
  const map = getMap(type);
  if (!map) return code;
  return `H.toSequence${isMapKeyMask(map.keys, program.plains) ? "Mask" : ""}(${code})`;
};

const writeSequence = (program: Program, type: Type, code: string) => {
  const map = getMap(type);
  if (!map) return code;
  return `H.fromSequence${isMapKeyMask(map.keys, program.plains) ? "Mask" : ""}(${code})`;
};

const getFindCode = (program: Program, map: MapType, keys: string, key: string) => {
  if (isMapKeyMask(map.keys, program.plains)) return `H.findMaskKey(${keys}, ${key})`;
  const helper = isPrimitive(map.keys.element) ? "findScannedKey" : "findKey";
  return `${getComparerHelperCode(program, map.keys.element, helper)}(${keys}, ${key})`;
};

const compileField = (program: Program, record: Compiled, field: string): Compiled => {
  const type = expectRecord(record.type);
  return {
    type: getFieldType(type, field),
    emit: () => {
      const code = record.emit();
      const resolved = resolveType(record.type);
      if (resolved.kind === "Rec" && resolved.shapes.length === 1) {
        const position = resolved.shapes[0].indexOf(field);
        return position === -1 ? "H.deopt()" : `(${code})[${position}]`;
      }
      const bound = getBinding(program, "r", code);
      const index = getFieldIndexCode(program, record.type, field, bound.name);
      if (resolved.kind === "Rec" && resolved.shapes.every((shape) => shape.includes(field))) {
        return bound.wrap(`${bound.name}[${index}]`);
      }
      return bound.wrap(`${index} >= 0 ? ${bound.name}[${index}] : H.deopt()`);
    },
  };
};

const getFieldName = (type: Type, args: Expression[]) => {
  const argument = args[0];
  const kind = resolveType(type).kind;
  return args.length === 1 && argument.kind === "String" && (kind === "Rec" || kind === "Empty")
    ? argument.value
    : undefined;
};

const guessFunction = (program: Program, type: Type) => {
  if (!program.isGuessing) throw UNKNOWN;
  unify(type, createMap());
};

const compileApplication = (
  program: Program,
  functionCode: Compiled,
  argument: Compiled,
): Compiled => {
  const type = resolveType(functionCode.type);
  if (type.kind === "Tup") {
    toSequence(type);
    return compileApplication(program, functionCode, argument);
  }
  if (type.kind === "Lambda") {
    unify(argument.type, type.argument);
    return { type: type.result, emit: () => `(${functionCode.emit()})(${argument.emit()})` };
  }
  if (type.kind === "Fn") {
    unify(argument.type, type.key);
    return {
      type: type.range,
      emit: () => {
        const map = getMap(type);
        if (map) return getLookupCode(program, map, functionCode.emit(), argument.emit());
        const pack = getFnPack(type, program.plains);
        if (pack !== undefined) {
          const idxCode = getIndexCode(program, type, argument.emit());
          if (/^[A-Za-z0-9_$[\]()+\- ]+$/.test(idxCode)) {
            const shift =
              pack.bits === 1
                ? `(${idxCode})`
                : pack.bits === 2
                  ? `((${idxCode}) << 1)`
                  : pack.bits === 4
                    ? `((${idxCode}) << 2)`
                    : pack.bits === 8
                      ? `((${idxCode}) << 3)`
                      : `((${idxCode}) * ${pack.bits})`;
            const read = pack.isBool
              ? `(((${functionCode.emit()} >>> (${idxCode})) & 1) !== 0)`
              : `((${functionCode.emit()} >>> ${shift}) & ${pack.mask})`;
            const idxRange = getIndexRange(program, idxCode);
            if (idxRange !== undefined && idxRange[0] >= 0 && idxRange[1] < pack.len) {
              return read;
            }
            return `((((${idxCode}) >>> 0) < ${pack.len}) ? ${read} : H.deopt())`;
          }
          const fnCode = functionCode.emit();
          if (!/\bt\b/.test(idxCode) && !/\bt\b/.test(fnCode)) {
            const tShift =
              pack.bits === 1
                ? "t"
                : pack.bits === 2
                  ? "(t << 1)"
                  : pack.bits === 4
                    ? "(t << 2)"
                    : pack.bits === 8
                      ? "(t << 3)"
                      : `(t * ${pack.bits})`;
            const read = pack.isBool
              ? `(((${fnCode} >>> t) & 1) !== 0)`
              : `((${fnCode} >>> ${tShift}) & ${pack.mask})`;
            return `(((t = (${idxCode})) >>> 0) < ${pack.len} ? ${read} : H.deopt())`;
          }
          return pack.isBool
            ? `H.packGetBool(${fnCode}, ${idxCode}, ${pack.len})`
            : `H.packGet(${fnCode}, ${idxCode}, ${pack.len}, ${pack.bits}, ${pack.mask})`;
        }
        return `((${functionCode.emit()})[${getIndexCode(program, type, argument.emit())}] ?? H.deopt())`;
      },
    };
  }
  if (type.kind === "Seq") {
    unify(argument.type, createInt());
    return {
      type: type.element,
      emit: () => {
        const map = getMap(type);
        return map
          ? getLookupCode(program, map, functionCode.emit(), argument.emit())
          : `((${functionCode.emit()})[(${argument.emit()}) - 1] ?? H.deopt())`;
      },
    };
  }
  const map = expectMap(type);
  if (map) {
    unify(argument.type, map.keys.element);
    return {
      type: map.values.element,
      emit: () => getLookupCode(program, map, functionCode.emit(), argument.emit()),
    };
  }
  if (type.kind === "Var") {
    guessFunction(program, type);
    return compileApplication(program, functionCode, argument);
  }
  throw UNSUPPORTED;
};

const getFunctionExpansion = (
  program: Program,
  expression: Expression & { kind: "FunctionApplication" },
  frame: Frame,
) => {
  const target = expression.function;
  if (target.kind !== "Identifier") return undefined;
  const isBound = frame.scope.has(target.name);
  const definition = getNamedFunction(program, target.name, frame.scope);
  if (!definition || isConstantLevel(definition, program.environment)) return undefined;
  if (definition.kind === "Operator") {
    const construction = definition.body;
    const isExpanded =
      definition.params.length === 0 &&
      construction.kind === "FunctionConstruction" &&
      !isRecursiveConstruction(construction) &&
      isExpandable(construction.bounds, expression.args);
    return isExpanded
      ? expandFunction(program, expression, frame, definition, construction)
      : undefined;
  }
  if (definition.isSelfReferential || !isExpandable(definition.bounds, expression.args)) {
    if (isBound) return undefined;
    throw UNSUPPORTED;
  }
  return expandFunction(program, expression, frame, definition, definition);
};

const getNamedFunction = (
  program: Program,
  name: string,
  scope: TierScope,
): Definition | undefined => {
  const binding = scope.get(name);
  if (binding) {
    if (binding.kind === "Code" && binding.next) return undefined;
    const source = binding.kind === "Code" ? binding.source : binding;
    if (!source || source.definition.params.length > 0) return undefined;
    const body = source.definition.body;
    return body.kind === "Identifier"
      ? getNamedFunction(program, body.name, source.scope)
      : undefined;
  }
  const global = findGlobalName(name, program.environment);
  return global?.kind === "Definition" ? global.definition : undefined;
};

// TLC's Tool#getFcnContext binds a tuple's names to the elements of the function's one argument.
const isExpandable = (bounds: Bound[], args: Expression[]) =>
  bounds.length === 1 ||
  (args.length === bounds.length && bounds.every((bound) => bound.pattern.kind === "Name"));

const expandFunction = (
  program: Program,
  expression: Expression & { kind: "FunctionApplication" },
  frame: Frame,
  definition: Definition,
  construction: FunctionConstructionExpression | FunctionDefinition,
) => {
  const bounds = construction.bounds;
  const args =
    bounds.length === 1 ? [getArgument(expression.args, expression.location)] : expression.args;
  const parameters = bounds.map((bound, index) => {
    const argument = compileValue(program, args[index], frame);
    const name = getName(program, "a");
    const isInDomain = compileMembership(
      program,
      { type: argument.type, emit: () => name },
      bound.set,
      { ...frame, scope: new Map() },
    );
    const pattern = bound.pattern;
    if (pattern.kind === "Name") {
      return {
        bind: (scope: TierScope) => bindCode(scope, pattern.name, argument.type, name),
        argument,
        name,
        getDomainCode: () => isInDomain.emit(),
      };
    }
    const element: Type = createVar();
    unify(argument.type, { kind: "Seq", element });
    return {
      bind: (scope: TierScope) =>
        bindPattern(program, scope, pattern.names, element, argument.type, name),
      argument,
      name,
      // TLC fails to bind the names of a tuple to an argument of another length.
      getDomainCode: () =>
        `${isInDomain.emit()} && ${readSequence(program, argument.type, name)}.length === ${pattern.names.length}`,
    };
  });
  const names = parameters.map((parameter) => parameter.name).join(", ");
  const getInnerDomainCode = () =>
    parameters.map((parameter) => `(${parameter.getDomainCode()})`).join(" && ");
  return {
    definition,
    body: construction.body,
    scope: parameters.reduce<TierScope>((scope, parameter) => parameter.bind(scope), new Map()),
    apply: (body: () => string) =>
      `((${names}) => (${getInnerDomainCode()} ? ${body()} : H.deopt()))(${parameters.map((parameter) => parameter.argument.emit()).join(", ")})`,
    declare: () =>
      `${parameters.map((parameter) => `const ${parameter.name} = ${parameter.argument.emit()};`).join(" ")} if (!(${getInnerDomainCode()})) H.deopt();`,
  };
};

// TLC applies a function to several arguments as to the tuple of them.
const getArgument = (args: Expression[], location: SourceLocation): Expression =>
  args.length === 1 ? args[0] : { kind: "Tuple", elements: args, location };

interface Step {
  index: string;
  isSparse: boolean;
  pack: FnPack | undefined;
}

const usesExceptAt = (expression: Expression): boolean => {
  if (expression.kind === "ExceptAt") return true;
  if (expression.kind === "Except") return usesExceptAt(expression.function);
  const children = getChildren(expression);
  for (let index = 0; index < children.length; index++) {
    if (usesExceptAt(children[index])) return true;
  }
  return false;
};

const compileExcept = (
  program: Program,
  expression: Expression & { kind: "Except" },
  frame: Frame,
): Compiled => {
  const base = compileValue(program, expression.function, frame);
  const updates = expression.updates.map((update, position) => {
    const steps: ((container: string) => Step)[] = [];
    const leaf = update.path.reduce<Type>((type, step) => {
      const resolved = resolveType(type);
      const field = step.kind === "Field" ? step.name : getFieldName(type, step.args);
      if (field !== undefined) {
        const record = expectRecord(type);
        steps.push((container) => ({
          index: getFieldIndexCode(program, type, field, container),
          isSparse: false,
          pack: undefined,
        }));
        return getFieldType(record, field);
      }
      if (step.kind === "Field") throw UNSUPPORTED;
      if (resolved.kind === "Var") guessFunction(program, type);
      const argument = compileValue(program, getArgument(step.args, expression.location), frame);
      const known = resolveType(type);
      if (known.kind === "Fn" || known.kind === "Map") {
        unify(argument.type, known.kind === "Fn" ? known.key : known.keys.element);
        steps.push((container) => {
          const map = getMap(type);
          if (map) {
            return {
              index: getFindCode(program, map, `${container}[0]`, argument.emit()),
              isSparse: true,
              pack: undefined,
            };
          }
          if (known.kind === "Fn")
            return {
              index: getIndexCode(program, known, argument.emit()),
              isSparse: false,
              pack: getFnPack(known, program.plains),
            };
          throw UNSUPPORTED;
        });
        return known.kind === "Fn" ? known.range : known.values.element;
      }
      unify(argument.type, createInt());
      if (known.kind === "Seq") {
        steps.push((container) => {
          const map = getMap(type);
          return map
            ? {
                index: getFindCode(program, map, `${container}[0]`, argument.emit()),
                isSparse: true,
                pack: undefined,
              }
            : { index: `(${argument.emit()}) - 1`, isSparse: false, pack: undefined };
        });
        return known.element;
      }
      throw UNSUPPORTED;
    }, base.type);
    const old = getName(program, "o");
    const value = expectType(
      compileValue(program, update.value, {
        ...frame,
        scope: withBinding(frame.scope, "@", {
          kind: "Code",
          compiled: { type: leaf, emit: () => old, isInfallible: () => true },
          source: {
            kind: "Operator",
            definition: {
              kind: "Operator",
              name: "@",
              params: [],
              body: getExceptAtExpression(expression, position),
              isLocal: true,
              isRecursive: false,
              location: expression.location,
            },
            scope: frame.scope,
          },
          domain: undefined,
        }),
      }),
      leaf,
    );
    return { steps, old, value };
  });
  return {
    type: base.type,
    emit: () => {
      if (updates.length === 1 && updates[0].steps.length === 1) {
        const update = updates[0];
        const source = getName(program, "s");
        const located = update.steps[0](source);
        const index = getName(program, "i");
        const nextValue = getName(program, "e");
        const result = getName(program, "x");
        if (!located.isSparse && located.pack !== undefined) {
          const pack = located.pack;
          if (
            !usesExceptAt(expression.updates[0].value) &&
            !located.index.includes(source) &&
            isInfallible(update.value)
          ) {
            if (pack.isBool) {
              return `H.packSetBool(${base.emit()}, ${located.index}, ${update.value.emit()}, ${pack.len})`;
            }
            const baseCode = base.emit();
            const valCode = update.value.emit();
            const idxCode = located.index;
            const valNum = Number(valCode);
            const bitShift =
              pack.bits === 1
                ? 0
                : pack.bits === 2
                  ? 1
                  : pack.bits === 4
                    ? 2
                    : pack.bits === 8
                      ? 3
                      : -1;
            if (
              /^v\d+$/.test(baseCode) &&
              /^\d+$/.test(valCode) &&
              valNum >= 0 &&
              valNum <= pack.mask &&
              !/\bt\b/.test(idxCode)
            ) {
              const idxRange = getIndexRange(program, idxCode);
              if (idxRange !== undefined && idxRange[0] >= 0 && idxRange[1] < pack.len) {
                const directShift =
                  bitShift === 0
                    ? `(${idxCode})`
                    : bitShift > 0
                      ? `((${idxCode}) << ${bitShift})`
                      : `((${idxCode}) * ${pack.bits})`;
                return `((${baseCode} & ~(${pack.mask} << ${directShift})) | (${valNum} << ${directShift}))`;
              }
              const shiftExpr =
                bitShift === 0 ? "t" : bitShift > 0 ? `(t << ${bitShift})` : `(t * ${pack.bits})`;
              return `(((t = (${idxCode})) >>> 0) < ${pack.len} ? ((${baseCode} & ~(${pack.mask} << ${shiftExpr})) | (${valNum} << ${shiftExpr})) : H.deopt())`;
            }
            return `H.packSet(${baseCode}, ${idxCode}, ${valCode}, ${pack.len}, ${pack.bits}, ${pack.mask})`;
          }
          if (pack.isBool) {
            return `(() => { const ${source} = (${base.emit()}); const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${pack.len}) H.deopt(); const ${update.old} = ((${source} >>> ${index}) & 1) !== 0; const ${nextValue} = ${update.value.emit()}; return ${nextValue} ? ${source} | (1 << ${index}) : ${source} & ~(1 << ${index}); })()`;
          }
          const shift = getName(program, "k");
          return `(() => { const ${source} = (${base.emit()}); const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${pack.len}) H.deopt(); const ${shift} = ${index} * ${pack.bits}; const ${update.old} = (${source} >>> ${shift}) & ${pack.mask}; const ${nextValue} = ${update.value.emit()}; if (${nextValue} < 0 || ${nextValue} > ${pack.mask}) H.fnWide(); return (${source} & ~(${pack.mask} << ${shift})) | (${nextValue} << ${shift}); })()`;
        }
        if (!located.isSparse) {
          if (
            !usesExceptAt(expression.updates[0].value) &&
            !located.index.includes(source) &&
            isInfallible(update.value)
          ) {
            return `H.setAt(${base.emit()}, ${located.index}, ${update.value.emit()})`;
          }
          return `(() => { const ${source} = (${base.emit()}); const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${source}.length) H.deopt(); const ${update.old} = ${source}[${index}]; const ${nextValue} = ${update.value.emit()}; if (${update.old} === ${nextValue}) return ${source}; const ${result} = ${source}.slice(); ${result}[${index}] = ${nextValue}; return ${result}; })()`;
        }
        const values = getName(program, "y");
        return `(() => { const ${source} = (${base.emit()}); const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${source}[1].length) H.deopt(); const ${update.old} = ${source}[1][${index}]; const ${nextValue} = ${update.value.emit()}; if (${update.old} === ${nextValue}) return ${source}; const ${result} = ${source}.slice(); const ${values} = ${result}[1].slice(); ${result}[1] = ${values}; ${values}[${index}] = ${nextValue}; return ${result}; })()`;
      }
      const rootPack = getFnPack(base.type, program.plains);
      if (rootPack !== undefined) {
        const result = getName(program, "x");
        const statements = updates.map((update) => {
          if (update.steps.length !== 1) throw UNSUPPORTED;
          const located = update.steps[0](result);
          const index = getName(program, "i");
          const nextValue = getName(program, "e");
          if (rootPack.isBool) {
            return `{ const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${rootPack.len}) H.deopt(); const ${update.old} = ((${result} >>> ${index}) & 1) !== 0; const ${nextValue} = ${update.value.emit()}; ${result} = ${nextValue} ? ${result} | (1 << ${index}) : ${result} & ~(1 << ${index}); }`;
          }
          const shift = getName(program, "k");
          return `{ const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${rootPack.len}) H.deopt(); const ${shift} = ${index} * ${rootPack.bits}; const ${update.old} = (${result} >>> ${shift}) & ${rootPack.mask}; const ${nextValue} = ${update.value.emit()}; if (${nextValue} < 0 || ${nextValue} > ${rootPack.mask}) H.fnWide(); ${result} = (${result} & ~(${rootPack.mask} << ${shift})) | (${nextValue} << ${shift}); }`;
        });
        return `(() => { let ${result} = (${base.emit()}); ${statements.join(" ")} return ${result}; })()`;
      }
      const result = getName(program, "x");
      const statements = updates.map((update) => {
        const prefix = update.steps
          .slice(0, -1)
          .reduce<{ code: string; target: string | undefined }>(
            (current, step) => {
              const container = current.target === undefined ? result : getName(program, "z");
              const copy =
                current.target === undefined
                  ? ""
                  : `const ${container} = ${current.target}.slice(); ${current.target} = ${container}; `;
              const located = step(container);
              const values = located.isSparse ? getName(program, "y") : container;
              const copyValues = located.isSparse
                ? `const ${values} = ${container}[1].slice(); ${container}[1] = ${values}; `
                : "";
              const index = getName(program, "i");
              return {
                code: `${current.code}${copy}${copyValues}const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${values}.length) H.deopt(); `,
                target: `${values}[${index}]`,
              };
            },
            { code: "", target: undefined },
          );
        const lastStep = update.steps[update.steps.length - 1];
        const container = prefix.target === undefined ? result : getName(program, "z");
        const located = lastStep(container);
        if (!located.isSparse && located.pack !== undefined && prefix.target !== undefined) {
          const pack = located.pack;
          const index = getName(program, "i");
          const nextValue = getName(program, "e");
          if (pack.isBool) {
            return `{ ${prefix.code}const ${container} = ${prefix.target}; const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${pack.len}) H.deopt(); const ${update.old} = ((${container} >>> ${index}) & 1) !== 0; const ${nextValue} = ${update.value.emit()}; ${prefix.target} = ${nextValue} ? ${container} | (1 << ${index}) : ${container} & ~(1 << ${index}); }`;
          }
          const shift = getName(program, "k");
          return `{ ${prefix.code}const ${container} = ${prefix.target}; const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${pack.len}) H.deopt(); const ${shift} = ${index} * ${pack.bits}; const ${update.old} = (${container} >>> ${shift}) & ${pack.mask}; const ${nextValue} = ${update.value.emit()}; if (${nextValue} < 0 || ${nextValue} > ${pack.mask}) H.fnWide(); ${prefix.target} = (${container} & ~(${pack.mask} << ${shift})) | (${nextValue} << ${shift}); }`;
        }
        const copy =
          prefix.target === undefined
            ? ""
            : `const ${container} = ${prefix.target}.slice(); ${prefix.target} = ${container}; `;
        const values = located.isSparse ? getName(program, "y") : container;
        const copyValues = located.isSparse
          ? `const ${values} = ${container}[1].slice(); ${container}[1] = ${values}; `
          : "";
        const index = getName(program, "i");
        const target = `${values}[${index}]`;
        return `{ ${prefix.code}${copy}${copyValues}const ${index} = ${located.index}; if (${index} < 0 || ${index} >= ${values}.length) H.deopt(); const ${update.old} = ${target}; ${target} = ${update.value.emit()}; }`;
      });
      return `(() => { const ${result} = (${base.emit()}).slice(); ${statements.join(" ")} return ${result}; })()`;
    },
    emitEqualTo: (other) => {
      const resolved = closeType(base.type);
      if (
        updates.length !== 1 ||
        updates[0].steps.length !== 1 ||
        (resolved.kind !== "Fn" && resolved.kind !== "Seq") ||
        getMap(resolved) ||
        getFnPack(resolved, program.plains) !== undefined
      )
        return undefined;
      rejectMixedKeys(resolved);
      const update = updates[0];
      const element = resolved.kind === "Fn" ? resolved.range : resolved.element;
      const left = getName(program, "t");
      const right = getName(program, "x");
      const index = getName(program, "i");
      const value = getName(program, "e");
      const position = getName(program, "j");
      const same = getSameCode(
        program,
        element,
        `${left}[${position}]`,
        `${position} === ${index} ? ${value} : ${right}[${position}]`,
      );
      return `(() => { const ${left} = (${other}); const ${right} = (${base.emit()}); const ${index} = ${update.steps[0](right).index}; if (${index} < 0 || ${index} >= ${right}.length) H.deopt(); const ${update.old} = ${right}[${index}]; const ${value} = ${update.value.emit()}; if (${left}.length !== ${right}.length) return false; for (let ${position} = 0; ${position} < ${right}.length; ${position}++) { if (!(${same})) return false; } return true; })()`;
    },
  };
};

const ARITHMETIC = new Map([
  ["+", "H.add"],
  ["-", "H.subtract"],
  ["*", "H.multiply"],
  ["^", "H.power"],
  ["%", "H.modulo"],
  ["\\div", "H.divide"],
]);

const BITWISE_OPERATIONS = new Map([
  ["And", "&"],
  ["Or", "|"],
  ["Xor", "^"],
]);

const COMPARISONS = new Map([
  ["<", "<"],
  ["<=", "<="],
  ["=<", "<="],
  ["\\leq", "<="],
  [">", ">"],
  [">=", ">="],
  ["\\geq", ">="],
]);

const STRICT_OPERATORS = new Set([...ARITHMETIC.keys(), ...COMPARISONS.keys(), "=", "#", "/="]);

const SET_OPERATIONS = new Map<string, { mask: string; helper: ComparerHelper }>([
  ["\\cup", { mask: "|", helper: "union" }],
  ["\\union", { mask: "|", helper: "union" }],
  ["\\cap", { mask: "&", helper: "intersect" }],
  ["\\intersect", { mask: "&", helper: "intersect" }],
  ["\\", { mask: "& ~", helper: "difference" }],
]);

const compileBuiltin = (
  program: Program,
  expression: Expression & { kind: "Apply" },
  frame: Frame,
): Compiled => {
  const args = expression.args;
  // TLC takes an operator the model overrides with a value as that value, without its arguments.
  const global = program.environment.substitutions.has(expression.operator)
    ? findGlobalName(expression.operator, program.environment)
    : undefined;
  if (global?.kind === "Value") return compileConstant(program, global.value);
  const operator = getBuiltinName(expression.operator, program.environment);
  // TLC's TLCEval enumerates its argument, which the tier's values already are.
  if (args.length === 1 && isBuiltin(program, frame, expression.operator, "TLCEval")) {
    return compileValue(program, args[0], frame);
  }
  if (args.length === 2 && (operator === "\\in" || operator === "\\notin")) {
    const test = compileMembership(program, compileValue(program, args[0], frame), args[1], frame);
    return operator === "\\in"
      ? test
      : {
          type: createBool(),
          emit: () => `!(${test.emit()})`,
          isInfallible: () => isInfallible(test),
        };
  }
  const domain = args[0];
  if (
    operator === "Cardinality" &&
    args.length === 1 &&
    domain.kind === "Apply" &&
    domain.operator === "DOMAIN" &&
    domain.args.length === 1
  ) {
    const target = compileValue(program, domain.args[0], frame);
    return {
      type: createInt(),
      emit: () => {
        const resolved = closeType(target.type);
        const code = target.emit();
        if (resolved.kind === "Seq") return `(${code}).length`;
        if (resolved.kind === "Fn") return `(${code}, ${resolved.domain.length})`;
        if (resolved.kind === "Map") {
          return isMapKeyMask(resolved.keys, program.plains)
            ? `H.count((${code})[0])`
            : `(${code})[0].length`;
        }
        if (resolved.kind !== "Rec" || getShapeIndex(resolved, [NULL_FIELD]) !== -1) {
          throw UNSUPPORTED;
        }
        const sizes = resolved.shapes.map((shape) => shape.length);
        return resolved.shapes.length === 1
          ? `(${code}, ${sizes[0]})`
          : `${addConstant(program, sizes)}[(${code})[0]]`;
      },
    };
  }
  if (operator === "DOMAIN" && args.length === 1) {
    const target = compileValue(program, args[0], frame);
    const keys = compileKeys(target);
    if (keys) return keys;
    const resolved = resolveType(target.type);
    if (resolved.kind !== "Seq" && resolved.kind !== "Fn") throw UNSUPPORTED;
    const type: SetType = {
      kind: "Set",
      element: resolved.kind === "Fn" ? resolved.key : createInt(true),
    };
    return {
      type,
      emit: () => {
        const current = resolveType(target.type);
        if (current.kind === "Map") return `(${target.emit()})[0]`;
        if (current.kind === "Fn") {
          const innerDomain = toPlain(createSet(current.domain), type, program.plains);
          return `(${target.emit()}, ${getPlainCode(program, innerDomain)})`;
        }
        return `H.${isMask(type, program.plains) ? "range" : "interval"}(1, (${target.emit()}).length)`;
      },
    };
  }
  if (operator === ":>" && args.length === 2) {
    const key = compileValue(program, args[0], frame);
    const value = compileValue(program, args[1], frame);
    const type = createMap();
    unify(type.keys.element, key.type);
    unify(type.values.element, value.type);
    return {
      type,
      emit: () =>
        `[${isMapKeyMask(type.keys, program.plains) ? `H.bit(${key.emit()})` : `[${key.emit()}]`}, [${value.emit()}]]`,
    };
  }
  // TLC's f @@ g takes the value of f where both are defined.
  if (operator === "@@" && args.length === 2) {
    const [left, right] = args.map((argument) => compileValue(program, argument, frame));
    const getRecords = () =>
      [left, right]
        .map((side) => resolveType(side.type))
        .filter((record): record is RecType => record.kind === "Rec" && record.shapes.length === 1);
    const records = getRecords();
    // TLC merges two records into a function from their field names, which equals the record.
    if (records.length === 2) {
      const shapes = records.map((record) => record.shapes[0]);
      const names = [...new Set(shapes.flat())].sort((leftName, rightName) =>
        leftName < rightName ? -1 : 1,
      );
      const sources = names.map((name) => {
        const side = shapes[0].includes(name) ? 0 : 1;
        return { side, position: shapes[side].indexOf(name) };
      });
      const type = createRecord(
        names,
        sources.map((source, index) => getFieldType(records[source.side], names[index])),
      );
      const sides = [getName(program, "l"), getName(program, "r")];
      return {
        type,
        emit: () => {
          const current = getRecords();
          if (
            current.length !== 2 ||
            current.some((record, index) => getShapeIndex(record, shapes[index]) !== 0)
          ) {
            throw UNSUPPORTED;
          }
          const record = resolveType(type);
          const tag =
            record.kind === "Rec" && record.shapes.length > 1 ? [getShapeIndex(record, names)] : [];
          const items = sources.map((source) => `${sides[source.side]}[${source.position}]`);
          return `((${sides.join(", ")}) => [${[...tag, ...items].join(", ")}])(${left.emit()}, ${right.emit()})`;
        },
      };
    }
    const type = createMap();
    for (const side of [left, right]) unify(side.type, type);
    return {
      type,
      emit: () =>
        isMapKeyMask(type.keys, program.plains)
          ? `H.combineMasks(${left.emit()}, ${right.emit()})`
          : `${getComparerHelperCode(program, type.keys.element, "combine")}(${left.emit()}, ${right.emit()})`,
    };
  }
  // TLC fails when the condition of an Assert is false, and only then evaluates its message.
  if (operator === "Assert" && args.length === 2) {
    const condition = expectBool(compileValue(program, args[0], frame));
    return { type: createBool(), emit: () => `((${condition.emit()}) || H.deopt())` };
  }
  if (operator === "SelectSeq" && args.length === 2) {
    const sequence = compileValue(program, args[0], frame);
    const element: Type = createVar();
    unify(sequence.type, { kind: "Seq", element });
    const binding = getOperatorArgument(program, args[1], frame, 1);
    if (binding.definition.params.length !== 1) throw UNSUPPORTED;
    const name = getName(program, "e");
    const scope = bindCode(binding.scope, binding.definition.params[0].name, element, name);
    const test = inline(program, binding.definition, () =>
      expectBool(compileValue(program, binding.definition.body, { ...frame, scope })),
    );
    return {
      type: sequence.type,
      emit: () =>
        writeSequence(
          program,
          sequence.type,
          `(${readSequence(program, sequence.type, sequence.emit())}).filter((${name}) => ${test.emit()})`,
        ),
    };
  }
  if (operator === "SortSeq" && args.length === 2) {
    const sequence = compileValue(program, args[0], frame);
    const element: Type = createVar();
    unify(sequence.type, { kind: "Seq", element });
    const binding = getOperatorArgument(program, args[1], frame, 2);
    const params = binding.definition.params;
    if (params.length !== 2) throw UNSUPPORTED;
    const left = getName(program, "e");
    const right = getName(program, "e");
    const scope = bindCode(
      bindCode(binding.scope, params[0].name, element, left),
      params[1].name,
      element,
      right,
    );
    const isBefore = inline(program, binding.definition, () =>
      expectBool(compileValue(program, binding.definition.body, { ...frame, scope })),
    );
    return {
      type: sequence.type,
      emit: () =>
        writeSequence(
          program,
          sequence.type,
          `H.sortSeq(${readSequence(program, sequence.type, sequence.emit())}, (${left}, ${right}) => ${isBefore.emit()})`,
        ),
    };
  }
  const isSubSeq = (argument: Expression): argument is ApplyExpression =>
    argument.kind === "Apply" &&
    argument.args.length === 3 &&
    isBuiltin(program, frame, argument.operator, "SubSeq");
  if ((operator === "=" || operator === "#" || operator === "/=") && args.every(isSubSeq)) {
    const element = createVar();
    const ranges = args.map((argument) => {
      const [sequence, start, end] = argument.args.map((inner) =>
        compileValue(program, inner, frame),
      );
      unify(sequence.type, { kind: "Seq", element });
      const first = expectInt(start);
      const last = expectInt(end);
      return () =>
        `${readSequence(program, sequence.type, sequence.emit())}, ${first.emit()}, ${last.emit()}`;
    });
    return {
      type: createBool(),
      emit: () =>
        `${operator === "=" ? "" : "!"}H.sameSubSeqs(${ranges.map((range) => range()).join(", ")})`,
    };
  }
  // TLC's isSubsetEq tests each element for membership in the other set, which needn't be enumerable.
  if (
    operator === "\\subseteq" &&
    args.length === 2 &&
    isUnenumerableConstant(program, args[1], frame)
  ) {
    const name = "@subseteq";
    const location = expression.location;
    return compileValue(
      program,
      {
        kind: "Forall",
        bounds: [{ pattern: { kind: "Name", name }, set: args[0] }],
        body: {
          kind: "Apply",
          operator: "\\in",
          args: [{ kind: "Identifier", name, location }, args[1]],
          location,
        },
        location,
      },
      frame,
    );
  }
  const set = args[0];
  const singleton = args[1];
  if (
    operator === "\\" &&
    singleton?.kind === "SetEnumeration" &&
    singleton.elements.length === 1
  ) {
    const left = compileValue(program, set, frame);
    const element = getSetElement(left);
    const right = expectType(compileValue(program, singleton.elements[0], frame), element);
    return binary(left, right, left.type, (leftCode) =>
      isMask(left.type, program.plains)
        ? `((${leftCode}) & ~${getMaskExcludeExpr(program, left.type, right)})`
        : `${getComparerHelperCode(program, element, "exclude")}(${leftCode}, ${right.emit()})`,
    );
  }
  if (operator === "\\cup" || operator === "\\union") {
    if (singleton?.kind === "SetEnumeration" && singleton.elements.length === 1) {
      const left = compileValue(program, set, frame);
      const element = getSetElement(left);
      const item = expectType(compileValue(program, singleton.elements[0], frame), element);
      return binary(left, item, left.type, (leftCode) =>
        isMask(left.type, program.plains)
          ? `((${leftCode}) | ${getMaskBitExpr(program, left.type, item)})`
          : `${getComparerHelperCode(program, element, "union")}Add(${leftCode}, ${item.emit()})`,
      );
    }
    if (set?.kind === "SetEnumeration" && set.elements.length === 1 && singleton) {
      const right = compileValue(program, singleton, frame);
      const element = getSetElement(right);
      const item = expectType(compileValue(program, set.elements[0], frame), element);
      return binary(item, right, right.type, (_itemCode, rightCode) =>
        isMask(right.type, program.plains)
          ? `(${getMaskBitExpr(program, right.type, item)} | (${rightCode}))`
          : `${getComparerHelperCode(program, element, "union")}Add(${rightCode}, ${item.emit()})`,
      );
    }
  }
  const interval = args[1];
  if (
    operator === "\\subseteq" &&
    interval?.kind === "Apply" &&
    isBuiltin(program, frame, interval.operator, "..")
  ) {
    const left = compileValue(program, set, frame);
    unify(left.type, { kind: "Set", element: createInt() });
    const [low, high] = interval.args.map((argument) =>
      expectInt(compileValue(program, argument, frame)),
    );
    return {
      type: createBool(),
      emit: () =>
        isMask(left.type, program.plains)
          ? `((${left.emit()}) & ~H.range(${low.emit()}, ${high.emit()})) === 0`
          : `H.isSubsetOfInterval(${left.emit()}, ${low.emit()}, ${high.emit()})`,
    };
  }
  const values = args.map((argument) => compileValue(program, argument, frame));
  // TLC evaluates all four arguments of Bitwise's And, Or and Xor, which compute from the first two.
  const bitwise = BITWISE_OPERATIONS.get(operator);
  if (bitwise && values.length === 4) {
    const [left, right, position, mask] = values.map(expectInt);
    return {
      type: createInt(),
      emit: () =>
        `(${position.emit()}, ${mask.emit()}, (${left.emit()}) ${bitwise} (${right.emit()}))`,
    };
  }
  if (operator === "Not" && values.length === 1) {
    const integer = expectInt(values[0]);
    return { type: createInt(), emit: () => `H.invertBits(${integer.emit()})` };
  }
  if (operator === "shiftR" && values.length === 2) {
    return binary(
      expectInt(values[0]),
      expectInt(values[1]),
      createInt(),
      (leftCode, rightCode) => `H.shiftRight(${leftCode}, ${rightCode})`,
    );
  }
  if (operator === "SubSeq" && values.length === 3) {
    const sequence = values[0];
    const start = values[1];
    const end = values[2];
    unify(sequence.type, { kind: "Seq", element: createVar() });
    const first = expectInt(start);
    const last = expectInt(end);
    return {
      type: sequence.type,
      emit: () =>
        writeSequence(
          program,
          sequence.type,
          `H.subSeq(${readSequence(program, sequence.type, sequence.emit())}, ${first.emit()}, ${last.emit()})`,
        ),
    };
  }
  if (values.length === 2) {
    const left = values[0];
    const right = values[1];
    if (operator === "=" || operator === "#" || operator === "/=") {
      const isEqual = operator === "=";
      const leftKind = resolveType(left.type).kind;
      const rightKind = resolveType(right.type).kind;
      // TLC finds a tuple unequal to a record of another size, and a record unequal to <<>>.
      if (leftKind === "Seq" && rightKind === "Rec") {
        return binary(left, right, createBool(), (leftCode, rightCode) => {
          const count = getFieldCountCode(program, right.type, rightCode);
          return `${isEqual ? "" : "!"}((${readSequence(program, left.type, leftCode)}).length !== ${count} ? false : H.deopt())`;
        });
      }
      if (leftKind === "Rec" && rightKind === "Seq") {
        return binary(
          left,
          right,
          createBool(),
          (leftCode, rightCode) =>
            `(${leftCode}, ${isEqual ? "" : "!"}((${readSequence(program, right.type, rightCode)}).length === 0 ? false : H.deopt()))`,
        );
      }
      unify(left.type, right.type);
      const empty = [args[0], args[1]].findIndex(
        (argument) =>
          (argument.kind === "Tuple" || argument.kind === "SetEnumeration") &&
          argument.elements.length === 0,
      );
      if (empty !== -1) {
        const other = values[1 - empty];
        return {
          type: createBool(),
          emit: () => {
            const resolved = closeType(other.type);
            if (resolved.kind === "Rec") {
              return `${isEqual ? "" : "!"}H.same(${other.emit()}, ${getEmptyRecordCode(program, resolved)})`;
            }
            if (resolved.kind === "Set" && isMask(resolved, program.plains)) {
              return `(${other.emit()}) ${isEqual ? "===" : "!=="} 0`;
            }
            return `(${other.emit()})${resolved.kind === "Map" ? "[1]" : ""}.length ${isEqual ? "===" : "!=="} 0`;
          },
        };
      }
      const constant = [args[0], args[1]].findIndex(
        (argument) =>
          argument.kind === "Tuple" && isConstantExpression(program, argument, frame.scope),
      );
      if (constant !== -1) {
        const other = values[1 - constant];
        const tuple = evaluateConstant(program, args[constant], frame.scope);
        return {
          type: createBool(),
          emit: () => {
            const resolved = closeType(other.type);
            rejectMixedKeys(resolved);
            const plain = toPlain(tuple, resolved, program.plains);
            if (
              (resolved.kind !== "Seq" && resolved.kind !== "Tup") ||
              getMap(resolved) ||
              !Array.isArray(plain) ||
              plain.some((item) => Array.isArray(item))
            ) {
              return `${isEqual ? "" : "!"}H.same(${other.emit()}, ${getPlainCode(program, plain)})`;
            }
            const bound = getBinding(program, "t", other.emit());
            const items = plain.map((item, index) => ` && ${bound.name}[${index}] === ${item}`);
            return bound.wrap(
              `${isEqual ? "" : "!"}(${bound.name}.length === ${plain.length}${items.join("")})`,
            );
          },
        };
      }
      return {
        type: createBool(),
        emit: () => {
          const leftCode = left.emit();
          const same =
            right.emitEqualTo?.(leftCode) ??
            getSameCode(program, left.type, leftCode, right.emit());
          return `${isEqual ? "" : "!"}(${same})`;
        },
      };
    }
    const arithmetic = ARITHMETIC.get(operator);
    if (arithmetic) {
      return binary(
        expectInt(left),
        expectInt(right),
        createInt(),
        (leftCode, rightCode) => `${arithmetic}(${leftCode}, ${rightCode})`,
      );
    }
    const comparison = COMPARISONS.get(operator);
    if (comparison) {
      return binary(
        expectInt(left),
        expectInt(right),
        createBool(),
        (leftCode, rightCode) => `(${leftCode}) ${comparison} (${rightCode})`,
      );
    }
    if (operator === "=>") {
      return binary(
        expectBool(left),
        expectBool(right),
        createBool(),
        (leftCode, rightCode) => `(!(${leftCode}) || (${rightCode}))`,
      );
    }
    if (operator === "<=>" || operator === "\\equiv") {
      return binary(
        expectBool(left),
        expectBool(right),
        createBool(),
        (leftCode, rightCode) => `((${leftCode}) === (${rightCode}))`,
      );
    }
    const setOperation = SET_OPERATIONS.get(operator);
    if (setOperation) {
      const element = getSetElement(left);
      unify(right.type, left.type);
      return binary(left, right, left.type, (leftCode, rightCode) =>
        isMask(left.type, program.plains)
          ? `((${leftCode}) ${setOperation.mask} (${rightCode}))`
          : `${getComparerHelperCode(program, element, setOperation.helper)}(${leftCode}, ${rightCode})`,
      );
    }
    if (operator === "\\subseteq") {
      getSetElement(left);
      unify(right.type, left.type);
      return compileSubset(program, left, right);
    }
    if (operator === "..") {
      const type: SetType = { kind: "Set", element: createInt() };
      return binary(expectInt(left), expectInt(right), type, (leftCode, rightCode) =>
        isMask(type, program.plains)
          ? `H.range(${leftCode}, ${rightCode})`
          : `H.interval(${leftCode}, ${rightCode})`,
      );
    }
    if (operator === "Append") {
      unify(left.type, { kind: "Seq", element: right.type });
      return binary(left, right, left.type, (leftCode, rightCode) =>
        writeSequence(
          program,
          left.type,
          `H.append(${readSequence(program, left.type, leftCode)}, ${rightCode})`,
        ),
      );
    }
    if (operator === "\\o" || operator === "\\circ") {
      unify(left.type, { kind: "Seq", element: createVar() });
      unify(right.type, left.type);
      return binary(left, right, left.type, (leftCode, rightCode) =>
        writeSequence(
          program,
          left.type,
          `(${readSequence(program, left.type, leftCode)}).concat(${readSequence(program, right.type, rightCode)})`,
        ),
      );
    }
  }
  if (values.length === 1) {
    const operand = values[0];
    if (operator === "~" || operator === "\\lnot" || operator === "\\neg") {
      const condition = expectBool(operand);
      return { type: createBool(), emit: () => `!(${condition.emit()})` };
    }
    if (operator === "-.") {
      const integer = expectInt(operand);
      return { type: createInt(), emit: () => `H.subtract(0, ${integer.emit()})` };
    }
    const sequence: Type = createVar();
    if (operator === "Len") {
      unify(operand.type, { kind: "Seq", element: sequence });
      return {
        type: createInt(),
        emit: () => `(${readSequence(program, operand.type, operand.emit())}).length`,
      };
    }
    if (operator === "Head") {
      unify(operand.type, { kind: "Seq", element: sequence });
      return {
        type: sequence,
        emit: () => `((${readSequence(program, operand.type, operand.emit())})[0] ?? H.deopt())`,
      };
    }
    if (operator === "Tail") {
      unify(operand.type, { kind: "Seq", element: sequence });
      return {
        type: operand.type,
        emit: () =>
          writeSequence(
            program,
            operand.type,
            `H.tail(${readSequence(program, operand.type, operand.emit())})`,
          ),
      };
    }
    if (operator === "SUBSET") {
      getSetElement(operand);
      return {
        type: { kind: "Set", element: operand.type },
        emit: () => getSubsetsCode(program, operand),
      };
    }
    if (operator === "UNION") {
      const innerSet = getSetElement(operand);
      const element: Type = createVar();
      unify(innerSet, { kind: "Set", element });
      return {
        type: innerSet,
        emit: () =>
          isMask(innerSet, program.plains)
            ? `(${operand.emit()}).reduce((union, mask) => union | mask, 0)`
            : `${getComparerHelperCode(program, element, "normalize")}((${operand.emit()}).flat())`,
      };
    }
    if (operator === "Cardinality") {
      getSetElement(operand);
      return {
        type: createInt(),
        emit: () =>
          isMask(operand.type, program.plains)
            ? `H.count(${operand.emit()})`
            : `(${operand.emit()}).length`,
      };
    }
    if (operator === "IsFiniteSet") {
      getSetElement(operand);
      return { type: createBool(), emit: () => `(${operand.emit()}, true)` };
    }
  }
  throw UNSUPPORTED;
};

const compileValue = (program: Program, expression: Expression, frame: Frame): Compiled => {
  if (frame.isEnumerated) {
    return compileValue(program, expression, { ...frame, isEnumerated: false });
  }
  const bodyValue = program.environment.bodyValues.get(expression);
  if (bodyValue !== undefined) return compileConstant(program, bodyValue);
  const folded = isFoldedKind(program, expression, frame)
    ? foldConstant(program, expression, frame)
    : undefined;
  if (folded) return folded;
  switch (expression.kind) {
    case "Selection":
      return compileValue(program, expression.expression, frame);
    case "Number":
      if (expression.value <= MAXIMUM_INTEGER) {
        return {
          type: createInt(),
          emit: () => String(expression.value),
          isInfallible: () => true,
        };
      }
      throw UNSUPPORTED;
    case "String":
      return compileConstant(program, expression.value);
    case "Identifier": {
      const binding = frame.scope.get(expression.name);
      if (expression.resolution?.isSelf && (binding?.kind !== "Code" || !binding.isSelf)) {
        throw UNSUPPORTED;
      }
      return compileIdentifier(program, expression.name, frame);
    }
    case "Apply": {
      const [key] = expression.args;
      if (
        expression.operator === "TLCGet" &&
        !isLocallyResolved(expression) &&
        expression.args.length === 1 &&
        key.kind === "String" &&
        key.value === "level"
      ) {
        // TLC 1.7.4 reads the level of the state it explores rather than of the one it checks.
        if (frame.isLevelKnown && program.environment.runtime.version !== "1.7.4")
          return { type: createInt(), emit: () => "J.value" };
        throw UNSUPPORTED;
      }
      const table = compileTable(program, expression, frame);
      if (table) return table;
      const names: LazyDefinition[] = [];
      const eager: LazyDefinition[] = [];
      const expansion = getExpansion(program, expression, frame, names, eager);
      if (!expansion) return compileBuiltin(program, expression, frame);
      const definition = expansion.definition;
      if (
        definition.name === "FlattenSeq" &&
        definition.location.range?.module === "SequencesExt" &&
        expression.args.length === 1
      ) {
        const element: Type = createVar();
        const inner: SeqType = { kind: "Seq", element };
        const sequences = expectType(compileValue(program, expression.args[0], frame), {
          kind: "Seq",
          element: inner,
        });
        const type: SeqType = { kind: "Seq", element };
        const items = getName(program, "s");
        return {
          type,
          emit: () =>
            writeSequence(
              program,
              type,
              `(${readSequence(program, sequences.type, sequences.emit())}).flatMap((${items}) => ${readSequence(program, inner, items)})`,
            ),
        };
      }
      const body =
        definition.kind === "Operator" && definition.isRecursive
          ? compileRecursion(program, definition, expansion.scope, frame)
          : inline(program, definition, () =>
              compileValue(program, definition.body, { ...frame, scope: expansion.scope }),
            );
      if (names.length === 0 && eager.length === 0) return body;
      return {
        type: body.type,
        emit: () => {
          const result =
            names.length === 0
              ? `(${body.emit()})`
              : `{ ${getDeclarations(names)} return ${body.emit()}; }`;
          return `((${eager.map((item) => item.name).join(", ")}) => ${result})(${eager.map((item) => item.value.emit()).join(", ")})`;
        },
      };
    }
    case "And":
    case "Or": {
      const operands = expression.operands.map((operand) =>
        expectBool(compileValue(program, operand, frame)),
      );
      const joiner = expression.kind === "And" ? " && " : " || ";
      return {
        type: createBool(),
        emit: () => `(${operands.map((operand) => `(${operand.emit()})`).join(joiner)})`,
      };
    }
    case "If": {
      const condition = expectBool(compileValue(program, expression.condition, frame));
      const consequent = compileValue(program, expression.consequent, frame);
      const alternative = expectType(
        compileValue(program, expression.alternative, frame),
        consequent.type,
      );
      return {
        type: consequent.type,
        emit: () => `((${condition.emit()}) ? (${consequent.emit()}) : (${alternative.emit()}))`,
      };
    }
    // TLC takes the first arm whose condition holds, then OTHER, and fails when there is neither.
    case "Case": {
      const type: Type = createVar();
      const arms = expression.arms.map((arm) => ({
        condition: expectBool(compileValue(program, arm.condition, frame)),
        body: expectType(compileValue(program, arm.body, frame), type),
      }));
      const other =
        expression.other && expectType(compileValue(program, expression.other, frame), type);
      return {
        type,
        emit: () =>
          `(${arms.map((arm) => `(${arm.condition.emit()}) ? (${arm.body.emit()}) : `).join("")}${other ? `(${other.emit()})` : "H.deopt()"})`,
      };
    }
    case "Let": {
      const bindings = bindLet(program, expression, frame);
      const body = compileValue(program, expression.body, {
        ...frame,
        scope: bindings.scope,
        substitutions: bindings.substitutions,
      });
      return {
        type: body.type,
        emit: () => `(() => { ${getDeclarations(bindings.names)} return ${body.emit()}; })()`,
      };
    }
    case "Forall":
    case "Exists":
      return compileQuantifier(program, expression, frame);
    case "Choose": {
      if (!expression.set) throw UNSUPPORTED;
      const bounds = compileBounds(
        program,
        [{ pattern: expression.pattern, set: expression.set }],
        frame,
      );
      const predicate = expectBool(compileValue(program, expression.body, bounds.frame));
      const stop = isUniformPredicate(expression.pattern, expression.body, program.environment)
        ? " else return H.deopt();"
        : "";
      // TLC chooses the first element, in its order, that satisfies the predicate.
      return {
        type: bounds.loops[0].element,
        emit: () =>
          `(() => { ${bounds.getHeaders()} { if (${predicate.emit()}) return ${bounds.loops[0].name};${stop} } return H.deopt(); })()`,
      };
    }
    case "SetEnumeration": {
      const element: Type = createVar();
      const elements = expression.elements.map((inner) =>
        expectType(compileValue(program, inner, frame), element),
      );
      const type: SetType = { kind: "Set", element };
      return {
        type,
        emit: () => {
          if (isMask(type, program.plains)) {
            return elements.length === 0
              ? "0"
              : `(${elements.map((inner) => getMaskBitExpr(program, type, inner)).join(" | ")})`;
          }
          const items = elements.map((inner) => inner.emit()).join(", ");
          if (elements.length < 2) return `[${items}]`;
          return elements.length === 2
            ? `${getComparerHelperCode(program, element, "pair")}(${items})`
            : `${getComparerHelperCode(program, element, "normalize")}([${items}])`;
        },
      };
    }
    case "SetFilter": {
      const bounds = compileBounds(program, [expression.bound], frame);
      const loop = bounds.loops[0];
      const predicate = expectBool(compileValue(program, expression.predicate, bounds.frame));
      const result = getName(program, "r");
      const stop = isUniformPredicate(
        expression.bound.pattern,
        expression.predicate,
        program.environment,
      )
        ? ` else return ${result};`
        : "";
      const type: SetType = { kind: "Set", element: loop.element };
      return {
        type,
        emit: () =>
          isMask(type, program.plains)
            ? `(() => { let ${result} = 0; ${bounds.getHeaders()} { if (${predicate.emit()}) ${result} |= ${isRecMask(type, program.plains) ? `RP[${getRecPoolIndex(type, program.plains)}].bit(${loop.name})` : `H.bit(${loop.name})`};${stop} } return ${result}; })()`
            : `(() => { const ${result} = []; ${bounds.getHeaders()} { if (${predicate.emit()}) ${loop.isBounded ? `${result}.push(${loop.name})` : getBoundedPush(result, loop.name)};${stop} } return ${result}; })()`,
      };
    }
    case "SetMap": {
      const bounds = compileBounds(program, expression.bounds, frame);
      const element = compileValue(program, expression.expression, bounds.frame);
      const result = getName(program, "r");
      const isBounded = bounds.loops.length === 1 && bounds.loops[0].isBounded;
      const type: SetType = { kind: "Set", element: element.type };
      return {
        type,
        emit: () => {
          if (!isMask(type, program.plains)) {
            return `(() => { const ${result} = []; ${bounds.getHeaders()} { ${isBounded ? `${result}.push(${element.emit()})` : getBoundedPush(result, element.emit())}; } return ${getComparerHelperCode(program, element.type, "normalize")}(${result}); })()`;
          }
          const bitCode = getMaskBitExpr(program, type, element);
          if (isBounded) {
            return `(() => { let ${result} = 0; ${bounds.getHeaders()} { ${result} |= ${bitCode}; } return ${result}; })()`;
          }
          const count = getName(program, "j");
          return `(() => { let ${result} = 0, ${count} = 0; ${bounds.getHeaders()} { if (${count}++ === ${getMaximumSetSize()}) H.deopt(); ${result} |= ${bitCode}; } return ${result}; })()`;
        },
      };
    }
    case "Product": {
      const loops = expression.factors.map((factor) => ({
        name: getName(program, "q"),
        ...compileBound(program, factor, frame),
      }));
      const types = loops.map((loop) => loop.element);
      const element: Type = createVar();
      if (!program.plains.isTupled) unifyElements(types, element);
      const tuple: Type = program.plains.isTupled
        ? createTupleType(types)
        : { kind: "Seq", element };
      const result = getName(program, "r");
      return {
        type: { kind: "Set", element: tuple },
        emit: () => {
          const headers = loops.map((loop) => loop.header(loop.name)).join(" ");
          const code = writeSequence(
            program,
            tuple,
            `[${loops.map((loop) => loop.name).join(", ")}]`,
          );
          return `(() => { const ${result} = []; ${headers} { ${getBoundedPush(result, code)}; } return ${getComparerHelperCode(program, tuple, "normalize")}(${result}); })()`;
        },
      };
    }
    case "Tuple": {
      if (expression.elements.length === 0 && program.plains.isSparse) {
        const type: Type = { kind: "Empty", target: undefined };
        return {
          type,
          emit: () => {
            const resolved = closeType(type);
            if (resolved.kind === "Rec") return getEmptyRecordCode(program, resolved);
            return resolved.kind === "Map"
              ? addConstant(program, getEmptyMap(resolved, program.plains))
              : "H.EMPTY";
          },
        };
      }
      const elements = expression.elements.map((inner) => compileValue(program, inner, frame));
      const types = elements.map((inner) => inner.type);
      const element: Type = createVar();
      if (!program.plains.isTupled || elements.length === 0) unifyElements(types, element);
      const type: Type =
        program.plains.isTupled && elements.length > 0
          ? createTupleType(types)
          : { kind: "Seq", element };
      return {
        type,
        emit: () =>
          writeSequence(
            program,
            type,
            elements.length === 0
              ? "H.EMPTY"
              : `[${elements.map((inner) => inner.emit()).join(", ")}]`,
          ),
        isInfallible: () => getMap(type) === undefined && elements.every(isInfallible),
      };
    }
    case "Record": {
      const fields = [...expression.fields].sort((left, right) =>
        left.name < right.name ? -1 : 1,
      );
      const values = fields.map((field) => compileValue(program, field.value, frame));
      const names = fields.map((field) => field.name);
      const type = createRecord(
        names,
        values.map((value) => value.type),
      );
      return {
        type,
        emit: () => {
          const items = values.map((value) => value.emit());
          const record = resolveType(type);
          const isTagged = record.kind === "Rec" && record.shapes.length > 1;
          const prefix = isTagged ? [getShapeIndex(record, names)] : [];
          let constant: Plain[] | undefined = prefix.slice();
          for (let index = 0; index < items.length; index++) {
            const item = items[index];
            if (item === "true") constant.push(true);
            else if (item === "false") constant.push(false);
            else if (/^-?\d+$/.test(item)) constant.push(Number(item));
            else {
              constant = undefined;
              break;
            }
          }
          if (constant !== undefined) return addConstant(program, constant);
          if (!isTagged) return `[${items.join(", ")}]`;
          return `[${[...prefix, ...items].join(", ")}]`;
        },
        isInfallible: () => values.every(isInfallible),
        recordParts: () => {
          const record = resolveType(type);
          const isTagged = record.kind === "Rec" && record.shapes.length > 1;
          return {
            prefix: isTagged ? [getShapeIndex(record, names)] : [],
            items: values.map((value) => value.emit()),
            itemTypes: values.map((value) => resolveType(value.type).kind),
          };
        },
      };
    }
    case "FieldAccess":
      return compileField(
        program,
        compileValue(program, expression.record, frame),
        expression.field,
      );
    case "FunctionApplication": {
      const expansion = getFunctionExpansion(program, expression, frame);
      if (expansion) {
        const body = inline(program, expansion.definition, () =>
          compileValue(program, expansion.body, { ...frame, scope: expansion.scope }),
        );
        return { type: body.type, emit: () => expansion.apply(body.emit) };
      }
      const target = compileValue(program, expression.function, frame);
      const field = getFieldName(target.type, expression.args);
      if (field !== undefined) return compileField(program, target, field);
      const tuple = resolveType(target.type);
      // A sequence applied to a string may be <<>>, TLC's empty function, which is also a record.
      if (
        tuple.kind === "Seq" &&
        expression.args[0]?.kind === "String" &&
        !program.plains.isSparse
      ) {
        throw SPARSE;
      }
      const [position] = expression.args;
      const index =
        expression.args.length === 1 &&
        position.kind === "Number" &&
        Number.isInteger(position.value) &&
        position.value >= 1
          ? position.value
          : undefined;
      if (index !== undefined && index <= MAXIMUM_OPENED_TUPLE && program.plains.isTupled) {
        openTuple(tuple, index);
      }
      const positioned = resolveType(target.type);
      if (positioned.kind === "Tup" && index !== undefined && index <= positioned.elements.length) {
        const isPresent = () => {
          const resolved = resolveType(target.type);
          return resolved.kind === "Tup" && !resolved.isNullable && index <= resolved.minimum;
        };
        return {
          type: positioned.elements[index - 1],
          emit: () =>
            isPresent()
              ? `(${target.emit()})[${index - 1}]`
              : `((${readSequence(program, target.type, target.emit())})[${index - 1}] ?? H.deopt())`,
          isInfallible: () => isPresent() && isInfallible(target),
        };
      }
      return compileApplication(
        program,
        target,
        compileValue(program, getArgument(expression.args, expression.location), frame),
      );
    }
    case "FunctionConstruction": {
      const bounds = expression.bounds;
      const bound = bounds[0];
      const pattern = bound.pattern;
      if (isRecursiveConstruction(expression)) {
        return compileLambda(program, createLambda(), bounds, expression.body, frame);
      }
      if (bounds.length === 1 && !isConstantExpression(program, bound.set, frame.scope)) {
        if (pattern.kind === "Name")
          return compileSequenceConstruction(
            program,
            pattern.name,
            bound.set,
            expression.body,
            frame,
          );
        throw UNSUPPORTED;
      }
      if (
        bounds.length > 1 &&
        bounds.some((item) => !isConstantExpression(program, item.set, frame.scope))
      ) {
        throw UNSUPPORTED;
      }
      const names =
        bounds.length > 1
          ? bounds.map((item) => {
              if (item.pattern.kind === "Name") return item.pattern.name;
              throw UNSUPPORTED;
            })
          : pattern.kind === "Tuple"
            ? pattern.names
            : [];
      const domain = getConstantElements(
        bounds.length === 1
          ? evaluateConstant(program, bound.set, frame.scope)
          : createProductSet(
              mapBoundSets(bounds, (set) => evaluateConstant(program, set, frame.scope)),
              undefined,
            ),
      );
      if (domain.length === 0) throw UNSUPPORTED;
      const name = getName(program, "f");
      const range: Type = createVar();
      const type = createFnType(domain, range, program.plains);
      const element = createVar();
      if (names.length > 0) {
        const isTuple = (key: Value) =>
          typeof key === "object" &&
          key.kind === "Function" &&
          key.functionClass === "tuple" &&
          key.domain.length === names.length;
        if (!domain.every(isTuple)) throw UNSUPPORTED;
        unify(type.key, { kind: "Seq", element });
      }
      const body = expectType(
        compileValue(program, expression.body, {
          ...frame,
          scope:
            pattern.kind === "Name" && bounds.length === 1
              ? bindCode(frame.scope, pattern.name, type.key, name)
              : bindPattern(program, frame.scope, names, element, type.key, name),
        }),
        range,
      );
      return {
        type,
        emit: () => {
          const map = getMap(type);
          const pack = map ? undefined : getFnPack(type, program.plains);
          if (pack !== undefined) {
            const keysConst = addConstant(program, getKeys(program, type));
            const result = getName(program, "r");
            const keys = getName(program, "k");
            const index = getName(program, "i");
            if (pack.isBool) {
              return `(() => { let ${result} = 0; const ${keys} = ${keysConst}; for (let ${index} = 0; ${index} < ${pack.len}; ${index}++) { const ${name} = ${keys}[${index}]; if (${body.emit()}) ${result} |= 1 << ${index}; } return ${result}; })()`;
            }
            const value = getName(program, "e");
            return `(() => { let ${result} = 0; const ${keys} = ${keysConst}; for (let ${index} = 0; ${index} < ${pack.len}; ${index}++) { const ${name} = ${keys}[${index}]; const ${value} = ${body.emit()}; if (${value} < 0 || ${value} > ${pack.mask}) H.fnWide(); ${result} |= ${value} << (${index} * ${pack.bits}); } return ${result}; })()`;
          }
          const values = `${addConstant(program, getKeys(program, type))}.map((${name}) => ${body.emit()})`;
          return map ? `[${getDomainCode(program, map, domain)}, ${values}]` : values;
        },
      };
    }
    case "Except":
      return compileExcept(program, expression, frame);
    case "ExceptAt":
      return compileIdentifier(program, "@", frame);
    case "Prime": {
      const target = expression.expression;
      if (target.kind !== "Identifier") return compileValue(program, target, getNextFrame(frame));
      const global = findGlobalName(target.name, program.environment);
      const binding = frame.scope.get(target.name);
      if (
        binding?.kind === "Code"
          ? binding.source !== undefined
          : binding !== undefined || global?.kind === "Definition"
      ) {
        return compileIdentifier(program, target.name, getNextFrame(frame));
      }
      if (binding || global?.kind !== "Variable") throw UNSUPPORTED;
      const code = frame.primed[global.index];
      if (code === undefined) throw UNSUPPORTED;
      return { type: getVariableType(program, global.index), emit: () => code };
    }
    case "Unchanged":
      return compileUnchanged(program, expression.expression, frame);
    case "EnabledVariable": {
      if (!frame.isNext) return compileValue(program, expression.substitution, frame);
      const index = program.environment.variableIndex.get(expression.name);
      if (index === undefined) throw UNSUPPORTED;
      return { type: getVariableType(program, index), emit: () => frame.variables[index] };
    }
    case "Enabled": {
      if (
        frame.isNext ||
        frame.isInit ||
        (frame.primed.some((code) => code !== undefined) &&
          !isCurrentScoped(program, expression.expression, frame.scope))
      ) {
        throw UNSUPPORTED;
      }
      const step = compileStep(
        program,
        [{ expression: expression.expression, scope: frame.scope, inlining: [] }],
        getEnabledPrimed(program),
        "Enabled",
      );
      return { type: createBool(), emit: () => getEnabledCode(step) };
    }
    // TLC evaluates [A]_e as A, or else e unchanged, and <<A>>_e as A and e changed.
    case "BoxAction":
    case "AngleAction": {
      const action = expectBool(compileValue(program, expression.action, frame));
      const unchanged = compileUnchanged(program, expression.subscript, frame);
      const isBox = expression.kind === "BoxAction";
      return {
        type: createBool(),
        emit: () =>
          isBox
            ? `((${action.emit()}) || (${unchanged.emit()}))`
            : `((${action.emit()}) && !(${unchanged.emit()}))`,
      };
    }
    case "Label":
      return compileValue(program, expression.body, frame);
    // A set of functions or records is every element its enumeration gives, in TLC's order of sets.
    case "FunctionSet":
    case "RecordSet": {
      const loop = compileBound(program, expression, frame);
      const type: Type = { kind: "Set", element: loop.element };
      const result = getName(program, "r");
      const element = getName(program, "e");
      return {
        type,
        emit: () =>
          isMask(type, program.plains)
            ? `(() => { let ${result} = 0; ${loop.header(element)} { ${result} |= ${isRecMask(type, program.plains) ? `RP[${getRecPoolIndex(type, program.plains)}].bit(${element})` : `H.bit(${element})`}; } return ${result}; })()`
            : `(() => { const ${result} = []; ${loop.header(element)} { ${loop.isBounded ? `${result}.push(${element})` : getBoundedPush(result, element)}; } return ${getComparerHelperCode(program, loop.element, "normalize")}(${result}); })()`,
      };
    }
    default:
      throw UNSUPPORTED;
  }
};

const getEnabledCode = (step: () => string, emit = "() => true") =>
  `(() => { const emit = ${emit}; enabled: { ${step()} return false; } return true; })()`;

const createLambda = (): LambdaType => ({
  kind: "Lambda",
  argument: createVar(),
  result: createVar(),
});

const compileLambda = (
  program: Program,
  type: LambdaType,
  bounds: Bound[],
  body: Expression,
  frame: Frame,
): Compiled => {
  const argument = getName(program, "a");
  const names = bounds.map((bound) => {
    if (bound.pattern.kind === "Name") return bound.pattern.name;
    throw UNSUPPORTED;
  });
  const isTuple = names.length > 1;
  const element = createVar();
  if (isTuple) unify(type.argument, { kind: "Seq", element });
  const getTuple = () => readSequence(program, type.argument, argument);
  const memberships = bounds.map((bound, index) =>
    compileMembership(
      program,
      isTuple
        ? { type: element, emit: () => `(${getTuple()})[${index}]` }
        : { type: type.argument, emit: () => argument },
      bound.set,
      frame,
    ),
  );
  const result = expectType(
    compileValue(program, body, {
      ...frame,
      scope: isTuple
        ? bindPattern(program, frame.scope, names, element, type.argument, argument)
        : bindCode(frame.scope, names[0], type.argument, argument),
    }),
    type.result,
  );
  return {
    type,
    emit: () =>
      `((${argument}) => ${isTuple ? `(${getTuple()}).length === ${names.length} && ` : ""}${memberships.map((membership) => `(${membership.emit()})`).join(" && ")} ? ${result.emit()} : H.deopt())`,
  };
};

const bindFunction = (
  program: Program,
  definition: FunctionDefinition,
  frame: Frame,
  names: LazyDefinition[],
) => {
  const name = getName(program, "l");
  const type = createLambda();
  const getInnerBinding = (isSelf: boolean): CodeBinding => ({
    kind: "Code",
    compiled: { type, emit: () => getLazyCode(name) },
    source: undefined,
    function: { definition, type, getScope: () => body, isNext: frame.isNext },
    isSelf,
  });
  const body = withBinding(frame.scope, definition.name, getInnerBinding(true));
  names.push({
    name,
    value: compileLambda(program, type, definition.bounds, definition.body, {
      ...frame,
      scope: body,
    }),
  });
  return withBinding(frame.scope, definition.name, getInnerBinding(false));
};

// A LET of an INSTANCE binds each definition of the module, which TLC evaluates only once used.
const getUsedNames = (expression: LetExpression) => {
  const definitions = new Map(
    expression.definitions.map((definition) => [definition.name, definition]),
  );
  const names = new Set<string>();
  const visit = (inner: Expression): void => {
    const name = getReferencedName(inner);
    if (name !== undefined && !names.has(name)) {
      names.add(name);
      const definition = definitions.get(name);
      if (definition) for (const item of getDefinitionExpressions(definition)) visit(item);
    }
    for (const item of getChildren(inner)) visit(item);
  };
  visit(expression.body);
  return names;
};

const bindOperator = (scope: TierScope, definition: OperatorDefinition): TierScope => {
  const inner = new Map(scope);
  return inner.set(definition.name, {
    kind: "Operator",
    definition,
    scope: definition.isRecursive ? inner : scope,
  });
};

const bindLet = (program: Program, expression: LetExpression, frame: Frame) => {
  const names: LazyDefinition[] = [];
  const usedNames = getUsedNames(expression);
  const owner = program.environment.boundSubstitutions.lets.get(expression);
  const isShared = owner !== undefined && owner.params.length === 0 && !frame.isNext;
  const substitutions = new Map(frame.substitutions);
  const scope = expression.definitions.reduce<TierScope>((current, definition) => {
    const shared = isShared ? substitutions.get(definition.body) : undefined;
    if (shared) return withBinding(current, definition.name, shared);
    if (definition.kind === "Function") {
      return bindFunction(program, definition, { ...frame, scope: current }, names);
    }
    const isUsed = usedNames.has(definition.name);
    const constant =
      isUsed &&
      definition.params.length === 0 &&
      isConstantExpression(program, definition.body, current)
        ? evaluateConstant(program, definition.body, current)
        : undefined;
    if (
      !isUsed ||
      definition.params.length > 0 ||
      (typeof constant === "object" && !isEnumerable(constant))
    ) {
      return bindOperator(current, definition);
    }
    if (constant !== undefined) {
      return withBinding(current, definition.name, {
        kind: "Code",
        compiled: compileConstant(program, constant),
        source: undefined,
        constant,
      });
    }
    const value = compileValue(program, definition.body, { ...frame, scope: current });
    const name = getName(program, "l");
    names.push({ name, value });
    const bound = bindDefinition(current, definition, value, name, frame);
    const binding = bound.get(definition.name);
    if (isShared && binding && !isAction(program, definition.body, current)) {
      substitutions.set(definition.body, binding);
    }
    return bound;
  }, frame.scope);
  return { names, scope, substitutions };
};

const compileUnchanged = (program: Program, expression: Expression, frame: Frame): Compiled => {
  const definition = getDefinitionBody(program, expression, frame);
  if (definition?.body.kind === "Tuple" || definition?.body.kind === "Let")
    return compileUnchanged(program, definition.body, { ...frame, scope: definition.scope });
  if (expression.kind === "Let") {
    const bindings = bindLet(program, expression, frame);
    const body = compileUnchanged(program, expression.body, {
      ...frame,
      scope: bindings.scope,
      substitutions: bindings.substitutions,
    });
    return {
      type: createBool(),
      emit: () => `(() => { ${getDeclarations(bindings.names)} return ${body.emit()}; })()`,
    };
  }
  if (expression.kind === "Tuple") {
    const elements = expression.elements.map((element) =>
      compileUnchanged(program, element, frame),
    );
    return {
      type: createBool(),
      emit: () =>
        elements.length === 0
          ? "true"
          : `((${["1", ...elements.map((element) => `(${element.emit()})`)].join(" & ")}) === 1)`,
    };
  }
  const current = compileValue(program, expression, frame);
  const next = compileValue(program, expression, getNextFrame(frame));
  unify(current.type, next.type);
  return {
    type: createBool(),
    emit: () => getSameCode(program, current.type, next.emit(), current.emit()),
  };
};

const compileSequenceConstruction = (
  program: Program,
  name: string,
  set: Expression,
  bodyExpression: Expression,
  frame: Frame,
): Compiled => {
  const getLength = (): Compiled | undefined => {
    if (set.kind !== "Apply") return undefined;
    if (set.operator === "DOMAIN") {
      const sequence = compileValue(program, set.args[0], frame);
      if (resolveType(sequence.type).kind !== "Seq") return undefined;
      return {
        type: createInt(),
        emit: () => `(${readSequence(program, sequence.type, sequence.emit())}).length`,
      };
    }
    const [low, high] = set.args;
    if (
      !isBuiltin(program, frame, set.operator, "..") ||
      low.kind !== "Number" ||
      low.value !== 1
    ) {
      return undefined;
    }
    const end = expectInt(compileValue(program, high, frame));
    return { type: createInt(), emit: () => `H.getSequenceLength(${end.emit()})` };
  };
  const length = getLength();
  if (!length) return compileMapConstruction(program, name, set, bodyExpression, frame);
  const element: Type = createVar();
  const index = getName(program, "f");
  const body = expectType(
    compileValue(program, bodyExpression, {
      ...frame,
      scope: bindCode(frame.scope, name, createInt(), index),
    }),
    element,
  );
  const items = getName(program, "a");
  const type: SeqType = { kind: "Seq", element };
  return {
    type,
    emit: () =>
      writeSequence(
        program,
        type,
        `((${items}) => { for (let ${index} = 1; ${index} <= ${items}.length; ${index}++) ${items}[${index} - 1] = ${body.emit()}; return ${items}; })(new Array(${length.emit()}))`,
      ),
  };
};

// TLC builds a function on a set that changes as one whose domain is that set.
const compileMapConstruction = (
  program: Program,
  name: string,
  setExpression: Expression,
  bodyExpression: Expression,
  frame: Frame,
): Compiled => {
  const set = compileValue(program, setExpression, frame);
  const type = createMap();
  unify(set.type, type.keys);
  const key = getName(program, "k");
  const body = expectType(
    compileValue(program, bodyExpression, {
      ...frame,
      scope: bindCode(frame.scope, name, type.keys.element, key),
    }),
    type.values.element,
  );
  const keys = getName(program, "s");
  const values = getName(program, "y");
  const mask = getName(program, "m");
  return {
    type,
    emit: () =>
      isMapKeyMask(type.keys, program.plains)
        ? `((${keys}) => { const ${values} = []; for (let ${mask} = ${keys}, ${key} = 0; ${mask} !== 0; ${mask} >>>= 1, ${key}++) if ((${mask} & 1) !== 0) ${values}.push(${body.emit()}); return [${keys}, ${values}]; })(${set.emit()})`
        : `((${keys}) => [${keys}, ${keys}.map((${key}) => ${body.emit()})])(${set.emit()})`,
  };
};

const bindActionLet = (program: Program, expression: LetExpression, frame: Frame) => {
  const names: LazyDefinition[] = [];
  const usedNames = getUsedNames(expression);
  const scope = expression.definitions.reduce<TierScope>((current, definition) => {
    if (definition.kind === "Function") {
      return bindFunction(program, definition, { ...frame, scope: current }, names);
    }
    if (
      !usedNames.has(definition.name) ||
      definition.params.length > 0 ||
      hasPrime(definition.body) ||
      isBranching(program, definition.body, current)
    ) {
      return bindOperator(current, definition);
    }
    const value = compileValue(program, definition.body, { ...frame, scope: current });
    const name = getName(program, "l");
    names.push({ name, value });
    return bindDefinition(current, definition, value, name, frame);
  }, frame.scope);
  return { scope, names };
};

const repeatStep = (program: Program, ways: Compiled, tail: () => string) => () => {
  const count = getName(program, "w");
  return `for (let ${count} = ${ways.emit()}; ${count} > 0; ${count}--) { ${tail()} }`;
};

const getBranchingFunction = (
  program: Program,
  expression: Expression & { kind: "FunctionApplication" },
  frame: Frame,
) => {
  const target = expression.function;
  if (target.kind !== "Identifier") return undefined;
  const binding = frame.scope.get(target.name);
  const letFunction = binding?.kind === "Code" ? binding.function : undefined;
  return letFunction && isBranching(program, letFunction.definition.body, letFunction.getScope())
    ? letFunction
    : undefined;
};

const compileFunctionWays = (
  program: Program,
  letFunction: NonNullable<CodeBinding["function"]>,
  expression: Expression & { kind: "FunctionApplication" },
  frame: Frame,
): Compiled => {
  const definition = letFunction.definition;
  const bound = definition.bounds[0];
  if (definition.bounds.length !== 1 || bound.pattern.kind !== "Name") throw UNSUPPORTED;
  const type = letFunction.type;
  const argument = expectType(
    compileValue(program, getArgument(expression.args, expression.location), frame),
    type.argument,
  );
  const known = program.ways.get(definition);
  if (known) return { type: createInt(), emit: () => `${known}(${argument.emit()})` };
  const name = getName(program, "z");
  const parameter = getName(program, "a");
  const scope = letFunction.getScope();
  const isInDomain = compileMembership(
    program,
    { type: type.argument, emit: () => parameter },
    bound.set,
    { ...frame, scope },
  );
  program.ways.set(definition, name);
  const body = compileWays(program, definition.body, {
    ...frame,
    scope: bindCode(scope, bound.pattern.name, type.argument, parameter),
  });
  program.ways.delete(definition);
  return {
    type: createInt(),
    emit: () =>
      `((${name}) => ((${name} = (${parameter}) => (${isInDomain.emit()} ? ${body.emit()} : H.deopt())), ${name}(${argument.emit()})))()`,
  };
};

// The number of ways an action that assigns no variable holds, as TLC branches on it.
const compileWays = (program: Program, expression: Expression, frame: Frame): Compiled => {
  if (hasStep(program, expression, frame)) throw UNSUPPORTED;
  const getWays = (inner: Expression, scope: TierScope) =>
    compileWays(program, inner, { ...frame, scope });
  const counted = (emit: () => string): Compiled => ({ type: createInt(), emit });
  switch (expression.kind) {
    case "Selection":
      return getWays(expression.expression, frame.scope);
    case "Or": {
      const operands = expression.operands.map((operand) => getWays(operand, frame.scope));
      return counted(() => `(${operands.map((operand) => operand.emit()).join(" + ")})`);
    }
    case "And": {
      const operands = expression.operands.map((operand) => getWays(operand, frame.scope));
      const product = getName(program, "p");
      return counted(
        () =>
          `(() => { let ${product} = 1; ${operands.map((operand) => `${product} *= ${operand.emit()}; if (${product} === 0) return 0;`).join(" ")} return ${product}; })()`,
      );
    }
    case "Exists":
    case "Forall": {
      const bounds = compileBounds(program, expression.bounds, frame);
      const body = getWays(expression.body, bounds.scope);
      const total = getName(program, "t");
      const isExists = expression.kind === "Exists";
      return counted(
        () =>
          `(() => { let ${total} = ${isExists ? 0 : 1}; ${bounds.getHeaders()} { ${
            isExists
              ? `${total} += ${body.emit()};`
              : `${total} *= ${body.emit()}; if (${total} === 0) return 0;`
          } } return ${total}; })()`,
      );
    }
    case "Let": {
      const bindings = bindActionLet(program, expression, frame);
      const body = getWays(expression.body, bindings.scope);
      return counted(
        () => `(() => { ${getDeclarations(bindings.names)} return ${body.emit()}; })()`,
      );
    }
    case "If": {
      const condition = expectBool(compileValue(program, expression.condition, frame));
      const consequent = getWays(expression.consequent, frame.scope);
      const alternative = getWays(expression.alternative, frame.scope);
      return counted(() => `(${condition.emit()} ? ${consequent.emit()} : ${alternative.emit()})`);
    }
    case "Identifier": {
      const binding = frame.scope.get(expression.name);
      if (binding?.kind === "Operator" && binding.definition.params.length === 0) {
        const definition = binding.definition;
        return inline(program, definition, () => getWays(definition.body, binding.scope));
      }
      const definition = binding ? undefined : resolveDefinition(program, expression.name);
      if (
        definition &&
        definition.params.length === 0 &&
        !isConstantLevel(definition, program.environment)
      ) {
        return inline(program, definition, () => getWays(definition.body, new Map()));
      }
      break;
    }
    case "Apply": {
      const expansion = getExpansion(program, expression, frame);
      if (expansion) {
        return inline(program, expansion.definition, () =>
          getWays(expansion.definition.body, expansion.scope),
        );
      }
      if (expression.operator === "=>") {
        const condition = expectBool(compileValue(program, expression.args[0], frame));
        const consequent = getWays(expression.args[1], frame.scope);
        return counted(() => `(${condition.emit()} ? ${consequent.emit()} : 1)`);
      }
      break;
    }
    case "FunctionApplication": {
      const letFunction = getBranchingFunction(program, expression, frame);
      if (letFunction) return compileFunctionWays(program, letFunction, expression, frame);
      const expansion = getFunctionExpansion(program, expression, frame);
      if (!expansion) break;
      const ways = inline(program, expansion.definition, () =>
        getWays(expansion.body, expansion.scope),
      );
      return counted(() => expansion.apply(ways.emit));
    }
    case "Case":
      throw UNSUPPORTED;
    default:
      break;
  }
  const guard = expectBool(compileValue(program, expression, frame));
  return counted(() => `(${guard.emit()} ? 1 : 0)`);
};

interface Pending {
  expression: Expression;
  scope: TierScope;
  inlining: Definition[];
  variables?: string[];
  stateFunctions?: StateFunctionBindings[];
  loop?: Loop;
}

type StepMode = "Next" | "Enabled" | "Init";

const getStepFrame = (
  program: Program,
  item: Pending,
  primed: (string | undefined)[],
  mode: StepMode,
): Frame =>
  mode === "Init"
    ? {
        scope: item.scope,
        primed: primed.map(() => undefined),
        variables: primed.map((code) => code ?? UNASSIGNED_CODE),
        isNext: false,
        isInit: true,
      }
    : {
        scope: item.scope,
        primed,
        variables: item.variables ?? getVariableCodes(program),
        isNext: false,
        stateFunctions: item.stateFunctions,
        loop: item.loop,
      };

// TLC finds an action enabled where its conjuncts hold, whatever variables it leaves unassigned.
const compileStep = (
  program: Program,
  pending: Pending[],
  primed: (string | undefined)[],
  mode: StepMode,
): (() => string) => {
  const isEnabled = mode === "Enabled";
  const getEmitCode = (codes: (string | undefined)[]) => {
    if (isEnabled) {
      const successor = `[${codes.map((code) => code ?? "undefined").join(", ")}]`;
      return `if (emit(${successor})) break enabled;`;
    }
    if (mode === "Init") {
      const successor = `[${codes.map((code) => code ?? "undefined").join(", ")}]`;
      return `emit(${successor});`;
    }
    const isUnchanged = codes.flatMap((code, index) =>
      code === `v${index}`
        ? []
        : [code !== undefined && /^\w+$/.test(code) ? `${code} === v${index}` : "false"],
    );
    const unchangedExpr = isUnchanged.length === 0 ? "true" : isUnchanged.join(" && ");
    if (program.isScalarEmit) {
      return `emit(${codes.map((code) => code ?? "undefined").join(", ")}, ${unchangedExpr});`;
    }
    const assigns = codes.map((code, index) => `S0[${index}] = ${code ?? "undefined"};`).join(" ");
    return `${assigns} emit(S0, ${unchangedExpr});`;
  };
  if (pending.length === 0) {
    // TLC fails on a step that leaves a variable unassigned only where it reaches the step.
    if (!isEnabled && primed.some((code) => code === undefined)) return () => "H.deopt();";
    return () => getEmitCode(primed);
  }
  // TLC with warnings on evaluates a step without branching once every variable is assigned.
  if (
    (mode === "Init" || (mode === "Next" && program.environment.runtime.isWarningEnabled)) &&
    primed.every((code) => code !== undefined)
  ) {
    const guards = pending.map((item) => {
      const frame = getStepFrame(program, item, primed, mode);
      if (item.expression.kind !== "Unchanged") {
        return expectBool(compileValue(program, item.expression, frame));
      }
      if (mode === "Init") throw UNSUPPORTED;
      const indexes = getProjectedVariables(program, item.expression.expression, item.scope);
      return {
        type: createBool(),
        emit: () => {
          const checks = indexes.map((index) =>
            getSameCode(
              program,
              getVariableType(program, index),
              `${primed[index]}`,
              frame.variables[index],
            ),
          );
          return checks.length === 0 ? "true" : `(${checks.join(" && ")} || H.deopt())`;
        },
      };
    });
    return () =>
      `if (${guards.map((guard) => `(${guard.emit()})`).join(" && ")}) { ${getEmitCode(primed)} }`;
  }
  const [first, ...rest] = pending;
  const expression = first.expression;
  const frame = getStepFrame(program, first, primed, mode);
  const continueWith = (
    scope: TierScope,
    expressions: Expression[],
    inlining = first.inlining,
    loop = first.loop,
  ) =>
    compileStep(
      program,
      [
        ...expressions.map((inner) => ({
          expression: inner,
          scope,
          inlining,
          variables: first.variables,
          stateFunctions: first.stateFunctions,
          loop,
        })),
        ...rest,
      ],
      primed,
      mode,
    );
  const continueInto = (definition: Definition, body: Expression, scope: TierScope) => {
    if (first.inlining.includes(definition)) throw UNSUPPORTED;
    return continueWith(scope, [body], [...first.inlining, definition]);
  };
  switch (expression.kind) {
    case "Selection":
      return continueWith(first.scope, [expression.expression]);
    case "And":
      return continueWith(first.scope, expression.operands);
    case "Or": {
      const depth = program.inlining.length;
      const compileBranch = (operand: Expression) => {
        const hoisted: [Loop, number][] = [];
        for (let loop = first.loop; loop; loop = loop.parent)
          hoisted.push([loop, loop.names.length]);
        try {
          return continueWith(first.scope, [operand]);
        } catch (error) {
          if (error !== UNKNOWN) throw error;
          program.inlining.length = depth;
          for (const [loop, length] of hoisted) loop.names.length = length;
          return undefined;
        }
      };
      const compileBranches = (branches: ((() => string) | undefined)[]): (() => string)[] => {
        const compiled = branches.map(
          (branch, index) => branch ?? compileBranch(expression.operands[index]),
        );
        const waiting = compiled.filter((branch) => branch === undefined).length;
        if (waiting === 0) return compiled.filter((branch) => branch !== undefined);
        if (waiting === branches.filter((branch) => branch === undefined).length) {
          if (program.isGuessing) throw UNKNOWN;
          const index = compiled.indexOf(undefined);
          program.isGuessing = true;
          try {
            compiled[index] = continueWith(first.scope, [expression.operands[index]]);
          } finally {
            program.isGuessing = false;
          }
        }
        return compileBranches(compiled);
      };
      const branches = compileBranches(expression.operands.map(() => undefined));
      return () => branches.map((branch) => `{ ${branch()} }`).join(" ");
    }
    case "Exists": {
      if (program.environment.runtime.version === "1.7.4") {
        for (const bound of expression.bounds) rejectStreamedBound(program, bound.set, frame.scope);
      }
      const bounds = compileBounds(program, expression.bounds, frame, true);
      const body = continueWith(bounds.scope, [expression.body], first.inlining, bounds.frame.loop);
      return () => `${bounds.getHeaders()} { ${body()} }`;
    }
    case "If": {
      const condition = expectBool(compileValue(program, expression.condition, frame));
      const consequent = continueWith(first.scope, [expression.consequent]);
      const alternative = continueWith(first.scope, [expression.alternative]);
      return () => `if (${condition.emit()}) { ${consequent()} } else { ${alternative()} }`;
    }
    case "Case": {
      const arms = expression.arms.map((arm) => ({
        condition: expectBool(compileValue(program, arm.condition, frame)),
        body: continueWith(first.scope, [arm.body]),
      }));
      const other = expression.other && continueWith(first.scope, [expression.other]);
      return () =>
        `${arms.map((arm) => `if (${arm.condition.emit()}) { ${arm.body()} } else `).join("")}{ ${other ? other() : "H.deopt();"} }`;
    }
    case "Let": {
      const bindings = bindActionLet(program, expression, frame);
      const body = continueWith(bindings.scope, [expression.body]);
      return () => `{ ${getDeclarations(bindings.names)} ${body()} }`;
    }
    case "Label":
      return continueWith(first.scope, [expression.body]);
    case "BoxAction":
      return continueWith(first.scope, [
        {
          kind: "Or",
          operands: [
            expression.action,
            {
              kind: "Unchanged",
              expression: expression.subscript,
              location: expression.subscript.location,
            },
          ],
          location: expression.location,
        },
      ]);
    case "AngleAction":
      return continueWith(first.scope, [
        expression.action,
        {
          kind: "Apply",
          operator: "~",
          args: [
            {
              kind: "Unchanged",
              expression: expression.subscript,
              location: expression.subscript.location,
            },
          ],
          location: expression.subscript.location,
        },
      ]);
    case "Identifier": {
      const binding = first.scope.get(expression.name);
      if (binding?.kind === "Operator" && binding.definition.params.length === 0) {
        return continueInto(binding.definition, binding.definition.body, binding.scope);
      }
      const definition = binding ? undefined : resolveDefinition(program, expression.name);
      if (
        definition &&
        definition.params.length === 0 &&
        !isConstantLevel(definition, program.environment)
      ) {
        return continueInto(definition, definition.body, new Map());
      }
      break;
    }
    case "FunctionApplication": {
      const letFunction = getBranchingFunction(program, expression, frame);
      if (letFunction) {
        return repeatStep(
          program,
          compileFunctionWays(program, letFunction, expression, frame),
          compileStep(program, rest, primed, mode),
        );
      }
      const expansion = getFunctionExpansion(program, expression, frame);
      if (!expansion) break;
      const body = continueInto(expansion.definition, expansion.body, expansion.scope);
      return () => `{ ${expansion.declare()} ${body()} }`;
    }
    case "Forall": {
      if (!isBranching(program, expression.body, frame.scope)) break;
      // TLC conjoins the body for each element, so it goes on once for each way the conjunction holds.
      return repeatStep(
        program,
        compileWays(program, expression, frame),
        compileStep(program, rest, primed, mode),
      );
    }
    case "Apply": {
      const expansion = getExpansion(program, expression, frame);
      if (expansion) {
        return continueInto(expansion.definition, expansion.definition.body, expansion.scope);
      }
      const args = expression.args;
      if (expression.operator === "\\cdot" && args.length === 2) {
        if (mode !== "Next" || !isActionCompositionEnabled(program.environment.runtime)) {
          throw UNSUPPORTED;
        }
        const steps = compileStep(
          program,
          [{ ...first, expression: args[0] }],
          primed.map((code, index) => (code === undefined ? undefined : frame.variables[index])),
          mode,
        );
        const intermediates = getName(program, "s");
        const position = getName(program, "i");
        const intermediate = getName(program, "t");
        const variables = program.variableTypes.map(() => getName(program, "n"));
        const composed = compileStep(
          program,
          [{ ...first, expression: args[1], variables }, ...rest],
          primed,
          mode,
        );
        const reads = variables.map((name, index) => `${name} = ${intermediate}[${index}]`);
        return () => {
          const emitCollector = program.isScalarEmit
            ? `(${program.variableTypes.map((_type, index) => `_v${index}`).join(", ")}) => { ${intermediates}.push([${program.variableTypes.map((_type, index) => `_v${index}`).join(", ")}]); }`
            : `(successor) => { ${intermediates}.push(successor.slice()); }`;
          return `{ const ${intermediates} = []; { const emit = ${emitCollector}; ${steps()} } G[0] += ${intermediates}.length; for (let ${position} = 0; ${position} < ${intermediates}.length; ${position}++) { const ${intermediate} = ${intermediates}[${position}]; const ${reads.join(", ")}; ${composed()} } }`;
        };
      }
      // TLC runs the right side of A => B as an action where A holds.
      if (
        expression.operator === "=>" &&
        (hasPrime(args[1]) || isBranching(program, args[1], frame.scope))
      ) {
        const condition = expectBool(compileValue(program, args[0], frame));
        const consequent = continueWith(first.scope, [args[1]]);
        const alternative = compileStep(program, rest, primed, mode);
        return () => `if (${condition.emit()}) { ${consequent()} } else { ${alternative()} }`;
      }
      if (args.length === 2 && (expression.operator === "=" || expression.operator === "\\in")) {
        const index =
          mode === "Init"
            ? getVariable(program, args[0], first.scope)
            : getPrimedVariable(program, args[0], first.scope);
        if (index !== undefined && primed[index] === undefined) {
          return compileAssignment(program, expression, index, frame, primed, rest, mode);
        }
      }
      break;
    }
    case "Unchanged": {
      if (mode === "Init") throw UNSUPPORTED;
      const substitutions = new Map<number, Substitution>();
      const indexes = getVariables(
        getProjection(program, expression.expression, first.scope, substitutions),
      );
      const values = [...substitutions].map((entry) => {
        const value = compileValue(program, entry[1].expression, {
          ...frame,
          scope: entry[1].scope,
        });
        unify(getVariableType(program, entry[0]), value.type);
        return { index: entry[0], name: getName(program, "n"), value };
      });
      const getCurrent = (index: number) =>
        values.find((value) => value.index === index)?.name ?? frame.variables[index];
      const assigned = primed.map((code, index) =>
        indexes.includes(index) && code === undefined ? getCurrent(index) : code,
      );
      const tail = compileStep(program, rest, assigned, mode);
      const checked = indexes.flatMap((index) => {
        const code = primed[index];
        return code === undefined ? [] : [{ index, code }];
      });
      return () => {
        const checks = checked.map((check) =>
          getSameCode(
            program,
            getVariableType(program, check.index),
            check.code,
            getCurrent(check.index),
          ),
        );
        return `{ ${values.map((value) => `const ${value.name} = ${value.value.emit()};`).join(" ")} ${
          checks.length === 0 ? tail() : `if (${checks.join(" && ")}) { ${tail()} } else H.deopt();`
        } }`;
      };
    }
    default:
      break;
  }
  let guardTarget: Loop | undefined;
  if (
    frame.loop &&
    !frame.isEnumerated &&
    !frame.isInit &&
    !frame.isNext &&
    !frame.isCompiledTwice &&
    (frame.substitutions?.size ?? 0) === 0 &&
    !hasPrime(expression)
  ) {
    const builtin =
      expression.kind === "Apply"
        ? getBuiltinName(expression.operator, program.environment)
        : undefined;
    const isHoistable =
      builtin === "\\in" ||
      builtin === "\\notin" ||
      builtin === "\\subseteq" ||
      isEnumerating(program, expression, frame.scope);
    if (isHoistable) {
      for (let loop: Loop | undefined = frame.loop; loop; loop = loop.parent) {
        if (!isLoopInvariant(program, expression, frame.scope, loop, new Set())) break;
        guardTarget = loop;
      }
    }
  }
  const guard = guardTarget
    ? (() => {
        const value = expectBool(
          compileValue(program, expression, {
            ...frame,
            scope: getByNameScope(frame.scope, guardTarget.outer, new Map()),
            loop: guardTarget.parent,
          }),
        );
        const name = getName(program, "l");
        guardTarget.names.push({ name, value, isInline: true });
        return { type: value.type, emit: () => `(${name} ??= (${value.emit()}))` };
      })()
    : expectBool(compileValue(program, expression, frame));
  const tail = compileStep(program, rest, primed, mode);
  return () => `if (${guard.emit()}) { ${tail()} }`;
};

const hasUnassignedPrime = (program: Program, expression: Expression, frame: Frame) => {
  const visited = new Set<Definition>();
  const visit = (inner: Expression): boolean => {
    if (inner.kind === "Enabled") return false;
    if (inner.kind === "Prime" && inner.expression.kind === "Identifier") {
      const name = inner.expression.name;
      const global = frame.scope.has(name) ? undefined : findGlobalName(name, program.environment);
      return global?.kind === "Variable" && frame.primed[global.index] === undefined;
    }
    const name =
      inner.kind === "Identifier"
        ? inner.name
        : inner.kind === "Apply"
          ? inner.operator
          : undefined;
    const binding = name === undefined ? undefined : frame.scope.get(name);
    if (binding?.kind === "Operator" && !visited.has(binding.definition)) {
      visited.add(binding.definition);
      if (visit(binding.definition.body)) return true;
    }
    const definition =
      name === undefined || binding || isLocallyResolved(inner)
        ? undefined
        : getDefinition(name, program.environment);
    if (definition && !visited.has(definition)) {
      visited.add(definition);
      if (visit(definition.body)) return true;
    }
    return getChildren(inner).some(visit);
  };
  return visit(expression);
};

const isAssignedVariable = (program: Program, expression: Expression, frame: Frame) => {
  if (expression.kind !== "Identifier" || frame.scope.has(expression.name)) return false;
  const global = findGlobalName(expression.name, program.environment);
  return global?.kind === "Variable" && frame.primed[global.index] !== undefined;
};

// TLC evaluates a primed variable that the step has assigned as the value it assigned.
const hasStep = (program: Program, expression: Expression, frame: Frame): boolean =>
  expression.kind === "Prime"
    ? !isAssignedVariable(program, expression.expression, frame)
    : expression.kind === "Unchanged" ||
      expression.kind === "Enabled" ||
      getChildren(expression).some((child) => hasStep(program, child, frame));

const hasPrime = (expression: Expression): boolean =>
  expression.kind === "Prime" ||
  expression.kind === "Unchanged" ||
  expression.kind === "Enabled" ||
  getChildren(expression).some(hasPrime);

// TLC follows a name without parameters to the argument or definition it stands for.
const getNamedOperator = (program: Program, name: string, scope: TierScope) => {
  const binding = scope.get(name);
  const source = binding?.kind === "Code" ? binding.source : binding;
  if (source?.kind === "Operator")
    return source.definition.params.length === 0 ? source : undefined;
  if (binding) return undefined;
  const global = findGlobalName(name, program.environment);
  return global?.kind === "Definition" &&
    global.definition.kind === "Operator" &&
    global.definition.params.length === 0
    ? { definition: global.definition, scope: new Map() }
    : undefined;
};

const getVariable = (
  program: Program,
  expression: Expression,
  scope: TierScope,
): number | undefined => {
  if (expression.kind !== "Identifier") return undefined;
  const operator = getNamedOperator(program, expression.name, scope);
  if (operator) return getVariable(program, operator.definition.body, operator.scope);
  if (scope.has(expression.name)) return undefined;
  const global = findGlobalName(expression.name, program.environment);
  return global?.kind === "Variable" ? global.index : undefined;
};

const getPrimedVariable = (
  program: Program,
  expression: Expression,
  scope: TierScope,
): number | undefined => {
  if (expression.kind === "Prime") return getVariable(program, expression.expression, scope);
  const operator =
    expression.kind === "Identifier"
      ? getNamedOperator(program, expression.name, scope)
      : undefined;
  return operator && getPrimedVariable(program, operator.definition.body, operator.scope);
};

const compileAssignment = (
  program: Program,
  expression: Expression & { kind: "Apply" },
  index: number,
  frame: Frame,
  primed: (string | undefined)[],
  rest: Pending[],
  mode: StepMode,
): (() => string) => {
  const name = getName(program, "n");
  const assigned = primed.map((code, position) => (position === index ? name : code));
  const type = getVariableType(program, index);
  if (expression.operator === "=") {
    const value = expectType(compileValue(program, expression.args[1], frame), type);
    const tail = compileStep(program, rest, assigned, mode);
    return () => `{ const ${name} = ${value.emit()}; ${tail()} }`;
  }
  rejectStreamedBound(program, expression.args[1], frame.scope);
  const loop = (mode === "Init" ? compileInitialBound : compileBound)(
    program,
    expression.args[1],
    frame,
  );
  unify(loop.element, type);
  const tail = compileStep(program, rest, assigned, mode);
  return () => `${loop.header(name)} { ${tail()} }`;
};

type Projection = number | Projection[];

interface Substitution {
  expression: Expression;
  scope: TierScope;
}

const getProjection = (
  program: Program,
  expression: Expression,
  scope: TierScope,
  substitutions?: Map<number, Substitution>,
): Projection => {
  if (expression.kind === "Tuple") {
    return expression.elements.map((element) =>
      getProjection(program, element, scope, substitutions),
    );
  }
  if (expression.kind === "EnabledVariable" && substitutions) {
    const index = program.environment.variableIndex.get(expression.name);
    if (index === undefined || substitutions.has(index)) throw UNSUPPORTED;
    substitutions.set(index, { expression: expression.substitution, scope });
    return index;
  }
  if (expression.kind !== "Identifier" || scope.has(expression.name)) throw UNSUPPORTED;
  const global = findGlobalName(expression.name, program.environment);
  if (global?.kind === "Variable") return global.index;
  if (
    global?.kind === "Definition" &&
    global.definition.kind === "Operator" &&
    global.definition.params.length === 0
  ) {
    return getProjection(program, global.definition.body, new Map(), substitutions);
  }
  throw UNSUPPORTED;
};

const getVariables = (projection: Projection): number[] =>
  typeof projection === "number" ? [projection] : projection.flatMap(getVariables);

const getProjectedVariables = (program: Program, expression: Expression, scope: TierScope) =>
  getVariables(getProjection(program, expression, scope));

interface Words {
  data: Int32Array;
  size: number;
}

const growWords = (words: Words) => {
  const grown = new Int32Array(words.data.length * 2);
  grown.set(words.data);
  words.data = grown;
};

interface Bytes {
  data: Uint8Array;
  size: number;
}

const growBytes = (bytes: Bytes) => {
  const grown = new Uint8Array(bytes.data.length * 2);
  grown.set(bytes.data);
  bytes.data = grown;
};

const FINGERPRINT_PAGE_SIZE = 1 << 10;
const EMPTY_PAGE = new Uint8Array(0);

const writeScalar = (bytes: Bytes, scalar: number) => {
  if (bytes.size + MAXIMUM_SCALAR_BYTES > bytes.data.length) growBytes(bytes);
  if (scalar >= 0 && scalar < 128) bytes.data[bytes.size++] = scalar;
  else bytes.size = writeVarint(bytes.data, bytes.size, scalar);
};

const SIZE_BASE = 4;

const writeValue = (bytes: Bytes, value: Value, plains: Plains): void => {
  if (typeof value === "boolean") return writeScalar(bytes, value ? 3 : 2);
  if (typeof value === "number") {
    writeScalar(bytes, 0);
    return writeScalar(bytes, value);
  }
  if (typeof value === "string" || value.kind === "ModelValue") {
    writeScalar(bytes, 1);
    return writeScalar(bytes, getAtom(plains, value));
  }
  if (value.kind === "LazyFunction") return writeValue(bytes, toFiniteFunction(value), plains);
  const items = value.kind === "Function" ? value.range : getElements(value);
  if (value.kind === "Function" && value.functionClass === "record") {
    const names = getFieldNames(value);
    writeScalar(bytes, names.length + SIZE_BASE);
    for (const name of names) writeScalar(bytes, getAtom(plains, name));
    for (let index = 0; index < names.length; index++)
      writeValue(bytes, getField(value, names[index]), plains);
    return;
  }
  writeScalar(bytes, items.length + SIZE_BASE);
  if (value.kind === "Function") for (const inner of value.domain) writeValue(bytes, inner, plains);
  for (const inner of items) writeValue(bytes, inner, plains);
};

const readScalar = (cursor: Cursor) => {
  const first = cursor.data[cursor.position++];
  if (first < 128) return first;
  let zigzag = first & 127;
  for (let shift = 7; ; shift += 7) {
    const byte = cursor.data[cursor.position++];
    zigzag |= (byte & 127) << shift;
    if (byte < 128) return (zigzag >>> 1) ^ -(zigzag & 1);
  }
};

type PlainReader = (cursor: Cursor) => Plain;

const readPlains = (cursor: Cursor, length: number, read: PlainReader) => {
  // eslint-disable-next-line unicorn/no-new-array
  const items = new Array<Plain>(length);
  for (let index = 0; index < length; index++) items[index] = read(cursor);
  return items;
};

// V8 slows a function that meets arrays of several elements kinds, so copies are holey too.
const copyAsRead = (plains: Plain[]): Plain[] => {
  // eslint-disable-next-line unicorn/no-new-array
  const items = new Array<Plain>(plains.length);
  for (let index = 0; index < plains.length; index++) {
    const plain = plains[index];
    items[index] = Array.isArray(plain) ? copyAsRead(plain) : plain;
  }
  return items;
};

const readSize = (cursor: Cursor) => readScalar(cursor) - SIZE_BASE;

const readScalars = (cursor: Cursor, length: number, read: PlainReader) => {
  for (let index = 0; index < length; index++) read(cursor);
};

const getPlainReader = (
  type: Type,
  plains: Plains,
  readers: Map<Type, PlainReader>,
): PlainReader => {
  const resolved = resolveType(type);
  const known = readers.get(resolved);
  if (known) return known;
  switch (resolved.kind) {
    case "Bool":
      return (cursor) => readScalar(cursor) === 3;
    case "Opt":
      return (cursor) => {
        const tag = readScalar(cursor);
        return tag >= 2 ? tag === 3 : getOptionAtom(plains, plains.values[readScalar(cursor)]);
      };
    case "Int":
      return (cursor) => {
        readScalar(cursor);
        return readScalar(cursor);
      };
    case "Str":
      return (cursor) => {
        readScalar(cursor);
        return addAtom(resolved, plains, plains.values[readScalar(cursor)]);
      };
    case "Mix":
      return (cursor) => {
        const isAtom = readScalar(cursor) === 1;
        const scalar = readScalar(cursor);
        return isAtom ? getMixedAtom(plains, plains.values[scalar]) : scalar;
      };
    case "Map": {
      const readKey = getPlainReader(resolved.keys.element, plains, readers);
      const readValue = getPlainReader(resolved.values.element, plains, readers);
      const isKeyMask = isMapKeyMask(resolved.keys, plains);
      return (cursor) => {
        const length = readSize(cursor);
        const keys = readPlains(cursor, length, readKey);
        const values = readPlains(cursor, length, readValue);
        return [
          isKeyMask ? keys.reduce<number>((mask, key) => mask | HELPERS.bit(Number(key)), 0) : keys,
          values,
        ];
      };
    }
    case "Rec": {
      const fieldReaders = new Map<string, PlainReader>();
      const read: PlainReader = (cursor) => {
        const first = readScalar(cursor);
        if (first === 1) return toPlain(plains.values[readScalar(cursor)], resolved, plains);
        const length = first - SIZE_BASE;
        // eslint-disable-next-line unicorn/no-new-array
        const names = new Array<string>(length);
        for (let index = 0; index < length; index++)
          names[index] = String(plains.values[readScalar(cursor)]);
        const fields: Plain[] =
          resolved.shapes.length === 1 ? [] : [getShapeIndex(resolved, names)];
        for (const name of names) {
          const readField = fieldReaders.get(name);
          if (readField === undefined) throw UNSUPPORTED;
          fields.push(readField(cursor));
        }
        return fields;
      };
      readers.set(resolved, read);
      for (const [name, field] of resolved.fields) {
        fieldReaders.set(name, getPlainReader(field, plains, readers));
      }
      return read;
    }
    case "Set": {
      const readElement = getPlainReader(resolved.element, plains, readers);
      if (!isMask(resolved, plains)) {
        return (cursor) => readPlains(cursor, readSize(cursor), readElement);
      }
      if (isRecMask(resolved, plains)) {
        const pool = getRecPool(resolved, plains);
        return (cursor) => {
          const length = readSize(cursor);
          let mask = 0;
          for (let index = 0; index < length; index++) {
            const plainRec = readElement(cursor);
            if (!Array.isArray(plainRec)) throw UNSUPPORTED;
            mask |= pool.bit(plainRec);
          }
          return mask;
        };
      }
      return (cursor) => {
        const length = readSize(cursor);
        let mask = 0;
        for (let index = 0; index < length; index++) {
          mask |= HELPERS.bit(Number(readElement(cursor)));
        }
        return mask;
      };
    }
    case "Fn": {
      const readKey = getPlainReader(resolved.key, plains, readers);
      const readRange = getPlainReader(resolved.range, plains, readers);
      const pack = getFnPack(resolved, plains);
      if (pack !== undefined) {
        return (cursor) => {
          const length = readSize(cursor);
          readScalars(cursor, length, readKey);
          let packed = 0;
          for (let index = 0; index < length; index++) {
            const item = readRange(cursor);
            if (pack.isBool) {
              if (item) packed |= 1 << index;
            } else {
              const scalar = Number(item);
              if (scalar < 0 || scalar > pack.mask) throw FN_WIDE;
              packed |= scalar << (index * pack.bits);
            }
          }
          return packed;
        };
      }
      return (cursor) => {
        const length = readSize(cursor);
        readScalars(cursor, length, readKey);
        return readPlains(cursor, length, readRange);
      };
    }
    case "Seq": {
      const readIndex = getPlainReader(createInt(), plains, readers);
      const readElement = getPlainReader(resolved.element, plains, readers);
      return (cursor) => {
        const length = readSize(cursor);
        readScalars(cursor, length, readIndex);
        return readPlains(cursor, length, readElement);
      };
    }
    case "Tup": {
      const readIndex = getPlainReader(createInt(), plains, readers);
      const elementReaders = resolved.elements.map((element) =>
        getPlainReader(element, plains, readers),
      );
      return (cursor) => {
        const first = readScalar(cursor);
        if (first === 1) return toPlain(plains.values[readScalar(cursor)], resolved, plains);
        const length = first - SIZE_BASE;
        if (length < resolved.minimum || length > elementReaders.length) throw UNSUPPORTED;
        readScalars(cursor, length, readIndex);
        // eslint-disable-next-line unicorn/no-new-array
        const items = new Array<Plain>(length);
        for (let index = 0; index < length; index++) items[index] = elementReaders[index](cursor);
        return items;
      };
    }
    default:
      return () => {
        throw UNSUPPORTED;
      };
  }
};

const pushFinds = (bits: Words, count: number) => {
  const start = bits.size;
  const end = start + count + 1;
  while (end > bits.data.length * 32) growWords(bits);
  if (count > 0) {
    const data = bits.data;
    let word = start >> 5;
    const offset = start & 31;
    let remaining = count;
    if (offset !== 0) {
      const take = 32 - offset;
      if (remaining <= take) {
        data[word] |= (remaining === 32 ? -1 : (1 << remaining) - 1) << offset;
        bits.size = end;
        return;
      }
      data[word++] |= -1 << offset;
      remaining -= take;
    }
    while (remaining >= 32) {
      data[word++] = -1;
      remaining -= 32;
    }
    if (remaining > 0) data[word] |= (1 << remaining) - 1;
  }
  bits.size = end;
};

const pushWord = (words: Words, word: number) => {
  if (words.size === words.data.length) growWords(words);
  words.data[words.size++] = word;
};

const MAXIMUM_WRITTEN_SIZE = 16;
const INTEGER_ESCAPE = 254;
const ATOM_ESCAPE = 255;
const MAXIMUM_SCALAR_BYTES = 6;

const hasVariableSize = (type: Type): boolean => {
  const resolved = resolveType(type);
  if (resolved.kind === "Seq" || resolved.kind === "Set" || resolved.kind === "Map") return true;
  if (resolved.kind === "Rec") {
    return isRecursive(resolved) || [...resolved.fields.values()].some(hasVariableSize);
  }
  if (resolved.kind === "Tup") {
    return !isFixedTuple(resolved) || resolved.elements.some(hasVariableSize);
  }
  return resolved.kind === "Fn" && hasVariableSize(resolved.range);
};

const getFixedSize = (type: Type): number => {
  const resolved = resolveType(type);
  if (resolved.kind === "Seq" || resolved.kind === "Set") return 1;
  if (resolved.kind === "Mix" || resolved.kind === "Map") return 2;
  if (resolved.kind === "Rec") return isRecursive(resolved) ? 1 : getRecordSize(resolved);
  if (resolved.kind === "Fn") return resolved.domain.length * getFixedSize(resolved.range);
  if (resolved.kind === "Tup") {
    return resolved.elements.reduce(
      (sum, element) => sum + getFixedSize(element),
      isFixedTuple(resolved) ? 0 : 1,
    );
  }
  return 1;
};

const getRecordSize = (record: RecType) => {
  const sizes = record.shapes.map((shape) =>
    shape.reduce((sum, name) => sum + getFixedSize(getFieldType(record, name)), 0),
  );
  return Math.max(...sizes) + (sizes.length === 1 ? 0 : 1);
};

const getParts = (type: Type): Type[] => {
  if (type.kind === "Rec") return type.shapes[0].map((name) => getFieldType(type, name));
  if (type.kind === "Fn") return type.domain.map(() => type.range);
  if (type.kind === "Map") return [type.keys, type.values];
  if (type.kind === "Tup" && isFixedTuple(type)) return type.elements;
  throw UNSUPPORTED;
};

interface Codec {
  plains: Plains;
  functions: string[];
  names: { count: number };
  writers: Map<Type, string>;
  readers: Map<Type, string>;
  keyWriters: [Map<Type, string>, Map<Type, string>];
}

const RESERVE_CODE = `if (n + ${RESERVED_BYTES} > d.length) { W.size = n; H.addPage(W); d = W.data; n = W.size; }`;

const getWriter = (codec: Codec, type: Type, code: string, isInline = false): string => {
  const resolved = resolveType(type);
  if (resolved.kind === "Rec" && !isInline && isRecursive(resolved)) {
    const known = codec.writers.get(resolved);
    if (known) return `${known}(${code});`;
    if (getRecordSize(resolved) * MAXIMUM_SCALAR_BYTES > RESERVED_BYTES) throw UNSUPPORTED;
    const writer = getName(codec, "w");
    codec.writers.set(resolved, writer);
    codec.functions.push(
      `const ${writer} = (x) => { ${RESERVE_CODE} ${getWriter(codec, resolved, "x", true)} };`,
    );
    return `${writer}(${code});`;
  }
  if (getFixedSize(resolved) * MAXIMUM_SCALAR_BYTES > RESERVED_BYTES) throw UNSUPPORTED;
  if (resolved.kind === "Bool") return `d[n++] = ${code} ? 1 : 0;`;
  if (resolved.kind === "Opt") {
    return `t = ${code}; t = t === false ? 0 : t === true ? 1 : t + 2; if (t < 128) d[n++] = t; else n = H.varint(d, n, t);`;
  }
  const fnPack = getFnPack(resolved, codec.plains);
  if (fnPack !== undefined) {
    const byteCount = (fnPack.len * fnPack.bits + 7) >> 3;
    if (byteCount === 1) return `d[n++] = ${code};`;
    if (byteCount === 2) return `t = ${code}; d[n++] = t; d[n++] = t >>> 8;`;
    if (byteCount === 3) return `t = ${code}; d[n++] = t; d[n++] = t >>> 8; d[n++] = t >>> 16;`;
    return `t = ${code}; d[n++] = t; d[n++] = t >>> 8; d[n++] = t >>> 16; d[n++] = t >>> 24;`;
  }
  if (resolved.kind === "Int" || resolved.kind === "Str" || isMaskType(codec, resolved)) {
    return `t = ${code}; if (t >= 0 && t < 128) d[n++] = t; else n = H.varint(d, n, t);`;
  }
  if (resolved.kind === "Mix") {
    return `t = ${code}; if (t >= 0 && t < 64) d[n++] = t; else if (t >= ${ATOM_BASE} && t < ${ATOM_BASE + 64}) d[n++] = t - ${ATOM_BASE - 64}; else { if (t >= ${ATOM_BASE}) { d[n++] = ${ATOM_ESCAPE}; t -= ${ATOM_BASE}; } else d[n++] = ${INTEGER_ESCAPE}; if (t >= 0 && t < 128) d[n++] = t; else n = H.varint(d, n, t); }`;
  }
  if (resolved.kind === "Seq" || resolved.kind === "Set") {
    return `${getSequenceWriter(codec, resolved)}(${code});`;
  }
  const name = getName(codec, "p");
  if (resolved.kind === "Rec" && resolved.shapes.length > 1) {
    const cases = resolved.shapes.map((shape, tag) => {
      const fields = shape.map((field, index) =>
        getWriter(codec, getFieldType(resolved, field), `${name}[${index + 1}]`),
      );
      return `case ${tag}: ${fields.join(" ")} break;`;
    });
    return `{ const ${name} = ${code}; d[n++] = ${name}[0]; switch (${name}[0]) { ${cases.join(" ")} } }`;
  }
  if (resolved.kind === "Tup" && !isFixedTuple(resolved)) {
    const elements = resolved.elements.map((element, index) => {
      const writer = getWriter(codec, element, `${name}[${index}]`);
      return index < resolved.minimum ? writer : `if (${name}.length > ${index}) { ${writer} }`;
    });
    const tuple = `t = ${name}.length + 1; if (t < 128) d[n++] = t; else n = H.varint(d, n, t); ${elements.join(" ")}`;
    return `{ const ${name} = ${code}; ${resolved.isNullable ? `if (typeof ${name} === "number") { d[n++] = 0; t = ${name}; if (t < 128) d[n++] = t; else n = H.varint(d, n, t); } else { ${tuple} }` : tuple} }`;
  }
  const parts = getParts(resolved).map((part, index) =>
    getWriter(codec, part, `${name}[${index}]`),
  );
  return `{ const ${name} = ${code}; ${parts.join(" ")} }`;
};

const isMaskType = (codec: Codec, type: Type) => type.kind === "Set" && isMask(type, codec.plains);
const isPackedFnType = (codec: Codec, type: Type) => getFnPack(type, codec.plains) !== undefined;

const getSequenceWriter = (codec: Codec, type: SeqType | SetType) => {
  const known = codec.writers.get(type);
  if (known) return known;
  const name = getName(codec, "w");
  codec.writers.set(type, name);
  const element = `${name}e`;
  codec.functions.push(
    `const ${name} = (${name}s) => { t = ${name}s.length; if (t < 128) d[n++] = t; else n = H.varint(d, n, t); for (let ${name}i = 0; ${name}i < ${name}s.length; ${name}i++) { const ${element} = ${name}s[${name}i]; ${RESERVE_CODE} ${getWriter(codec, type.element, element)} } };`,
  );
  return name;
};

const getReader = (codec: Codec, type: Type): string => {
  const resolved = resolveType(type);
  if (resolved.kind === "Bool") return "(d[i++] !== 0)";
  if (resolved.kind === "Opt")
    return "((t = (t = d[i++]) < 128 ? t : rv(t)) < 2 ? t === 1 : t - 2)";
  const fnPack = getFnPack(resolved, codec.plains);
  if (fnPack !== undefined) {
    const byteCount = (fnPack.len * fnPack.bits + 7) >> 3;
    if (byteCount === 1) return "d[i++]";
    if (byteCount === 2) return "(d[i++] | (d[i++] << 8))";
    if (byteCount === 3) return "(d[i++] | (d[i++] << 8) | (d[i++] << 16))";
    return "(d[i++] | (d[i++] << 8) | (d[i++] << 16) | (d[i++] << 24))";
  }
  if (resolved.kind === "Int" || resolved.kind === "Str" || isMaskType(codec, resolved))
    return "((t = d[i++]) < 128 ? t : rv(t))";
  if (resolved.kind === "Mix") {
    return `((t = d[i++]) < 64 ? t : t < 128 ? t + ${ATOM_BASE - 64} : t === ${ATOM_ESCAPE} ? ${ATOM_BASE} + ((t = d[i++]) < 128 ? t : rv(t)) : ((t = d[i++]) < 128 ? t : rv(t)))`;
  }
  if (resolved.kind === "Seq" || resolved.kind === "Set") {
    const known = codec.readers.get(resolved);
    if (known) return `${known}()`;
    const name = getName(codec, "r");
    codec.readers.set(resolved, name);
    codec.functions.push(
      `const ${name} = () => { const length = (t = d[i++]) < 128 ? t : rv(t); const items = new Array(length); for (let index = 0; index < length; index++) items[index] = ${getReader(codec, resolved.element)}; return items; };`,
    );
    return `${name}()`;
  }
  if (resolved.kind === "Rec" && resolved.shapes.length > 1) {
    const known = codec.readers.get(resolved);
    if (known) return `${known}()`;
    const name = getName(codec, "r");
    codec.readers.set(resolved, name);
    const cases = resolved.shapes.map((shape, tag) => {
      const fields = shape.map((field) => getReader(codec, getFieldType(resolved, field)));
      return `case ${tag}: return [${[tag, ...fields].join(", ")}];`;
    });
    codec.functions.push(`const ${name} = () => { switch (d[i++]) { ${cases.join(" ")} } };`);
    return `${name}()`;
  }
  if (resolved.kind === "Tup" && !isFixedTuple(resolved)) {
    const known = codec.readers.get(resolved);
    if (known) return `${known}()`;
    const name = `r${codec.names.count++}`;
    codec.readers.set(resolved, name);
    const elements = resolved.elements.map((element) => getReader(codec, element));
    const cases = elements
      .slice(resolved.minimum - 1)
      .map(
        (_element, index) =>
          `case ${resolved.minimum + index + 1}: return [${elements.slice(0, resolved.minimum + index).join(", ")}];`,
      );
    const atom = resolved.isNullable ? "case 0: return (t = d[i++]) < 128 ? t : rv(t); " : "";
    codec.functions.push(
      `const ${name} = () => { switch ((t = d[i++]) < 128 ? t : rv(t)) { ${atom}${cases.join(" ")} } };`,
    );
    return `${name}()`;
  }
  return `[${getParts(resolved)
    .map((part) => getReader(codec, part))
    .join(", ")}]`;
};

const getMovedPositions = (images: Images[], domain: Value[]) => {
  const positions = images.map((table) =>
    Int32Array.from(domain, (key) => {
      const image = permuteValue(key, table);
      const position = domain.findIndex((other) => isSameValue(other, image));
      if (position === -1) throw UNSUPPORTED;
      return position;
    }),
  );
  return positions.some((table) => table.some((position, index) => position !== index))
    ? positions
    : undefined;
};

const isPermutable = (images: Images[], type: Type, visited = new Set<Type>()): boolean => {
  const resolved = resolveType(type);
  if (visited.has(resolved)) return false;
  visited.add(resolved);
  const isInner = (inner: Type) => isPermutable(images, inner, visited);
  switch (resolved.kind) {
    case "Str":
    case "Mix":
    case "Opt":
      return true;
    case "Seq":
    case "Set":
      return isInner(resolved.element);
    case "Map":
      return isInner(resolved.keys) || isInner(resolved.values);
    case "Fn":
      return getMovedPositions(images, resolved.domain) !== undefined || isInner(resolved.range);
    case "Rec":
      return resolved.shapes.some((shape) =>
        shape.some((field) => isInner(getFieldType(resolved, field))),
      );
    case "Tup":
      return resolved.isNullable || resolved.elements.some(isInner);
    default:
      return false;
  }
};

const getKeyWriter = (
  program: Program,
  codec: Codec,
  images: Images[],
  type: Type,
  code: string,
  isPermuted: boolean,
): string => {
  const resolved = resolveType(type);
  if (!isPermutable(images, resolved)) return getWriter(codec, resolved, code);
  const getInner = (inner: Type, innerCode: string) =>
    getKeyWriter(program, codec, images, inner, innerCode, isPermuted);
  const varint = `if (t >= 0 && t < 128) d[n++] = t; else n = H.varint(d, n, t);`;
  const getSum = (length: string, element: string) => {
    const [first, second, start, aligned] = (["h", "h", "h", "h"] satisfies UnreservedPrefix[]).map(
      (prefix) => getName(program, prefix),
    );
    const word = (sum: string) =>
      [0, 8, 16, 24].map((shift) => `d[n++] = (${sum} >>> ${shift}) & 255;`).join(" ");
    return `let ${first} = 0, ${second} = 0; for (let j = 0; j < ${length}; j++) { ${RESERVE_CODE} const ${start} = n - W.start; while ((n & 3) !== 0) d[n++] = 0; const ${aligned} = n - W.start; ${element} while ((n & 3) !== 0) d[n++] = 0; H.hashWords(W.words, (W.start + ${aligned}) >> 2, n >> 2, U); ${first} = (${first} + U[0]) | 0; ${second} = (${second} + U[1]) | 0; n = W.start + ${start}; } t = ${length}; ${varint} ${word(first)} ${word(second)}`;
  };
  const name = getName(program, "k");
  const getRecordKeyWriter = (record: RecType, recordCode = code) => {
    if (record.shapes.length === 1) {
      return `{ const ${name} = ${recordCode}; ${getParts(record)
        .map((part, index) => getInner(part, `${name}[${index}]`))
        .join(" ")} }`;
    }
    const cases = record.shapes.map((shape, tag) => {
      const fields = shape.map((field, index) =>
        getInner(getFieldType(record, field), `${name}[${index + 1}]`),
      );
      return `case ${tag}: ${fields.join(" ")} break;`;
    });
    return `{ const ${name} = ${recordCode}; d[n++] = ${name}[0]; switch (${name}[0]) { ${cases.join(" ")} } }`;
  };
  switch (resolved.kind) {
    case "Str":
      return `t = ${isPermuted ? `P[${code}]` : code}; ${varint}`;
    case "Opt":
      return `t = ${code}; t = t === false ? 0 : t === true ? 1 : ${isPermuted ? "P[t]" : "t"} + 2; ${varint}`;
    case "Mix":
      return `{ let ${name} = ${code}; ${isPermuted ? `if (${name} >= ${ATOM_BASE}) ${name} = ${ATOM_BASE} + P[${name} - ${ATOM_BASE}];` : ""} ${getWriter(codec, resolved, name)} }`;
    case "Seq":
    case "Set":
    case "Map":
    case "Rec": {
      if (resolved.kind === "Rec" && !isRecursive(resolved)) return getRecordKeyWriter(resolved);
      const known = codec.keyWriters[Number(isPermuted)].get(resolved);
      const call = (writer: string) => `${writer}(${code}${isPermuted ? ", P, G" : ""});`;
      if (known) return call(known);
      const writer = getName(codec, "kw");
      codec.keyWriters[Number(isPermuted)].set(resolved, writer);
      const body =
        resolved.kind === "Rec"
          ? `${RESERVE_CODE} ${getRecordKeyWriter(resolved, "x")}`
          : resolved.kind === "Seq"
            ? `t = x.length; ${varint} for (let j = 0; j < x.length; j++) { ${RESERVE_CODE} ${getInner(resolved.element, "x[j]")} }`
            : resolved.kind === "Set"
              ? getSum("x.length", getInner(resolved.element, "x[j]"))
              : isPermutable(images, resolved.keys)
                ? getSum(
                    "x[0].length",
                    `${getInner(resolved.keys.element, "x[0][j]")} ${getInner(resolved.values.element, "x[1][j]")}`,
                  )
                : `${getWriter(codec, resolved.keys, "x[0]")} ${getInner(resolved.values, "x[1]")}`;
      codec.functions.push(`const ${writer} = (x${isPermuted ? ", P, G" : ""}) => { ${body} };`);
      return call(writer);
    }
    case "Fn": {
      const positions = isPermuted && getMovedPositions(images, resolved.domain);
      if (!positions) {
        return `{ const ${name} = ${code}; ${resolved.domain.map((_value, index) => getInner(resolved.range, `${name}[${index}]`)).join(" ")} }`;
      }
      const base = program.indexes.length;
      program.indexes.push(
        ...positions.map((table) => {
          const sources = new Int32Array(table.length);
          for (let index = 0; index < table.length; index++) {
            const position = table[index];

            sources[position] = index;
          }
          return sources;
        }),
      );
      const sources = getName(program, "s");
      return `{ const ${name} = ${code}; const ${sources} = D[${base} + G]; ${resolved.domain.map((_value, index) => getInner(resolved.range, `${name}[${sources}[${index}]]`)).join(" ")} }`;
    }
    case "Tup":
      return `{ const ${name} = ${code}; ${getParts(resolved)
        .map((part, index) => getInner(part, `${name}[${index}]`))
        .join(" ")} }`;
    default:
      throw UNSUPPORTED;
  }
};

const getPermuteCode = (
  program: Program,
  images: Images[],
  type: Type,
  code: string,
): string | undefined => {
  const resolved = resolveType(type);
  const getElementCode = (element: Type, wrap: (name: string, inner: string) => string) => {
    const name = getName(program, "p");
    const inner = getPermuteCode(program, images, element, name);
    return inner && wrap(name, inner);
  };
  switch (resolved.kind) {
    case "Tup": {
      const tuple = getBinding(program, "t", code);
      const elements = resolved.elements.map((element, index) =>
        getPermuteCode(program, images, element, `${tuple.name}[${index}]`),
      );
      if (elements.every((element) => element === undefined) && !resolved.isNullable) {
        return undefined;
      }
      const permuted = elements.map((element, index) => element ?? `${tuple.name}[${index}]`);
      if (isFixedTuple(resolved)) return tuple.wrap(`[${permuted.join(", ")}]`);
      const atom = resolved.isNullable
        ? `typeof ${tuple.name} === "number" ? P[${tuple.name}] : `
        : "";
      const shorter = permuted
        .slice(resolved.minimum - 1, -1)
        .map(
          (_element, index) =>
            `${tuple.name}.length === ${resolved.minimum + index} ? [${permuted.slice(0, resolved.minimum + index).join(", ")}] : `,
        );
      return tuple.wrap(`${atom}${shorter.join("")}[${permuted.join(", ")}]`);
    }
    case "Str":
      return `P[${code}]`;
    case "Mix":
      return `((p) => (p >= ${ATOM_BASE} ? ${ATOM_BASE} + P[p - ${ATOM_BASE}] : p))(${code})`;
    case "Opt":
      return `((p) => (typeof p === "number" ? P[p] : p))(${code})`;
    case "Seq":
      return getElementCode(
        resolved.element,
        (name, inner) => `(${code}).map((${name}) => ${inner})`,
      );
    case "Set":
      if (isMask(resolved, program.plains)) return undefined;
      return getElementCode(
        resolved.element,
        (name, inner) =>
          `${getComparerHelperCode(program, resolved.element, "sortImage")}((${code}).map((${name}) => ${inner}))`,
      );
    case "Rec": {
      if (isRecursive(resolved)) {
        if (!isPermuted(program, images, resolved)) return undefined;
        const known = program.permuters.get(resolved);
        if (known) return `${known}(${code}, P, G)`;
        const permuter = getName(program, "q");
        program.permuters.set(resolved, permuter);
        const record = getName(program, "r");
        const cases = resolved.shapes.map((shape, tag) => {
          const fields = shape.map(
            (name, index) =>
              getPermuteCode(
                program,
                images,
                getFieldType(resolved, name),
                `${record}[${index + 1}]`,
              ) ?? `${record}[${index + 1}]`,
          );
          return `case ${tag}: return [${tag}, ${fields.join(", ")}];`;
        });
        program.comparers.functions.push(
          `const ${permuter} = (${record}, P, G) => { switch (${record}[0]) { ${cases.join(" ")} } };`,
        );
        return `${permuter}(${code}, P, G)`;
      }
      const offset = resolved.shapes.length === 1 ? 0 : 1;
      const record = getBinding(program, "r", code);
      const shapes = resolved.shapes.map((shape) =>
        shape.map(
          (name, index) =>
            getPermuteCode(
              program,
              images,
              getFieldType(resolved, name),
              `${record.name}[${index + offset}]`,
            ) ?? `${record.name}[${index + offset}]`,
        ),
      );
      if (
        shapes.every((fields) =>
          fields.every((field, index) => field === `${record.name}[${index + offset}]`),
        )
      ) {
        return undefined;
      }
      if (offset === 0) return record.wrap(`[${shapes[0].join(", ")}]`);
      const cases = shapes.map(
        (fields, tag) => `${record.name}[0] === ${tag} ? [${tag}, ${fields.join(", ")}] : `,
      );
      return record.wrap(`${cases.join("")}${record.name}`);
    }
    case "Fn": {
      const positions = getMovedPositions(images, resolved.domain);
      if (!positions) {
        return getElementCode(
          resolved.range,
          (name, inner) => `(${code}).map((${name}) => ${inner})`,
        );
      }
      const base = program.indexes.length;
      program.indexes.push(...positions);
      const name = getName(program, "p");
      const permuted = getPermuteCode(program, images, resolved.range, name) ?? name;
      return `((f) => { const t = D[${base} + G]; const o = new Array(f.length); for (let j = 0; j < f.length; j++) { const ${name} = f[j]; o[t[j]] = ${permuted}; } return o; })(${code})`;
    }
    case "Map": {
      const map = getBinding(program, "m", code);
      const values = getPermuteCode(program, images, resolved.values, `${map.name}[1]`);
      const keys = getElementCode(
        resolved.keys.element,
        (name, inner) => `(${map.name}[0]).map((${name}) => ${inner})`,
      );
      if (keys === undefined) return values && map.wrap(`[${map.name}[0], ${values}]`);
      return map.wrap(
        `${getComparerHelperCode(program, resolved.keys.element, "sortMap")}(${keys}, ${values ?? `${map.name}[1]`})`,
      );
    }
    default:
      return undefined;
  }
};

const getImageCompareCode = (
  program: Program,
  images: Images[],
  type: Type,
  code: string,
  other: string,
): string => {
  const resolved = resolveType(type);
  if (!isPermuted(program, images, resolved)) return getCompareCode(program, type, code, other);
  if (resolved.kind === "Set" && closeType(resolved.element).kind === "Str") {
    return `H.compareAtomImage(R, P, V, ${code}, ${other})`;
  }
  if (!isComparedInPlace(program, images, resolved)) {
    return getCompareCode(
      program,
      type,
      getPermuteCode(program, images, type, code) ?? code,
      other,
    );
  }
  const [value, against, index] = (["f", "r", "k"] satisfies UnreservedPrefix[]).map((prefix) =>
    getName(program, prefix),
  );
  const getLoop = (length: string, source: string, element: Type) =>
    `((${value}, ${against}) => { ${length} for (let ${index} = 0; ${index} < ${value}.length; ${index}++) { const c = ${getImageCompareCode(program, images, element, `${value}[${source}]`, `${against}[${index}]`)}; if (c !== 0) return c; } return 0; })(${code}, ${other})`;
  if (resolved.kind === "Seq") {
    return getLoop(
      `if (${value}.length !== ${against}.length) return ${value}.length - ${against}.length;`,
      index,
      resolved.element,
    );
  }
  if (resolved.kind === "Fn") {
    const positions = getMovedPositions(images, resolved.domain);
    if (!positions) return getLoop("", index, resolved.range);
    const base = program.indexes.length;
    program.indexes.push(
      ...positions.map((targets) => {
        const sources = new Int32Array(targets.length);
        for (let source = 0; source < targets.length; source++) {
          const target = targets[source];
          sources[target] = source;
        }
        return sources;
      }),
    );
    const sources = getName(program, "s");
    return getLoop(`const ${sources} = D[${base} + G];`, `${sources}[${index}]`, resolved.range);
  }
  if (resolved.kind !== "Tup" && resolved.kind !== "Map" && resolved.kind !== "Rec") {
    throw UNSUPPORTED;
  }
  const fields =
    resolved.kind === "Tup"
      ? resolved.elements.map((element, position) => ({ type: element, position }))
      : resolved.kind === "Map"
        ? [
            { type: resolved.keys, position: 0 },
            { type: resolved.values, position: 1 },
          ]
        : resolved.shapes[0]
            .toSorted((left, right) => compareValues(left, right))
            .map((name) => ({
              type: getFieldType(resolved, name),
              position: resolved.shapes[0].indexOf(name),
            }));
  const chain = fields.map(
    (field) =>
      `c = ${getImageCompareCode(program, images, field.type, `${value}[${field.position}]`, `${against}[${field.position}]`)}; if (c !== 0) return c;`,
  );
  return `((${value}, ${against}) => { let c; ${chain.join(" ")} return 0; })(${code}, ${other})`;
};

interface KeyField {
  kind: "Int" | "Bool" | "Str" | "Mix";
  access: string;
}

interface KeyShape {
  rank: number;
  fields: KeyField[];
}

interface KeyedImage {
  prepare: string;
  compare: string;
  take: string;
}

const getKeyFields = (fields: { type: Type; access: string }[]) => {
  const keyFields: KeyField[] = [];
  for (const field of fields) {
    const kind = closeType(field.type).kind;
    if (kind !== "Int" && kind !== "Bool" && kind !== "Str" && kind !== "Mix") return undefined;
    keyFields.push({ kind, access: field.access });
  }
  return keyFields;
};

const getKeyShapes = (element: Type): KeyShape[] | undefined => {
  const resolved = closeType(element);
  if (resolved.kind === "Str" || resolved.kind === "Mix") {
    return [{ rank: 0, fields: [{ kind: resolved.kind, access: "" }] }];
  }
  if (resolved.kind === "Tup" && isFixedTuple(resolved)) {
    const fields = getKeyFields(
      resolved.elements.map((innerType, position) => ({
        type: innerType,
        access: `[${position}]`,
      })),
    );
    return fields && [{ rank: 0, fields }];
  }
  if (resolved.kind !== "Rec") return undefined;
  const offset = resolved.shapes.length === 1 ? 0 : 1;
  const orders = resolved.shapes.map((shape) =>
    shape.toSorted((left, right) => compareValues(left, right)),
  );
  const shapes: KeyShape[] = [];
  for (const [tag, order] of orders.entries()) {
    const fields = getKeyFields(
      order.map((name) => ({
        type: getFieldType(resolved, name),
        access: `[${offset + resolved.shapes[tag].indexOf(name)}]`,
      })),
    );
    if (fields === undefined) return undefined;
    shapes.push({
      rank: orders.filter((other) => compareShapes(order, other) > 0).length,
      fields,
    });
  }
  return shapes;
};

const getKeyedImage = (program: Program, type: Type): KeyedImage | undefined => {
  const resolved = resolveType(type);
  if (resolved.kind !== "Set" || isMask(resolved, program.plains)) return undefined;
  const shapes = getKeyShapes(resolved.element);
  if (shapes === undefined) return undefined;
  const [
    offset,
    radix,
    span,
    keys,
    smallestKeys,
    keyedImage,
    keyOf,
    keyOfSmallest,
    fill,
    prepare,
    compare,
    take,
  ] = Array.from({ length: 12 }, () => getName(program, "x"));
  const radices = { Str: "R.length", Int: radix, Bool: "2", Mix: `(R.length + ${radix})` };
  const getKey = (shape: KeyShape, getRank: (code: string) => string) =>
    shape.fields.reduce((key, field, index) => {
      const code = `e${field.access}`;
      const digits = {
        Str: getRank(code),
        Int: `(${code} + ${offset})`,
        Bool: `(${code} ? 1 : 0)`,
        Mix: `((p) => (p >= ${ATOM_BASE} ? ${getRank(`p - ${ATOM_BASE}`)} : R.length + p + ${offset}))(${code})`,
      };
      return index === 0
        ? digits[field.kind]
        : `(${key}) * ${radices[field.kind]} + ${digits[field.kind]}`;
    }, "0");
  const getKeyOf = (parameters: string, getRank: (code: string) => string) =>
    shapes.length === 1
      ? `(${parameters}) => ${getKey(shapes[0], getRank)}`
      : `(${parameters}) => { switch (e[0]) { ${shapes.map((shape, tag) => `${tag === shapes.length - 1 ? "default" : `case ${tag}`}: return ${shape.rank} * ${span} + ${getKey(shape, getRank)};`).join(" ")} } }`;
  const scans = shapes.map((shape) =>
    shape.fields
      .filter((field) => field.kind === "Int" || field.kind === "Mix")
      .map(
        (field) =>
          `{ const v = e${field.access}; ${field.kind === "Mix" ? `if (v < ${ATOM_BASE}) ` : ""}{ if (v < l) l = v; if (v > h) h = v; } }`,
      )
      .join(" "),
  );
  const scan = scans.every((code) => code === "")
    ? ""
    : `let l = Infinity, h = -Infinity; for (let j = 0; j < set.length; j++) { const e = set[j]; ${shapes.length === 1 ? scans[0] : `switch (e[0]) { ${scans.map((code, tag) => `case ${tag}: ${code} break;`).join(" ")} }`} } ${offset} = h < l ? 0 : -l; ${radix} = h < l ? 1 : h - l + 1;`;
  const spans = shapes.map(
    (shape) => shape.fields.map((field) => radices[field.kind]).join(" * ") || "1",
  );
  program.comparers.functions.push(
    `let ${offset} = 0, ${radix} = 1, ${span} = 1, ${keys} = new Float64Array(16), ${smallestKeys} = new Float64Array(16), ${keyedImage} = -2;`,
    `const ${keyOf} = ${getKeyOf("e, P", (code) => `R[P[${code}]]`)};`,
    `const ${keyOfSmallest} = ${getKeyOf("e", (code) => `R[${code}]`)};`,
    `const ${fill} = (K, set, P) => { let moves = 0; for (let j = 0; j < set.length; j++) { const key = ${keyOf}(set[j], P); let p = j; for (; p > 0 && key < K[p - 1]; p--) K[p] = K[p - 1]; K[p] = key; moves += j - p; if (moves > set.length * ${MAXIMUM_MOVES_PER_ELEMENT}) { for (let rest = j + 1; rest < set.length; rest++) K[rest] = ${keyOf}(set[rest], P); K.subarray(0, set.length).sort(); return; } } };`,
    `const ${prepare} = (set) => { ${scan} ${span} = ${spans.length === 1 ? spans[0] : `Math.max(${spans.join(", ")})`}; if (${keys}.length < set.length) { ${keys} = new Float64Array(2 * set.length); ${smallestKeys} = new Float64Array(2 * set.length); } ${keyedImage} = -2; return ${span} * ${shapes.length} <= ${2 ** 53}; };`,
    `const ${compare} = (set, P, G) => { if (${keyedImage} !== G) { if (G === -1) { for (let j = 0; j < set.length; j++) ${smallestKeys}[j] = ${keyOfSmallest}(set[j]); } else ${fill}(${smallestKeys}, set, A[G]); ${keyedImage} = G; } ${fill}(${keys}, set, P); for (let j = 0; j < set.length; j++) { const c = ${keys}[j] - ${smallestKeys}[j]; if (c !== 0) return c; } return 0; };`,
    `const ${take} = (G) => { const K = ${keys}; ${keys} = ${smallestKeys}; ${smallestKeys} = K; ${keyedImage} = G; };`,
  );
  return { prepare, compare, take };
};

const isComparedInPlace = (program: Program, images: Images[], resolved: Type) =>
  resolved.kind === "Seq" ||
  resolved.kind === "Fn" ||
  (resolved.kind === "Tup" && isFixedTuple(resolved)) ||
  (resolved.kind === "Map" && !isPermuted(program, images, resolved.keys)) ||
  (resolved.kind === "Rec" && resolved.shapes.length === 1);

const isPermuted = (
  program: Program,
  images: Images[],
  type: Type,
  visited = new Set<Type>(),
): boolean => {
  const resolved = resolveType(type);
  if (visited.has(resolved)) return false;
  visited.add(resolved);
  const isElementPermuted = (element: Type) => isPermuted(program, images, element, visited);
  switch (resolved.kind) {
    case "Str":
    case "Mix":
    case "Opt":
      return true;
    case "Tup":
      return resolved.isNullable || resolved.elements.some(isElementPermuted);
    case "Seq":
      return isElementPermuted(resolved.element);
    case "Set":
      return !isMask(resolved, program.plains) && isElementPermuted(resolved.element);
    case "Rec":
      return [...resolved.fields.values()].some(isElementPermuted);
    case "Fn":
      return (
        getMovedPositions(images, resolved.domain) !== undefined ||
        isElementPermuted(resolved.range)
      );
    case "Map":
      return isElementPermuted(resolved.keys.element) || isElementPermuted(resolved.values);
    default:
      return false;
  }
};

const getSignatureCode = (
  program: Program,
  sites: { count: number },
  type: Type,
  code: string,
  scale = "1",
): string | undefined => {
  const resolved = resolveType(type);
  const getWeight = () => Math.imul(++sites.count, 0x9e3779b1);
  const getLoop = (element: Type, elements: string) => {
    const name = getName(program, "e");
    const inner = getSignatureCode(program, sites, element, name, scale);
    return inner && `${getIndexedLoop(program, name, elements)} { ${inner} }`;
  };
  const getScalarCode = (scalar: Type, scalarCode: string) => {
    const resolvedScalar = resolveType(scalar);
    if (resolvedScalar.kind === "Bool") return `(${scalarCode} ? 2 : 1)`;
    return resolvedScalar.kind === "Int" ||
      (resolvedScalar.kind === "Set" && isMask(resolvedScalar, program.plains))
      ? `(${scalarCode} + 1)`
      : undefined;
  };
  switch (resolved.kind) {
    case "Str":
      return `Z[${code}] += Math.imul(${getWeight()}, ${scale});`;
    case "Mix":
      return `if (${code} >= ${ATOM_BASE}) Z[${code} - ${ATOM_BASE}] += Math.imul(${getWeight()}, ${scale});`;
    case "Opt":
      return `if (typeof ${code} === "number") Z[${code}] += Math.imul(${getWeight()}, ${scale});`;
    case "Seq":
      return getLoop(resolved.element, code);
    case "Set":
      return isMask(resolved, program.plains) ? undefined : getLoop(resolved.element, code);
    case "Rec": {
      if (isRecursive(resolved)) throw UNSUPPORTED;
      const record = getName(program, "r");
      const hash = getName(program, "h");
      const offset = resolved.shapes.length === 1 ? 0 : 1;
      const shapes = resolved.shapes.map((shape) => {
        const fields = shape.map((field, index) => ({
          type: getFieldType(resolved, field),
          code: `${record}[${index + offset}]`,
        }));
        const scalars = fields.flatMap((field) => getScalarCode(field.type, field.code) ?? []);
        const signatures = fields.flatMap(
          (field) =>
            getSignatureCode(
              program,
              sites,
              field.type,
              field.code,
              scalars.length === 0 ? scale : hash,
            ) ?? [],
        );
        if (signatures.length === 0) return "";
        const hashing = scalars.reduce(
          (previous, scalar) => `Math.imul(${previous} ^ ${scalar}, 16777619)`,
          scale,
        );
        return `${scalars.length === 0 ? "" : `const ${hash} = ${hashing};`} ${signatures.join(" ")}`;
      });
      if (shapes.every((shape) => shape === "")) return undefined;
      if (offset === 0) return `{ const ${record} = ${code}; ${shapes[0]} }`;
      const cases = shapes.map((shape, tag) => `case ${tag}: { ${shape} } break;`);
      return `{ const ${record} = ${code}; switch (${record}[0]) { ${cases.join(" ")} } }`;
    }
    case "Fn": {
      const functionValue = getName(program, "f");
      const weight = getWeight();
      const keys = resolved.domain.flatMap((key, position) => {
        const id =
          typeof key === "object" && key.kind === "ModelValue"
            ? program.plains.ids.get(key)
            : undefined;
        const value = getScalarCode(resolved.range, `${functionValue}[${position}]`);
        return id === undefined || value === undefined
          ? []
          : [`Z[${id}] += Math.imul(Math.imul(${weight}, ${scale}), ${value});`];
      });
      const values = getLoop(resolved.range, functionValue);
      if (keys.length === 0 && values === undefined) return undefined;
      return `{ const ${functionValue} = ${code}; ${keys.join(" ")} ${values ?? ""} }`;
    }
    case "Map": {
      const parts = [
        getSignatureCode(program, sites, resolved.keys, `(${code})[0]`, scale),
        getSignatureCode(program, sites, resolved.values, `(${code})[1]`, scale),
      ].filter((part) => part !== undefined);
      return parts.length === 0 ? undefined : parts.join(" ");
    }
    default:
      return undefined;
  }
};

const getBoundValues = (program: Program, scope: Scope | undefined) => {
  const bound = new Map<string, BoundValue>();
  for (let current = scope; current !== undefined; current = current.parent) {
    const binding = current.binding;
    if (bound.has(current.name)) continue;
    if (
      binding.kind === "Thunk" &&
      binding.control === "Clear" &&
      ((isUnassigned(binding.state) && isUnassigned(binding.next)) ||
        getLevel(binding.expression, binding.scope, program.environment) === CONSTANT_LEVEL)
    ) {
      bound.set(current.name, { name: current.name, value: undefined, thunk: binding });
      continue;
    }
    if (binding.kind !== "Value" || binding.argument !== undefined) throw UNSUPPORTED;
    bound.set(current.name, { name: current.name, value: binding.value, thunk: undefined });
  }
  return [...bound.values()];
};

type ThunkBinding = Extract<Scope["binding"], { kind: "Thunk" }>;

interface BoundValue {
  name: string;
  value: Value | undefined;
  thunk: ThunkBinding | undefined;
}

const getAtomScope = (
  program: Program,
  bound: BoundValue[],
  parameters: Map<number, LiveParameter>,
) => {
  const atomScope = new Map<string, Binding>();
  for (let index = 0; index < bound.length; index++) {
    const item = bound[index];

    const thunk = item.thunk;
    if (thunk) {
      atomScope.set(item.name, {
        kind: "Operator",
        definition: {
          kind: "Operator",
          name: item.name,
          params: [],
          body: thunk.expression,
          isLocal: true,
          isRecursive: false,
          location: thunk.expression.location,
        },
        scope: getCheckScope(program, thunk.scope),
      });
      continue;
    }
    const value = item.value;
    if (value === undefined) throw UNSUPPORTED;
    const parameter = parameters.get(index);
    atomScope.set(item.name, {
      kind: "Code",
      compiled: parameter?.compiled ?? compileConstant(program, value),
      source: undefined,
      constant: parameter ? undefined : value,
    });
  }
  return atomScope;
};

const getCheckScope = (program: Program, scope: Scope | undefined): TierScope =>
  getAtomScope(program, getBoundValues(program, scope), new Map());

interface LiveParameter {
  compiled: Compiled;
  code: string;
  getPlain: (value: Value) => Plain;
}

const compileParameter = (program: Program, value: Value): LiveParameter => {
  const type = getConstantType(program, value);
  const code = getName(program, "w");
  const isStandIn = type.kind === "Str" && type.isStandIn;
  const isDeopted = () => isStandIn && isStructure(resolveType(type));
  return {
    compiled: { type, emit: () => (isDeopted() ? "H.deopt()" : code) },
    code,
    getPlain: (bound) => (isDeopted() ? 0 : toPlain(bound, type, program.plains)),
  };
};

const isSameScalarKind = (left: Value, right: Value) =>
  typeof left === "object"
    ? left.kind === "ModelValue" &&
      typeof right === "object" &&
      right.kind === "ModelValue" &&
      left.type === right.type
    : typeof left === typeof right;

const getAtomNodes = (atom: LiveAtom) => {
  if (atom.kind === "Enabled") {
    const step = atom.step;
    return step.kind === "AngleAction"
      ? { node: step.action, subscript: step.subscript }
      : { node: step, subscript: undefined };
  }
  return { node: atom.expression, subscript: atom.kind === "Action" ? atom.subscript : undefined };
};

const getLiveGroups = (
  atoms: LiveAtom[],
  boundValues: BoundValue[][],
  scope: Scope | undefined,
) => {
  const groups: number[][] = [];
  const byNode = new Map<Expression, number[][]>();
  for (let position = 0; position < atoms.length; position++) {
    const atom = atoms[position];

    const nodes = getAtomNodes(atom);
    const bound = boundValues[position];
    const candidates = byNode.get(nodes.node) ?? [];
    const found = candidates.find((members) => {
      const leader = atoms[members[0]];
      const leaderBound = boundValues[members[0]];
      return (
        leader.kind === atom.kind &&
        getAtomNodes(leader).subscript === nodes.subscript &&
        (leader.scope === scope) === (atom.scope === scope) &&
        leaderBound.length === bound.length &&
        leaderBound.every((item, index) => {
          const other = bound[index];
          return (
            item.name === other.name &&
            item.thunk === other.thunk &&
            (item.value === other.value ||
              (item.value !== undefined &&
                other.value !== undefined &&
                isSameScalarKind(item.value, other.value)))
          );
        })
      );
    });
    if (found) {
      found.push(position);
      continue;
    }
    const members = [position];
    groups.push(members);
    byNode.set(nodes.node, [...candidates, members]);
  }
  return groups;
};

const bindSubstitutions = (program: Program, frame: Frame) => {
  const names: LazyDefinition[] = [];
  const scope = new Map(frame.scope);
  const substitutions = new Map(frame.substitutions);
  for (const [name, binding] of frame.scope) {
    if (binding.kind !== "Operator") continue;
    const body = binding.definition.body;
    if (
      isConstantExpression(program, body, binding.scope) ||
      isAction(program, body, binding.scope)
    ) {
      continue;
    }
    const nextFrame = getNextFrame(frame);
    const [current, next] = [frame, nextFrame].map((inner) => {
      const value = inline(program, binding.definition, () =>
        compileValue(program, body, { ...inner, scope: binding.scope }),
      );
      const lazy = getName(program, "l");
      names.push({ name: lazy, value });
      return { type: value.type, emit: () => getLazyCode(lazy) };
    });
    unify(current.type, next.type);
    const shared: CodeBinding = {
      kind: "Code",
      compiled: current,
      source: binding,
      next: { compiled: next, variables: nextFrame.variables },
    };
    scope.set(name, shared);
    substitutions.set(body, shared);
  }
  return { ...frame, scope, substitutions, names };
};

const compileInit = (program: Program, check: TypedCheck, unprimed: undefined[]) => {
  try {
    return compileStep(
      program,
      [{ expression: check.init, scope: getCheckScope(program, check.scope), inlining: [] }],
      unprimed,
      "Init",
    );
  } catch (error) {
    throw isRetried(error) ? INIT : error;
  }
};

const compileSpec = (
  program: Program,
  check: TypedCheck,
  temporalAtoms: LiveAtom[],
  stepPositions: number[],
  actions: SpecAction[] | undefined,
  hasTableIndices = true,
): CompiledSpec => {
  const unprimed = program.variableTypes.map(() => undefined);
  const init = program.plains.isInitCompiled ? compileInit(program, check, unprimed) : undefined;
  const nextFunctions: StateFunctionBindings = {
    variables: getVariableCodes(program),
    names: [],
    bindings: new Map(),
  };
  const next = (actions ?? [{ expression: check.next, scope: check.scope }]).map((action) =>
    compileStep(
      program,
      [
        {
          expression: action.expression,
          scope: getCheckScope(program, action.scope),
          inlining: [],
          stateFunctions: [nextFunctions],
        },
      ],
      unprimed,
      "Next",
    ),
  );
  const compilePredicate = (expression: Expression, scope: TierScope = new Map()): Compiled[] => {
    const frame = {
      scope,
      primed: unprimed,
      variables: getVariableCodes(program),
      isNext: false,
      isLevelKnown: true,
    };
    const definition = getDefinitionBody(program, expression, frame);
    const body = definition?.body ?? expression;
    return body.kind === "And"
      ? body.operands.flatMap((operand) => compilePredicate(operand, definition?.scope ?? scope))
      : [expectBool(compileValue(program, expression, frame))];
  };
  const invariants = check.invariants.map((expression) => compilePredicate(expression));
  const constraints = check.constraints.map((expression) => compilePredicate(expression));
  const successor = program.variableTypes.map(() => getName(program, "n"));
  const getStateFunctionBindings = (variables: string[]): StateFunctionBindings[] =>
    [variables, successor].map((codes) => ({ variables: codes, names: [], bindings: new Map() }));
  const getStateFunctionNames = (stateFunctions: StateFunctionBindings[]) =>
    stateFunctions.flatMap((shared) => shared.names);
  const propertyFunctions = getStateFunctionBindings(getVariableCodes(program));
  const actionProperties = check.actionProperties.map((property) => {
    const frame = bindSubstitutions(program, {
      scope: getCheckScope(program, property.scope),
      primed: successor,
      variables: getVariableCodes(program),
      isNext: false,
      stateFunctions: propertyFunctions,
    });
    return {
      names: frame.names,
      action: expectBool(compileValue(program, property.action, frame)),
      unchanged: compileUnchanged(program, property.subscript, frame),
    };
  });
  const actionConstraints = check.actionConstraints.map((expression) => {
    const frame = {
      scope: new Map(),
      primed: successor,
      variables: getVariableCodes(program),
      isNext: false,
      stateFunctions: getStateFunctionBindings(getVariableCodes(program)),
    };
    return { frame, action: expectBool(compileValue(program, expression, frame)) };
  });
  const stepFunctions = getStateFunctionBindings(getVariableCodes(program));
  const compileAtom = (
    atom: LiveAtom,
    scope: TierScope,
    stateFunctions = getStateFunctionBindings(getVariableCodes(program)),
  ) => {
    const variables = getVariableCodes(program);
    if (atom.kind === "State") {
      const holds = expectBool(
        compileValue(program, atom.expression, {
          scope,
          primed: unprimed,
          variables,
          isNext: false,
          stateFunctions,
        }),
      );
      return { stateFunctions, emit: () => holds.emit() };
    }
    const frame = { scope, primed: successor, variables, isNext: false, stateFunctions };
    if (atom.kind === "Enabled") {
      const angle = atom.step.kind === "AngleAction" ? atom.step : undefined;
      const action = angle?.action ?? atom.step;
      const step = compileStep(
        program,
        [{ expression: action, scope, inlining: [] }],
        getEnabledPrimed(program),
        "Enabled",
      );
      const names = [...successor, ...program.enabledTypes.map(() => getName(program, "n"))];
      // TLC fails to evaluate a subscript that reads a variable the step leaves unassigned.
      const assigned = names.map((name) => `(${name} ?? H.deopt())`);
      const unchanged =
        angle && compileUnchanged(program, angle.subscript, { ...frame, primed: assigned });
      return {
        stateFunctions,
        emit: () => {
          if (!unchanged) return getEnabledCode(step);
          const tuple = getName(program, "t");
          const changed = `!(${unchanged.emit()})`;
          return getEnabledCode(
            step,
            `(${tuple}) => { ${getReads(changed, names, tuple)} return ${changed}; }`,
          );
        },
      };
    }
    const unchanged = atom.subscript && compileUnchanged(program, atom.subscript, frame);
    const isNext =
      atom.scope === check.scope &&
      atom.expression.kind === "Identifier" &&
      check.next.kind === "Identifier" &&
      atom.expression.name === check.next.name &&
      !isExpressionImpure([check.next], program.environment, "any") &&
      !isExpressionImpure([check.next], program.environment, "replayed");
    if (unchanged && isNext) return { stateFunctions, emit: () => `!(${unchanged.emit()})` };
    const action = expectBool(compileValue(program, atom.expression, frame));
    return {
      stateFunctions,
      emit: () => (unchanged ? `!(${unchanged.emit()}) && (${action.emit()})` : action.emit()),
    };
  };
  const boundValues = temporalAtoms.map((atom) => getBoundValues(program, atom.scope));
  const groups = getLiveGroups(temporalAtoms, boundValues, check.scope)
    .map((members) => members.filter((member) => !stepPositions.includes(member)))
    .filter((members) => members.length > 0);
  const stepAtoms = stepPositions.map((position) =>
    compileAtom(
      temporalAtoms[position],
      getCheckScope(program, temporalAtoms[position].scope),
      stepFunctions,
    ),
  );
  const templates = groups.map((members) => {
    const bound = boundValues[members[0]];
    const parameters = new Map<number, LiveParameter>();
    for (let index = 0; index < bound.length; index++) {
      const item = bound[index];

      const value = item.value;
      if (
        value !== undefined &&
        members.some((member) => boundValues[member][index].value !== value)
      ) {
        parameters.set(index, compileParameter(program, value));
      }
    }
    const holds = compileAtom(temporalAtoms[members[0]], getAtomScope(program, bound, parameters));
    for (const member of members.slice(1)) {
      for (const [index, parameter] of parameters) {
        const value = boundValues[member][index].value;
        if (value === undefined) throw UNSUPPORTED;
        unify(parameter.compiled.type, getConstantType(program, value));
      }
    }
    return { holds, parameters };
  });
  const liveChanges = actions
    ? temporalAtoms.map((atom) => {
        if (atom.kind !== "Action" || !atom.subscript) return () => "true";
        const unchanged = compileUnchanged(program, atom.subscript, {
          scope: getCheckScope(program, atom.scope),
          primed: successor,
          variables: getVariableCodes(program),
          isNext: false,
        });
        return () => `!(${unchanged.emit()})`;
      })
    : [];
  for (const type of program.variableTypes) closeType(type);
  for (const type of program.enabledTypes) closeType(type);
  const liveBindings: LiveBinding[] = [];
  for (let index = 0; index < stepPositions.length; index++) {
    const position = stepPositions[index];

    liveBindings[position] = { template: templates.length + index, bound: [] };
  }
  for (let template = 0; template < groups.length; template++) {
    const members = groups[template];
    {
      for (const member of members) {
        liveBindings[member] = {
          template,
          bound: [...templates[template].parameters].map((entry) => {
            const value = boundValues[member][entry[0]].value;
            if (value === undefined) throw UNSUPPORTED;
            return entry[1].getPlain(value);
          }),
        };
      }
    }
  }
  const parameters = program.variableTypes.map((_value, index) => `v${index}`);
  // V8's interpreter destructures an array through its iterator, so unpack only what a body names.
  const getReads = (body: string, names: string[], source: string) => {
    const used = new Set(body.match(/\b[nv]\d+\b/g));
    const reads = names.flatMap((name, index) =>
      used.has(name) ? [`${name} = ${source}[${index}]`] : [],
    );
    return reads.length === 0 ? "" : `const ${reads.join(", ")};`;
  };
  const unpack = (body: string) => getReads(body, parameters, "state");
  const getStep = (body: string) => `${unpack(body)} ${getReads(body, successor, "next")} ${body}`;
  const getUnchanged = (body: string, hasParentVar?: string, isUnpacked?: boolean) => {
    const reads = new Set(
      [...body.matchAll(/\bv(\d+)\b/g)]
        .map((match) => Number(match[1]))
        .filter((index) => index < program.variableTypes.length),
    );
    const parentCheck = hasParentVar ?? "parent !== undefined";
    return /\b(state|parent|J)\b/.test(body)
      ? undefined
      : `${parentCheck}${[...reads].map((index) => ` && ${isUnpacked ? `v${index}` : `state[${index}]`} === parent[${index}]`).join("")}`;
  };
  const unwrapIife = (expression: string): string | undefined => {
    if (!expression.startsWith("(() => {") || !expression.endsWith("})()")) return undefined;
    let depth = 0;
    let inString: string | undefined;
    for (let pos = 7; pos < expression.length - 3; pos++) {
      const ch = expression[pos];
      if (inString !== undefined) {
        if (ch === "\\") pos++;
        else if (ch === inString) inString = undefined;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inString = ch;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) return pos === expression.length - 4 ? expression.slice(8, -4) : undefined;
      }
    }
    return undefined;
  };
  const getStatePredicate = (conjuncts: Compiled[]) => {
    const bodies = conjuncts.map((conjunct) => conjunct.emit());
    const joined = bodies.join(" ");
    const unchanged = getUnchanged(joined);
    if (bodies.length === 1) {
      const guard = unchanged === undefined ? "" : `if (${unchanged}) return true;`;
      const body = bodies[0];
      const unwrapped = unwrapIife(body);
      return unwrapped !== undefined
        ? `(state, parent) => { ${guard} ${unpack(unwrapped)} ${unwrapped} }`
        : `(state, parent) => { ${guard} ${unpack(body)} return ${body}; }`;
    }
    const unpacked = unpack(joined);
    const guard =
      unchanged === undefined
        ? ""
        : `const _hp = parent !== undefined; if (${getUnchanged(joined, "_hp", true)}) return true;`;
    const body = bodies
      .map((inner) => {
        const kept = getUnchanged(inner, unchanged !== undefined ? "_hp" : undefined, true);
        return kept === undefined ? `(${inner})` : `(${kept} || (${inner}))`;
      })
      .join(" && ");
    return `(state, parent) => { ${unpacked} ${guard} return ${body}; }`;
  };
  const codec: Codec = {
    plains: program.plains,
    functions: [],
    names: program.names,
    writers: new Map(),
    readers: new Map(),
    keyWriters: [new Map(), new Map()],
  };
  const writers = program.variableTypes.map((type, index) => getWriter(codec, type, `v${index}`));
  const readers = program.variableTypes.map((type) => getReader(codec, type));
  let isStateSliceUsed = false;
  const stateWriterCode = program.variableTypes
    .map((type, index) => {
      const isSmall = !hasVariableSize(type) && getFixedSize(type) <= MAXIMUM_WRITTEN_SIZE;
      if (
        isSmall ||
        isMaskType(codec, resolveType(type)) ||
        isPackedFnType(codec, resolveType(type))
      )
        return writers[index];
      isStateSliceUsed = true;
      const from = `X[${index}]`;
      const target = `X[${index + 1}]`;
      return `if (v${index} === E[${index}]) { t = ${target} - ${from}; if (n + t + ${RESERVED_BYTES} > d.length) { W.size = n; H.addPage(W); d = W.data; n = W.size; } for (let k = ${from}; k < ${target}; k++) d[n++] = Y[k]; } else { ${writers[index]} }`;
    })
    .join(" ");
  const getInlineScalar = (type: Type, value: string): string | undefined => {
    const resolved = resolveType(type);
    if (resolved.kind === "Bool") return `(${value} ? 1 : 0)`;
    if (resolved.kind === "Opt") return `((t = ${value}) === false ? 0 : t === true ? 1 : t + 2)`;
    if (
      resolved.kind === "Int" ||
      resolved.kind === "Str" ||
      isMaskType(codec, resolved) ||
      isPackedFnType(codec, resolved)
    )
      return value;
    return undefined;
  };
  const isIntLikeType = (type: Type) => {
    const resolved = resolveType(type);
    return (
      resolved.kind === "Int" ||
      resolved.kind === "Str" ||
      isMaskType(codec, resolved) ||
      isPackedFnType(codec, resolved)
    );
  };
  const isIntArrayType = (resolved: Type): boolean => {
    if (resolved.kind === "Fn" && !isPackedFnType(codec, resolved)) {
      return isIntLikeType(resolved.range);
    }
    if (resolved.kind === "Seq") return isIntLikeType(resolved.element);
    if (resolved.kind === "Set" && !isMaskType(codec, resolved)) {
      return isIntLikeType(resolved.element);
    }
    if (resolved.kind === "Tup" && isFixedTuple(resolved) && !resolved.isNullable) {
      return resolved.elements.every(isIntLikeType);
    }
    if (resolved.kind === "Rec" && !isRecursive(resolved)) {
      return resolved.shapes.every((shape) =>
        shape.every((field) => isIntLikeType(getFieldType(resolved, field))),
      );
    }
    return false;
  };
  const getDirectHashHelper = (resolved: Type): string | undefined => {
    if (
      resolved.kind === "Fn" &&
      !isPackedFnType(codec, resolved) &&
      resolveType(resolved.range).kind === "Bool"
    ) {
      return "hashBoolArray";
    }
    if (
      (resolved.kind === "Seq" || (resolved.kind === "Set" && !isMaskType(codec, resolved))) &&
      resolveType(resolved.element).kind === "Bool"
    ) {
      return "hashBoolArray";
    }
    if (isIntArrayType(resolved)) return "hashIntArray";
    if (
      (resolved.kind === "Seq" || (resolved.kind === "Set" && !isMaskType(codec, resolved))) &&
      isIntArrayType(resolveType(resolved.element))
    ) {
      return "hashIntMatrix";
    }
    if (
      resolved.kind === "Fn" &&
      !isPackedFnType(codec, resolved) &&
      isIntArrayType(resolveType(resolved.range))
    ) {
      return "hashIntMatrix";
    }
    return undefined;
  };
  let isHashUsingArena = false;
  const allInlineScalars = program.variableTypes.map((type, index) =>
    getInlineScalar(type, `v${index}`),
  );
  const isAllScalarHash =
    allInlineScalars.length > 0 &&
    allInlineScalars.every((item): item is string => item !== undefined);
  const hashInitCode = isAllScalarHash
    ? "let a = -2128831035, b = -1756908916;"
    : "let a = 0, b = 0;";
  const hashWriterCode = isAllScalarHash
    ? allInlineScalars.length === 1
      ? `{ const w0 = ${allInlineScalars[0]}; a = Math.imul(a ^ w0, 0x85ebca6b); a ^= a >>> 16; b = Math.imul(b ^ ((w0 + 0x9e3779b9) | 0), 0x27d4eb2d); b ^= b >>> 15; a = Math.imul(a ^ b, 0xc2b2ae35); a ^= a >>> 16; b = Math.imul(b ^ a, 0x165667b1); b ^= b >>> 15; }`
      : `${allInlineScalars
          .map((scalar, index) => {
            if ((index & 1) === 0) {
              return index === 0
                ? `a = Math.imul(a ^ (${scalar}), 0x85ebca6b);`
                : `a = Math.imul(((a << 13) | (a >>> 19)) ^ (${scalar}), 0x85ebca6b);`;
            }
            return index === 1
              ? `b = Math.imul(b ^ (${scalar}), 0x27d4eb2d);`
              : `b = Math.imul(((b << 15) | (b >>> 17)) ^ (${scalar}), 0x27d4eb2d);`;
          })
          .join(
            " ",
          )} a ^= a >>> 16; b ^= b >>> 15; a = Math.imul(a ^ b, 0xc2b2ae35); a ^= a >>> 16; b = Math.imul(b ^ a, 0x165667b1); b ^= b >>> 15;`
    : writers
        .map((writer, index) => {
          const firstSeed = mixHash(0x811c9dc5 ^ index);
          const secondSeed = mixHash(0x9747b28c ^ index);
          const scalar = allInlineScalars[index];
          if (scalar !== undefined) {
            const word = getName(program, "w");
            return `{ const ${word} = ${scalar}; t = Math.imul(${word} ^ ${firstSeed}, 0x85ebca6b); t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35); a = (a + (t ^ (t >>> 16))) | 0; t = Math.imul(${word} ^ ${secondSeed}, 0x27d4eb2d); t = Math.imul(t ^ (t >>> 15), 0x165667b1); b = (b + (t ^ (t >>> 16))) | 0; }`;
          }
          const resolved = resolveType(program.variableTypes[index]);
          isStateSliceUsed = true;
          if (
            resolved.kind === "Rec" &&
            resolved.shapes.length === 1 &&
            !isRecursive(resolved) &&
            resolved.shapes[0].length <= 16
          ) {
            const shape = resolved.shapes[0];
            const fields: string[] = [];
            let isAllScalar = true;
            for (let fieldIndex = 0; fieldIndex < shape.length; fieldIndex++) {
              const item = getInlineScalar(
                getFieldType(resolved, shape[fieldIndex]),
                `v${index}[${fieldIndex}]`,
              );
              if (item === undefined) {
                isAllScalar = false;
                break;
              }
              fields.push(item);
            }
            if (isAllScalar) {
              const firstHash = getName(program, "h");
              const secondHash = getName(program, "k");
              const word = getName(program, "w");
              const steps = fields
                .map(
                  (item) =>
                    `${word} = ${item}; t = Math.imul(${word}, 0xcc9e2d51); ${firstHash} ^= Math.imul((t << 15) | (t >>> 17), 0x1b873593); ${firstHash} = (Math.imul((${firstHash} << 13) | (${firstHash} >>> 19), 5) + 0xe6546b64) | 0; t = Math.imul(${word}, 0x85ebca77); ${secondHash} ^= Math.imul((t << 13) | (t >>> 19), 0xc2b2ae3d); ${secondHash} = (Math.imul((${secondHash} << 17) | (${secondHash} >>> 15), 9) + 0x27d4eb2f) | 0;`,
                )
                .join(" ");
              const mix = `let ${firstHash} = ${firstSeed}, ${secondHash} = ${secondSeed}, ${word} = 0; ${steps} ${firstHash} = Math.imul(${firstHash} ^ (${firstHash} >>> 16), 0x85ebca6b); ${firstHash} = Math.imul(${firstHash} ^ (${firstHash} >>> 13), 0xc2b2ae35); ${firstHash} ^= ${firstHash} >>> 16; ${secondHash} = Math.imul(${secondHash} ^ (${secondHash} >>> 16), 0x85ebca6b); ${secondHash} = Math.imul(${secondHash} ^ (${secondHash} >>> 13), 0xc2b2ae35); ${secondHash} ^= ${secondHash} >>> 16;`;
              return `if (v${index} === E[${index}]) { if (N[${index}] !== e) { ${mix} O[${2 * index}] = ${firstHash}; O[${2 * index + 1}] = ${secondHash}; N[${index}] = e; } a = (a + O[${2 * index}]) | 0; b = (b + O[${2 * index + 1}]) | 0; } else { ${mix} a = (a + ${firstHash}) | 0; b = (b + ${secondHash}) | 0; }`;
            }
          }
          const directHashHelper = getDirectHashHelper(resolved);
          if (directHashHelper !== undefined) {
            const seeds = `${firstSeed}, ${secondSeed}`;
            return `if (v${index} === E[${index}]) { if (N[${index}] !== e) { H.${directHashHelper}(v${index}, ${seeds}, U); O[${2 * index}] = U[0]; O[${2 * index + 1}] = U[1]; N[${index}] = e; } a = (a + O[${2 * index}]) | 0; b = (b + O[${2 * index + 1}]) | 0; } else { H.${directHashHelper}(v${index}, ${seeds}, U); a = (a + U[0]) | 0; b = (b + U[1]) | 0; }`;
          }
          isHashUsingArena = true;
          const start = getName(program, "s");
          const seeds = `${firstSeed}, ${secondSeed}`;
          return `if (v${index} === E[${index}]) { if (N[${index}] !== e) { H.hashBytes(Y, X[${index}], X[${index + 1}], ${seeds}, U); O[${2 * index}] = U[0]; O[${2 * index + 1}] = U[1]; N[${index}] = e; } a = (a + O[${2 * index}]) | 0; b = (b + O[${2 * index + 1}]) | 0; } else { const ${start} = n - W.start; ${writer} H.hashBytes(d, W.start + ${start}, n, ${seeds}, U); a = (a + U[0]) | 0; b = (b + U[1]) | 0; }`;
        })
        .join(" ");
  const images = check.symmetry ?? [];
  const isSymmetricKey = images.length > 0 && !check.view;
  const getKeyCost = (index: number) =>
    !isPermutable(images, program.variableTypes[index])
      ? Infinity
      : (hasVariableSize(program.variableTypes[index]) ? MAXIMUM_INTEGER : 0) +
        getFixedSize(program.variableTypes[index]);
  const keyOrder = check.view
    ? [...new Set(getProjectedVariables(program, check.view, new Map()))]
    : program.variableTypes
        .map((_value, index) => index)
        .sort((left, right) => getKeyCost(left) - getKeyCost(right));
  const getKeyWriters = (isInnerPermuted: boolean) =>
    keyOrder.map((index) =>
      getKeyWriter(
        program,
        codec,
        images,
        program.variableTypes[index],
        `v${index}`,
        isInnerPermuted,
      ),
    );
  const keyWriters = isSymmetricKey
    ? getKeyWriters(false)
    : keyOrder.map((index) => writers[index]);
  const sites = { count: 0 };
  const signatures = isSymmetricKey
    ? program.variableTypes.map((type, index) =>
        getSignatureCode(program, sites, type, `v${index}`),
      )
    : [];
  const imageWriters = (isSymmetricKey ? getKeyWriters(true) : []).map(
    (writer) =>
      `{ const b = n - W.start - m; ${writer} if (c === 0) { c = H.compareBytes(d, W.start + m + b, n, d, W.start + b); if (c > 0) continue images; } }`,
  );
  const smallest = program.variableTypes.map(() => getName(program, "u"));
  const viewWriters = keyOrder.map((index) =>
    getWriter(codec, program.variableTypes[index], smallest[index]),
  );
  const pending = program.variableTypes.map(() => getName(program, "g"));
  const built = getName(program, "b");
  const imageComparisons = (images.length === 0 ? [] : check.variableOrder).map((index) => {
    const type = program.variableTypes[index];
    const permute = getPermuteCode(program, images, type, `v${index}`);
    const build = permute
      ? `if (${pending[index]} !== -1) { const G = ${pending[index]}; const P = A[G]; ${smallest[index]} = ${permute}; ${pending[index]} = -1; }`
      : "";
    const isBuilt = permute !== undefined && !isComparedInPlace(program, images, resolveType(type));
    const keyed = isBuilt ? getKeyedImage(program, type) : undefined;
    const isKeyed = keyed && getName(program, "x");
    const builtComparison = getCompareCode(
      program,
      type,
      `(${built} = ${permute})`,
      smallest[index],
    );
    const comparison = isBuilt
      ? keyed
        ? `${isKeyed} ? ${keyed.compare}(v${index}, P, ${pending[index]}) : ${builtComparison}`
        : builtComparison
      : getImageCompareCode(program, images, type, `v${index}`, smallest[index]);
    const choose = isBuilt
      ? keyed
        ? `if (${isKeyed}) { ${pending[index]} = G; ${keyed.take}(G); } else ${smallest[index]} = ${built};`
        : `${smallest[index]} = ${built};`
      : permute
        ? `${pending[index]} = G;`
        : "";
    return {
      comparison,
      build,
      buildBeforeCompare: keyed ? `if (!${isKeyed}) { ${build} }` : build,
      choose,
      note: permute ? `${pending[index]} = G;` : "",
      prepare: keyed ? `const ${isKeyed} = ${keyed.prepare}(v${index});` : "",
    };
  });
  const smallestCode = `${smallest.map((name, index) => `${name} = v${index}; ${pending[index]} = -1;`).join(" ")}
      ${imageComparisons.map((item) => item.prepare).join(" ")}
      let ${built};
      images: for (let G = 0; G < A.length; G++) {
        const P = A[G];
        let c = 0;
        let k = -1;
        compare: { ${imageComparisons.map((item, position) => `${item.buildBeforeCompare} c = ${item.comparison}; if (c > 0) continue images; if (c < 0) { k = ${position}; ${item.choose} break compare; }`).join(" ")} }
        switch (k) { ${imageComparisons.map((_value, position) => `case ${position}: ${imageComparisons[position + 1]?.note ?? ""}`).join(" ")} }
      }
      ${imageComparisons.map((item) => item.build).join(" ")}`;
  const viewKeyCode = `${smallestCode} ${viewWriters.join(" ")}`;
  const symmetricKeyCode = `Z.fill(0);
      ${signatures.join(" ")}
      let F = 0;
      let ties = 0;
      if (M) {
        ties = H.findSmallestImages(Z, M, T);
        F = M.first;
      } else {
        for (let G = 1; G < Q.length; G++) {
          const c = H.compareSignatures(Z, Q[G], Q[F]);
          if (c < 0) { F = G; ties = 0; }
          if (c <= 0) T[ties++] = G - 1;
        }
      }
      if (F === 0) { ${keyWriters.join(" ")} }
      let m = n - W.start;
      images: for (let tie = 0; tie < ties; tie++) {
        const G = T[tie];
        const P = A[G];
        let c = m === 0 && F > 0 ? -1 : 0;
        n = W.start + m;
        if (n + ${RESERVED_BYTES} > d.length) { W.size = n; H.addPage(W); d = W.data; n = W.size; }
        ${imageWriters.join(" ")}
        if (c < 0) { d.copyWithin(W.start, W.start + m, n); m = n - W.start - m; }
      }
      n = W.start + m;`;
  const isAllScalarWords =
    program.variableTypes.length > 0 &&
    !isStateSliceUsed &&
    program.variableTypes.every((type) => isIntLikeType(type) || resolveType(type).kind === "Bool");
  const scalarWordBytes = program.variableTypes.length * 4;
  const isScalarEmit = isAllScalarWords && program.variableTypes.length <= 8 && !isHashUsingArena;
  program.isScalarEmit = isScalarEmit;
  const scalarParams = program.variableTypes.map((_type, index) => `v${index}`).join(", ");
  const scalarToS0 = program.variableTypes
    .map((_type, index) => `S0[${index}] = v${index};`)
    .join(" ");
  const scalarArenaWrite = (arenaVar: string) =>
    `if (${arenaVar}.size + ${scalarWordBytes} > ${arenaVar}.data.length) H.addPage(${arenaVar}); const _w = ${arenaVar}.words; const _n = ${arenaVar}.size >>> 2; ${program.variableTypes
      .map((type, index) => {
        const expression = resolveType(type).kind === "Bool" ? `(v${index} ? 1 : 0)` : `v${index}`;
        return `_w[_n + ${index}] = ${expression};`;
      })
      .join(" ")} ${arenaVar}.size = (_n + ${program.variableTypes.length}) << 2;`;
  const scalarBytesWrite = `while (_bytes.size + ${scalarWordBytes} > _bytes.data.length) _growBytes(_bytes); if (_bytes.data !== _wld) { _wld = _bytes.data; _wlw = new Int32Array(_wld.buffer, _wld.byteOffset, _wld.byteLength >>> 2); } const _start = _bytes.size; const _n = _start >>> 2; ${program.variableTypes
    .map((type, index) => {
      const expression = resolveType(type).kind === "Bool" ? `(v${index} ? 1 : 0)` : `v${index}`;
      return `_wlw[_n + ${index}] = ${expression};`;
    })
    .join(" ")} _bytes.size = (_n + ${program.variableTypes.length}) << 2;`;
  const scalarDecodeExpr = (index: number) =>
    resolveType(program.variableTypes[index]).kind === "Bool"
      ? `(_lw[_i + ${index}] !== 0)`
      : `_lw[_i + ${index}]`;
  const initCode = init?.();
  const stepCode = next.map((step, position) => `{ C[0] = ${position}; ${step()} }`).join(" ");
  const nextCode = `${getDeclarations(nextFunctions.names)} ${stepCode}`;
  const invariantCodes = invariants.map(getStatePredicate);
  const constraintCodes = constraints.map(getStatePredicate);
  const liveStep = getName(program, "s");
  const liveAtomCodes = [
    ...templates.map((template) => {
      const names = [...template.parameters.values()].map((parameter) => parameter.code);
      const body = getStep(
        `${getDeclarations(getStateFunctionNames(template.holds.stateFunctions))} return ${template.holds.emit()};`,
      );
      return names.length === 0
        ? `(state, next) => { ${body} }`
        : `(state, next, bound) => { ${names.map((name, index) => `const ${name} = bound[${index}];`).join(" ")} ${body} }`;
    }),
    ...stepPositions.map(
      (position) =>
        `(state, next) => { const results = new Int8Array(${temporalAtoms.length}); ${liveStep}(state, next, results); return results[${position}] === 1; }`,
    ),
  ];
  const liveStepCode = `(state, next, results) => { ${getStep(`${getDeclarations(getStateFunctionNames(stepFunctions))} ${stepPositions.map((position, index) => `results[${position}] = (${stepAtoms[index].emit()}) ? 1 : 0;`).join(" ")}`)} }`;
  const liveChangeCodes = liveChanges.map(
    (change) => `(state, next) => { ${getStep(`return ${change()};`)} }`,
  );
  const actionConstraintCodes = actionConstraints.map(
    (constraint) =>
      `(state, next) => { ${getStep(`${getDeclarations(getStateFunctionNames(constraint.frame.stateFunctions))} return ${constraint.action.emit()};`)} }`,
  );
  const getActionPropertyCode = (declarations: string, step: string) =>
    `(state) => { ${unpack(`${declarations} ${step}`)} ${declarations} return (next) => { ${getReads(step, successor, "next")} ${step} }; }`;
  const actionPropertyCode =
    actionProperties.length === 0
      ? "undefined"
      : getActionPropertyCode(
          getDeclarations(propertyFunctions[0].names),
          `${getDeclarations([...propertyFunctions[1].names, ...actionProperties.flatMap((property) => property.names)])} return ${actionProperties.map((property) => `((${property.action.emit()}) || (${property.unchanged.emit()}))`).join(" && ")};`,
        );
  const keyCode = check.view && images.length > 0 ? viewKeyCode : symmetricKeyCode;
  const isDecodeInPlace = check.liveness === undefined;
  const hasWorkers = check.workers > 1 && check.liveness === undefined;
  const isFastWorkerEmit = !isHashUsingArena && !/\bW\b/.test(stateWriterCode);
  const decodeBody = isAllScalarWords
    ? `if (d !== _ld) { _ld = d; _lw = new Int32Array(_ld.buffer, _ld.byteOffset, _ld.byteLength >>> 2); } const _i = i >>> 2; ${
        isDecodeInPlace
          ? `${program.variableTypes.map((_type, index) => `E[${index}] = ${scalarDecodeExpr(index)};`).join(" ")} cursor.position = (_i + ${program.variableTypes.length}) << 2; return E;`
          : `const out = [${program.variableTypes.map((_type, index) => scalarDecodeExpr(index)).join(", ")}]; cursor.position = (_i + ${program.variableTypes.length}) << 2; return out;`
      }`
    : isStateSliceUsed
      ? `Y = d; e++; X[0] = i; ${readers.map((reader, index) => `const value${index} = ${reader}; X[${index + 1}] = i;`).join(" ")} cursor.position = (i + 3) & ~3; ${
          isDecodeInPlace
            ? `${readers.map((_value, index) => `E[${index}] = value${index};`).join(" ")} return E;`
            : `E = [${readers.map((_value, index) => `value${index}`).join(", ")}]; return E;`
        }`
      : isDecodeInPlace
        ? `${readers.map((reader, index) => `E[${index}] = ${reader};`).join(" ")} cursor.position = (i + 3) & ~3; return E;`
        : `const out = [${readers.join(", ")}]; cursor.position = (i + 3) & ~3; return out;`;
  const buildWorkerEmitBody = (isScalar: boolean) => `
      const _sent = _ctx.sent;
      const _records = _ctx.records;
      const _bytes = _ctx.bytes;
      const _growSent = _ctx.growSent;
      const _growRecords = _ctx.growRecords;
      const _growBytes = _ctx.growBytes;
      ${invariantCodes.length === 1 ? "const _inv0 = _invs[0];" : invariantCodes.length === 2 ? "const _inv0 = _invs[0], _inv1 = _invs[1];" : ""}
      const _emit = (${isScalar ? `${scalarParams}, isUnchanged` : "state, isUnchanged"}) => {
        if (_ctx.isFailed) return;
        _ctx.successors++;
        if (isUnchanged) return;
        ${isScalar ? "" : unpack(`${hashWriterCode} ${stateWriterCode}`)}
        ${hashInitCode}
        ${hashWriterCode}
        if ((a | b) === 0) {
          if (_sent.hasZero) return;
          _sent.hasZero = true;
        } else {
          const _ch = _ctx.coordHashes;
          if (_ch !== undefined && (a | b) !== 0) {
            const _cm = _ctx.coordMask;
            const _cm2 = (_cm << 1) | 1;
            for (let _cb = (a & _cm) << 1; ; _cb = (_cb + 2) & _cm2) {
              const _cl = _ch[_cb];
              const _chv = _ch[_cb + 1];
              if (_cl === a && _chv === b) return;
              if ((_cl | _chv) === 0) break;
            }
          }
          const _slots = _sent.slots;
          const _smask = _sent.mask;
          const _smask2 = (_smask << 1) | 1;
          for (let _sb = (a & _smask) << 1; ; _sb = (_sb + 2) & _smask2) {
            const _sl = _slots[_sb];
            const _sh = _slots[_sb + 1];
            if (_sl === a && _sh === b) return;
            if ((_sl | _sh) === 0) {
              _slots[_sb] = a;
              _slots[_sb + 1] = b;
              if (++_ctx.sentCount * 2 > _smask + 1) _growSent(_sent);
              break;
            }
          }
        }
        ${
          invariantCodes.length === 0
            ? ""
            : `${isScalar ? `${scalarToS0} const state = S0; ` : ""}${
                invariantCodes.length === 1
                  ? `if (!_inv0(state, _ctx.parent)) { _ctx.isFailed = true; return; }`
                  : invariantCodes.length === 2
                    ? `if (!_inv0(state, _ctx.parent) || !_inv1(state, _ctx.parent)) { _ctx.isFailed = true; return; }`
                    : `for (let _iv = 0; _iv < _invs.length; _iv++) { if (!_invs[_iv](state, _ctx.parent)) { _ctx.isFailed = true; return; } }`
              }`
        }
        ${
          isAllScalarWords
            ? `${scalarBytesWrite}
        if (_records.size + 3 > _records.data.length) _growRecords(_records);
        const _rec = _records.data;
        const _r = _records.size;
        _rec[_r] = ${scalarWordBytes};
        _rec[_r + 1] = a;
        _rec[_r + 2] = b;
        _records.size = _r + 3;`
            : `while (_bytes.size + ${RESERVED_BYTES} > _bytes.data.length) _growBytes(_bytes);
        d = _bytes.data;
        const _start = _bytes.size;
        n = _start;
        ${stateWriterCode}
        while ((n & 3) !== 0) d[n++] = 0;
        _bytes.size = n;
        if (_records.size + 3 > _records.data.length) _growRecords(_records);
        const _rec = _records.data;
        const _r = _records.size;
        _rec[_r] = n - _start;
        _rec[_r + 1] = a;
        _rec[_r + 2] = b;
        _records.size = _r + 3;`
        }
      };`;
  const workerEmitCode =
    !hasWorkers || !isFastWorkerEmit
      ? "undefined"
      : `(_ctx) => {${buildWorkerEmitBody(false)} return _emit; }`;
  const workerNextCode =
    !hasWorkers || !isFastWorkerEmit
      ? "undefined"
      : `(_ctx) => {${buildWorkerEmitBody(isScalarEmit)} const emit = _emit; return (state) => { ${unpack(nextCode)} ${nextCode} }; }`;
  const nextMethodCode = isScalarEmit
    ? `(state, _cb) => { ${unpack(nextCode)} const emit = (${scalarParams}, _u) => { ${scalarToS0} _cb(S0, _u); }; ${nextCode} }`
    : `(state, emit) => { ${unpack(nextCode)} ${nextCode} }`;
  const buildFastEmitBody = (isScalar: boolean) => `
      const _table = _ctx.table;
      const _arena = _ctx.keys;
      const _stats = _ctx.statistics;
      const _exp = _ctx.expansion;
      const _lvl = _ctx.level;
      ${invariantCodes.length > 0 ? "const _cur = _ctx.expanding; const _viol = _ctx.violations;" : ""}
      const _grow = _ctx.growTable;
      let _hashes = _table.hashes;
      let _mask = _table.mask;
      ${hasTableIndices ? "let _indices = _table.indices;" : "let _mask2 = (_mask << 1) | 1;"}
      let _threshold = (_mask + 1) >>> 1;
      ${invariantCodes.length === 1 ? "const _inv0 = _invs[0];" : invariantCodes.length === 2 ? "const _inv0 = _invs[0], _inv1 = _invs[1];" : ""}
      const _onNew = (${isScalar ? scalarParams : "state"}, _distinct) => {
        if (++_stats.distinct > _threshold) {
          _grow(_table);
          _hashes = _table.hashes;
          _mask = _table.mask;
          ${hasTableIndices ? "_indices = _table.indices;" : "_mask2 = (_mask << 1) | 1;"}
          _threshold = (_mask + 1) >>> 1;
        }
        _exp.newStates++;
        if (_lvl.depth >= _stats.depth) _stats.depth = _lvl.depth + 1;
        ${
          isAllScalarWords
            ? `${isScalar ? "" : unpack(scalarParams)} _arena.start = _arena.size; ${scalarArenaWrite("_arena")}`
            : `${isScalar ? "" : unpack(stateWriterCode)}
        W = _arena;
        _arena.start = _arena.size;
        if (_arena.size + ${RESERVED_BYTES} > _arena.data.length) H.addPage(_arena);
        d = _arena.data;
        n = _arena.size;
        ${stateWriterCode}
        while ((n & 3) !== 0) d[n++] = 0;
        _arena.size = n;`
        }
        ${
          invariantCodes.length === 0
            ? ""
            : `${isScalar ? `${scalarToS0} const state = S0; ` : ""}${
                invariantCodes.length === 1
                  ? `if (!_inv0(state, _cur.state)) _viol.push({ state: state.slice(), queued: _distinct - _cur.index - 1, composed: G[0] });`
                  : invariantCodes.length === 2
                    ? `if (!_inv0(state, _cur.state) || !_inv1(state, _cur.state)) _viol.push({ state: state.slice(), queued: _distinct - _cur.index - 1, composed: G[0] });`
                    : `for (let _iv = 0; _iv < _invs.length; _iv++) { if (!_invs[_iv](state, _cur.state)) { _viol.push({ state: state.slice(), queued: _distinct - _cur.index - 1, composed: G[0] }); break; } }`
              }`
        }
      };
      const _emit = (${isScalar ? `${scalarParams}, isUnchanged` : "state, isUnchanged"}) => {
        ${invariantCodes.length > 0 ? "if (_viol.length > 0) return;" : ""}
        _exp.successors++;
        _stats.generated++;
        if (isUnchanged) return;
        ${isScalar ? "" : unpack(hashWriterCode)}
        ${hashInitCode}
        ${hashWriterCode}
        if ((a | b) === 0) {
          if (_table.zeroIndex !== -1) return;
          const _distinct = _stats.distinct;
          _table.zeroIndex = _distinct;
          _onNew(${isScalar ? scalarParams : "state"}, _distinct);
          return;
        }
        ${
          hasTableIndices
            ? `for (let _slot = a & _mask; ; _slot = (_slot + 1) & _mask) {
          const _base = _slot << 1;
          const _storedLow = _hashes[_base];
          const _storedHigh = _hashes[_base + 1];
          if (_storedLow === a && _storedHigh === b) return;
          if ((_storedLow | _storedHigh) === 0) {
            const _distinct = _stats.distinct;
            _hashes[_base] = a;
            _hashes[_base + 1] = b;
            _indices[_slot] = _distinct;
            _onNew(${isScalar ? scalarParams : "state"}, _distinct);
            return;
          }
        }`
            : `for (let _base = (a & _mask) << 1; ; _base = (_base + 2) & _mask2) {
          const _storedLow = _hashes[_base];
          const _storedHigh = _hashes[_base + 1];
          if (_storedLow === a && _storedHigh === b) return;
          if ((_storedLow | _storedHigh) === 0) {
            const _distinct = _stats.distinct;
            _hashes[_base] = a;
            _hashes[_base + 1] = b;
            _onNew(${isScalar ? scalarParams : "state"}, _distinct);
            return;
          }
        }`
        }
      };`;
  const preamble = `let d, n, i, t, W, Y, _ld, _lw, _wld, _wlw, E = new Array(${program.variableTypes.length}), e = 0;
  const S0 = new Array(${program.variableTypes.length});
  const U = new Int32Array(2);
  const O = new Int32Array(${2 * program.variableTypes.length});
  const N = new Int32Array(${program.variableTypes.length});
  const C = new Int32Array(1);
  const G = new Int32Array(1);
  let ${smallest.join(", ")}, ${pending.join(", ")};
  const X = new Int32Array(${program.variableTypes.length + 1});
  const T = new Int32Array(Q.length);
  const V = new Int32Array(R.length);
  const rv = (first) => { let zigzag = first & 127; let shift = 7; let byte; do { byte = d[i++]; zigzag |= (byte & 127) << shift; shift += 7; } while (byte >= 128); return (zigzag >>> 1) ^ -(zigzag & 1); };
  ${codec.functions.join("\n")}
  ${program.comparers.functions.join("\n")}
  const _invs = [${invariantCodes.join(", ")}];`;
  const source = `${preamble}
  const ${liveStep} = ${liveStepCode};
  return {
    init: ${initCode === undefined ? "undefined" : `(emit) => { ${initCode} }`},
    next: ${nextMethodCode},
    invariants: _invs,
    actionProperties: ${actionPropertyCode},
    liveAtoms: [${liveAtomCodes.join(", ")}],
    liveStep: ${liveStep},
    liveChanges: [${liveChangeCodes.join(", ")}],
    taken: C,
    composed: G,
    constraints: [${constraintCodes.join(", ")}],
    actionConstraints: [${actionConstraintCodes.join(", ")}],
    encode: (state, arena) => {
      ${unpack(isAllScalarWords ? scalarParams : stateWriterCode)}
      ${
        isAllScalarWords
          ? `arena.start = arena.size; ${scalarArenaWrite("arena")}`
          : `W = arena;
      arena.start = arena.size;
      if (arena.size + ${RESERVED_BYTES} > arena.data.length) H.addPage(arena);
      d = arena.data;
      n = arena.size;
      ${stateWriterCode}
      while ((n & 3) !== 0) d[n++] = 0;
      arena.size = n;`
      }
    },
    hash: (state, arena, hash) => {
      ${unpack(hashWriterCode)}
      ${
        isHashUsingArena
          ? `W = arena; arena.start = arena.size; if (arena.size + ${RESERVED_BYTES} > arena.data.length) H.addPage(arena); d = arena.data; n = arena.size;`
          : ""
      }
      ${hashInitCode}
      ${hashWriterCode}
      ${isHashUsingArena ? "arena.size = arena.start;" : ""}
      hash[0] = a;
      hash[1] = b;
    },
    createFastEmit: ${isHashUsingArena ? "undefined" : `(_ctx) => {${buildFastEmitBody(false)} return _emit; }`},
    createFastNext: ${isHashUsingArena ? "undefined" : `(_ctx) => {${buildFastEmitBody(isScalarEmit)} const emit = _emit; return (state) => { ${unpack(nextCode)} ${nextCode} }; }`},
    decode: (cursor) => {
      d = cursor.data;
      i = cursor.position;
      ${decodeBody}
    },
    writeKey: (state, arena) => {
      ${unpack(keyCode)}
      W = arena;
      arena.start = arena.size;
      if (arena.size + ${RESERVED_BYTES} > arena.data.length) H.addPage(arena);
      d = arena.data;
      n = arena.size;
      ${keyCode}
      while ((n & 3) !== 0) d[n++] = 0;
      arena.size = n;
    },
    represent: (state) => {
      ${unpack(smallestCode)}
      ${smallestCode}
      return [${smallest.join(", ")}];
    },
  };`;
  const isMinimalWorker =
    isFastWorkerEmit &&
    images.length === 0 &&
    check.view === undefined &&
    constraintCodes.length === 0 &&
    actionConstraintCodes.length === 0 &&
    actionProperties.length === 0;
  const workerSource = !hasWorkers
    ? undefined
    : isMinimalWorker
      ? `${preamble}
  return {
    next: ${nextMethodCode},
    invariants: _invs,
    actionProperties: undefined,
    taken: C,
    composed: G,
    constraints: [],
    actionConstraints: [],
    createWorkerEmit: ${workerEmitCode},
    createWorkerNext: ${workerNextCode},
    decode: (cursor) => {
      d = cursor.data;
      i = cursor.position;
      ${decodeBody}
    },
  };`
      : `${preamble}
  return {
    next: ${nextMethodCode},
    invariants: _invs,
    actionProperties: ${actionPropertyCode},
    taken: C,
    composed: G,
    constraints: [${constraintCodes.join(", ")}],
    actionConstraints: [${actionConstraintCodes.join(", ")}],
    encode: (state, arena) => {
      ${unpack(isAllScalarWords ? scalarParams : stateWriterCode)}
      ${
        isAllScalarWords
          ? `arena.start = arena.size; ${scalarArenaWrite("arena")}`
          : `W = arena;
      arena.start = arena.size;
      if (arena.size + ${RESERVED_BYTES} > arena.data.length) H.addPage(arena);
      d = arena.data;
      n = arena.size;
      ${stateWriterCode}
      while ((n & 3) !== 0) d[n++] = 0;
      arena.size = n;`
      }
    },
    hash: (state, arena, hash) => {
      ${unpack(hashWriterCode)}
      ${
        isHashUsingArena
          ? `W = arena; arena.start = arena.size; if (arena.size + ${RESERVED_BYTES} > arena.data.length) H.addPage(arena); d = arena.data; n = arena.size;`
          : ""
      }
      ${hashInitCode}
      ${hashWriterCode}
      ${isHashUsingArena ? "arena.size = arena.start;" : ""}
      hash[0] = a;
      hash[1] = b;
    },
    createWorkerEmit: ${workerEmitCode},
    createWorkerNext: ${workerNextCode},
    decode: (cursor) => {
      d = cursor.data;
      i = cursor.position;
      ${decodeBody}
    },
    writeKey: (state, arena) => {
      ${unpack(keyCode)}
      W = arena;
      arena.start = arena.size;
      if (arena.size + ${RESERVED_BYTES} > arena.data.length) H.addPage(arena);
      d = arena.data;
      n = arena.size;
      ${keyCode}
      while ((n & 3) !== 0) d[n++] = 0;
      arena.size = n;
    },
    represent: (state) => {
      ${unpack(smallestCode)}
      ${smallestCode}
      return [${smallest.join(", ")}];
    },
  };`;
  const atoms = images.map((table) =>
    Int32Array.from(program.plains.values, (value, id) => {
      const image = typeof value === "object" ? table.get(value.name) : undefined;
      if (image === undefined) return id;
      const imageId = program.plains.ids.get(image);
      if (imageId === undefined) throw UNSUPPORTED;
      return imageId;
    }),
  );
  const moved = Int32Array.from(
    program.plains.values.flatMap((_value, id) =>
      atoms.some((table) => table[id] !== id) ? [id] : [],
    ),
  );
  const preimages = [
    moved,
    ...atoms.map((table) => moved.map((atom) => table.findIndex((image) => image === atom))),
  ];
  const code = { source, inputs: getCodeInputs(program, atoms, preimages) };
  return {
    ...runSource(code, program.level, program.plains.recPoolList),
    liveBindings,
    code,
    workerSource,
  };
};

const getCodeInputs = (
  program: Program,
  atoms: Int32Array[],
  preimages: Int32Array[],
): CodeInputs => {
  if (program.plains.isStrMaskUsed && program.plains.values.length > MASK_BITS) throw WIDE;
  const ranks = getRanks(program.plains.values);
  return {
    constants: program.constants,
    constantSets: program.constantSets,
    bitmaps: program.bitmaps,
    ranks,
    rankOrder: getRankOrder(ranks),
    indexes: program.indexes,
    lookups: program.lookups,
    atoms,
    preimages,
    valueCount: program.plains.values.length,
  };
};

const growTable = (table: StateTable) => {
  const oldHashes = table.hashes;
  const oldIndices = table.indices;
  const hasIndices = oldIndices.length > 0;
  const sharedHashes =
    table.sharedHashes !== undefined
      ? new Int32Array(new SharedArrayBuffer(oldHashes.byteLength * 2))
      : undefined;
  const hashes = sharedHashes ?? new Int32Array(oldHashes.length * 2);
  const indices = hasIndices ? new Int32Array(oldIndices.length * 2) : oldIndices;
  const mask = table.mask * 2 + 1;
  const mask2 = (mask << 1) | 1;
  table.hashes = hashes;
  table.sharedHashes = sharedHashes;
  table.indices = indices;
  table.mask = mask;
  if (!hasIndices) {
    for (let position = 0; position < oldHashes.length; position += 2) {
      const low = oldHashes[position];
      const high = oldHashes[position + 1];
      if (low === 0 && high === 0) continue;
      let base = (low & mask) << 1;
      while (hashes[base] !== 0 || hashes[base + 1] !== 0) base = (base + 2) & mask2;
      hashes[base] = low;
      hashes[base + 1] = high;
    }
    return;
  }
  for (let position = 0; position < oldHashes.length; position += 2) {
    const low = oldHashes[position];
    const high = oldHashes[position + 1];
    if (low === 0 && high === 0) continue;
    let slot = low & mask;
    while (hashes[slot << 1] !== 0 || hashes[(slot << 1) + 1] !== 0) slot = (slot + 1) & mask;
    const base = slot << 1;
    hashes[base] = low;
    hashes[base + 1] = high;
    indices[slot] = oldIndices[position >> 1];
  }
};

const createProgram = (
  environment: Environment,
  plains: Plains,
  variableTypes: Type[],
  enabledTypes: Type[],
  isRunOnce = false,
): Program => {
  typing.isSparse = plains.isSparse;
  typing.isVaried = plains.isVaried;
  return {
    environment,
    plains,
    constants: [],
    constantSets: [],
    bitmaps: [],
    comparers: { names: new Map(), equalities: new Map(), helpers: new Map(), functions: [] },
    permuters: new Map(),
    indexes: [],
    lookups: [],
    variableTypes,
    enabledTypes,
    names: { count: 0 },
    inlining: [],
    inlineCount: 0,
    recursions: new Map(),
    hoisted: new Map(),
    ways: new Map(),
    isGuessing: plains.isGuessed,
    level: { value: 1 },
    isRunOnce,
    intRanges: new Map(),
    isScalarEmit: false,
  };
};

const getRanks = (values: (string | ModelValue)[]) => {
  const ranks = new Int32Array(values.length);
  const ids = values
    .map((_value, id) => id)
    .sort((left, right) => compareAtoms(values[left], values[right]));
  for (let rank = 0; rank < ids.length; rank++) ranks[ids[rank]] = rank;
  return ranks;
};

const getRankOrder = (ranks: Int32Array) => {
  const order = new Int32Array(ranks.length);
  for (let id = 0; id < ranks.length; id++) order[ranks[id]] = id;
  return order;
};

const runPasses = <Result>(
  environment: Environment,
  pass: (plains: Plains) => Result,
): Result | undefined => {
  const runtime = environment.runtime;
  const warn = runtime.warn;
  runtime.warn = HELPERS.deopt;
  const run = (plains: Plains): Result => {
    try {
      return pass(plains);
    } catch (error) {
      const retry = (flags: Partial<Plains>) =>
        run({
          ...plains,
          ids: new Map(),
          values: [],
          recPools: new Map(),
          recPoolList: [],
          isInitCompiled: false,
          ...flags,
        });
      if (error === INIT) return retry({});
      if (error === FN_WIDE && plains.isPackedFnUsed) return retry({ isPackedFnUsed: false });
      if (error === REC_WIDE && plains.isRecMaskUsed) return retry({ isRecMaskUsed: false });
      if (error === WIDE && plains.isStrMaskUsed) return retry({ isStrMaskUsed: false });
      if (error === WIDE && plains.isMaskUsed) return retry({ isMaskUsed: false });
      if (error === SPARSE && !plains.isSparse) return retry({ isSparse: true });
      if (error === UNSUPPORTED && !plains.isTupled) return retry({ isTupled: true });
      if (error === UNSUPPORTED && !plains.isVaried) return retry({ isVaried: true });
      if (error === UNKNOWN && !plains.isGuessed) return retry({ isGuessed: true });
      throw error;
    }
  };
  try {
    return run({
      ids: new Map(),
      values: [],
      isMaskUsed: true,
      isStrMaskUsed: true,
      isRecMaskUsed: true,
      isPackedFnUsed: true,
      recPools: new Map(),
      recPoolList: [],
      isSparse: false,
      isTupled: false,
      isVaried: false,
      isGuessed: false,
      isInitCompiled: true,
    });
  } catch (error) {
    if (
      error === UNSUPPORTED ||
      error === UNKNOWN ||
      error === SPARSE ||
      error === DEOPT ||
      (error instanceof TlaError && !(error instanceof TlaStoreLimitError)) ||
      isStackOverflow(error) ||
      error instanceof EvalError
    ) {
      return undefined;
    }
    throw error;
  } finally {
    runtime.warn = warn;
  }
};

export const runTypedSearch = (
  environment: Environment,
  check: TypedCheck,
): TypedResult | TlaError | undefined => {
  const lazyFunctions = environment.startupValues.flatMap((value) =>
    typeof value === "object" && value.kind === "LazyFunction" && !value.enumerated ? [value] : [],
  );
  const workers =
    check.workers > 1 && check.liveness === undefined
      ? createTypedWorkers(check.workers)
      : undefined;
  try {
    const result = runPasses(environment, (plains) =>
      search(environment, check, plains, workers, lazyFunctions),
    );
    if (result !== undefined) return result;
  } finally {
    workers?.stop();
  }
  // The interpreter searches again from the start, where TLC hasn't enumerated a lazy function yet.
  for (const value of lazyFunctions) value.enumerated = undefined;
  return undefined;
};

const isCompiledConstant = (environment: Environment, expression: Expression) =>
  !isNonconstant(expression, environment) &&
  !isExpressionImpure([expression], environment, "any") &&
  !isExpressionImpure([expression], environment, "replayed") &&
  !hasReplayedConstant(environment) &&
  !hasReplayedStartupValue(environment);

const compileConstantExpression = (program: Program, expression: Expression) =>
  compileValue(program, expression, { scope: new Map(), primed: [], variables: [], isNext: false });

const runConstant = (program: Program, compiled: Compiled) => {
  const body = compiled.emit();
  const source = `let d, n, i, t, W, Y, E = [], e = 0;
  const U = new Int32Array(2);
  const C = new Int32Array(1);
  const T = new Int32Array(Q.length);
  const V = new Int32Array(R.length);
  ${program.comparers.functions.join("\n")}
  return ${body};`;
  return runSource<Plain>(
    { source, inputs: getCodeInputs(program, [], []) },
    program.level,
    program.plains.recPoolList,
  );
};

export const holdsTypedAssumption = (environment: Environment, expression: Expression): boolean =>
  isCompiledConstant(environment, expression) &&
  runPasses(environment, (plains): unknown => {
    const program = createProgram(environment, plains, [], [], true);
    return runConstant(program, expectBool(compileConstantExpression(program, expression)));
  }) === true;

export const enumerateTypedFilter = (
  environment: Environment,
  filter: Expression,
): SetValue | undefined => {
  if (!isCompiledConstant(environment, filter)) return undefined;
  const value = runPasses(environment, (plains) => {
    const program = createProgram(environment, plains, [], [], true);
    const compiled = compileConstantExpression(program, filter);
    return createValueReader(compiled.type, plains)(runConstant(program, compiled));
  });
  return typeof value === "object" && value.kind === "Set" ? value : undefined;
};

const CHUNK_STATES = 2048;
const WORKER_HANDOFF_CHUNK = 512;
const MAXIMUM_PENDING_CHUNKS = 4;
const MAXIMUM_UNMERGED_CHUNKS = 64;

const search = (
  environment: Environment,
  check: TypedCheck,
  plains: Plains,
  workers: TypedWorkers | undefined,
  lazyFunctions: LazyFunctionValue[],
): TypedResult | TlaError => {
  if ((check.symmetry?.length ?? 0) > 0 && plains.isPackedFnUsed) throw FN_WIDE;
  if ((check.symmetry?.length ?? 0) > 0 && plains.isRecMaskUsed) throw REC_WIDE;
  if ((check.symmetry?.length ?? 0) > 0 && plains.isStrMaskUsed) throw WIDE;
  // TLC's permute can swap a model value for one of another type, whose comparisons with the state's other values throw.
  for (const images of check.symmetry ?? []) {
    for (const [name, image] of images) {
      if (createModelValue(name).type !== image.type) throw UNSUPPORTED;
    }
  }
  const program = createProgram(
    environment,
    plains,
    environment.variables.map(createVar),
    Array.from(
      { length: environment.variableIndex.size - environment.variables.length },
      createVar,
    ),
  );
  // Every variable of such a spec is assigned before TLC branches on the next-state relation.
  if (environment.variables.length === 0) throw UNSUPPORTED;
  if (isStreamedFirst(check.next, environment)) throw UNSUPPORTED;
  const initialBytes: Bytes = { data: new Uint8Array(1 << 16), size: 0 };
  const initialStarts = { data: new Int32Array(1 << 10), size: 0 };
  if (!plains.isInitCompiled) {
    const isInterpreterStart = lazyFunctions.every((value) => value.enumerated === undefined);
    let isStateVisited = false;
    try {
      forEachInitialState(
        check.init,
        environment,
        (state) => {
          isStateVisited = true;
          if (check.holdsInitialPredicates?.(state) === false) throw DEOPT;
          pushWord(initialStarts, initialBytes.size);
          for (let index = 0; index < state.length; index++) {
            const value = state[index];

            unifyValue(program.variableTypes[index], value, program.plains);
            writeValue(initialBytes, value, program.plains);
          }
          return false;
        },
        check.scope,
        check.initPredicates,
      );
    } catch (error) {
      if (
        isStateVisited ||
        !isInterpreterStart ||
        !(error instanceof TlaError) ||
        error instanceof TlaStoreLimitError
      ) {
        throw error;
      }
      return error;
    }
  }
  const images = check.symmetry ?? [];
  for (const table of images) {
    for (const image of table.values()) {
      if (image) getAtom(program.plains, image);
    }
  }
  const atoms = getLiveAtoms(check.liveness ?? []);
  const actions = check.actions ?? [];
  const [takers, enabledTakers] = getStepTakers(atoms, check.actions, environment);
  const isTakingSteps = takers.some((taken) => taken.length > 0);
  const stepAtoms = getStepAtoms(check.liveness ?? []);
  const stepPositions = atoms.flatMap((atom, position) => (stepAtoms.has(atom) ? [position] : []));
  const isPathKept =
    check.isDeadlockChecked ||
    check.invariants.length > 0 ||
    check.actionProperties.length > 0 ||
    (check.liveness !== undefined && check.livenessCheck !== "off");
  const hasTableIndices = isPathKept || check.liveness !== undefined;
  const compiled = compileSpec(
    program,
    check,
    atoms,
    stepPositions,
    isTakingSteps ? actions : undefined,
    hasTableIndices,
  );
  const stepTakers = actions.map((action) =>
    (enabledTakers.get(action) ?? []).map((taker) => ({
      position: taker.position,
      changes: compiled.liveChanges[atoms.indexOf(taker.atom)],
    })),
  );
  const enabled = new Uint8Array(atoms.length);
  let isTaken = false;
  const readers = new Map<Type, PlainReader>();
  const variableReaders = program.variableTypes.map((type) =>
    getPlainReader(type, program.plains, readers),
  );
  const readInitialState = (cursor: Cursor) => {
    // eslint-disable-next-line unicorn/no-new-array
    const state = new Array<Plain>(variableReaders.length);
    for (let variable = 0; variable < state.length; variable++) {
      state[variable] = variableReaders[variable](cursor);
    }
    return state;
  };
  const forEachInitial = (emit: (state: Plain[]) => void) => {
    if (compiled.init) return compiled.init((state) => emit(copyAsRead(state)));
    const cursor: Cursor = { data: initialBytes.data, position: 0 };
    for (let initial = 0; initial < initialStarts.size; initial++) emit(readInitialState(cursor));
  };
  const keys = createArena();
  const reader = { page: 0, data: keys.data, position: 0 };
  const finds = { data: new Int32Array(isPathKept ? 1 << 11 : 0), size: 0 };
  const fingerprints = Array.from({ length: 256 }, () => ({
    pages: new Array<Int32Array>(),
    current: new Int32Array(0),
    size: 0,
  }));
  const expanding: { state: Plain[]; index: number } = { state: [], index: -1 };
  const isEncoded = images.length === 0 && check.view === undefined;
  const isImaged = images.length > 0;
  const isIndexReadOnAdd = check.liveness !== undefined;
  const isSharedHashes = workers !== undefined && typeof SharedArrayBuffer === "function";
  const initialSharedHashes = isSharedHashes
    ? new Int32Array(new SharedArrayBuffer((2 << 17) * 4))
    : undefined;
  const table: StateTable = {
    hashes: initialSharedHashes ?? new Int32Array(2 << 17),
    sharedHashes: initialSharedHashes,
    indices: new Int32Array(hasTableIndices ? 1 << 17 : 0),
    mask: (1 << 17) - 1,
    zeroIndex: -1,
  };
  const keyHash = new Int32Array(2);
  const statistics = { generated: 0, distinct: 0, depth: 0 };
  const outDegrees = Array.from({ length: OUT_DEGREE_BUCKETS }, () => 0);
  let holdsActionProperties: ((next: Plain[]) => boolean) | undefined;
  const violations: { state: Plain[]; queued: number; composed: number }[] = [];
  const findState = (isAdded: boolean) => {
    const low = keyHash[0];
    const high = keyHash[1];
    if (low === 0 && high === 0) {
      if (table.zeroIndex !== -1) return table.zeroIndex;
      if (!isAdded) return -1;
      table.zeroIndex = statistics.distinct;
      if (++statistics.distinct * 2 > table.mask + 1) growTable(table);
      return -1;
    }
    const hashes = table.hashes;
    const mask = table.mask;
    for (let slot = low & mask; ; slot = (slot + 1) & mask) {
      const base = slot << 1;
      const storedLow = hashes[base];
      if (storedLow === low && hashes[base + 1] === high) {
        return !isAdded || isIndexReadOnAdd ? table.indices[slot] : 0;
      }
      if (storedLow === 0 && hashes[base + 1] === 0) {
        if (!isAdded) return -1;
        hashes[base] = low;
        hashes[base + 1] = high;
        if (hasTableIndices) table.indices[slot] = statistics.distinct;
        if (++statistics.distinct * 2 > mask + 1) growTable(table);
        return -1;
      }
    }
  };
  // TLC fingerprints the view of a state in place of the state.
  const stateFingerprinter = createStateFingerprinter(
    program.variableTypes,
    check.view ? [getProjection(program, check.view, new Map())] : check.variableOrder,
    program.plains,
  );
  const addFingerprintWords = (low: number, high: number) => {
    const bucket = fingerprints[(high >>> 24) ^ 128];
    const offset = bucket.size & (FINGERPRINT_PAGE_SIZE - 1);
    let page = bucket.current;
    if (offset === 0) {
      page = new Int32Array(FINGERPRINT_PAGE_SIZE);
      bucket.pages.push(page);
      bucket.current = page;
    }
    page[offset] = low;
    page[offset + 1] = high;
    bucket.size += 2;
  };
  const fingerprintState = (state: Plain[]) =>
    stateFingerprinter.fingerprint(isImaged ? compiled.represent(state) : state);
  const addFingerprint = (state: Plain[]) => {
    fingerprintState(state);
    addFingerprintWords(stateFingerprinter.words[0], stateFingerprinter.words[1]);
  };
  const workerFingerprinter = check.isFingerprinted ? stateFingerprinter.code : undefined;
  let pool = check.isFingerprinted && workerFingerprinter === undefined ? undefined : workers;
  let isPoolLoaded = false;
  let isFingerprintedOnRead = false;
  const addFingerprints = (start: number, end: number) => {
    reader.position = start;
    while (reader.position < end) addFingerprint(compiled.decode(reader));
  };
  const liveFingerprints = { data: new Int32Array(check.liveness ? 1024 : 0), size: 0 };
  const addLiveFingerprint = (state: Plain[]) => {
    if (liveFingerprints.size === liveFingerprints.data.length) {
      const data = new Int32Array(liveFingerprints.data.length * 2);
      data.set(liveFingerprints.data);
      liveFingerprints.data = data;
    }
    fingerprintState(state);
    liveFingerprints.data[liveFingerprints.size++] = stateFingerprinter.words[0];
  };
  const visit = (state: Plain[], parent?: Plain[], isUnchanged = false) => {
    statistics.generated++;
    if (!isInModel(compiled, state, parent)) return -1;
    if (isUnchanged) return expanding.index;
    hashState(compiled, isEncoded, state, keys, keyHash);
    const found = findState(true);
    if (found !== -1) return found;
    if (check.liveness) addLiveFingerprint(state);
    compiled.encode(state, keys);
    return statistics.distinct - 1;
  };
  const readState = () => {
    if (reader.position === keys.ends[reader.page]) {
      if (check.isFingerprinted && !isFingerprintedOnRead) addFingerprints(0, reader.position);
      keys.spares.push(keys.pages[reader.page]);
      keys.pages[reader.page] = EMPTY_PAGE;
      reader.page++;
      reader.data = keys.pages[reader.page];
      reader.position = 0;
    }
    if (
      !isFingerprintedOnRead &&
      check.isFingerprinted &&
      isActualProbabilityShown(statistics.distinct, statistics.generated)
    ) {
      addFingerprints(0, reader.position);
      isFingerprintedOnRead = true;
    }
    const state = compiled.decode(reader);
    if (isFingerprintedOnRead) addFingerprint(state);
    return state;
  };
  const getPathIndexes = (index: number, expanded: number) => {
    const indexes = [index];
    let bit = finds.size;
    let zeros = expanded;
    let ones = finds.size - expanded;
    for (let last = index; last >= initialStates.distinct; last = zeros) {
      const found = last - initialStates.distinct;
      for (;;) {
        bit--;
        if (((finds.data[bit >> 5] >>> (bit & 31)) & 1) === 0) zeros--;
        else if (--ones === found) break;
      }
      indexes.push(zeros);
    }
    return indexes.reverse();
  };
  const getPath = (indexes: number[], first?: Plain[]) => {
    const depth = getDepth(indexes[0]);
    const findFirst = (
      states: (emit: (state: Plain[]) => void) => void,
      target: number,
      parent?: Plain[],
    ) => {
      program.level.value = depth + path.length;
      const found: Plain[][] = [];
      states((state) => {
        if (found.length > 0 || !isInModel(compiled, state, parent)) return;
        hashState(compiled, isEncoded, state, keys, keyHash);
        if (findState(false) === target) found.push(state.slice());
      });
      return found[0];
    };
    const path: Plain[][] = [];
    path.push(first ?? findFirst(forEachInitial, indexes[0]));
    for (const target of indexes.slice(1)) {
      const parent = path[path.length - 1];
      path.push(findFirst((emit) => compiled.next(parent, emit), target, parent));
    }
    return path;
  };
  const live =
    check.liveness &&
    createLiveGraph<Plain[]>(
      check.liveness,
      {
        holds: (position, state, next) => {
          if (isTaken && state === expanding.state && takers[position].length > 0) {
            return enabled[position] === 1;
          }
          const binding = compiled.liveBindings[position];
          return compiled.liveAtoms[binding.template](state, next, binding.bound);
        },
        holdsStep: stepPositions.length > 0 ? compiled.liveStep : undefined,
        isShared: true,
        isLevelRead: false,
        isSame: isImaged ? isSame : () => true,
        setSource: () => {},
      },
      {
        getFingerprint: (successor) => liveFingerprints.data[successor.index],
        getLevel: (index) => getDepth(index),
        forEachActionSuccessors: (source, onSuccessors) => {
          const state = source.state;
          const successors: LiveSuccessor<Plain[]>[] = [];
          program.level.value = source.level + 1;
          compiled.next(state, (successor) => {
            if (!isInModel(compiled, successor, state)) return;
            hashState(compiled, isEncoded, successor, keys, keyHash);
            const innerIndex = findState(false);
            if (innerIndex === -1) throw DEOPT;
            successors.push({ index: innerIndex, state: successor.slice() });
          });
          onSuccessors(successors);
        },
      },
      environment.runtime.version !== "1.7.4",
    );
  const holdsInitialPredicates = compiled.init ? check.holdsInitialPredicates : undefined;
  const valueReaders = holdsInitialPredicates
    ? program.variableTypes.map((type) => createValueReader(type, program.plains))
    : [];
  program.level.value = 1;
  try {
    forEachInitial((state) => {
      const values =
        holdsInitialPredicates && state.map((plain, index) => valueReaders[index](plain));
      if (values && !holdsInitialPredicates(values)) throw DEOPT;
      const distinct = statistics.distinct;
      const stateIndex = visit(state);
      const isNew = statistics.distinct > distinct;
      if ((isNew || stateIndex === -1) && !holdsInvariants(compiled, state)) throw DEOPT;
      if (!isNew) return;
      statistics.depth = 1;
      live?.addInitialState(stateIndex, state);
    });
  } catch (error) {
    throw compiled.init && (error === DEOPT || isRetried(error)) ? INIT : error;
  }
  if (!isPathKept) {
    initialBytes.data = new Uint8Array(0);
    initialStarts.data = new Int32Array(0);
  }
  const initialStates = { generated: statistics.generated, distinct: statistics.distinct };
  check.reportInitialStates(
    initialStates,
    live && {
      branches: live.branches,
      getStateCounts: live.getStateCounts,
      findViolation: () => {
        if (live.findViolation()) throw DEOPT;
        return undefined;
      },
    },
  );
  const level = { depth: 1, end: statistics.distinct };
  const depthEnds: number[] = [];
  const getDepth = (index: number) => {
    let low = 0;
    let high = depthEnds.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (index >= depthEnds[middle]) low = middle + 1;
      else high = middle;
    }
    return low + 1;
  };
  const expansion = { successors: 0, newStates: 0 };
  const liveSuccessors: LiveSuccessor<Plain[]>[] = [];
  const onSuccessor = (successor: Plain[], isUnchanged: boolean) => {
    if (violations.length > 0) return;
    if (isTakingSteps) {
      const takersOfStep = stepTakers[compiled.taken[0]];
      for (let position = 0; position < takersOfStep.length; position++) {
        const taker = takersOfStep[position];
        if (enabled[taker.position] === 0 && taker.changes(expanding.state, successor)) {
          enabled[taker.position] = 1;
        }
      }
    }
    expansion.successors++;
    const distinct = statistics.distinct;
    const index = visit(successor, expanding.state, isUnchanged);
    const isNew = statistics.distinct > distinct;
    if (isNew) {
      expansion.newStates++;
      statistics.depth = Math.max(statistics.depth, level.depth + 1);
    }
    const isViolated =
      ((isNew || index === -1) && !holdsInvariants(compiled, successor, expanding.state)) ||
      (holdsActionProperties !== undefined && !holdsActionProperties(successor));
    if (isViolated) {
      violations.push({
        state: successor.slice(),
        queued: distinct - expanding.index - 1,
        composed: compiled.composed[0],
      });
    }
    if (live && index !== -1) liveSuccessors.push({ index, state: successor.slice() });
  };
  const useFastSuccessor =
    isEncoded &&
    !isTakingSteps &&
    live === undefined &&
    compiled.constraints.length === 0 &&
    compiled.actionConstraints.length === 0 &&
    compiled.actionProperties === undefined;
  const invariantCount = compiled.invariants.length;
  const firstInvariant = invariantCount === 1 ? compiled.invariants[0] : undefined;
  const fastOnSuccessor = (successor: Plain[], isUnchanged: boolean) => {
    if (violations.length > 0) return;
    expansion.successors++;
    statistics.generated++;
    if (isUnchanged) return;
    compiled.hash(successor, keys, keyHash);
    const low = keyHash[0];
    const high = keyHash[1];
    let distinct: number;
    if ((low | high) === 0) {
      if (table.zeroIndex !== -1) return;
      distinct = statistics.distinct;
      table.zeroIndex = distinct;
      if (++statistics.distinct * 2 > table.mask + 1) growTable(table);
    } else {
      const hashes = table.hashes;
      const mask = table.mask;
      for (let slot = low & mask; ; slot = (slot + 1) & mask) {
        const base = slot << 1;
        const storedLow = hashes[base];
        const storedHigh = hashes[base + 1];
        if (storedLow === low && storedHigh === high) return;
        if ((storedLow | storedHigh) === 0) {
          distinct = statistics.distinct;
          hashes[base] = low;
          hashes[base + 1] = high;
          if (hasTableIndices) table.indices[slot] = distinct;
          if (++statistics.distinct * 2 > mask + 1) growTable(table);
          break;
        }
      }
    }
    expansion.newStates++;
    if (level.depth + 1 > statistics.depth) statistics.depth = level.depth + 1;
    compiled.encode(successor, keys);
    const isOk =
      invariantCount === 0
        ? true
        : firstInvariant !== undefined
          ? firstInvariant(successor, expanding.state)
          : holdsInvariants(compiled, successor, expanding.state);
    if (!isOk) {
      violations.push({
        state: successor.slice(),
        queued: distinct - expanding.index - 1,
        composed: compiled.composed[0],
      });
    }
  };
  const fastEmitCtx =
    useFastSuccessor &&
    (compiled.createFastNext !== undefined || compiled.createFastEmit !== undefined)
      ? {
          table,
          keys,
          hasTableIndices,
          statistics,
          expansion,
          level,
          expanding,
          violations,
          growTable,
        }
      : undefined;
  const fastNext =
    fastEmitCtx !== undefined && compiled.createFastNext !== undefined
      ? compiled.createFastNext(fastEmitCtx)
      : undefined;
  const stepEmit = useFastSuccessor
    ? fastNext === undefined && fastEmitCtx !== undefined && compiled.createFastEmit !== undefined
      ? compiled.createFastEmit(fastEmitCtx)
      : fastOnSuccessor
    : onSuccessor;
  const isPlainState = (plain: Plain[], values: Value[]) =>
    values.every((value, variable) =>
      isSame(toPlain(value, program.variableTypes[variable], program.plains), plain[variable]),
    );
  const getTypedPath = (path: Plain[][]): TypedPath => ({
    length: path.length,
    isPathState: (position, values) => isPlainState(path[position], values),
  });
  const getResult = (
    queued: number,
    paths: Pick<TypedResult, "deadlock" | "violation" | "lasso">,
  ): TypedResult => ({
    generatedStates: statistics.generated,
    distinctStates: statistics.distinct,
    queuedStates: queued,
    depth: statistics.depth,
    initialStates,
    outDegrees,
    ...paths,
    forEachFingerprintRun: (innerVisit) => {
      for (let page = reader.page; page < keys.pages.length; page++) {
        const start = page === reader.page && isFingerprintedOnRead ? reader.position : 0;
        reader.data = keys.pages[page];
        addFingerprints(start, keys.ends[page] ?? keys.size);
      }
      for (const bucket of fingerprints) {
        const run = new BigInt64Array(bucket.size >> 1);
        const words = new Int32Array(run.buffer);
        for (let index = 0; index < bucket.pages.length; index++) {
          const start = index * FINGERPRINT_PAGE_SIZE;
          words.set(
            bucket.pages[index].subarray(0, Math.min(FINGERPRINT_PAGE_SIZE, bucket.size - start)),
            start,
          );
        }
        bucket.pages = [];
        innerVisit(run);
      }
    },
  });
  const searchInWorkers = (first: number, active: TypedWorkers) => {
    if (check.isFingerprinted && !isFingerprintedOnRead) {
      addFingerprints(0, reader.position);
      isFingerprintedOnRead = true;
    }
    const starts: Words = { data: new Int32Array(1 << 12), size: 0 };
    const pageIndexes: Words = { data: new Int32Array(1 << 12), size: 0 };
    const cursor = { data: reader.data, position: reader.position };
    for (let page = reader.page; starts.size < statistics.distinct - first;) {
      if (cursor.position === keys.ends[page]) {
        page++;
        cursor.data = keys.pages[page];
        cursor.position = 0;
      }
      pushWord(starts, cursor.position);
      pushWord(pageIndexes, page);
      compiled.decode(cursor);
    }
    const startDepth = first < level.end ? level.depth : level.depth + 1;
    const levelStarts =
      first < level.end && level.end < statistics.distinct ? [first, level.end] : [first];
    const chunks = new Map<number, number>();
    const freeChunks: TypedChunkResult[] = [];
    let base = first;
    let dispatched = first;
    let dispatchLevel = 0;
    let recycled = reader.page;
    const dispatch = (isForced: boolean) => {
      while (dispatched < statistics.distinct && chunks.size < MAXIMUM_UNMERGED_CHUNKS) {
        let worker = 0;
        for (let other = 1; other < active.count; other++) {
          if (active.getPending(other) < active.getPending(worker)) worker = other;
        }
        if (active.getPending(worker) >= MAXIMUM_PENDING_CHUNKS) return;
        while (
          dispatchLevel + 1 < levelStarts.length &&
          levelStarts[dispatchLevel + 1] <= dispatched
        ) {
          dispatchLevel++;
        }
        const levelEnd =
          dispatchLevel + 1 < levelStarts.length
            ? levelStarts[dispatchLevel + 1]
            : statistics.distinct;
        const size = isForced
          ? Math.min(CHUNK_STATES, Math.ceil((levelEnd - dispatched) / active.count))
          : CHUNK_STATES;
        const chunkPage = pageIndexes.data[dispatched - base];
        let end = dispatched + 1;
        while (
          end < levelEnd &&
          end - dispatched < size &&
          pageIndexes.data[end - base] === chunkPage
        ) {
          end++;
        }
        if (!isForced && end - dispatched < size && end === statistics.distinct) return;
        const byteStart = starts.data[dispatched - base];
        const byteEnd =
          end < statistics.distinct && pageIndexes.data[end - base] === chunkPage
            ? starts.data[end - base]
            : chunkPage === keys.pages.length - 1
              ? keys.size
              : keys.ends[chunkPage];
        const byteLength = byteEnd - byteStart;
        const buffers = freeChunks.pop();
        let inputBytes = buffers?.inputBytes;
        if (inputBytes === undefined || inputBytes.length < byteLength) {
          let capacity = 1 << 14;
          while (capacity < byteLength) capacity *= 2;
          inputBytes = new Uint8Array(new SharedArrayBuffer(capacity));
        }
        inputBytes.set(keys.pages[chunkPage].subarray(byteStart, byteEnd));
        active.send(worker, {
          kind: "chunk",
          first: dispatched,
          count: end - dispatched,
          depth: startDepth + dispatchLevel,
          bytes: inputBytes,
          coordHashes: table.sharedHashes,
          coordMask: table.mask,
          recycledRecords: buffers?.records,
          recycledBytes: buffers?.bytes,
        });
        chunks.set(dispatched, end);
        dispatched = end;
      }
    };
    let merged = first;
    while (merged < statistics.distinct) {
      dispatch(merged === dispatched);
      const chunkEnd = chunks.get(merged);
      if (chunkEnd === undefined) break;
      const result = active.receive(merged, () => dispatch(false));
      if (result.isFailed) break;
      chunks.delete(merged);
      const records = result.records;
      const bytes = result.bytes;
      const srcWords = new Int32Array(bytes.buffer);
      let hashes = table.hashes;
      let mask = table.mask;
      let mask2 = (mask << 1) | 1;
      let record = 0;
      let byte = 0;
      for (let index = merged; index < chunkEnd; index++) {
        if (index === level.end) {
          depthEnds.push(level.end);
          level.depth++;
          level.end = statistics.distinct;
        }
        if (workerFingerprinter) addFingerprintWords(records[record], records[record + 1]);
        statistics.generated += records[record + 2];
        const sentStates = records[record + 3];
        record += 4;
        let newStates = 0;
        for (let sent = 0; sent < sentStates; sent++) {
          const length = records[record++];
          const low = records[record++];
          const high = records[record++];
          let isNew = false;
          if ((low | high) === 0) {
            if (table.zeroIndex === -1) {
              table.zeroIndex = statistics.distinct;
              if (++statistics.distinct * 2 > mask + 1) {
                growTable(table);
                hashes = table.hashes;
                mask = table.mask;
                mask2 = (mask << 1) | 1;
              }
              isNew = true;
            }
          } else if (!hasTableIndices) {
            for (let slotBase = (low & mask) << 1; ; slotBase = (slotBase + 2) & mask2) {
              const storedLow = hashes[slotBase];
              const storedHigh = hashes[slotBase + 1];
              if (storedLow === low && storedHigh === high) break;
              if ((storedLow | storedHigh) === 0) {
                hashes[slotBase] = low;
                hashes[slotBase + 1] = high;
                if (++statistics.distinct * 2 > mask + 1) {
                  growTable(table);
                  hashes = table.hashes;
                  mask = table.mask;
                  mask2 = (mask << 1) | 1;
                }
                isNew = true;
                break;
              }
            }
          } else {
            for (let slot = low & mask; ; slot = (slot + 1) & mask) {
              const slotBase = slot << 1;
              const storedLow = hashes[slotBase];
              if (storedLow === low && hashes[slotBase + 1] === high) break;
              if (storedLow === 0 && hashes[slotBase + 1] === 0) {
                hashes[slotBase] = low;
                hashes[slotBase + 1] = high;
                table.indices[slot] = statistics.distinct;
                if (++statistics.distinct * 2 > mask + 1) {
                  growTable(table);
                  hashes = table.hashes;
                  mask = table.mask;
                  mask2 = (mask << 1) | 1;
                }
                isNew = true;
                break;
              }
            }
          }
          if (isNew) {
            keys.start = keys.size;
            if (keys.size + Math.max(length, RESERVED_BYTES) > keys.data.length) addPage(keys);
            const dstWords = keys.words;
            const wDst = keys.size >> 2;
            const wSrc = byte >> 2;
            const wLen = length >> 2;
            for (let offset = 0; offset < wLen; offset++) {
              dstWords[wDst + offset] = srcWords[wSrc + offset];
            }
            pushWord(starts, keys.size);
            pushWord(pageIndexes, keys.pages.length - 1);
            keys.size += length;
            newStates++;
            if (level.depth >= statistics.depth) statistics.depth = level.depth + 1;
            if (startDepth + levelStarts.length === level.depth + 1) {
              levelStarts.push(statistics.distinct - 1);
            }
          }
          byte += length;
        }
        outDegrees[newStates < OUT_DEGREE_BUCKETS ? newStates : OUT_DEGREE_BUCKETS - 1]++;
        if (isPathKept) pushFinds(finds, newStates);
        if ((index & 63) === 63) {
          check.reportProgress?.(
            statistics.generated,
            statistics.distinct,
            Math.max(statistics.distinct - index - 2, 0),
            statistics.depth,
          );
        }
      }
      freeChunks.push(result);
      merged = chunkEnd;
      if (merged - base > starts.size >> 1) {
        starts.data.copyWithin(0, merged - base, starts.size);
        pageIndexes.data.copyWithin(0, merged - base, pageIndexes.size);
        starts.size -= merged - base;
        pageIndexes.size -= merged - base;
        base = merged;
      }
      const mergedPage =
        merged < statistics.distinct ? pageIndexes.data[merged - base] : keys.pages.length - 1;
      for (; recycled < mergedPage; recycled++) {
        keys.spares.push(keys.pages[recycled]);
        keys.pages[recycled] = EMPTY_PAGE;
      }
    }
    active.stop();
    reader.page = recycled;
    reader.data = keys.pages[recycled];
    reader.position = merged < statistics.distinct ? starts.data[merged - base] : keys.size;
    return merged;
  };
  const expandInWorkers = (index: number, active: TypedWorkers) => {
    if (statistics.distinct - index - 1 < WORKER_HANDOFF_CHUNK * active.count) return index;
    if (!isPoolLoaded) {
      active.load({
        code: {
          source: compiled.workerSource ?? compiled.code.source,
          inputs: compiled.code.inputs,
        },
        fingerprinter: workerFingerprinter,
        isEncoded,
        isImaged,
        isDeadlockChecked: check.isDeadlockChecked,
        maximumSetSize: getMaximumSetSize(),
      });
      isPoolLoaded = true;
      return index;
    }
    if (!active.isReady()) return index;
    if (program.plains.recPoolList.length > 0)
      active.loadRecords(program.plains.recPoolList.map((recPool) => recPool.getWorkerData()));
    pool = undefined;
    return searchInWorkers(index + 1, active) - 1;
  };
  if (useFastSuccessor) {
    const isDeadlockChecked = check.isDeadlockChecked;
    const decodeState = compiled.decode;
    const nextState = compiled.next;
    const fpFn = stateFingerprinter.fingerprint;
    const fpWords = stateFingerprinter.words;
    const isFingerprinted = check.isFingerprinted;
    for (let index = 0; index < statistics.distinct; index++) {
      if (index === level.end) {
        depthEnds.push(level.end);
        level.depth++;
        level.end = statistics.distinct;
      }
      if (reader.position === keys.ends[reader.page]) {
        if (isFingerprinted && !isFingerprintedOnRead) addFingerprints(0, reader.position);
        keys.spares.push(keys.pages[reader.page]);
        keys.pages[reader.page] = EMPTY_PAGE;
        reader.page++;
        reader.data = keys.pages[reader.page];
        reader.position = 0;
      }
      if (
        !isFingerprintedOnRead &&
        isFingerprinted &&
        isActualProbabilityShown(statistics.distinct, statistics.generated)
      ) {
        addFingerprints(0, reader.position);
        isFingerprintedOnRead = true;
      }
      const state = decodeState(reader);
      if (isFingerprintedOnRead) {
        fpFn(state);
        addFingerprintWords(fpWords[0], fpWords[1]);
      }
      expanding.state = state;
      expanding.index = index;
      program.level.value = level.depth + 1;
      expansion.successors = 0;
      expansion.newStates = 0;
      compiled.composed[0] = 0;
      if (fastNext !== undefined) fastNext(state);
      else nextState(state, stepEmit);
      if (violations.length > 0) {
        statistics.generated += violations[0].composed;
        return getResult(violations[0].queued, {
          deadlock: undefined,
          violation: getTypedPath([
            ...getPath(getPathIndexes(index, expanding.index)),
            violations[0].state,
          ]),
          lasso: undefined,
        });
      }
      if (expansion.successors === 0 && isDeadlockChecked) {
        return getResult(statistics.distinct - index - 1, {
          deadlock: getTypedPath(getPath(getPathIndexes(index, expanding.index))),
          violation: undefined,
          lasso: undefined,
        });
      }
      statistics.generated += compiled.composed[0];
      outDegrees[Math.min(expansion.newStates, OUT_DEGREE_BUCKETS - 1)]++;
      if (isPathKept) pushFinds(finds, expansion.newStates);
      if ((index & 63) === 63) {
        check.reportProgress?.(
          statistics.generated,
          statistics.distinct,
          Math.max(statistics.distinct - index - 2, 0),
          statistics.depth,
        );
        if (pool) index = expandInWorkers(index, pool);
      }
    }
  } else {
    for (let index = 0; index < statistics.distinct; index++) {
      if (index === level.end) {
        depthEnds.push(level.end);
        level.depth++;
        level.end = statistics.distinct;
      }
      const state = readState();
      expanding.state = state;
      expanding.index = index;
      holdsActionProperties = compiled.actionProperties?.(state);
      program.level.value = level.depth + 1;
      expansion.successors = 0;
      expansion.newStates = 0;
      liveSuccessors.length = 0;
      enabled.fill(0);
      compiled.composed[0] = 0;
      compiled.next(state, stepEmit);
      const isPeriodic = check.livenessCheck === "default";
      if (violations.length > 0) {
        if (
          live &&
          ((isPeriodic && live.findViolation()) || live.addState(index, state, liveSuccessors))
        ) {
          throw DEOPT;
        }
        statistics.generated += violations[0].composed;
        return getResult(violations[0].queued, {
          deadlock: undefined,
          violation: getTypedPath([
            ...getPath(getPathIndexes(index, expanding.index)),
            violations[0].state,
          ]),
          lasso: undefined,
        });
      }
      const isDeadlocked = expansion.successors === 0 && check.isDeadlockChecked;
      if (!isDeadlocked) statistics.generated += compiled.composed[0];
      if (isDeadlocked && isPeriodic && live?.findViolation()) throw DEOPT;
      isTaken = isTakingSteps;
      const isLiveViolated = live?.addState(index, state, liveSuccessors);
      isTaken = false;
      if (isLiveViolated) throw DEOPT;
      if (isDeadlocked) {
        return getResult(statistics.distinct - index - 1, {
          deadlock: getTypedPath(getPath(getPathIndexes(index, expanding.index))),
          violation: undefined,
          lasso: undefined,
        });
      }
      outDegrees[Math.min(expansion.newStates, OUT_DEGREE_BUCKETS - 1)]++;
      if (isPathKept) pushFinds(finds, expansion.newStates);
      if ((index & 63) === 63) {
        check.reportProgress?.(
          statistics.generated,
          statistics.distinct,
          // TLC reports progress while its worker expands the next state, which has left the queue.
          Math.max(statistics.distinct - index - 2, 0),
          statistics.depth,
        );
        if (pool) index = expandInWorkers(index, pool);
      }
    }
  }
  const lasso = check.livenessCheck === "off" ? undefined : live?.findViolation();
  if (lasso === undefined) {
    return getResult(0, { deadlock: undefined, violation: undefined, lasso: undefined });
  }
  if (isImaged) throw DEOPT;
  const parents = new Int32Array(statistics.distinct);
  let expanded = 0;
  let child = initialStates.distinct;
  for (let bit = 0; bit < finds.size; bit++) {
    if (((finds.data[bit >> 5] >>> (bit & 31)) & 1) === 0) expanded++;
    else parents[child++] = expanded;
  }
  const found = new Map<number, { index: number; parent: number; state: Plain[] }>();
  for (const target of [...lasso.prefix, ...lasso.cycle]) {
    if (found.has(target)) continue;
    const indexes = [target];
    let last = target;
    while (last >= initialStates.distinct && !found.has(last)) {
      last = parents[last];
      indexes.push(last);
    }
    indexes.reverse();
    const known = found.get(indexes[0]);
    for (const [position, state] of getPath(indexes, known?.state).entries()) {
      if (position === 0 && known) continue;
      found.set(indexes[position], {
        index: indexes[position],
        parent: indexes[position - 1] ?? -1,
        state,
      });
    }
  }
  return getResult(0, {
    deadlock: undefined,
    violation: undefined,
    lasso: {
      ...lasso,
      states: [...found.values()]
        .toSorted((left, right) => left.index - right.index)
        .map((entry) => ({
          index: entry.index,
          parent: entry.parent,
          isState: (values: Value[]) => isPlainState(entry.state, values),
        })),
    },
  });
};
