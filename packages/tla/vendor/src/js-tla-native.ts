import type { Expression } from "./ast";
import { TlaEvalSourceError, TlaEvaluationError, TlaInvariantError } from "./errors";
import { parse } from "./parser";
import { canonicalCounts, isCheckKept, JS_TLA_CANONICAL_OPERATORS } from "./js-tla-canonical";
import { createLoweredEngine, isBaseKept } from "./js-tla-lowered";
import { createNativeCompiler } from "./js-tla-evaluator";
import {
  createStepEngineOperators,
  createStepEngineRunModuleNode,
  IS_STEP_ENGINE_ON,
} from "./step-engine";
import { callOperatorCode, resolveStoredDispatchOperator } from "./step-engine/program";
import {
  createField,
  createShape,
  DECLARATIVE_KINDS,
  FIELDS,
  getField,
  isFunctionValue,
  type Shape,
} from "./step-engine/heap";
import { getObjectClass, getObjectSlots } from "./step-engine/native-heap";
import { getCachedDomTablesJson, recordCachedDomTablesJson } from "./step-engine/native-code";
import { CODE_KINDS, getStoredBody, type StoredCodeView } from "./lazy-body";
import {
  evaluate,
  getLazyArgument,
  getStartupValue,
  toKeepLazyContext,
  type Builtin,
  type Context,
  type Environment,
  type KeptEvaluation,
} from "./evaluate";
import {
  applyFunction,
  combineFunctions,
  createFunction,
  createKeyedFunction,
  createRecord,
  createSet,
  createSortedFunction,
  createTuple,
  decodeCodeUnits,
  findDomainPosition,
  getDomain,
  getDomainOfInterval,
  getPageRecord,
  getSequenceElements,
  isCanonicalPage,
  isElementOf,
  isEqualLikeTlc,
  isModelValue,
  isNormalizedSet,
  REJECTION_BITS,
  stringToUnits,
  TextUnits,
  type FunctionValue,
  type OperatorValue,
  updateFunction,
  type Value,
  valuesEqual,
} from "./values";

type CallReplaced = (name: string, args: Value[], context: Context | undefined) => Value;

const getType = (value: Value | undefined) => {
  const type = getField(value, FIELDS.type);
  return typeof type === "string" ? type : undefined;
};

const getList = (value: Value | undefined) =>
  value === undefined ? undefined : getSequenceElements(value);

const getTuple = (value: Value | undefined) =>
  isFunctionValue(value) ? getSequenceElements(value) : undefined;

interface Shapes {
  number: Shape;
  value: Shape;
  type: Shape;
  array: Shape;
  ok: Shape;
  completion: Shape;
  descriptor: Shape;
}

const createShapes = (): Shapes => ({
  number: createShape(["k", "neg", "i", "m", "e"]),
  value: createShape(["type", "value"]),
  type: createShape(["type"]),
  array: createShape(["type", "elems"]),
  ok: createShape(["s", "c"]),
  completion: createShape(["type", "value", "target"]),
  descriptor: createShape(["value", "writable", "get", "set", "enumerable", "configurable"]),
});

const INT_LIMIT = 1073741824;

const createNumber = (shapes: Shapes, number: Value) => shapes.value(["number", number]);
const createInt = (shapes: Shapes, int: number) =>
  createNumber(shapes, shapes.number(["int", int < 0, int, createTuple([]), 0]));
const createNegativeZero = (shapes: Shapes) =>
  createNumber(shapes, shapes.number(["nzero", true, 0, createTuple([]), 0]));
const createBool = (shapes: Shapes, isTrue: boolean) => shapes.value(["boolean", isTrue]);
const createBail = (shapes: Shapes) => shapes.type(["bail"]);
const createArray = (shapes: Shapes, elements: Value[]) =>
  elements.some((element) => getType(element) === undefined)
    ? undefined
    : elements.some((element) => getType(element) === "bail")
      ? createBail(shapes)
      : shapes.array(["larray", createTuple(elements)]);

const toInt = (shapes: Shapes, int: number) =>
  -INT_LIMIT < int && int < INT_LIMIT ? createInt(shapes, int) : undefined;

const getInt = (value: Value | undefined) => {
  if (getType(value) !== "number") return undefined;
  const number = getField(value, FIELDS.value);
  if (getField(number, FIELDS.k) !== "int") return undefined;
  const int = getField(number, FIELDS.i);
  return typeof int === "number" ? int : undefined;
};

const COMPOSITES = new Set(["lobject", "larray", "lset", "lmap"]);
const PRIMITIVES = new Set(["undefined", "null", "boolean", "number", "string"]);

const getTruth = (value: Value) => {
  const type = getType(value);
  if (type === "undefined" || type === "null") return false;
  const inner = getField(value, FIELDS.value);
  if (type === "boolean") return typeof inner === "boolean" ? inner : undefined;
  if (type === "string") {
    const units = getList(inner);
    return units === undefined ? undefined : units.length !== 0;
  }
  if (type !== "number") return undefined;
  const kind = getField(inner, FIELDS.k);
  return kind === "int"
    ? getField(inner, FIELDS.i) !== 0
    : kind === "nzero" || kind === "nan"
      ? false
      : kind === "inf" || kind === "fin"
        ? true
        : undefined;
};

const getTruthy = (value: Value) => (COMPOSITES.has(getType(value) ?? "") ? true : getTruth(value));

const getProperty = (shapes: Shapes, object: Value, key: Value) => {
  const values = getField(object, FIELDS.vals);
  if (!isFunctionValue(values)) return undefined;
  return getEntry(values, key) ?? createBail(shapes);
};

const setProperty = (object: Value, key: Value, value: Value) =>
  updateFunction(object, ["vals", key], 0, () => value);

const isStrictlyEqual = (left: Value, right: Value) => {
  const leftType = getType(left);
  if (leftType !== getType(right)) return false;
  if (leftType !== "number") return valuesEqual(left, right);
  const leftInt = getInt(left);
  const rightInt = getInt(right);
  return leftInt === undefined || rightInt === undefined ? undefined : leftInt === rightInt;
};

const hasElement = (list: Value[], element: Value) => {
  const sames = list.map((inner) => isStrictlyEqual(inner, element));
  return sames.includes(true) ? true : sames.includes(undefined) ? undefined : false;
};

const keepElements = (list: Value[], test: (element: Value) => boolean | undefined) => {
  const tests = list.map(test);
  return tests.includes(undefined) ? undefined : list.filter((_value, index) => tests[index]);
};

const createLiteralSet = (shapes: Shapes, elements: Value[] | undefined) =>
  elements && shapes.array(["lset", createTuple(elements)]);

const getArithmetic = (shapes: Shapes, operator: Value, left: number, right: number) => {
  if (operator === "+") return toInt(shapes, left + right);
  if (operator === "-") return toInt(shapes, left - right);
  if (operator === "*") {
    if (left <= -32768 || left >= 32768 || right <= -32768 || right >= 32768) return undefined;
    const product = left * right;
    return product === 0 && (left < 0 || right < 0)
      ? createNegativeZero(shapes)
      : createInt(shapes, product);
  }
  if (operator === "%") {
    if (right === 0) return undefined;
    if (left === 0) return createInt(shapes, 0);
    const remainder = Math.abs(left) % Math.abs(right);
    return left > 0
      ? createInt(shapes, remainder)
      : remainder === 0
        ? createNegativeZero(shapes)
        : createInt(shapes, -remainder);
  }
  return undefined;
};

const getRelation = (operator: Value, left: number, right: number) =>
  operator === "<"
    ? left < right
    : operator === ">"
      ? left > right
      : operator === "<="
        ? left <= right
        : operator === ">="
          ? left >= right
          : undefined;

const getResults = (shapes: Shapes, elements: Value[], callback: OperatorValue) =>
  elements.map((element, index) => callback.call([element, createInt(shapes, index)]));

const findStop = (results: Value[], test: (truth: boolean) => boolean) => {
  for (let index = 0; index < results.length; index++) {
    if (getType(results[index]) === "bail") return index;
    const truth = getTruthy(results[index]);
    if (truth === undefined) return undefined;
    if (!test(truth)) return index;
  }
  return -1;
};

const getRelative = (value: Value, length: number, fallback: number) => {
  const type = getType(value);
  if (type === "undefined") return fallback;
  const int = getInt(value);
  if (int === undefined) return type === undefined || type === "number" ? undefined : -1;
  return int < 0 ? Math.max(length + int, 0) : Math.min(int, length);
};

const isOperator = (value: Value): value is OperatorValue =>
  typeof value === "object" && value.kind === "Operator";

const getValue = (argument: Value) => (isOperator(argument) ? undefined : argument);

const createDefine =
  (callReplaced: CallReplaced) =>
  (
    name: string,
    arity: number,
    innerEvaluate: (args: Value[], context: Context | undefined) => Value | undefined,
  ): Builtin => ({
    kind: "Builtin",
    name,
    arity,
    evaluate: (args, context) => innerEvaluate(args, context) ?? callReplaced(name, args, context),
    evaluateUnary: undefined,
    evaluateBinary: undefined,
  });

const isStringCharacter = (code: number) =>
  (code >= 32 && code <= 126) || code === 9 || code === 10 || code === 12 || code === 13;

const EVAL_OPERATORS = ["PerformEval", "CreateDynamicFunction"];

const throwEvalGroup = (message: string) => () => {
  throw new TlaEvalSourceError(message, undefined);
};

const getQualifiedAnswer = (
  expression: Expression,
  definitions: ReadonlyMap<string, unknown>,
): Expression => {
  const getName = (name: string) =>
    definitions.has(`${name}@ESRuntime`) ? `${name}@ESRuntime` : name;
  if (expression.kind === "Identifier") return { ...expression, name: getName(expression.name) };
  if (expression.kind === "Apply") {
    return {
      ...expression,
      operator: getName(expression.operator),
      args: expression.args.map((argument) => getQualifiedAnswer(argument, definitions)),
    };
  }
  if (expression.kind === "Tuple") {
    return {
      ...expression,
      elements: expression.elements.map((element) => getQualifiedAnswer(element, definitions)),
    };
  }
  if (expression.kind === "Record") {
    return {
      ...expression,
      fields: expression.fields.map((field) => ({
        ...field,
        value: getQualifiedAnswer(field.value, definitions),
      })),
    };
  }
  return expression;
};

const getAnswer = (text: string, definitions: ReadonlyMap<string, unknown>) => {
  const definition = parse(`---- MODULE HostAnswer ----\nAnswer == ${text}\n====`, "tlc")
    .definitions[0];
  if (definition?.kind !== "Operator")
    throw new TlaInvariantError("A host's answer must parse as an operator");
  return getQualifiedAnswer(definition.body, definitions);
};

interface NativeDomTables {
  readonly kinds: ReadonlyMap<string, readonly string[]>;
  readonly members: ReadonlyMap<string, ReadonlySet<string>>;
  readonly optional: ReadonlySet<string>;
}

const decodeStoredUnits = (
  code: StoredCodeView,
  node: number,
  environment: Environment,
): string | undefined => {
  const kind = code.kinds[node];
  if (kind === CODE_KINDS.Units) return code.texts[code.names[node]];
  if (
    kind === CODE_KINDS.Apply &&
    code.counts[node] === 1 &&
    code.texts[code.names[node]] === "StringUnits"
  ) {
    const arg = code.operands[code.firsts[node]];
    if (code.kinds[arg] === CODE_KINDS.String) return code.texts[code.names[arg]];
  }
  if (kind === CODE_KINDS.Tuple) {
    const count = code.counts[node];
    if (count === 0) return "";
    const first = code.firsts[node];
    const units: number[] = [];
    units.length = count;
    for (let index = 0; index < count; index++) {
      const element = code.operands[first + index];
      if (code.kinds[element] !== CODE_KINDS.Number) return undefined;
      const numeric = Number(code.texts[code.names[element]]);
      if (!Number.isInteger(numeric) || numeric < 0 || numeric > 0xffff) return undefined;
      units[index] = numeric;
    }
    return decodeCodeUnits(units);
  }
  if (kind === CODE_KINDS.Identifier) {
    const target = environment.definitions.get(`${code.texts[code.names[node]]}@ProgramCode`);
    if (target?.kind !== "Operator" || target.params.length !== 0) return undefined;
    const stored = getStoredBody(target);
    if (stored === undefined) return undefined;
    return decodeStoredUnits(stored.stored.code, stored.stored.bodyNodes[stored.tree], environment);
  }
  return undefined;
};

const readNativeDomTables = (environment: Environment): NativeDomTables | null => {
  const cacheKey = environment.programCodeCacheKey;
  const cached = getCachedDomTablesJson(cacheKey);
  if (cached !== undefined) {
    if (cached === null) return null;
    const kinds = new Map<string, readonly string[]>(cached.kinds);
    const members = new Map<string, ReadonlySet<string>>();
    for (let i = 0; i < cached.members.length; i++) {
      members.set(cached.members[i][0], new Set(cached.members[i][1]));
    }
    return { kinds, members, optional: new Set(cached.optional) };
  }
  const kindsDef = environment.definitions.get("HostDomKinds@ProgramCode");
  const membersDef = environment.definitions.get("HostDomMembers@ProgramCode");
  const optionalDef = environment.definitions.get("HostDomOptional@ProgramCode");
  if (
    kindsDef?.kind !== "Operator" ||
    membersDef?.kind !== "Operator" ||
    optionalDef?.kind !== "Operator"
  ) {
    return null;
  }
  const kindsLazy = getStoredBody(kindsDef);
  const membersLazy = getStoredBody(membersDef);
  const optionalLazy = getStoredBody(optionalDef);
  if (kindsLazy === undefined || membersLazy === undefined || optionalLazy === undefined) {
    return null;
  }
  const kinds = new Map<string, readonly string[]>();
  const kindsCode = kindsLazy.stored.code;
  const stack: number[] = [kindsLazy.stored.bodyNodes[kindsLazy.tree]];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) continue;
    if (kindsCode.kinds[node] !== CODE_KINDS.Apply) return null;
    const operator = kindsCode.texts[kindsCode.names[node]];
    const first = kindsCode.firsts[node];
    const count = kindsCode.counts[node];
    if (operator === "@@" && count === 2) {
      stack.push(kindsCode.operands[first + 1], kindsCode.operands[first]);
      continue;
    }
    if (operator !== ":>" || count !== 2) return null;
    const kindText = decodeStoredUnits(kindsCode, kindsCode.operands[first], environment);
    if (kindText === undefined) return null;
    const setNode = kindsCode.operands[first + 1];
    if (kindsCode.kinds[setNode] !== CODE_KINDS.SetEnumeration) return null;
    const setFirst = kindsCode.firsts[setNode];
    const setCount = kindsCode.counts[setNode];
    const owners: string[] = [];
    owners.length = setCount;
    for (let index = 0; index < setCount; index++) {
      const element = kindsCode.operands[setFirst + index];
      if (kindsCode.kinds[element] !== CODE_KINDS.String) return null;
      owners[index] = kindsCode.texts[kindsCode.names[element]];
    }
    kinds.set(kindText, owners);
  }
  const members = new Map<string, ReadonlySet<string>>();
  const membersCode = membersLazy.stored.code;
  const membersRoot = membersLazy.stored.bodyNodes[membersLazy.tree];
  if (membersCode.kinds[membersRoot] !== CODE_KINDS.Record) return null;
  const mFirst = membersCode.firsts[membersRoot];
  const mCount = membersCode.counts[membersRoot];
  for (let index = 0; index < mCount; index++) {
    const field = membersCode.operands[mFirst + index];
    const owner = membersCode.texts[membersCode.names[field]];
    const setNode = membersCode.operands[membersCode.firsts[field]];
    if (membersCode.kinds[setNode] !== CODE_KINDS.SetEnumeration) return null;
    const setFirst = membersCode.firsts[setNode];
    const setCount = membersCode.counts[setNode];
    const set = new Set<string>();
    for (let elemIndex = 0; elemIndex < setCount; elemIndex++) {
      const text = decodeStoredUnits(
        membersCode,
        membersCode.operands[setFirst + elemIndex],
        environment,
      );
      if (text === undefined) return null;
      set.add(text);
    }
    members.set(owner, set);
  }
  const optional = new Set<string>();
  const optionalCode = optionalLazy.stored.code;
  const optionalRoot = optionalLazy.stored.bodyNodes[optionalLazy.tree];
  if (optionalCode.kinds[optionalRoot] !== CODE_KINDS.SetEnumeration) return null;
  const oFirst = optionalCode.firsts[optionalRoot];
  const oCount = optionalCode.counts[optionalRoot];
  for (let index = 0; index < oCount; index++) {
    const text = decodeStoredUnits(
      optionalCode,
      optionalCode.operands[oFirst + index],
      environment,
    );
    if (text === undefined) return null;
    optional.add(text);
  }
  const result: NativeDomTables = { kinds, members, optional };
  if (cacheKey !== undefined) {
    const memberEntries: [string, string[]][] = [];
    for (const [owner, set] of members) memberEntries.push([owner, [...set]]);
    recordCachedDomTablesJson(cacheKey, {
      kinds: [...kinds],
      members: memberEntries,
      optional: [...optional],
    });
  }
  return result;
};

const decodeValueUnits = (value: Value | undefined): string | undefined => {
  const elements = value === undefined ? undefined : getSequenceElements(value);
  if (elements === undefined) return undefined;
  const length = elements.length;
  if (length === 0) return "";
  const units: number[] = [];
  units.length = length;
  for (let index = 0; index < length; index++) {
    const unit = elements[index];
    if (typeof unit !== "number" || !Number.isInteger(unit) || unit < 0 || unit > 0xffff) {
      return undefined;
    }
    units[index] = unit;
  }
  return decodeCodeUnits(units);
};

const createJsTlaProgramOperators = (
  callReplaced: CallReplaced,
  definitionNames: readonly string[],
  learner: HostLearner | undefined,
): Builtin[] => {
  const define = createDefine(callReplaced);
  const lowered = createLoweredEngine();
  let domTables: NativeDomTables | null | undefined;
  let isComparingLowered = false;
  const checkLowered = (
    name: string,
    args: Value[],
    context: Context | undefined,
    nativeResult: Value | undefined,
  ): Value | undefined => {
    if (nativeResult === undefined || !canonicalCounts.isDifferential) return nativeResult;
    if (isComparingLowered) return undefined;
    isComparingLowered = true;
    try {
      const expected = callReplaced(name, args, context);
      if (!valuesEqual(expected, nativeResult)) {
        throw new TlaEvaluationError(`${name}'s native result differs from its TLA+ definition's`);
      }
    } finally {
      isComparingLowered = false;
    }
    return nativeResult;
  };
  return [
    ...(IS_STEP_ENGINE_ON ? createStepEngineOperators(callReplaced, definitionNames) : []),
    define("StringUnits", 1, (args) => {
      const text = args[0];
      if (typeof text !== "string") return undefined;
      for (let index = 0; index < text.length; index++) {
        if (!isStringCharacter(text.charCodeAt(index))) return undefined;
      }
      return stringToUnits(text);
    }),
    define("CheckKept", 2, (args, context) => {
      const isKept = isCheckKept(args[0], args[1]);
      if (isKept === undefined || !canonicalCounts.isDifferential) return isKept;
      if (callReplaced("CheckKept", args, context) !== isKept) {
        throw new TlaEvaluationError(
          "CheckKept's native result differs from its TLA+ definition's",
        );
      }
      return isKept;
    }),
    define("BaseKept", 4, (args, context) => {
      if (isComparingLowered || context?.environment.callStack !== undefined) return undefined;
      return checkLowered(
        "BaseKept",
        args,
        context,
        isBaseKept(args[0], args[1], args[2], args[3]),
      );
    }),
    define("MaterializeValue", 2, (args, context) => {
      if (isComparingLowered) return undefined;
      return checkLowered(
        "MaterializeValue",
        args,
        context,
        lowered.materializeValue(args[0], args[1], context),
      );
    }),
    define("LowerValue", 3, (args, context) => {
      if (isComparingLowered) return undefined;
      return checkLowered(
        "LowerValue",
        args,
        context,
        lowered.lowerValue(args[0], args[1], args[2], context),
      );
    }),
    define("ModelState", 1, (args, context) => {
      if (isComparingLowered) return undefined;
      return checkLowered("ModelState", args, context, lowered.modelState(args[0], context));
    }),
    define("LowerModel", 1, (args, context) => {
      if (isComparingLowered) return undefined;
      return checkLowered("LowerModel", args, context, lowered.lowerModel(args[0], context));
    }),
    define("LearnEval", 2, (args) => {
      throw new TlaEvalSourceError(String(args[1]), args[0]);
    }),
    define("ProgramHostLearn", 1, (args, context) => {
      const text = learner?.answerHost(args[0]);
      if (learner === undefined || text === undefined || context === undefined) return undefined;
      learner.keys.push(args[0]);
      return evaluate(getAnswer(text, context.environment.definitions), context);
    }),
    define("ProgramHostDomOwners", 3, (args, context) => {
      if (isComparingLowered || context === undefined) return undefined;
      const key = args[2];
      if (
        !isFunctionValue(key) ||
        getField(key, FIELDS.type) !== "string" ||
        getField(key, FIELDS.host) !== undefined
      ) {
        return undefined;
      }
      if (domTables === undefined) domTables = readNativeDomTables(context.environment);
      if (domTables === null) return undefined;
      const kindText = decodeValueUnits(args[0]);
      const fallbackText = decodeValueUnits(args[1]);
      const keyText = decodeValueUnits(getField(key, FIELDS.value));
      if (kindText === undefined || fallbackText === undefined || keyText === undefined) {
        return undefined;
      }
      const owners =
        domTables.kinds.get(kindText) ??
        domTables.kinds.get(fallbackText) ??
        domTables.kinds.get("");
      if (owners === undefined) return undefined;
      const isOptional = domTables.optional.has(keyText);
      const found: Value[] = [];
      for (let index = 0; index < owners.length; index++) {
        const owner = owners[index];
        if (domTables.members.get(owner)?.has(keyText) === true) {
          found.push(
            createRecord([
              ["isOptional", isOptional],
              ["name", owner],
            ]),
          );
        }
      }
      return checkLowered("ProgramHostDomOwners", args, context, createSet(found));
    }),
    define("ProgramInstantiateCode", 3, (args, context) => {
      if (
        isComparingLowered ||
        context === undefined ||
        context.environment.callStack !== undefined
      ) {
        return undefined;
      }
      const target = resolveStoredDispatchOperator(
        context.environment,
        "ProgramInstantiateCode@ProgramCode",
        args,
        5,
      );
      if (target === undefined) return undefined;
      const sliced =
        target.params.length === args.length ? args : args.slice(0, target.params.length);
      return checkLowered(
        "ProgramInstantiateCode",
        args,
        context,
        callOperatorCode(target, context, sliced),
      );
    }),
    define("ProgramLoopIteration", 4, (args, context) => {
      if (
        isComparingLowered ||
        context === undefined ||
        context.environment.callStack !== undefined
      ) {
        return undefined;
      }
      const target = resolveStoredDispatchOperator(
        context.environment,
        "ProgramLoopIteration@ProgramCode",
        args,
        5,
      );
      if (target === undefined) return undefined;
      const sliced =
        target.params.length === args.length ? args : args.slice(0, target.params.length);
      return checkLowered(
        "ProgramLoopIteration",
        args,
        context,
        callOperatorCode(target, context, sliced),
      );
    }),
    ...EVAL_OPERATORS.map((name) =>
      define(
        `Stub${name}`,
        5,
        throwEvalGroup(`tla-ts can't run ${name}, which this program's spec leaves out of JS.tla`),
      ),
    ),
    define("KeyedValues", 2, (args) => {
      const keys = getTuple(args[0]);
      const values = getTuple(args[1]);
      return keys === undefined || values === undefined
        ? undefined
        : createKeyedFunction(keys, values);
    }),
    define("SetToSeq", 1, (args) => {
      const set = args[0];
      return typeof set === "object" && set.kind === "Set" && isNormalizedSet(set)
        ? createTuple(set.elements)
        : undefined;
    }),
  ];
};

const createJsTlaNativeOperators = (callReplaced: CallReplaced): Builtin[] => {
  const define = createDefine(callReplaced);
  const shapes = createShapes();
  const lengthUnits = stringToUnits("length");
  const sizeUnits = stringToUnits("size");
  const defineValues = (
    name: string,
    arity: number,
    innerEvaluate: (args: Value[]) => Value | undefined,
  ) => define(name, arity, (args) => (args.some(isOperator) ? undefined : innerEvaluate(args)));
  const defineStop = (name: string, test: (truth: boolean) => boolean, isAll: boolean) =>
    define(name, 2, (args) => {
      const callback = args[1];
      if (isOperator(args[0]) || !isOperator(callback)) return undefined;
      if (getType(args[0]) !== "larray")
        return getType(args[0]) === undefined ? undefined : createBail(shapes);
      const elements = getList(getField(args[0], FIELDS.elems));
      if (elements === undefined) return undefined;
      const results = getResults(shapes, elements, callback);
      const stop = findStop(results, test);
      return stop === undefined
        ? undefined
        : stop === -1
          ? createBool(shapes, isAll)
          : getType(results[stop]) === "bail"
            ? createBail(shapes)
            : createBool(shapes, !isAll);
    });
  return [
    defineValues("IsLComposite", 1, (args) => {
      const type = getType(args[0]);
      return type === undefined ? undefined : COMPOSITES.has(type);
    }),
    defineValues("LIsPrimitive", 1, (args) => {
      const type = getType(args[0]);
      return type === undefined ? undefined : PRIMITIVES.has(type);
    }),
    defineValues("LNumber", 1, (args) => {
      const type = getType(args[0]);
      return type === undefined ? undefined : type === "number";
    }),
    defineValues("LOwn", 1, (args) => {
      const type = getType(args[0]);
      return type === undefined ? undefined : COMPOSITES.has(type) ? createBail(shapes) : args[0];
    }),
    defineValues("LTruthy", 1, (args) => getTruthy(args[0])),
    defineValues("LNot", 1, (args) => {
      if (getType(args[0]) === "bail") return args[0];
      const truth = getTruthy(args[0]);
      return truth === undefined ? undefined : createBool(shapes, !truth);
    }),
    defineValues("LValue", 1, (args) => {
      const type = getType(args[0]);
      return type === "bail"
        ? args[0]
        : type === undefined
          ? undefined
          : getField(args[0], FIELDS.v);
    }),
    defineValues("LGet", 2, (args) => {
      const type = getType(args[0]);
      if (type === undefined) return undefined;
      if (type === "lobject") return getProperty(shapes, args[0], args[1]);
      const length =
        type === "larray" && valuesEqual(args[1], lengthUnits)
          ? getList(getField(args[0], FIELDS.elems))?.length
          : type === "lset" && valuesEqual(args[1], sizeUnits)
            ? getList(getField(args[0], FIELDS.elems))?.length
            : type === "lmap" && valuesEqual(args[1], sizeUnits)
              ? getList(getField(args[0], FIELDS.keys))?.length
              : -1;
      return length === undefined
        ? undefined
        : length === -1
          ? createBail(shapes)
          : toInt(shapes, length);
    }),
    defineValues("LIsIndex", 3, (args) => {
      if (getType(args[1]) !== "number") return getType(args[1]) === undefined ? undefined : false;
      const number = getField(args[1], FIELDS.value);
      const kind = getField(number, FIELDS.k);
      if (kind !== "int") return kind === undefined ? undefined : false;
      const int = getField(number, FIELDS.i);
      return typeof int === "number" && typeof args[2] === "number"
        ? int >= 0 && int < args[2]
        : undefined;
    }),
    defineValues("LIndex", 2, (args) => {
      const type = getType(args[0]);
      if (type === "larray") {
        const elements = getList(getField(args[0], FIELDS.elems));
        const int = getInt(args[1]);
        if (elements !== undefined && int !== undefined && int >= 0 && int < elements.length) {
          return elements[int];
        }
        return getType(args[1]) === undefined || elements === undefined
          ? undefined
          : createBail(shapes);
      }
      if (type === "lobject" && getType(args[1]) === "string") {
        const key = getField(args[1], FIELDS.value);
        return key === undefined ? undefined : getProperty(shapes, args[0], key);
      }
      return type === undefined || getType(args[1]) === undefined ? undefined : createBail(shapes);
    }),
    defineValues("LArith", 3, (args) => {
      const left = getInt(args[1]);
      const right = getInt(args[2]);
      if (left !== undefined && right !== undefined)
        return getArithmetic(shapes, args[0], left, right);
      const leftType = getType(args[1]);
      const rightType = getType(args[2]);
      if (leftType === undefined || rightType === undefined) return undefined;
      if (leftType === "number" && rightType === "number") return undefined;
      return args[0] === "+" && leftType === "string" && rightType === "string"
        ? undefined
        : createBail(shapes);
    }),
    defineValues("LRelation", 3, (args) => {
      const left = getInt(args[1]);
      const right = getInt(args[2]);
      if (left !== undefined && right !== undefined) {
        const relation = getRelation(args[0], left, right);
        return relation === undefined ? undefined : createBool(shapes, relation);
      }
      const leftType = getType(args[1]);
      const rightType = getType(args[2]);
      if (leftType === undefined || rightType === undefined) return undefined;
      return leftType === "number" && rightType === "number" ? undefined : createBail(shapes);
    }),
    defineValues("LStrict", 2, (args) => {
      const leftType = getType(args[0]);
      const rightType = getType(args[1]);
      if (leftType === undefined || rightType === undefined) return undefined;
      if (PRIMITIVES.has(leftType) && PRIMITIVES.has(rightType)) {
        const isEqual = isStrictlyEqual(args[0], args[1]);
        return isEqual === undefined ? undefined : createBool(shapes, isEqual);
      }
      return (PRIMITIVES.has(leftType) && COMPOSITES.has(rightType)) ||
        (COMPOSITES.has(leftType) && PRIMITIVES.has(rightType))
        ? createBool(shapes, false)
        : createBail(shapes);
    }),
    defineValues("LPut", 3, (args) => {
      if (getType(args[0]) !== "lobject" || getType(args[2]) === undefined) return undefined;
      if (getType(args[2]) === "bail") return createBail(shapes);
      const values = getField(args[0], FIELDS.vals);
      return isFunctionValue(values) && hasKey(values, args[1])
        ? setProperty(args[0], args[1], args[2])
        : undefined;
    }),
    defineValues("LAssign", 3, (args) => {
      const valueType = getType(args[2]);
      if (valueType === undefined) return undefined;
      if (valueType === "bail") return createBail(shapes);
      const type = getType(args[0]);
      if (type === "lobject" && getType(args[1]) === "string") {
        const key = getField(args[1], FIELDS.value);
        const values = getField(args[0], FIELDS.vals);
        return key !== undefined && isFunctionValue(values) && hasKey(values, key)
          ? setProperty(args[0], key, args[2])
          : undefined;
      }
      if (type === "larray") {
        const elements = getList(getField(args[0], FIELDS.elems));
        const int = getInt(args[1]);
        return elements !== undefined && int !== undefined && int >= 0 && int < elements.length
          ? updateFunction(args[0], ["elems", int + 1], 0, () => args[2])
          : undefined;
      }
      return undefined;
    }),
    defineValues("LArray", 1, (args) => {
      const elements = getList(args[0]);
      if (elements === undefined || elements.some((element) => getType(element) === undefined)) {
        return undefined;
      }
      return elements.some((element) => getType(element) === "bail")
        ? createBail(shapes)
        : shapes.array(["larray", args[0]]);
    }),
    defineValues("LSlice", 3, (args) => {
      if (getType(args[0]) !== "larray")
        return getType(args[0]) === undefined ? undefined : createBail(shapes);
      const elements = getList(getField(args[0], FIELDS.elems));
      if (elements === undefined) return undefined;
      const start = getRelative(args[1], elements.length, 0);
      const end = getRelative(args[2], elements.length, elements.length);
      if (start === undefined || end === undefined) return undefined;
      return start < 0 || end < 0
        ? createBail(shapes)
        : createArray(shapes, elements.slice(start, Math.max(end, start)));
    }),
    define("LResults", 2, (args) => {
      const elements = isOperator(args[0]) ? undefined : getList(args[0]);
      return elements === undefined || !isOperator(args[1])
        ? undefined
        : createTuple(getResults(shapes, elements, args[1]));
    }),
    defineStop("LEvery", (truth) => truth, true),
    defineStop("LSome", (truth) => !truth, false),
    define("LMap", 2, (args) => {
      const callback = args[1];
      if (isOperator(args[0]) || !isOperator(callback)) return undefined;
      if (getType(args[0]) !== "larray")
        return getType(args[0]) === undefined ? undefined : createBail(shapes);
      const elements = getList(getField(args[0], FIELDS.elems));
      if (elements === undefined) return undefined;
      return createArray(shapes, getResults(shapes, elements, callback));
    }),
    defineValues("LSetMethod", 3, (args) => {
      const receiverType = getType(args[0]);
      const otherType = getType(args[2]);
      if (receiverType === undefined || otherType === undefined) return undefined;
      if (receiverType !== "lset" || otherType !== "lset") return createBail(shapes);
      const left = getList(getField(args[0], FIELDS.elems));
      const right = getList(getField(args[2], FIELDS.elems));
      if (left === undefined || right === undefined) return undefined;
      const types = [...left, ...right].map(getType);
      if (types.includes(undefined)) return undefined;
      if (types.some((type) => COMPOSITES.has(type ?? ""))) return createBail(shapes);
      const isIn = (list: Value[]) => (element: Value) => hasElement(list, element);
      const isOut = (list: Value[]) => (element: Value) => {
        const has = hasElement(list, element);
        return has === undefined ? undefined : !has;
      };
      const isEvery = (list: Value[], other: Value[]) => {
        const hases = list.map(isIn(other));
        return hases.includes(false) ? false : hases.includes(undefined) ? undefined : true;
      };
      const isNone = (list: Value[], other: Value[]) => {
        const hases = list.map(isIn(other));
        return hases.includes(true) ? false : hases.includes(undefined) ? undefined : true;
      };
      const toBool = (truth: boolean | undefined) =>
        truth === undefined ? undefined : createBool(shapes, truth);
      switch (args[1]) {
        case "union": {
          const kept = keepElements(right, isOut(left));
          return createLiteralSet(shapes, kept && [...left, ...kept]);
        }
        case "intersection":
          return createLiteralSet(
            shapes,
            left.length <= right.length
              ? keepElements(left, isIn(right))
              : keepElements(right, isIn(left)),
          );
        case "difference":
          return createLiteralSet(shapes, keepElements(left, isOut(right)));
        case "symmetricDifference": {
          const leftKept = keepElements(left, isOut(right));
          const rightKept = keepElements(right, isOut(left));
          return createLiteralSet(shapes, leftKept && rightKept && [...leftKept, ...rightKept]);
        }
        case "isSubsetOf":
          return toBool(left.length <= right.length ? isEvery(left, right) : false);
        case "isSupersetOf":
          return toBool(left.length >= right.length ? isEvery(right, left) : false);
        case "isDisjointFrom":
          return toBool(isNone(left, right));
        default:
          return createBail(shapes);
      }
    }),
    define("LFilter", 2, (args) => {
      const callback = args[1];
      if (isOperator(args[0]) || !isOperator(callback)) return undefined;
      if (getType(args[0]) !== "larray")
        return getType(args[0]) === undefined ? undefined : createBail(shapes);
      const elements = getList(getField(args[0], FIELDS.elems));
      if (elements === undefined) return undefined;
      const results = getResults(shapes, elements, callback);
      if (results.some((result) => getType(result) === "bail")) return createBail(shapes);
      const truths = results.map(getTruthy);
      return truths.some((truth) => truth === undefined)
        ? undefined
        : createArray(
            shapes,
            elements.filter((_value, index) => truths[index]),
          );
    }),
  ];
};

const PLUS = 43;
const MINUS = 45;

const BN_BASE = 32768;
const MAX_MANTISSA = 2 ** 53;

const getMantissa = (limbs: Value[]) => {
  if (limbs.length === 0 || limbs.at(-1) === 0) return undefined;
  let total = 0;
  for (let index = limbs.length - 1; index >= 0; index--) {
    const limb = limbs[index];
    if (typeof limb !== "number" || !Number.isInteger(limb) || limb < 0 || limb >= BN_BASE) {
      return undefined;
    }
    total = total * BN_BASE + limb;
  }
  return total;
};

const getBitLength = (integer: number) =>
  integer < 2 ** 32 ? 32 - Math.clz32(integer) : 64 - Math.clz32(Math.floor(integer / 2 ** 32));

interface Finite {
  isNegative: boolean;
  mantissa: number;
  exponent: number;
}

const getFinite = (value: Value | undefined): Finite | undefined => {
  const kind = getField(value, FIELDS.k);
  const isNegative = getField(value, FIELDS.neg);
  const integer = getField(value, FIELDS.i);
  const limbs = getTuple(getField(value, FIELDS.m));
  const exponent = getField(value, FIELDS.e);
  if (typeof isNegative !== "boolean" || limbs === undefined || typeof exponent !== "number") {
    return undefined;
  }
  if (kind === "int") {
    if (typeof integer !== "number" || !Number.isInteger(integer) || integer === 0)
      return undefined;
    if (Math.abs(integer) >= INT_LIMIT || isNegative !== integer < 0) return undefined;
    if (limbs.length > 0 || exponent !== 0) return undefined;
    const magnitude = Math.abs(integer);
    const zeros = 31 - Math.clz32(magnitude & -magnitude);
    return { isNegative, mantissa: magnitude / 2 ** zeros, exponent: zeros };
  }
  const mantissa = getMantissa(limbs);
  if (kind !== "fin" || integer !== 0 || mantissa === undefined || mantissa % 2 === 0) {
    return undefined;
  }
  if (!Number.isInteger(exponent) || mantissa > MAX_MANTISSA || exponent < -1074) return undefined;
  if (exponent + getBitLength(mantissa) > 1024) return undefined;
  if (exponent >= 0 && exponent + getBitLength(mantissa) <= 30) return undefined;
  return { isNegative, mantissa, exponent };
};

const getDouble = (finite: Finite) =>
  (finite.isNegative ? -1 : 1) * finite.mantissa * 2 ** finite.exponent;

const getDoubleValue = (value: Value | undefined) => {
  const kind = getField(value, FIELDS.k);
  if ((kind !== "int" && kind !== "nzero") || getField(value, FIELDS.i) !== 0) {
    const finite = getFinite(value);
    return finite === undefined ? undefined : getDouble(finite);
  }
  const isNegative = getField(value, FIELDS.neg);
  const isZero =
    isNegative === (kind === "nzero") &&
    getTuple(getField(value, FIELDS.m))?.length === 0 &&
    getField(value, FIELDS.e) === 0;
  return isZero ? (isNegative ? -0 : 0) : undefined;
};

const createNumberRecord = (shapes: Shapes, value: number) => {
  if (!Number.isFinite(value)) return undefined;
  if (Object.is(value, -0)) return shapes.number(["nzero", true, 0, createTuple([]), 0]);
  if (Number.isInteger(value) && Math.abs(value) < INT_LIMIT) {
    return shapes.number(["int", value < 0, value, createTuple([]), 0]);
  }
  let mantissa = Math.abs(value);
  let exponent = 0;
  while (!Number.isInteger(mantissa)) {
    mantissa *= 2;
    exponent--;
  }
  while (mantissa % 2 === 0) {
    mantissa /= 2;
    exponent++;
  }
  const limbs: Value[] = [];
  for (let rest = mantissa; rest > 0; rest = Math.floor(rest / BN_BASE)) limbs.push(rest % BN_BASE);
  return shapes.number(["fin", value < 0, 0, createTuple(limbs), exponent]);
};

const defineFinite = (
  define: ReturnType<typeof createDefine>,
  shapes: Shapes,
  name: string,
  compute: (left: number, right: number) => number,
) =>
  define(name, 2, (args) => {
    const left = getDoubleValue(getValue(args[0]));
    const right = getDoubleValue(getValue(args[1]));
    return left === undefined || right === undefined
      ? undefined
      : createNumberRecord(shapes, compute(left, right));
  });

const getPower = (base: Finite, power: number) => {
  const mantissa = BigInt(base.mantissa) ** BigInt(power);
  const exponent = base.exponent * power;
  if (mantissa > BigInt(MAX_MANTISSA) || exponent < -1074 || exponent > 1023) return undefined;
  return getDouble({
    isNegative: base.isNegative && power % 2 === 1,
    mantissa: Number(mantissa),
    exponent,
  });
};

const getSmallInt = (value: Value | undefined) => {
  const kind = getField(value, FIELDS.k);
  if (kind === "nzero") return 0;
  const integer = getField(value, FIELDS.i);
  return kind === "int" && typeof integer === "number" ? integer : undefined;
};

const getNumber = (value: Value | undefined) => {
  const kind = getField(value, FIELDS.k);
  if (kind === "int") return getSmallInt(value);
  if (kind === "nzero") return -0;
  if (kind === "nan") return Number.NaN;
  if (kind === "inf") return getField(value, FIELDS.neg) === true ? -Infinity : Infinity;
  const finite = getFinite(value);
  return finite === undefined ? undefined : getDouble(finite);
};

const BITWISE = new Map<Value, (left: number, right: number) => number>([
  ["and", (left, right) => left & right],
  ["or", (left, right) => left | right],
  ["xor", (left, right) => left ^ right],
]);

const createEsNumberOperators = (callReplaced: CallReplaced): Builtin[] => {
  const define = createDefine(callReplaced);
  const shapes = createShapes();
  const zero = shapes.number(["int", false, 0, createTuple([]), 0]);
  const fromInteger = (value: number) => (value === 0 ? zero : createNumberRecord(shapes, value));
  const defineInt32 = (name: string, compute: (left: number, right: number) => number) =>
    define(name, 2, (args) => {
      const left = getNumber(getValue(args[0]));
      const right = getNumber(getValue(args[1]));
      return left === undefined || right === undefined
        ? undefined
        : fromInteger(compute(left, right));
    });
  return [
    define("NumBitwise", 3, (args) => {
      const operator = BITWISE.get(args[0]);
      const left = getNumber(getValue(args[1]));
      const right = getNumber(getValue(args[2]));
      return operator === undefined || left === undefined || right === undefined
        ? undefined
        : fromInteger(operator(left, right));
    }),
    defineInt32("NumLeftShift", (left, right) => left << right),
    defineInt32("NumSignedRightShift", (left, right) => left >> right),
    defineInt32("NumUnsignedRightShift", (left, right) => left >>> right),
    defineInt32("MathImul", (left, right) => Math.imul(left, right)),
    define("NumToString", 1, (args) => {
      const integer = getSmallInt(getValue(args[0]));
      return integer === undefined ? undefined : stringToUnits(String(integer));
    }),
    define("StrToNum", 1, (args) => {
      const units = getTuple(getValue(args[0]));
      if (units === undefined || units.length === 0 || units.length > 11) return undefined;
      const sign = units[0] === PLUS || units[0] === MINUS ? units[0] : undefined;
      const digits = sign === undefined ? units : units.slice(1);
      if (digits.length === 0 || digits.length > 10) return undefined;
      let value = 0;
      for (const digit of digits) {
        if (typeof digit !== "number" || digit < 48 || digit > 57) return undefined;
        value = value * 10 + (digit - 48);
      }
      if (value === 0 || value >= INT_LIMIT) return undefined;
      const integer = sign === MINUS ? -value : value;
      return shapes.number(["int", integer < 0, integer, createTuple([]), 0]);
    }),
    defineFinite(define, shapes, "NumAdd", (left, right) => left + right),
    defineFinite(define, shapes, "NumSubtract", (left, right) => left - right),
    defineFinite(define, shapes, "NumMultiply", (left, right) => left * right),
    defineFinite(define, shapes, "NumDivide", (left, right) => left / right),
    defineFinite(define, shapes, "NumRemainder", (left, right) => left % right),
    define("NumExponentiate", 2, (args) => {
      const base = getFinite(getValue(args[0]));
      const power = getField(getValue(args[1]), FIELDS.i);
      if (base === undefined || getField(getValue(args[1]), FIELDS.k) !== "int") return undefined;
      if (typeof power !== "number" || power < 1 || power > 2200) return undefined;
      const isInt = getField(getValue(args[0]), FIELDS.k) === "int";
      const bitLength = getBitLength(base.mantissa) + (isInt ? base.exponent : 0);
      if (power * bitLength > 2200) return undefined;
      const result = getPower(base, power);
      return result === undefined ? undefined : createNumberRecord(shapes, result);
    }),
    define("MathFloor", 1, (args) => {
      const value = getFinite(getValue(args[0]));
      return value === undefined || value.exponent >= 0
        ? undefined
        : createNumberRecord(shapes, Math.floor(getDouble(value)));
    }),
    define("NumCompare", 2, (args) => {
      const left = getNumber(getValue(args[0]));
      const right = getNumber(getValue(args[1]));
      if (left === undefined || right === undefined) return undefined;
      if (Number.isNaN(left) || Number.isNaN(right)) return undefined;
      return left < right ? -1 : left > right ? 1 : 0;
    }),
  ];
};

const isLimbs = (values: Value[]): values is number[] => {
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= BN_BASE) {
      return false;
    }
  }
  return true;
};

const getLimbs = (value: Value | undefined) => {
  const limbs = getTuple(value);
  return limbs !== undefined && isLimbs(limbs) ? limbs : undefined;
};

const isSmallFactor = (value: Value | undefined, least: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= least && value <= BN_BASE;

const createNormalized = (limbs: number[]) => {
  let top = limbs.length;
  while (top > 0 && limbs[top - 1] === 0) top--;
  return createTuple(top === limbs.length ? limbs : limbs.slice(0, top));
};

const multiplySmall = (limbs: number[], factor: number) => {
  if (factor === 0 || limbs.length === 0) return createTuple([]);
  const product: number[] = [];
  let carry = 0;
  for (let index = 0; index < limbs.length; index++) {
    const column = limbs[index] * factor + carry;
    product.push(column % BN_BASE);
    carry = Math.floor(column / BN_BASE);
  }
  if (carry !== 0) product.push(carry);
  return createTuple(product);
};

const MOST_COLUMN_PRODUCTS = 16_384;

const createEsBigNatOperators = (callReplaced: CallReplaced): Builtin[] => {
  const define = createDefine(callReplaced);
  return [
    define("BNAdd", 2, (args) => {
      const left = getValue(args[0]);
      const right = getValue(args[1]);
      const augend = getLimbs(left);
      const addend = getLimbs(right);
      if (augend === undefined || addend === undefined) return undefined;
      if (augend.length === 0) return right;
      if (addend.length === 0) return left;
      const length = Math.max(augend.length, addend.length);
      const sum: number[] = [];
      let carry = 0;
      for (let index = 0; index < length; index++) {
        const column = (augend[index] ?? 0) + (addend[index] ?? 0) + carry;
        sum.push(column % BN_BASE);
        carry = Math.floor(column / BN_BASE);
      }
      if (carry !== 0) sum.push(carry);
      return createTuple(sum);
    }),
    define("BNSub", 2, (args) => {
      const left = getValue(args[0]);
      const minuend = getLimbs(left);
      const subtrahend = getLimbs(getValue(args[1]));
      if (minuend === undefined || subtrahend === undefined) return undefined;
      if (subtrahend.length === 0) return left;
      const difference: number[] = [];
      let borrow = 0;
      for (let index = 0; index < minuend.length; index++) {
        const column = minuend[index] - (subtrahend[index] ?? 0) - borrow;
        borrow = column < 0 ? 1 : 0;
        difference.push(column < 0 ? column + BN_BASE : column);
      }
      return createNormalized(difference);
    }),
    define("BNMulSmall", 2, (args) => {
      const limbs = getLimbs(getValue(args[0]));
      const factor = getValue(args[1]);
      return limbs === undefined || !isSmallFactor(factor, 0)
        ? undefined
        : multiplySmall(limbs, factor);
    }),
    define("BNMul", 2, (args) => {
      const left = getLimbs(getValue(args[0]));
      const right = getLimbs(getValue(args[1]));
      if (left === undefined || right === undefined) return undefined;
      if (Math.min(left.length, right.length) > MOST_COLUMN_PRODUCTS) return undefined;
      if (left.length === 0 || right.length === 0) return createTuple([]);
      if (right.length === 1) return multiplySmall(left, right[0]);
      if (left.length === 1) return multiplySmall(right, left[0]);
      // eslint-disable-next-line unicorn/no-new-array
      const columns = new Array<number>(left.length + right.length).fill(0);
      for (let column = 0; column < left.length + right.length - 1; column++) {
        const last = Math.min(column, left.length - 1);
        let low = 0;
        let high = 0;
        for (
          let index = column >= right.length ? column - right.length + 1 : 0;
          index <= last;
          index++
        ) {
          const product = left[index] * right[column - index];
          low += product % BN_BASE;
          high += Math.floor(product / BN_BASE);
        }
        columns[column] += low;
        columns[column + 1] += high;
      }
      const product: number[] = [];
      let carry = 0;
      for (let index = 0; index < columns.length; index++) {
        const value = columns[index] + carry;
        product.push(value % BN_BASE);
        carry = Math.floor(value / BN_BASE);
      }
      for (; carry !== 0; carry = Math.floor(carry / BN_BASE)) product.push(carry % BN_BASE);
      return createNormalized(product);
    }),
    define("BNShiftRight", 2, (args) => {
      const limbs = getLimbs(getValue(args[0]));
      const shift = getValue(args[1]);
      if (
        limbs === undefined ||
        typeof shift !== "number" ||
        !Number.isInteger(shift) ||
        shift < 0
      ) {
        return undefined;
      }
      const whole = Math.floor(shift / 15);
      const kept = limbs.length - whole;
      if (kept <= 0) return createTuple([]);
      const low = 2 ** (shift % 15);
      const high = 2 ** (15 - (shift % 15));
      // eslint-disable-next-line unicorn/no-new-array
      const shifted = new Array<number>(kept);
      for (let index = 0; index < kept; index++) {
        shifted[index] =
          Math.floor(limbs[index + whole] / low) + ((limbs[index + whole + 1] ?? 0) % low) * high;
      }
      return createNormalized(shifted);
    }),
    define("BNDivModSmall", 2, (args) => {
      const limbs = getLimbs(getValue(args[0]));
      const divisor = getValue(args[1]);
      if (limbs === undefined || !isSmallFactor(divisor, 1)) return undefined;
      // eslint-disable-next-line unicorn/no-new-array
      const quotient = new Array<number>(limbs.length);
      let remainder = 0;
      for (let index = limbs.length - 1; index >= 0; index--) {
        const current = remainder * BN_BASE + limbs[index];
        quotient[index] = Math.floor(current / divisor);
        remainder = current % divisor;
      }
      return createTuple([createNormalized(quotient), remainder]);
    }),
    define("BNBitLength", 1, (args) => {
      const limbs = getLimbs(getValue(args[0]));
      if (limbs === undefined) return undefined;
      return limbs.length === 0 ? 0 : (limbs.length - 1) * 15 + 32 - Math.clz32(limbs.at(-1) ?? 0);
    }),
  ];
};

const isLazyFunction = (value: Value) => typeof value === "object" && value.kind === "LazyFunction";

const HEAP_PAGE_SIZE = 256;
const NAMED_BUCKET = -1;
const INDEX_LIMIT = [52, 50, 57, 52, 57, 54, 55, 50, 57, 53];

const isBelowIndexLimit = (units: number[]) => {
  if (units.length !== INDEX_LIMIT.length) return units.length < INDEX_LIMIT.length;
  const index = units.findIndex((unit, position) => unit !== INDEX_LIMIT[position]);
  return index !== -1 && units[index] < INDEX_LIMIT[index];
};

const isIntegers = (values: Value[]): values is number[] =>
  values.every((value) => typeof value === "number");

const getIndexUnits = (key: Value | undefined) => {
  const type = getType(key);
  if (type === undefined) return undefined;
  if (type !== "string") return [];
  const units = getTuple(getField(key, FIELDS.value));
  if (units === undefined || !isIntegers(units)) return undefined;
  return units.length > 0 &&
    units.every((unit) => unit >= 48 && unit <= 57) &&
    (units.length === 1 || units[0] !== 48) &&
    isBelowIndexLimit(units)
    ? units
    : [];
};

const NUMBER_STRING_UNITS = new Set([
  ...Array.from({ length: 10 }, (_value, index) => 48 + index),
  43,
  45,
  46,
  101,
  78,
  97,
  73,
  110,
  102,
  105,
  116,
  121,
]);

const getCanonicalInteger = (units: number[]) => {
  const isNegative = units[0] === MINUS;
  const digits = isNegative ? units.slice(1) : units;
  if (digits.length === 0 || digits.length > 10 || digits[0] === 48) return undefined;
  if (!digits.every((unit) => unit >= 48 && unit <= 57)) return undefined;
  const value = digits.reduce((total, unit) => total * 10 + unit - 48, 0);
  if (value >= INT_LIMIT) return undefined;
  return isNegative ? -value : value;
};

const getBucket = (units: number[]) =>
  units.length === 0
    ? NAMED_BUCKET
    : units.length <= 2
      ? 0
      : units.slice(0, -2).reduce((value, unit) => value * 10 + unit - 48, 0);

const getConstant = (context: Context | undefined, name: string) =>
  context?.environment.constants.get(`${name}@ESRuntime`);

const getPageEntry = (page: Value | undefined, slot: number) => {
  if (page === undefined || !isCanonicalPage(page)) return getTuple(page)?.[slot];
  return slot < page.records.length ? getPageRecord(page, slot) : undefined;
};

const getHeapEntry = (pages: Value | undefined, index: Value) =>
  typeof index === "number" && Number.isInteger(index) && index >= 1
    ? getPageEntry(
        getTuple(pages)?.[Math.floor((index - 1) / HEAP_PAGE_SIZE)],
        (index - 1) % HEAP_PAGE_SIZE,
      )
    : undefined;

const hasKey = (functionValue: FunctionValue, key: Value) => {
  const position = findDomainPosition(functionValue, key);
  return position === undefined ? isElementOf(key, getDomain(functionValue)) : position !== -1;
};

const getEntry = (functionValue: FunctionValue, key: Value) => {
  const position = findDomainPosition(functionValue, key);
  if (position === undefined) {
    return isElementOf(key, getDomain(functionValue))
      ? applyFunction(functionValue, key)
      : undefined;
  }
  return position === -1 ? undefined : functionValue.range[position];
};

const getOwnDescriptor = (
  object: Value | undefined,
  key: Value | undefined,
  absent: Value | undefined,
) => {
  const units = getIndexUnits(key);
  const props = getField(object, FIELDS.props);
  if (units === undefined || key === undefined || !isFunctionValue(props)) return undefined;
  const bucket = getBucket(units);
  const keys = getEntry(props, bucket);
  if (keys !== undefined && !isFunctionValue(keys)) return undefined;
  return (
    (keys === undefined ? undefined : getEntry(keys, key)) ??
    (getField(object, FIELDS.randomKeys) === undefined ? absent : undefined)
  );
};

const ORDINARY_CLASSES = new Set(["ordinary", "immutableProto"]);

const isOrdinaryObject = (record: Value | undefined): record is FunctionValue => {
  const kind = getField(record, FIELDS.class);
  return typeof kind === "string" && ORDINARY_CLASSES.has(kind);
};

const getBoolean = (value: Value | undefined) =>
  getType(value) === "boolean" ? getField(value, FIELDS.value) : undefined;

const isDataDescriptor = (descriptor: Value, absent: Value) => {
  const value = getField(descriptor, FIELDS.value);
  const writable = getField(descriptor, FIELDS.writable);
  return value === undefined || writable === undefined
    ? undefined
    : !isEqualLikeTlc(value, absent) || !isEqualLikeTlc(writable, absent);
};

const isChainWritable = (
  pages: Value | undefined,
  proto: Value | undefined,
  key: Value,
  absent: Value,
) => {
  let current = proto;
  while (getType(current) === "object") {
    const record = getHeapEntry(pages, getField(current, FIELDS.id) ?? 0);
    if (!isOrdinaryObject(record)) return false;
    const descriptor = getOwnDescriptor(record, key, absent);
    if (descriptor === undefined) return false;
    if (descriptor !== absent) {
      return (
        isDataDescriptor(descriptor, absent) === true &&
        getBoolean(getField(descriptor, FIELDS.writable)) === true
      );
    }
    current = getField(record, FIELDS.proto);
  }
  return getType(current) === "null";
};

const putNewProp = (record: Value, key: Value, units: number[], descriptor: Value) => {
  const props = getField(record, FIELDS.props);
  const keys = getTuple(getField(record, FIELDS.keys));
  if (!isFunctionValue(props) || keys === undefined) return undefined;
  const bucket = getBucket(units);
  const pair = createFunction([[key, descriptor]]);
  const bucketProps = getEntry(props, bucket);
  if (bucketProps !== undefined && !isFunctionValue(bucketProps)) return undefined;
  const withProps = updateFunction(record, ["props"], 0, () =>
    bucketProps === undefined
      ? combineFunctions(createFunction([[bucket, pair]]), props)
      : updateFunction(props, [bucket], 0, () => combineFunctions(pair, bucketProps)),
  );
  return bucket === NAMED_BUCKET
    ? updateFunction(withProps, ["keys"], 0, () => createTuple(keys.concat([key])))
    : withProps;
};

const setObject = (state: Value, id: number, record: Value) => {
  const written = getField(state, FIELDS.written);
  const mark = getField(getField(state, FIELDS.writeMark), FIELDS.objects);
  if (typeof written !== "boolean" || typeof mark !== "number") return undefined;
  const path = [
    "pages",
    Math.floor((id - 1) / HEAP_PAGE_SIZE) + 1,
    ((id - 1) % HEAP_PAGE_SIZE) + 1,
  ];
  const withObject = updateFunction(state, ["objs"], 0, (objects) =>
    updateFunction(objects, path, 0, () => record),
  );
  return updateFunction(withObject, ["written"], 0, () => written || id <= mark);
};

interface Assigned {
  state: Value;
  index: number;
}

const assignKeys = (
  shapes: Shapes,
  state: Value,
  end: Value,
  from: Value,
  keys: Value[],
  absent: Value,
): Assigned | undefined => {
  const pages = getField(getField(state, FIELDS.objs), FIELDS.pages);
  const toId = getField(end, FIELDS.id);
  const fromId = getField(from, FIELDS.id);
  if (typeof toId !== "number" || typeof fromId !== "number" || toId === fromId) return undefined;
  const source = getHeapEntry(pages, fromId);
  let target = getHeapEntry(pages, toId);
  if (!isOrdinaryObject(source) || !isOrdinaryObject(target)) return undefined;
  const isTrue = createBool(shapes, true);
  let isWritten = false;
  let index = 0;
  for (; index < keys.length; index++) {
    const key = keys[index];
    const own = getOwnDescriptor(source, key, absent);
    if (own === undefined) break;
    if (own === absent) continue;
    const isEnumerable = getBoolean(getField(own, FIELDS.enumerable));
    if (isEnumerable === false) continue;
    const value = getField(own, FIELDS.value);
    const units = getIndexUnits(key);
    if (
      isEnumerable !== true ||
      isDataDescriptor(own, absent) !== true ||
      value === undefined ||
      isEqualLikeTlc(value, absent) ||
      getField(value, FIELDS.host) === "random" ||
      units === undefined ||
      getOwnDescriptor(target, key, absent) !== absent ||
      getField(target, FIELDS.ext) !== true ||
      !isChainWritable(pages, getField(target, FIELDS.proto), key, absent)
    ) {
      break;
    }
    const next = putNewProp(
      target,
      key,
      units,
      shapes.descriptor([value, isTrue, absent, absent, isTrue, isTrue]),
    );
    if (next === undefined) break;
    target = next;
    isWritten = true;
  }
  if (!isWritten) return index === 0 ? undefined : { state, index };
  const written = setObject(state, toId, target);
  return written === undefined ? undefined : { state: written, index };
};

const createOk = (shapes: Shapes, state: Value, value: Value, empty: Value) =>
  shapes.ok([state, shapes.completion(["normal", value, empty])]);

const getEnvironment = (state: Value, index: Value) =>
  getHeapEntry(getField(getField(state, FIELDS.envs), FIELDS.pages), index);

const getObjectDescriptor = (shapes: Shapes, state: Value, environment: Value, name: Value) => {
  const object = getHeapEntry(
    getField(getField(state, FIELDS.objs), FIELDS.pages),
    getField(getField(environment, FIELDS.obj), FIELDS.id) ?? 0,
  );
  return getField(object, FIELDS.class) === "ordinary"
    ? getOwnDescriptor(object, shapes.value(["string", name]), undefined)
    : undefined;
};

interface BindingConstants {
  empty: Value;
  absent: Value;
}

const getHasBinding = (
  shapes: Shapes,
  state: Value,
  environment: Value,
  name: Value,
  constants: BindingConstants,
): Value | undefined => {
  const kind = getField(environment, FIELDS.kind);
  const bindings = getField(environment, FIELDS.b);
  if (typeof kind === "string" && DECLARATIVE_KINDS.has(kind)) {
    return isFunctionValue(bindings)
      ? createOk(shapes, state, createBool(shapes, hasKey(bindings, name)), constants.empty)
      : undefined;
  }
  if (kind === "global") {
    const declarative = getField(
      getEnvironment(state, getField(environment, FIELDS.declRec) ?? 0),
      FIELDS.b,
    );
    if (!isFunctionValue(declarative)) return undefined;
    if (hasKey(declarative, name)) {
      return createOk(shapes, state, createBool(shapes, true), constants.empty);
    }
    const objectEnvironment = getEnvironment(state, getField(environment, FIELDS.objRec) ?? 0);
    return getField(objectEnvironment, FIELDS.kind) === "object" && objectEnvironment !== undefined
      ? getHasBinding(shapes, state, objectEnvironment, name, constants)
      : undefined;
  }
  return kind === "object" &&
    getField(environment, FIELDS.withEnv) === false &&
    getObjectDescriptor(shapes, state, environment, name) !== undefined
    ? createOk(shapes, state, createBool(shapes, true), constants.empty)
    : undefined;
};

const getUnitsValue = (value: Value | undefined) => {
  const units = getTuple(value);
  return units !== undefined && isIntegers(units) ? value : undefined;
};

const getModuleRecord = (state: Value, module: Value | undefined) =>
  typeof module === "number" && module >= 1
    ? getTuple(getField(state, FIELDS.modules))?.[module - 1]
    : undefined;

const getModuleEnvironment = (state: Value, record: Value | undefined) => {
  const index = getField(record, FIELDS.env);
  return typeof index === "number" && index !== 0 ? getEnvironment(state, index) : undefined;
};

const getImportValue = (
  shapes: Shapes,
  state: Value,
  target: Value,
  constants: BindingConstants,
) => {
  const environment = getModuleEnvironment(
    state,
    getModuleRecord(state, getField(target, FIELDS.module)),
  );
  const name = getUnitsValue(getField(target, FIELDS.name));
  const bindings = getField(environment, FIELDS.b);
  const binding =
    name !== undefined &&
    getField(environment, FIELDS.kind) === "module" &&
    isFunctionValue(bindings)
      ? getEntry(bindings, name)
      : undefined;
  const value = getField(binding, FIELDS.value);
  const type = getType(value);
  return value === undefined ||
    type === undefined ||
    type === "import" ||
    getField(binding, FIELDS.init) !== true
    ? undefined
    : createOk(shapes, state, value, constants.empty);
};

const getBindingValue = (
  shapes: Shapes,
  state: Value,
  environment: Value,
  name: Value,
  constants: BindingConstants,
): Value | undefined => {
  const kind = getField(environment, FIELDS.kind);
  const bindings = getField(environment, FIELDS.b);
  if (typeof kind === "string" && DECLARATIVE_KINDS.has(kind)) {
    const binding = isFunctionValue(bindings) ? getEntry(bindings, name) : undefined;
    if (binding === undefined) return undefined;
    const value = getField(binding, FIELDS.value);
    const isModule = kind === "module";
    const type = getType(value);
    if (isModule && type === "import" && value !== undefined) {
      return getImportValue(shapes, state, value, constants);
    }
    return value === undefined ||
      (isModule && type === undefined) ||
      getField(binding, FIELDS.init) !== true
      ? undefined
      : createOk(shapes, state, value, constants.empty);
  }
  if (kind === "global") {
    const declarativeEnvironment = getEnvironment(
      state,
      getField(environment, FIELDS.declRec) ?? 0,
    );
    const declarative = getField(declarativeEnvironment, FIELDS.b);
    if (!isFunctionValue(declarative) || declarativeEnvironment === undefined) return undefined;
    const target = hasKey(declarative, name)
      ? declarativeEnvironment
      : getEnvironment(state, getField(environment, FIELDS.objRec) ?? 0);
    return target === undefined
      ? undefined
      : getBindingValue(shapes, state, target, name, constants);
  }
  if (kind !== "object") return undefined;
  const descriptor = getObjectDescriptor(shapes, state, environment, name);
  const value = getField(descriptor, FIELDS.value);
  const writable = getField(descriptor, FIELDS.writable);
  return value !== undefined &&
    writable !== undefined &&
    (!isEqualLikeTlc(value, constants.absent) || !isEqualLikeTlc(writable, constants.absent))
    ? createOk(shapes, state, value, constants.empty)
    : undefined;
};

const getBindingConstants = (context: Context): BindingConstants | undefined => {
  const empty = getConstant(context, "Empty");
  const absent = getConstant(context, "Absent");
  return empty === undefined ||
    absent === undefined ||
    !isModelValue(absent) ||
    absent.type !== undefined
    ? undefined
    : { empty, absent };
};

const createLazyOperator = (
  callReplaced: CallReplaced,
  name: string,
  arity: number,
  evaluateLazy: (args: Expression[], context: Context) => Value,
  evaluateValues: (args: Value[], context: Context) => Value | undefined,
): Builtin => ({
  kind: "Builtin",
  name,
  arity,
  isLazy: true,
  evaluate: (args, context) => {
    // eslint-disable-next-line unicorn/no-new-array
    const expressions = new Array<Expression>(args.length);
    for (let index = 0; index < args.length; index++) {
      const argument = args[index];
      if (!isOperator(argument) || argument.expression === undefined)
        return callReplaced(name, args, context);
      expressions[index] = argument.expression;
    }
    return context === undefined
      ? callReplaced(name, args, context)
      : evaluateLazy(expressions, context);
  },
  evaluateLazy,
  evaluateValues,
  evaluateUnary: undefined,
  evaluateBinary: undefined,
});

const getLazyArguments = (args: Expression[], from: number, context: Context) =>
  args.slice(from).map((argument) => getLazyArgument(argument, context));

const createBindingOperator = (
  callReplaced: CallReplaced,
  shapes: Shapes,
  name: string,
  arity: number,
  getBinding: typeof getHasBinding,
) =>
  createLazyOperator(
    callReplaced,
    name,
    arity,
    (args, context) => {
      const keepLazyContext = toKeepLazyContext(context);
      const state = evaluate(args[0], keepLazyContext);
      const pages = getField(getField(state, FIELDS.envs), FIELDS.pages);
      if (pages === undefined) {
        return callReplaced(name, [state, ...getLazyArguments(args, 1, context)], context);
      }
      const index = evaluate(args[1], keepLazyContext);
      const environment = getHeapEntry(pages, index);
      if (environment === undefined) {
        return callReplaced(name, [state, index, ...getLazyArguments(args, 2, context)], context);
      }
      const bindingName = evaluate(args[2], context);
      const constants = getBindingConstants(context);
      const result =
        constants === undefined
          ? undefined
          : getBinding(shapes, state, environment, bindingName, constants);
      return (
        result ??
        callReplaced(
          name,
          [state, index, bindingName, ...getLazyArguments(args, 3, context)],
          context,
        )
      );
    },
    (args, context) => {
      const environment = getHeapEntry(
        getField(getField(args[0], FIELDS.envs), FIELDS.pages),
        args[1],
      );
      const constants = getBindingConstants(context);
      return environment === undefined || constants === undefined
        ? undefined
        : getBinding(shapes, args[0], environment, args[2], constants);
    },
  );

const isSameUnits = (name: Value | undefined, units: number[]) => {
  const elements = getTuple(name);
  if (elements === undefined) return undefined;
  if (elements.length !== units.length) return false;
  for (let index = 0; index < units.length; index++) {
    const element = elements[index];
    if (typeof element !== "number") return undefined;
    if (element !== units[index]) return false;
  }
  return true;
};

const findLocalExport = (exports: Value[], units: number[]) => {
  let found: Value | undefined;
  for (let index = 0; index < exports.length; index++) {
    const isSame = isSameUnits(getField(exports[index], FIELDS.exportName), units);
    if (isSame === undefined) return undefined;
    if (isSame && found === undefined) found = exports[index];
  }
  return found;
};

const isExportName = (exports: Value[], units: number[]) => {
  for (let index = 0; index < exports.length; index++) {
    const isSame = isSameUnits(exports[index], units);
    if (isSame !== false) return isSame;
  }
  return false;
};

const getExportValue = (
  shapes: Shapes,
  state: Value,
  slots: Value,
  exports: Value[],
  units: number[],
  constants: BindingConstants,
) => {
  const isExport = isExportName(exports, units);
  if (isExport !== true) {
    return isExport === false
      ? createOk(shapes, state, shapes.type(["undefined"]), constants.empty)
      : undefined;
  }
  const record = getModuleRecord(state, getField(slots, FIELDS.module));
  const kind = getField(record, FIELDS.kind);
  const localExports = getTuple(getField(record, FIELDS.localExports));
  if (typeof kind !== "string" || kind === "synthetic" || localExports === undefined) {
    return undefined;
  }
  const localName = getField(findLocalExport(localExports, units), FIELDS.localName);
  const environment = getModuleEnvironment(state, record);
  return localName === undefined || environment === undefined
    ? undefined
    : getBindingValue(shapes, state, environment, localName, constants);
};

const createNamespaceGet = (callReplaced: CallReplaced, shapes: Shapes) =>
  createLazyOperator(
    callReplaced,
    "NamespaceGet",
    3,
    (args, context) => {
      const keepLazyContext = toKeepLazyContext(context);
      const state = evaluate(args[0], keepLazyContext);
      const namespace = evaluate(args[1], keepLazyContext);
      const object = getHeapEntry(
        getField(getField(state, FIELDS.objs), FIELDS.pages),
        getField(namespace, FIELDS.id) ?? 0,
      );
      const slots = getField(object, FIELDS.slots);
      const exports = getTuple(getField(slots, FIELDS.exports));
      const constants = getBindingConstants(context);
      if (
        slots === undefined ||
        getField(slots, FIELDS.deferred) !== false ||
        exports === undefined ||
        constants === undefined
      ) {
        return callReplaced(
          "NamespaceGet",
          [state, namespace, getLazyArgument(args[2], context)],
          context,
        );
      }
      if (exports.length === 0)
        return createOk(shapes, state, shapes.type(["undefined"]), constants.empty);
      const key = evaluate(args[2], context);
      const units = getTuple(getField(key, FIELDS.value));
      const result =
        units === undefined || !isIntegers(units)
          ? undefined
          : getExportValue(shapes, state, slots, exports, units, constants);
      return result ?? callReplaced("NamespaceGet", [state, namespace, key], context);
    },
    (args, context) => {
      const object = getHeapEntry(
        getField(getField(args[0], FIELDS.objs), FIELDS.pages),
        getField(args[1], FIELDS.id) ?? 0,
      );
      const slots = getField(object, FIELDS.slots);
      const exports = getTuple(getField(slots, FIELDS.exports));
      const constants = getBindingConstants(context);
      if (
        slots === undefined ||
        getField(slots, FIELDS.deferred) !== false ||
        exports === undefined ||
        constants === undefined
      ) {
        return undefined;
      }
      if (exports.length === 0)
        return createOk(shapes, args[0], shapes.type(["undefined"]), constants.empty);
      const units = getTuple(getField(args[2], FIELDS.value));
      return units === undefined || !isIntegers(units)
        ? undefined
        : getExportValue(shapes, args[0], slots, exports, units, constants);
    },
  );

const getIdentifierValue = (
  shapes: Shapes,
  state: Value,
  first: Value,
  name: Value,
  size: number,
  constants: BindingConstants,
) => {
  let environment: Value | undefined = first;
  for (let step = 0; step < size && environment !== undefined; step++) {
    const kind = getField(environment, FIELDS.kind);
    if (kind === "global") {
      const objectEnvironment = getEnvironment(state, getField(environment, FIELDS.objRec) ?? 0);
      return getField(objectEnvironment, FIELDS.withEnv) === false
        ? getBindingValue(shapes, state, environment, name, constants)
        : undefined;
    }
    const bindings = getField(environment, FIELDS.b);
    if (typeof kind !== "string" || !DECLARATIVE_KINDS.has(kind) || !isFunctionValue(bindings)) {
      return undefined;
    }
    if (hasKey(bindings, name)) {
      return getBindingValue(shapes, state, environment, name, constants);
    }
    const outer = getField(environment, FIELDS.outer);
    environment =
      typeof outer === "number" && outer !== 0 ? getEnvironment(state, outer) : undefined;
  }
  return undefined;
};

const isBooleanLiteral = (expression: Expression) =>
  expression.kind === "Identifier" && (expression.name === "TRUE" || expression.name === "FALSE");

const createIdentifierValue = (callReplaced: CallReplaced, shapes: Shapes) =>
  createLazyOperator(
    callReplaced,
    "IdentifierValue",
    5,
    (args, context) => {
      if (!isBooleanLiteral(args[3])) {
        return callReplaced("IdentifierValue", getLazyArguments(args, 0, context), context);
      }
      const keepLazyContext = toKeepLazyContext(context);
      const index = evaluate(args[1], keepLazyContext);
      if (typeof index !== "number" || index === 0) {
        return callReplaced(
          "IdentifierValue",
          [getLazyArgument(args[0], context), index, ...getLazyArguments(args, 2, context)],
          context,
        );
      }
      const state = evaluate(args[0], keepLazyContext);
      const environment = getEnvironment(state, index);
      const size = getField(getField(state, FIELDS.envs), FIELDS.size);
      const constants = getBindingConstants(context);
      if (
        environment === undefined ||
        typeof getField(environment, FIELDS.kind) !== "string" ||
        typeof size !== "number" ||
        constants === undefined
      ) {
        return callReplaced(
          "IdentifierValue",
          [state, index, ...getLazyArguments(args, 2, context)],
          context,
        );
      }
      const name = evaluate(args[2], context);
      const result =
        getUnitsValue(name) === undefined
          ? undefined
          : getIdentifierValue(shapes, state, environment, name, size, constants);
      return (
        result ??
        callReplaced(
          "IdentifierValue",
          [state, index, name, ...getLazyArguments(args, 3, context)],
          context,
        )
      );
    },
    (args, context) => {
      const state = args[0];
      const index = args[1];
      if (typeof index !== "number" || index === 0) return undefined;
      const environment = getEnvironment(state, index);
      const size = getField(getField(state, FIELDS.envs), FIELDS.size);
      const constants = getBindingConstants(context);
      return environment === undefined ||
        typeof getField(environment, FIELDS.kind) !== "string" ||
        typeof size !== "number" ||
        constants === undefined ||
        getUnitsValue(args[2]) === undefined
        ? undefined
        : getIdentifierValue(shapes, state, environment, args[2], size, constants);
    },
  );

const getFloatRounding = (precision: number) =>
  precision === 11
    ? Math.f16round
    : precision === 24
      ? Math.fround
      : precision === 53
        ? Number
        : undefined;

const getBinaryExponent = (magnitude: number) => {
  const exponent = Math.floor(Math.log2(magnitude));
  if (2 ** exponent > magnitude) return exponent - 1;
  return 2 ** (exponent + 1) <= magnitude ? exponent + 1 : exponent;
};

const getFloatBytes = (value: number, precision: number, exponentBits: number) => {
  const fractionBits = precision - 1;
  const bias = 2 ** (exponentBits - 1) - 1;
  const isNonzeroFinite = Number.isFinite(value) && value !== 0;
  const exponent = isNonzeroFinite ? Math.max(getBinaryExponent(Math.abs(value)), 1 - bias) : 0;
  const significand = isNonzeroFinite ? Math.abs(value) / 2 ** (exponent - fractionBits) : 0;
  const biased = !Number.isFinite(value)
    ? 2 * bias + 1
    : significand >= 2 ** fractionBits
      ? exponent + bias
      : 0;
  const fraction = Number.isNaN(value) ? 2 ** (fractionBits - 1) : significand % 2 ** fractionBits;
  const sign = value < 0 || Object.is(value, -0) ? 1 : 0;
  const byteCount = (precision + exponentBits) / 8;
  const lowBytes = Math.max(byteCount - 4, 0);
  const low = fraction % 2 ** (lowBytes * 8);
  const top =
    (sign * 2 ** exponentBits + biased) * 2 ** (fractionBits - lowBytes * 8) +
    Math.floor(fraction / 2 ** (lowBytes * 8));
  // eslint-disable-next-line unicorn/no-new-array
  const bytes = new Array<number>(byteCount);
  for (let index = 0; index < byteCount; index++) {
    bytes[index] =
      index < lowBytes
        ? Math.floor(low / 256 ** index) % 256
        : Math.floor(top / 256 ** (index - lowBytes)) % 256;
  }
  return bytes;
};

const getFloatFromBytes = (bytes: number[], precision: number, exponentBits: number) => {
  const fractionBits = precision - 1;
  const bias = 2 ** (exponentBits - 1) - 1;
  const lowBytes = Math.max(bytes.length - 4, 0);
  const lowBits = lowBytes * 8;
  let low = 0;
  let top = 0;
  for (let index = bytes.length - 1; index >= 0; index--) {
    if (index < lowBytes) low = low * 256 + bytes[index];
    else top = top * 256 + bytes[index];
  }
  const topFractionBits = fractionBits - lowBits;
  const isNegative = top >= 2 ** (topFractionBits + exponentBits);
  const biased = Math.floor(top / 2 ** topFractionBits) % 2 ** exponentBits;
  const fraction = (top % 2 ** topFractionBits) * 2 ** lowBits + low;
  if (biased === 2 ** exponentBits - 1)
    return fraction === 0 ? (isNegative ? -Infinity : Infinity) : Number.NaN;
  const magnitude =
    biased === 0
      ? fraction * 2 ** (1 - bias - fractionBits)
      : (fraction + 2 ** fractionBits) * 2 ** (biased - bias - fractionBits);
  return isNegative ? -magnitude : magnitude;
};

const MOD_FIELDS = {
  indirectExports: createField("indirectExports"),
  starExports: createField("starExports"),
  importName: createField("importName"),
  isNamespace: createField("isNamespace"),
  isDeferred: createField("isDeferred"),
  isSource: createField("isSource"),
  request: createField("request"),
  node: createField("node"),
  exportNames: createField("exportNames"),
};

const MOD_SHAPES = {
  kindOnly: createShape(["kind"]),
  resolved: createShape(["kind", "module", "name", "namespace", "deferred", "source"]),
  resolveResult: createShape(["result", "set"]),
  exportedNames: createShape(["names", "set"]),
};

const NO_RESOLUTION_VALUE = MOD_SHAPES.kindOnly(["null"]);
const AMBIGUOUS_RESOLUTION_VALUE = MOD_SHAPES.kindOnly(["ambiguous"]);
const EMPTY_TUPLE_VALUE = createTuple([]);
const DEFAULT_EXPORT_UNITS = new TextUnits("default");

const exportIndexCache = new WeakMap<object, Map<string, Value> | null>();

const getUnitsText = (value: Value | undefined): string | undefined => {
  if (typeof value !== "object" || value.kind !== "Function") return undefined;
  if (value instanceof TextUnits) return value.text;
  const elements = getTuple(value);
  if (elements === undefined) return undefined;
  const len = elements.length;
  if (len === 0) return "";
  let out = "";
  for (let i = 0; i < len; i++) {
    const unit = elements[i];
    if (typeof unit !== "number" || unit < 0 || unit > 0xffff) return undefined;
    out += String.fromCharCode(unit);
  }
  return out;
};

const getExportEntryMap = (listVal: Value | undefined): Map<string, Value> | null => {
  if (typeof listVal !== "object" || listVal.kind !== "Function") return null;
  const cached = exportIndexCache.get(listVal);
  if (cached !== undefined) return cached;
  const entries = getTuple(listVal);
  if (entries === undefined) {
    exportIndexCache.set(listVal, null);
    return null;
  }
  const map = new Map<string, Value>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const key = getUnitsText(getField(entry, FIELDS.exportName));
    if (key === undefined) {
      exportIndexCache.set(listVal, null);
      return null;
    }
    if (!map.has(key)) map.set(key, entry);
  }
  exportIndexCache.set(listVal, map);
  return map;
};

const getSyntheticExportNames = (record: Value): Value[] | undefined => {
  const node = getField(record, MOD_FIELDS.node);
  if (node === undefined) return undefined;
  if (isModelValue(node)) return [DEFAULT_EXPORT_UNITS];
  return getTuple(getField(node, MOD_FIELDS.exportNames));
};

const getLoadedModuleIndex = (record: Value, request: Value | undefined): number | undefined => {
  if (request === undefined) return undefined;
  const loaded = getField(record, FIELDS.loaded);
  if (!isFunctionValue(loaded)) return undefined;
  const target = getEntry(loaded, request);
  return typeof target === "number" ? target : undefined;
};

const resolveExportNative = (
  modules: Value[],
  modIndex: number,
  nameVal: Value,
  nameKey: string,
  visitedPairs: Map<string, Value | null>,
  trackSet: boolean,
): Value | undefined => {
  const record = modules[modIndex - 1];
  if (record === undefined) return undefined;
  const kind = getField(record, FIELDS.kind);
  if (typeof kind !== "string") return undefined;
  if (kind === "synthetic") {
    const synNames = getSyntheticExportNames(record);
    if (synNames === undefined) return undefined;
    for (let i = 0; i < synNames.length; i++) {
      if (getUnitsText(synNames[i]) === nameKey) {
        return MOD_SHAPES.resolved(["binding", modIndex, nameVal, false, false, false]);
      }
    }
    return NO_RESOLUTION_VALUE;
  }
  const pairKey = `${modIndex}\0${nameKey}`;
  if (visitedPairs.has(pairKey)) return NO_RESOLUTION_VALUE;
  visitedPairs.set(pairKey, trackSet ? createTuple([modIndex, nameVal]) : null);
  const localMap = getExportEntryMap(getField(record, FIELDS.localExports));
  const indirectMap = getExportEntryMap(getField(record, MOD_FIELDS.indirectExports));
  if (localMap === null || indirectMap === null) return undefined;
  const localEntry = localMap.get(nameKey);
  if (localEntry !== undefined) {
    const localName = getField(localEntry, FIELDS.localName);
    if (localName === undefined) return undefined;
    return MOD_SHAPES.resolved(["binding", modIndex, localName, false, false, false]);
  }
  const indirectEntry = indirectMap.get(nameKey);
  if (indirectEntry !== undefined) {
    const target = getLoadedModuleIndex(record, getField(indirectEntry, MOD_FIELDS.request));
    if (target === undefined) return undefined;
    if (getField(indirectEntry, MOD_FIELDS.isNamespace) === true) {
      const isDeferred = getField(indirectEntry, MOD_FIELDS.isDeferred);
      if (typeof isDeferred !== "boolean") return undefined;
      return MOD_SHAPES.resolved(["binding", target, EMPTY_TUPLE_VALUE, true, isDeferred, false]);
    }
    if (getField(indirectEntry, MOD_FIELDS.isSource) === true) {
      return MOD_SHAPES.resolved(["binding", target, EMPTY_TUPLE_VALUE, false, false, true]);
    }
    const importName = getField(indirectEntry, MOD_FIELDS.importName);
    const importKey = getUnitsText(importName);
    if (importName === undefined || importKey === undefined) return undefined;
    return resolveExportNative(modules, target, importName, importKey, visitedPairs, trackSet);
  }
  if (nameKey === "default") return NO_RESOLUTION_VALUE;
  const starExports = getTuple(getField(record, MOD_FIELDS.starExports));
  if (starExports === undefined) return undefined;
  let star: Value = NO_RESOLUTION_VALUE;
  for (let i = 0; i < starExports.length; i++) {
    const target = getLoadedModuleIndex(record, getField(starExports[i], MOD_FIELDS.request));
    if (target === undefined) return undefined;
    const resolved = resolveExportNative(modules, target, nameVal, nameKey, visitedPairs, trackSet);
    if (resolved === undefined) return undefined;
    if (resolved === AMBIGUOUS_RESOLUTION_VALUE) return AMBIGUOUS_RESOLUTION_VALUE;
    if (resolved === NO_RESOLUTION_VALUE) continue;
    if (star === NO_RESOLUTION_VALUE) {
      star = resolved;
    } else if (!valuesEqual(resolved, star)) {
      return AMBIGUOUS_RESOLUTION_VALUE;
    }
  }
  return star;
};

const getExportedNamesNative = (
  modules: Value[],
  modIndex: number,
  visited: Set<number>,
): Value[] | undefined => {
  const record = modules[modIndex - 1];
  if (record === undefined) return undefined;
  const kind = getField(record, FIELDS.kind);
  if (typeof kind !== "string") return undefined;
  if (kind === "synthetic") return getSyntheticExportNames(record);
  if (visited.has(modIndex)) return [];
  visited.add(modIndex);
  const localExports = getTuple(getField(record, FIELDS.localExports));
  const indirectExports = getTuple(getField(record, MOD_FIELDS.indirectExports));
  const starExports = getTuple(getField(record, MOD_FIELDS.starExports));
  if (localExports === undefined || indirectExports === undefined || starExports === undefined) {
    return undefined;
  }
  const names: Value[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < localExports.length; i++) {
    const exportName = getField(localExports[i], FIELDS.exportName);
    const key = getUnitsText(exportName);
    if (exportName === undefined || key === undefined) return undefined;
    names.push(exportName);
    seen.add(key);
  }
  for (let i = 0; i < indirectExports.length; i++) {
    const exportName = getField(indirectExports[i], FIELDS.exportName);
    const key = getUnitsText(exportName);
    if (exportName === undefined || key === undefined) return undefined;
    names.push(exportName);
    seen.add(key);
  }
  for (let i = 0; i < starExports.length; i++) {
    const target = getLoadedModuleIndex(record, getField(starExports[i], MOD_FIELDS.request));
    if (target === undefined) return undefined;
    const more = getExportedNamesNative(modules, target, visited);
    if (more === undefined) return undefined;
    for (let j = 0; j < more.length; j++) {
      const key = getUnitsText(more[j]);
      if (key === undefined) return undefined;
      if (key !== "default" && !seen.has(key)) {
        seen.add(key);
        names.push(more[j]);
      }
    }
  }
  return names;
};

const createEsRuntimeOperators = (callReplaced: CallReplaced): Builtin[] => {
  const define = createDefine(callReplaced);
  const shapes = createShapes();
  const heapGet: KeptEvaluation = {
    accepts: (heap) => getField(heap, FIELDS.pages) !== undefined || isLazyFunction(heap),
    evaluate: (heap, index, context) =>
      getHeapEntry(getField(heap, FIELDS.pages), index) ??
      callReplaced("HeapGet", [heap, index], context),
  };
  return [
    ...EVAL_OPERATORS.map((name) =>
      define(
        name,
        5,
        throwEvalGroup(`tla-ts can't run ${name}, which a compiled spec leaves out of JS.tla`),
      ),
    ),
    {
      kind: "Builtin",
      name: "HeapGet",
      arity: 2,
      isLazy: true,
      evaluate: (args, context) => callReplaced("HeapGet", args, context),
      evaluateLazy: (args, context) => {
        const lazyContext = toKeepLazyContext(context);
        const heap = evaluate(args[0], lazyContext);
        return heapGet.accepts(heap)
          ? heapGet.evaluate(heap, evaluate(args[1], lazyContext), context)
          : callReplaced("HeapGet", [heap, getLazyArgument(args[1], context)], context);
      },
      kept: heapGet,
      evaluateUnary: undefined,
      evaluateBinary: undefined,
    },
    define("IsArrayIndex", 1, (args) => {
      const units = getIndexUnits(getValue(args[0]));
      return units === undefined ? undefined : units.length > 0;
    }),
    define("CanonicalNumericIndexString", 1, (args) => {
      const units = getTuple(getValue(args[0]));
      if (units === undefined || !isIntegers(units)) return undefined;
      if (units.some((unit) => !NUMBER_STRING_UNITS.has(unit))) return shapes.type(["undefined"]);
      const integer = getCanonicalInteger(units);
      return integer === undefined ? undefined : createInt(shapes, integer);
    }),
    define("PropBucket", 1, (args) => {
      const units = getIndexUnits(getValue(args[0]));
      return units === undefined ? undefined : getBucket(units);
    }),
    define("OrdinaryGetOwnProperty", 2, (args, context) =>
      getOwnDescriptor(getValue(args[0]), getValue(args[1]), getConstant(context, "Absent")),
    ),
    define("UnhandledRejection", 1, (args, context) => {
      const state = getValue(args[0]);
      const objects = getField(state, FIELDS.objs);
      const size = getField(objects, FIELDS.size);
      const pages = getTuple(getField(objects, FIELDS.pages));
      const empty = getConstant(context, "Empty");
      if (state === undefined || typeof size !== "number" || pages === undefined) return undefined;
      if (empty === undefined) return undefined;
      for (let first = 0; first < size; first += HEAP_PAGE_SIZE) {
        const page = pages[first / HEAP_PAGE_SIZE];
        const canonical = page !== undefined && isCanonicalPage(page) ? page : undefined;
        const records = canonical?.records ?? getTuple(page);
        if (records === undefined) return undefined;
        for (let slot = 0; slot < HEAP_PAGE_SIZE && first + slot < size; slot++) {
          if (canonical !== undefined) {
            const bits =
              (canonical.edges[REJECTION_BITS + (slot >> 5)] |
                (canonical.writtenSlots?.[slot >> 5] ?? 0)) >>>
              (slot & 31);
            if (bits === 0) {
              slot |= 31;
              continue;
            }
            if ((bits & 1) === 0) continue;
          }
          const object = records[slot] ?? canonical?.sources[slot];
          const objectClass = getObjectClass(object);
          if (typeof objectClass !== "string") return undefined;
          if (objectClass !== "promise") continue;
          const slots = getObjectSlots(object);
          const promiseState = getField(slots, FIELDS.state);
          if (typeof promiseState !== "string") return undefined;
          if (promiseState === "rejected" && getField(slots, FIELDS.isHandled) !== true)
            return undefined;
        }
      }
      return createOk(shapes, state, shapes.type(["undefined"]), empty);
    }),
    define("HostValueIn", 1, (args) => {
      const values = getTuple(getValue(args[0]));
      if (values === undefined) return undefined;
      for (let index = 0; index < values.length; index++) {
        const value = values[index];
        if (!isFunctionValue(value) || value.functionClass !== "record") return undefined;
        if (getField(value, FIELDS.host) !== undefined) return undefined;
      }
      return false;
    }),
    define("AssignKeys", 4, (args, context) => {
      const state = getValue(args[0]);
      const end = getValue(args[1]);
      const from = getValue(args[2]);
      const keys = getTuple(getValue(args[3]));
      const constants = context === undefined ? undefined : getBindingConstants(context);
      if (
        state === undefined ||
        end === undefined ||
        from === undefined ||
        keys === undefined ||
        constants === undefined
      ) {
        return undefined;
      }
      const assigned = assignKeys(shapes, state, end, from, keys, constants.absent);
      if (assigned === undefined) return undefined;
      return assigned.index === keys.length
        ? createOk(shapes, assigned.state, constants.empty, constants.empty)
        : callReplaced(
            "AssignKeys",
            [assigned.state, end, from, createTuple(keys.slice(assigned.index))],
            context,
          );
    }),
    createBindingOperator(callReplaced, shapes, "HasBinding", 3, getHasBinding),
    createBindingOperator(callReplaced, shapes, "GetBindingValue", 4, getBindingValue),
    createNamespaceGet(callReplaced, shapes),
    createIdentifierValue(callReplaced, shapes),
    ...(IS_STEP_ENGINE_ON ? [createStepEngineRunModuleNode(callReplaced)] : []),
    define("SortDistinctUnits", 1, (args) => {
      const list = getTuple(getValue(args[0]));
      if (list === undefined) return undefined;
      if (list.length <= 1) {
        if (list.length === 1 && getUnitsText(list[0]) === undefined) return undefined;
        return args[0];
      }
      const pairs: { key: string; value: Value }[] = [];
      for (let i = 0; i < list.length; i++) {
        const key = getUnitsText(list[i]);
        if (key === undefined) return undefined;
        pairs.push({ key, value: list[i] });
      }
      pairs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const out: Value[] = [pairs[0].value];
      let prevKey = pairs[0].key;
      for (let i = 1; i < pairs.length; i++) {
        if (pairs[i].key !== prevKey) {
          prevKey = pairs[i].key;
          out.push(pairs[i].value);
        }
      }
      return createTuple(out);
    }),
    define("GetExportedNames", 3, (args) => {
      const state = getValue(args[0]);
      const modIndex = getValue(args[1]);
      const starSetVal = getValue(args[2]);
      const modules = getTuple(getField(state, FIELDS.modules));
      if (
        modules === undefined ||
        typeof modIndex !== "number" ||
        typeof starSetVal !== "object" ||
        starSetVal.kind !== "Set"
      ) {
        return undefined;
      }
      const visited = new Set<number>();
      for (let i = 0; i < starSetVal.elements.length; i++) {
        const el = starSetVal.elements[i];
        if (typeof el !== "number") return undefined;
        visited.add(el);
      }
      const names = getExportedNamesNative(modules, modIndex, visited);
      if (names === undefined) return undefined;
      return MOD_SHAPES.exportedNames([createTuple(names), createSet([...visited])]);
    }),
    define("ResolveExport", 4, (args) => {
      const state = getValue(args[0]);
      const modIndex = getValue(args[1]);
      const nameVal = getValue(args[2]);
      const resolveSetVal = getValue(args[3]);
      const modules = getTuple(getField(state, FIELDS.modules));
      const nameKey = getUnitsText(nameVal);
      if (
        modules === undefined ||
        typeof modIndex !== "number" ||
        nameVal === undefined ||
        nameKey === undefined ||
        typeof resolveSetVal !== "object" ||
        resolveSetVal.kind !== "Set"
      ) {
        return undefined;
      }
      const visitedPairs = new Map<string, Value | null>();
      for (let i = 0; i < resolveSetVal.elements.length; i++) {
        const pair = getTuple(resolveSetVal.elements[i]);
        if (pair === undefined || pair.length !== 2 || typeof pair[0] !== "number") {
          return undefined;
        }
        const pk = getUnitsText(pair[1]);
        if (pk === undefined) return undefined;
        visitedPairs.set(`${pair[0]}\0${pk}`, resolveSetVal.elements[i]);
      }
      const result = resolveExportNative(modules, modIndex, nameVal, nameKey, visitedPairs, true);
      if (result === undefined) return undefined;
      const setElements: Value[] = [];
      for (const el of visitedPairs.values()) {
        if (el !== null) setElements.push(el);
      }
      return MOD_SHAPES.resolveResult([result, createSet(setElements)]);
    }),
    define("IsResolvable", 3, (args) => {
      const state = getValue(args[0]);
      const modIndex = getValue(args[1]);
      const nameVal = getValue(args[2]);
      const modules = getTuple(getField(state, FIELDS.modules));
      const nameKey = getUnitsText(nameVal);
      if (
        modules === undefined ||
        typeof modIndex !== "number" ||
        nameVal === undefined ||
        nameKey === undefined
      ) {
        return undefined;
      }
      const result = resolveExportNative(modules, modIndex, nameVal, nameKey, new Map(), false);
      if (result === undefined) return undefined;
      return getField(result, FIELDS.kind) === "binding";
    }),
    define("KeyIndex", 2, (args, context) => {
      const list = getTuple(getValue(args[0]));
      const value = getValue(args[1]);
      const empty = getConstant(context, "Empty");
      if (list === undefined || value === undefined || empty === undefined) return undefined;
      if (!isModelValue(empty) || empty.type !== undefined) return undefined;
      const type = getType(value);
      if (type === undefined || !COMPARED_TYPES.has(type)) return undefined;
      for (let index = 0; index < list.length; index++) {
        const entry = list[index];
        if (valuesEqual(entry, empty)) continue;
        const entryType = getType(entry);
        if (entryType === undefined || !COMPARED_TYPES.has(entryType)) return undefined;
        if (entryType !== type) continue;
        const isSame =
          type !== "number"
            ? valuesEqual(entry, value)
            : isIntNumber(entry) && isIntNumber(value)
              ? valuesEqual(entry, value)
              : undefined;
        if (isSame === undefined) return undefined;
        if (isSame) return index + 1;
      }
      return 0;
    }),
    define("RxInput", 2, getRegExpInput),
    define("RxSetPrefix", 4, getPropertyRun),
    define("CodeUnitsOfRuns", 2, (args) => {
      const starts = getTuple(getValue(args[0]));
      const ends = getTuple(getValue(args[1]));
      return starts === undefined || ends === undefined
        ? undefined
        : getCodeUnitsOfRuns(starts, ends);
    }),
    define("HexUnits", 1, (args) => {
      const text = getValue(args[0]);
      if (typeof text !== "string" || text.length % 4 !== 0 || /[^0-9a-f]/.test(text))
        return undefined;
      const units = Array<number>(text.length / 4).fill(0);
      for (let index = 0; index < units.length; index++) {
        let unit = 0;
        for (let position = index * 4; position < index * 4 + 4; position++) {
          const digit = text.charCodeAt(position);
          unit = unit * 16 + (digit < 97 ? digit - 48 : digit - 87);
        }
        units[index] = unit;
      }
      return createTuple(units);
    }),
    define("FloatBytes", 2, (args) => {
      const value = getNumber(getValue(args[0]));
      const precision = getField(getValue(args[1]), FIELDS.precision);
      const exponentBits = getField(getValue(args[1]), FIELDS.exponentBits);
      if (
        value === undefined ||
        typeof precision !== "number" ||
        typeof exponentBits !== "number"
      ) {
        return undefined;
      }
      const round = getFloatRounding(precision);
      return round === undefined
        ? undefined
        : createTuple(getFloatBytes(round(value), precision, exponentBits));
    }),
    define("FloatFromBytes", 2, (args) => {
      const bytes = getTuple(getValue(args[0]));
      const precision = getField(getValue(args[1]), FIELDS.precision);
      const exponentBits = getField(getValue(args[1]), FIELDS.exponentBits);
      if (bytes === undefined || !isIntegers(bytes)) return undefined;
      if (typeof precision !== "number" || typeof exponentBits !== "number") return undefined;
      if (
        getFloatRounding(precision) === undefined ||
        bytes.length * 8 !== precision + exponentBits
      ) {
        return undefined;
      }
      const value = getFloatFromBytes(bytes, precision, exponentBits);
      if (value === 0 || Number.isNaN(value)) return undefined;
      return Number.isFinite(value)
        ? createNumberRecord(shapes, value)
        : shapes.number(["inf", value < 0, 0, createTuple([]), 0]);
    }),
  ];
};

const isSurrogatePair = (lead: number, trail: number) =>
  lead >= 0xd800 && lead <= 0xdbff && trail >= 0xdc00 && trail <= 0xdfff;

const getRegExpInput = (args: Value[]) => {
  const input = getValue(args[0]);
  const isUnicode = args[1];
  if (input === undefined || typeof isUnicode !== "boolean") return undefined;
  if (!isUnicode) {
    return createRecord([
      ["chars", input],
      ["starts", createTuple([])],
    ]);
  }
  const units = getTuple(input);
  if (units === undefined || !isIntegers(units)) return undefined;
  let length = units.length;
  for (let index = 1; index < units.length; index++) {
    if (isSurrogatePair(units[index - 1], units[index])) length--;
  }
  const chars = length === units.length ? units : Array<number>(length).fill(0);
  const starts = Array<number>(length).fill(0);
  if (chars === units) {
    for (let index = 0; index < length; index++) starts[index] = index;
  } else {
    let offset = 0;
    for (let index = 0; index < length; index++) {
      starts[index] = offset;
      const lead = units[offset++];
      const trail = units[offset];
      if (isSurrogatePair(lead, trail)) {
        chars[index] = (lead - 0xd800) * 1024 + (trail - 0xdc00) + 0x10000;
        offset++;
      } else chars[index] = lead;
    }
  }
  const domain = getDomainOfInterval({ kind: "Interval", low: 1, high: length });
  return createRecord([
    ["chars", createSortedFunction(domain, chars)],
    ["starts", createSortedFunction(domain, starts)],
  ]);
};

const getPropertyRanges = (property: Value | undefined, context: Context | undefined) => {
  if (getField(property, FIELDS.k) !== "ranges" || context === undefined) return undefined;
  const id = getField(property, FIELDS.id);
  if (typeof id !== "number") return undefined;
  const environment = context.environment;
  const table = environment.definitions.get("RegExpPropertyRanges@ESRuntime");
  if (table === undefined) return undefined;
  const properties = getTuple(getStartupValue(table, environment));
  return getTuple(properties?.[id - 1]);
};

const isInRanges = (ranges: Value[], code: number) => {
  let low = 0;
  let high = Math.floor(ranges.length / 2) - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const first = ranges[2 * middle];
    const last = ranges[2 * middle + 1];
    if (typeof first !== "number" || typeof last !== "number") return undefined;
    if (code < first) high = middle - 1;
    else if (code > last) low = middle + 1;
    else return true;
  }
  return false;
};

const getPropertyRun = (args: Value[], context: Context | undefined) => {
  const start = getValue(args[2]);
  const limit = getValue(args[3]);
  if (typeof start !== "number" || typeof limit !== "number") return undefined;
  if (limit <= 0) return 0;
  const matcher = getValue(args[1]);
  if (getField(getField(matcher, FIELDS.cm), FIELDS.ic) !== false) return undefined;
  const isForward = getField(matcher, FIELDS.dir);
  const isInverted = getField(matcher, FIELDS.invert);
  if (typeof isForward !== "boolean" || typeof isInverted !== "boolean") return undefined;

  const set = getField(matcher, FIELDS.cs);
  const isComplement = getField(set, FIELDS.k) === "diff";
  if (isComplement) {
    const left = getField(set, FIELDS.left);
    if (getField(left, FIELDS.k) !== "all" || getField(left, FIELDS.vi) !== false) return undefined;
  }
  const ranges = getPropertyRanges(isComplement ? getField(set, FIELDS.right) : set, context);
  if (ranges === undefined) return undefined;
  const chars = getTuple(getField(getValue(args[0]), FIELDS.in));
  if (chars === undefined) return undefined;

  const shouldMatchMembers = isComplement === isInverted;
  for (let offset = 0; offset < limit; offset++) {
    const code = chars[isForward ? start + offset : start - offset - 1];
    if (typeof code !== "number") return undefined;
    const isMember = isInRanges(ranges, code);
    if (isMember === undefined) return undefined;
    if (isMember !== shouldMatchMembers) return offset;
  }
  return limit;
};

const getCodeUnitsOfRuns = (starts: Value[], ends: Value[]) => {
  if (ends.length === 0 || starts.length < ends.length) return undefined;
  if (!isIntegers(starts) || !isIntegers(ends)) return undefined;
  const units = Array.from<number>({ length: ends[ends.length - 1] });
  let first = 0;
  for (let run = 0; run < ends.length; run++) {
    const end = ends[run];
    const start = starts[run];
    if (end <= first) return undefined;
    for (let offset = 0; offset < end - first; offset++) {
      const codePoint = start + Math.floor(offset / 2) - 65536;
      units[first + offset] =
        start < 65536
          ? start + offset
          : offset % 2 === 0
            ? 55296 + Math.floor(codePoint / 1024)
            : 56320 + (codePoint % 1024);
    }
    first = end;
  }
  return createTuple(units);
};

const COMPARED_TYPES = new Set([
  "undefined",
  "null",
  "boolean",
  "string",
  "number",
  "symbol",
  "object",
]);

const isIntNumber = (value: Value) => getField(getField(value, FIELDS.value), FIELDS.k) === "int";

export interface HostLearner {
  answerHost: (key: Value) => string | undefined;
  keys: Value[];
}

export interface Natives {
  getOverrides: (
    name: string,
    callReplaced: CallReplaced,
    definitionNames: readonly string[],
    learner?: HostLearner,
  ) => Builtin[] | undefined;
  createNativeCompiler: typeof createNativeCompiler;
}

export const natives: Natives = {
  getOverrides: (name, callReplaced, definitionNames, learner) => {
    if (name === "ESCanonical") return JS_TLA_CANONICAL_OPERATORS;
    if (name === "ESNative") return createJsTlaNativeOperators(callReplaced);
    if (name === "ESBigNat") return createEsBigNatOperators(callReplaced);
    if (name === "ESNumber") return createEsNumberOperators(callReplaced);
    if (name === "ESRuntime") return createEsRuntimeOperators(callReplaced);
    if (name === "ProgramCode") {
      return createJsTlaProgramOperators(callReplaced, definitionNames, learner);
    }
    return undefined;
  },
  createNativeCompiler,
};
