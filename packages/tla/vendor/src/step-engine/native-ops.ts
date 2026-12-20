import { TlaStepEngineDifferenceError, TlaStepEngineFallback } from "../errors";
import { CODE_KINDS, findStoredTreeByName, getStoredBody, type StoredCodeView } from "../lazy-body";
import {
  combineFunctions,
  createFunction,
  createRecord,
  createSet,
  createSortedFunction,
  createTuple,
  EMPTY_SET,
  isFunctionValue,
  isModelValue,
  MAXIMUM_ARRAY_LENGTH,
  setFunctionValue,
  stringToUnits,
  updateFunction,
  valuesEqual,
  type FunctionValue,
  type Value,
} from "../values";
import { callTla, getGlobalValue, getTlaDefinition, type Program } from "./program";
import { registers, STATE } from "./engine";
import { STEP_ENGINE_MODE } from "./mode";
import {
  createField,
  createShape,
  DECLARATIVE_KINDS,
  FIELDS,
  findRecordKey,
  getField,
  getFieldOf,
  getFunction,
  getList,
  getNumber,
  getString,
  insertRecordKey,
  lookup,
  type Field,
} from "./heap";
import {
  ABRUPT,
  abrupt,
  cross,
  crossRecord,
  crossResult,
  crossState,
  getIteratedResult,
  loopContinues,
  NIterated,
  getFragment,
  getHookFragment,
  getCachedDomTablesJson,
  initProgramFragmentCache,
  recordCachedDomTablesJson,
  recordProgramFragmentMeta,
  type CachedDomTablesJson,
  runCode,
  runFragment,
  toNative,
  runInstantiate,
  runLoop,
  toIterated,
  toObject,
  type NativePorts,
  type Port,
  type PortArgs,
  type Rep,
  type Slot,
} from "./native-code";
import { getFrameTla, isRandomStringKey, NBinding, NFrame } from "./native-heap";
import {
  ABSENT,
  dataDesc,
  EMPTY,
  fromTla,
  isEmptyModel,
  getBucket,
  getType,
  isData,
  isPlain,
  NCallee,
  NCompletion,
  NCtx,
  NDesc,
  NEnvBase,
  NLocalBase,
  NObj,
  NRecord,
  NRef,
  NSym,
  numberFromTla,
  numberToTla,
  Raw,
  namesToUnits,
  toList,
  toTla,
  unitsToString,
  UNRESOLVABLE,
  type NativeValue,
  type NKey,
} from "./native-values";
import { createTypedArrays } from "./typed-arrays";

type Result = NativeValue | typeof ABRUPT;

const CALLABLE = new Set(["function", "builtin", "bound", "proxy", "wrapped"]);
const GET_EXOTIC = new Set(["proxy", "arguments", "typedArray", "namespace", "string"]);
const OWN_EXOTIC = new Set(["proxy", "string", "arguments", "typedArray", "namespace"]);
const DEFINE_EXOTIC = new Set(["proxy", "array", "string", "arguments", "typedArray", "namespace"]);
const MUTATORS = new Map([
  [
    "Array",
    new Set(["copyWithin", "fill", "pop", "push", "reverse", "shift", "sort", "splice", "unshift"]),
  ],
  ["Map", new Set(["clear", "delete", "set"])],
  ["Set", new Set(["add", "clear", "delete"])],
  ["WeakMap", new Set(["delete", "set"])],
  ["WeakSet", new Set(["add", "delete"])],
]);

const BUILTIN_REPS: Rep[] = ["state", "raw", "raw", "raw", "raw", "raw"];

const heap = () => registers.nativeHeap;

const isWrapped = (value: NativeValue) =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  value instanceof NSym;

const INDEX_KEY = /^(?:0|[1-9]\d*)$/;
const NO_ENVIRONMENT = 0;

const NONE: unique symbol = Symbol("none");
const SCANNED_INDICES = 100;
const CREATE_LIST_FROM_ARRAY_LIKE_LIMIT = 10_000_000;

const isPrimitive = (value: unknown) =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  value === undefined ||
  value === null;

const isUnitsOf = (units: Value, text: string) => {
  if (
    typeof units !== "object" ||
    units.kind !== "Function" ||
    units.domain.length !== text.length
  ) {
    return false;
  }
  for (let index = 0; index < text.length; index++) {
    if (units.range[index] !== text.charCodeAt(index)) return false;
  }
  return true;
};

const compareUnitsTo = (units: Value, text: string) => {
  if (typeof units !== "object" || units.kind !== "Function") {
    throw new TlaStepEngineFallback("an export name that isn't code units");
  }
  const length = Math.min(units.domain.length, text.length);
  for (let index = 0; index < length; index++) {
    const unit = units.range[index];
    if (typeof unit !== "number")
      throw new TlaStepEngineFallback("a code unit that isn't a number");
    if (unit !== text.charCodeAt(index)) return unit - text.charCodeAt(index);
  }
  return units.domain.length - text.length;
};

const hasSortedUnits = (names: Value[], text: string) => {
  let low = 0;
  let high = names.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const comparison = compareUnitsTo(names[middle], text);
    if (comparison === 0) return true;
    if (comparison < 0) low = middle + 1;
    else high = middle - 1;
  }
  return false;
};

const CONSOLE_METHODS = new Set([
  "log",
  "info",
  "debug",
  "warn",
  "error",
  "timeStamp",
  "group",
  "groupCollapsed",
  "groupEnd",
  "createTask",
]);
const NAVIGATOR_STOP_KEYS = new Set([
  "userAgent",
  "platform",
  "language",
  "constructor",
  "hardwareConcurrency",
  "languages",
  "locks",
]);
const MODULE_NODE = /^ModuleNode[0-9a-z]{8}@ProgramCode$/;

const getLocalExportNames = (program: Program) => {
  const byFile = new Map<number, Map<string, string>>();
  const visitKey = (key: string) => {
    if (!MODULE_NODE.test(key)) return;
    const node = callTla(program, key, []);
    if (getField(node, FIELDS.kind) !== "module") return;
    const importedNames = new Set(
      getList(getFieldOf(node, FIELDS.imports)).map((entry) =>
        unitsToString(getFieldOf(entry, FIELDS.localName)),
      ),
    );
    const names = new Map<string, string>();
    for (const entry of getList(getFieldOf(node, FIELDS.exports))) {
      const localName = unitsToString(getFieldOf(entry, FIELDS.localName));
      if (getFieldOf(entry, FIELDS.form) !== "local" || importedNames.has(localName)) continue;
      const exportName = unitsToString(getFieldOf(entry, FIELDS.exportName));
      if (!names.has(exportName)) names.set(exportName, localName);
    }
    byFile.set(getNumber(getFieldOf(node, FIELDS.file)), names);
  };
  const definitions = program.context.environment.definitions as Map<string, unknown> & {
    forEachKeyWithPrefixInModule?: (
      moduleName: string,
      prefix: string,
      visit: (key: string) => void,
    ) => void;
  };
  if (typeof definitions.forEachKeyWithPrefixInModule === "function") {
    definitions.forEachKeyWithPrefixInModule("ProgramCode", "ModuleNode", visitKey);
  } else {
    for (const key of definitions.keys()) visitKey(key);
  }
  return byFile;
};

const checkLocalExport = (record: Value, name: string, localName: string | undefined) => {
  const local = getList(getFieldOf(record, FIELDS.localExports)).find((entry) =>
    isUnitsOf(getFieldOf(entry, FIELDS.exportName), name),
  );
  if (
    (local === undefined ? undefined : unitsToString(getFieldOf(local, FIELDS.localName))) !==
    localName
  ) {
    throw new TlaStepEngineDifferenceError(
      `The step engine reads the local export ${name} as ${String(localName)}, where its module record has another`,
    );
  }
};

const PAD_MOST = 1 << 20;
const SUBSTITUTION_UNITS_LIMIT = 1 << 22;
const ASCII = /^\p{ASCII}*$/u;
const LATIN1 = /^[\u0000-\u00ff]*$/;
const NUMBER_TESTS = new Map([
  ["isFinite", Number.isFinite],
  ["isInteger", Number.isInteger],
  ["isNaN", Number.isNaN],
  ["isSafeInteger", Number.isSafeInteger],
]);
const MATH_EXACT = new Map([
  ["abs", Math.abs],
  ["ceil", Math.ceil],
  ["floor", Math.floor],
  ["round", Math.round],
  ["sign", Math.sign],
  ["trunc", Math.trunc],
]);
const MATH_OTHERS = new Set([
  "atan2",
  "hypot",
  "imul",
  "max",
  "min",
  "pow",
  "random",
  "sumPrecise",
]);

const DESCRIPTOR_FIELDS = ["enumerable", "configurable", "value", "writable", "get", "set"];

const COLLECTION_METHODS = new Map([
  ["Map", new Set(["clear", "delete", "get", "has", "set", "size"])],
  ["Set", new Set(["add", "clear", "delete", "has", "size"])],
]);

const COLLECTIONS = new Map([
  ["Map", ["map", "mapData"]],
  ["Set", ["set", "setData"]],
  ["WeakMap", ["weakMap", "weakMapData"]],
  ["WeakSet", ["weakSet", "weakSetData"]],
]);

const MS_PER_MINUTE = 60_000;
const MAX_TIME = 8.64e15;

const DATE_FIELDS = new Map<string, (date: Date) => number>([
  ["Date", (date) => date.getUTCDate()],
  ["Day", (date) => date.getUTCDay()],
  ["FullYear", (date) => date.getUTCFullYear()],
  ["Hours", (date) => date.getUTCHours()],
  ["Milliseconds", (date) => date.getUTCMilliseconds()],
  ["Minutes", (date) => date.getUTCMinutes()],
  ["Month", (date) => date.getUTCMonth()],
  ["Seconds", (date) => date.getUTCSeconds()],
]);

const clipTime = (time: number) =>
  Number.isFinite(time) && Math.abs(time) <= MAX_TIME ? Math.trunc(time) + 0 : Number.NaN;

const ARRAY_ITERATOR_NEXT = createTuple(["ArrayIterator", "next"]);
const REGEXP_EXEC = createTuple(["RegExp", "exec"]);
const DOM_GET_ID = createTuple(["Module", "domGet"]);
const DOM_SET_ID = createTuple(["Module", "domSet"]);

const isRandomStringVal = (value: NativeValue): value is Value =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  value.kind === "Function" &&
  getField(value, FIELDS.type) === "string" &&
  getField(value, FIELDS.host) === "random" &&
  getField(value, FIELDS.parts) !== undefined;

const concatRandomString = (left: string | Value, right: string | Value): Value => {
  const leftParts =
    typeof left === "string"
      ? left.length === 0
        ? []
        : [createRecord([["units", stringToUnits(left)]])]
      : getList(getFieldOf(left, FIELDS.parts));
  const rightParts =
    typeof right === "string"
      ? right.length === 0
        ? []
        : [createRecord([["units", stringToUnits(right)]])]
      : getList(getFieldOf(right, FIELDS.parts));
  let joined: Value[];
  if (leftParts.length > 0 && rightParts.length > 0) {
    const lastLeftUnits = getField(leftParts[leftParts.length - 1], FIELDS.units);
    const firstRightUnits = getField(rightParts[0], FIELDS.units);
    if (lastLeftUnits !== undefined && firstRightUnits !== undefined) {
      joined = [
        ...leftParts.slice(0, -1),
        createRecord([
          ["units", createTuple([...getList(lastLeftUnits), ...getList(firstRightUnits)])],
        ]),
        ...rightParts.slice(1),
      ];
    } else {
      joined = [...leftParts, ...rightParts];
    }
  } else {
    joined = [...leftParts, ...rightParts];
  }
  return createRecord([
    ["type", "string"],
    ["host", "random"],
    ["parts", createTuple(joined)],
  ]);
};
const REGEXP_REPLACE = createTuple(["RegExp", "replace"]);
const REGEXP_FLAGS = createTuple(["RegExp", "flags"]);
const REGEXP_FLAG_GETTERS = [
  "hasIndices",
  "global",
  "ignoreCase",
  "multiline",
  "dotAll",
  "unicode",
  "unicodeSets",
  "sticky",
].map((flagName) => ({ flagName, id: createTuple(["RegExp", flagName]) }));
const FUNCTION_HAS_INSTANCE = createTuple(["Function", "hasInstance"]);
const MODULE_REQUIRE_ID = createTuple(["Module", "require"]);
const MODULE_HOST_STOP_ID = createTuple(["Module", "hostStop"]);
const FIELD_TARGETS = createField("targets");
const FIELD_FILENAME = createField("filename");
const FIELD_DIRNAME = createField("dirname");
const COMMONJS_TRAPS = [
  "getPrototypeOf",
  "setPrototypeOf",
  "isExtensible",
  "preventExtensions",
  "getOwnPropertyDescriptor",
  "defineProperty",
  "has",
  "get",
  "set",
  "deleteProperty",
  "ownKeys",
  "apply",
  "construct",
] as const;
const NODE_BUILTINS = new Set([
  "node:async_hooks",
  "async_hooks",
  "node:util",
  "util",
  "node:crypto",
  "crypto",
  "node:stream",
  "stream",
  "node:process",
  "process",
]);
const TEXT_ENCODER_GET = createTuple(["Module", "textEncoderGet"]);
const TEXT_ENCODER_SLOTS = createRecord([["hostName", stringToUnits("TextEncoder")]]);
const UTF8_ENCODER = new TextEncoder();
const MAX_DATA_BLOCK_BYTES = 67_108_864;
const DATA_BLOCK_PAGE_SIZE = 256;
const SYNC_LOOP = createRecord([
  ["iterationKind", "iterate"],
  ["iteratorKind", "sync"],
]);
const ARRAY_SPECIES = createTuple(["Array", "species"]);

const isBigInt = (value: NativeValue): value is Value =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  getField(value, FIELDS.type) === "bigint";

const getBigInt = (value: Value) => {
  const bigint = getFieldOf(value, FIELDS.value);
  const limbs = getList(getFieldOf(bigint, FIELDS.mag));
  let magnitude = 0n;
  for (let index = limbs.length - 1; index >= 0; index--) {
    magnitude = (magnitude << 15n) + BigInt(getNumber(limbs[index]));
  }
  return getField(bigint, FIELDS.neg) === true ? -magnitude : magnitude;
};

const compareMagnitudes = (left: Value[], right: Value[]) => {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  for (let index = left.length - 1; index >= 0; index--) {
    const leftLimb = getNumber(left[index]);
    const rightLimb = getNumber(right[index]);
    if (leftLimb !== rightLimb) return leftLimb < rightLimb ? -1 : 1;
  }
  return 0;
};

const isBigIntLess = (left: Value, right: Value) => {
  const leftBigInt = getFieldOf(left, FIELDS.value);
  const rightBigInt = getFieldOf(right, FIELDS.value);
  const isLeftNegative = getField(leftBigInt, FIELDS.neg) === true;
  if (isLeftNegative !== (getField(rightBigInt, FIELDS.neg) === true)) return isLeftNegative;
  const leftMagnitude = getList(getFieldOf(leftBigInt, FIELDS.mag));
  const rightMagnitude = getList(getFieldOf(rightBigInt, FIELDS.mag));
  return isLeftNegative
    ? compareMagnitudes(rightMagnitude, leftMagnitude) < 0
    : compareMagnitudes(leftMagnitude, rightMagnitude) < 0;
};

const bigIntToTla = (value: bigint) => {
  const isNegative = value < 0n;
  const limbs: Value[] = [];
  for (let magnitude = isNegative ? -value : value; magnitude > 0n; magnitude >>= 15n) {
    limbs.push(Number(magnitude & 32767n));
  }
  const constants = registers.constants;
  return constants.makeTyped(["bigint", constants.makeBigInt([isNegative, createTuple(limbs)])]);
};

const applyBigInt = (left: bigint, operator: Value, right: bigint): Value | typeof NONE => {
  switch (operator) {
    case "+":
      return bigIntToTla(left + right);
    case "-":
      return bigIntToTla(left - right);
    case "*":
      return bigIntToTla(left * right);
    case "/":
      return right === 0n ? NONE : bigIntToTla(left / right);
    case "%":
      return right === 0n ? NONE : bigIntToTla(left % right);
    default:
      return NONE;
  }
};

const getRelativeIndex = (value: NativeValue, length: number, fallback: number) => {
  if (value === undefined) return fallback;
  const integer = Math.trunc(getNumber(value)) || 0;
  return integer < 0 ? Math.max(length + integer, 0) : Math.min(integer, length);
};

const isOptionalNumber = (value: NativeValue) => value === undefined || typeof value === "number";

const isOptionalStringOrNumber = (value: NativeValue) =>
  typeof value === "string" || isOptionalNumber(value);

const isHostValue = (value: NativeValue) =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  getField(value, FIELDS.host) !== undefined;

const checkFetched = (value: Result): Result => {
  if (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    getField(value, FIELDS.host) === "random"
  ) {
    throw new TlaStepEngineFallback("a built-in's read of a value made from Math.random");
  }
  return value;
};

const LOCALE_METHODS = new Set([
  "toLocaleString",
  "toLocaleDateString",
  "toLocaleTimeString",
  "localeCompare",
]);

const FIELD_BOUNDS = createField("bounds");
const FIELD_LAST = createField("last");
const FIELD_CLOCK = createField("clock");
const FIELD_RANDOMS = createField("randoms");
const FIELD_RANDOM_STATE = createField("randomState");
const FIELD_NS = createField("ns");
const FIELD_INF = createField("inf");
const FIELD_MARKER = createField("marker");
const FIELD_OPS = createField("ops");
const FIELD_ASYNC_RESOURCE = createField("asyncResource");
const ASYNC_RESOURCE_SLOTS = createRecord([["asyncResource", true]]);

const PROCESS_KEYS = new Set([
  "argv",
  "env",
  "platform",
  "arch",
  "version",
  "versions",
  "cwd",
  "execPath",
  "stdin",
  "stdout",
  "stderr",
  "exitCode",
]);
const VARYING_PROCESS_KEYS = new Set([
  "pid",
  "ppid",
  "uptime",
  "memoryUsage",
  "cpuUsage",
  "threadCpuUsage",
  "resourceUsage",
  "availableMemory",
  "constrainedMemory",
]);

const CLOCK_RANGE_C = (86400000n * 100000000n) << 9n;
const CLOCK_TOP_C = (1n << 73n) / 1000000n + 1n;

const rawBigIntFromTla = (bigint: Value): bigint => {
  const limbs = getList(getFieldOf(bigint, FIELDS.mag));
  let magnitude = 0n;
  for (let index = limbs.length - 1; index >= 0; index--) {
    magnitude = (magnitude << 15n) + BigInt(getNumber(limbs[index]));
  }
  return getField(bigint, FIELDS.neg) === true ? -magnitude : magnitude;
};

const rawBigIntToTla = (value: bigint): Value => {
  const isNegative = value < 0n;
  const limbs: Value[] = [];
  for (let magnitude = isNegative ? -value : value; magnitude > 0n; magnitude >>= 15n) {
    limbs.push(Number(magnitude & 32767n));
  }
  return registers.constants.makeBigInt([isNegative, createTuple(limbs)]);
};

interface ClockBoundNative {
  readonly isInf: boolean;
  readonly c: bigint;
  readonly ns: boolean;
  tla: Value | undefined;
}

const CLOCK_INF_NATIVE: ClockBoundNative = {
  isInf: true,
  c: 0n,
  ns: false,
  tla: undefined,
};

const CLOCK_ZERO_NATIVE: ClockBoundNative = {
  isInf: false,
  c: 0n,
  ns: true,
  tla: undefined,
};

const clockBoundFromTla = (value: Value): ClockBoundNative => {
  if (getField(value, FIELD_INF) !== undefined) {
    return { isInf: true, c: 0n, ns: false, tla: value };
  }
  return {
    isInf: false,
    c: rawBigIntFromTla(getFieldOf(value, FIELDS.c)),
    ns: getField(value, FIELD_NS) === true,
    tla: value,
  };
};

const clockBoundToTla = (bound: ClockBoundNative): Value => {
  if (bound.tla !== undefined) return bound.tla;
  const tla = bound.isInf
    ? createRecord([["inf", true]])
    : createRecord([
        ["c", rawBigIntToTla(bound.c)],
        ["ns", bound.ns],
      ]);
  bound.tla = tla;
  return tla;
};

const clockSumNative = (a: ClockBoundNative, b: ClockBoundNative): ClockBoundNative =>
  a.isInf || b.isInf
    ? CLOCK_INF_NATIVE
    : { isInf: false, c: a.c + b.c, ns: a.ns && b.ns, tla: undefined };

const clockTighterNative = (a: ClockBoundNative, b: ClockBoundNative): boolean => {
  if (a.isInf) return false;
  if (b.isInf) return true;
  if (a.c !== b.c) return a.c < b.c;
  return !a.ns && b.ns;
};

const clockMinNative = (a: ClockBoundNative, b: ClockBoundNative): ClockBoundNative =>
  clockTighterNative(b, a) ? b : a;

interface IteratorStep {
  value: NativeValue;
  isDone: boolean;
}

interface DomTablesNative {
  kinds: Map<string, string[]>;
  members: Map<string, Set<string>>;
  optional: Set<string>;
  initials: Set<number>;
}

export const createNativePorts = (program: Program): NativePorts => {
  const typedArrays = createTypedArrays();
  const ports = new Map<string, Port>();
  const natives: NativePorts = {
    program,
    ports,
    fragments: new Map(),
    templates: new Map(),
    calls: [],
    callKeys: [],
    bodies: [],
    bodyKeys: [],
    declarations: new Map(),
    declarationKeys: new Map(),
    instantiations: [],
    instantiationKeys: [],
    iterations: [],
    iterationKeys: [],
  };
  const cachedProgramMeta = initProgramFragmentCache(natives);
  const define = <const Params extends readonly Rep[]>(
    name: string,
    params: Params,
    result: Rep,
    run: (...args: PortArgs<Params>) => Slot,
  ) => ports.set(name, { params, ret: result, run });
  const crossing = (name: string, reps: Rep[], args: Slot[]): Result =>
    crossResult(program, `${name}@ESRuntime`, reps, args);
  const crossingState = (name: string, reps: Rep[], args: Slot[]): typeof STATE =>
    crossState(program, `${name}@ESRuntime`, reps, args);
  const crossingRecord = (name: string, reps: Rep[], args: Slot[]) =>
    crossRecord(program, `${name}@ESRuntime`, reps, args);
  const pure = (name: string, args: NativeValue[]) =>
    callTla(program, `${name}@ESRuntime`, args.map(toTla));
  const emptyTuple = () => registers.constants.emptyTuple;
  const isUninitialized = (value: NativeValue) => value === EMPTY;

  const isStrictlyEqual = (left: NativeValue, right: NativeValue): boolean => {
    if (!isPlain(left) || !isPlain(right)) return pure("IsStrictlyEqual", [left, right]) === true;
    return left === right;
  };
  const isHtmlDdaId = (() => {
    const realms = getList(heap().getField(FIELDS.realms));
    const found = lookup(getFieldOf(realms[0], FIELDS.intrinsics), "IsHTMLDDA");
    return typeof found === "number" ? found : -1;
  })();
  const toBoolean = (value: NativeValue): boolean => {
    switch (typeof value) {
      case "undefined":
        return false;
      case "boolean":
        return value;
      case "number":
        return value !== 0 && !Number.isNaN(value);
      case "string":
        return value.length > 0;
      default:
    }
    if (value === null) return false;
    if (value instanceof NObj) return value.id !== isHtmlDdaId;
    if (value instanceof NSym) return true;
    return pure("ToBooleanValue", [value]) === true;
  };
  define("IsObject", ["n"], "raw", (value: NativeValue) => value instanceof NObj);
  define("IsNullish", ["n"], "raw", (value: NativeValue) => value === undefined || value === null);
  define("IsSymbol", ["n"], "raw", (value: NativeValue) => value instanceof NSym);
  define(
    "IsPropertyKey",
    ["n"],
    "raw",
    (value: NativeValue) => typeof value === "string" || value instanceof NSym,
  );
  define("ToBooleanValue", ["n"], "raw", toBoolean);
  define("IsStrictlyEqual", ["n", "n"], "raw", isStrictlyEqual);
  define("Bool", ["raw"], "n", (value: Value) => value === true);
  define("IntV", ["raw"], "n", (value: Value) => getNumber(value));
  define("WithLex", ["n", "raw"], "n", (context: NativeValue, environment: Value) =>
    context instanceof NCtx && typeof environment === "number"
      ? new NCtx(environment, context.var, context.priv, context.func, context.gen)
      : fromTla(callTla(program, "WithLex@ESRuntime", [toTla(context), environment])),
  );
  define("Num", ["raw"], "n", (value: Value) => numberFromTla(value));
  define(
    "Reference",
    ["n", "n", "raw", "n"],
    "n",
    (base: NativeValue, name: NativeValue, strict: Value, thisValue: NativeValue) =>
      new NRef(base, name, strict === true, thisValue),
  );
  define("EnvBase", ["raw"], "n", (environment: Value) => new NEnvBase(getNumber(environment)));
  const isPropertyReference = (reference: NRef) =>
    !(reference.base instanceof NEnvBase) &&
    !(reference.base instanceof NLocalBase) &&
    reference.base !== UNRESOLVABLE;
  define("IsPropertyReference", ["n"], "raw", (reference: NativeValue) =>
    isPropertyReference(toRef(reference)),
  );
  define(
    "IsUnresolvableReference",
    ["n"],
    "raw",
    (reference: NativeValue) => toRef(reference).base === UNRESOLVABLE,
  );
  const getThisValue = (reference: NRef) =>
    reference.this === EMPTY ? reference.base : reference.this;
  define("GetThisValue", ["n"], "n", (reference: NativeValue) => getThisValue(toRef(reference)));

  const toCtx = (value: NativeValue) => {
    if (!(value instanceof NCtx)) throw new TlaStepEngineFallback("a context that isn't one");
    return value;
  };
  const toRef = (value: NativeValue) => {
    if (!(value instanceof NRef)) throw new TlaStepEngineFallback("a reference that isn't one");
    return value;
  };
  const getId = (value: NativeValue) => {
    if (!(value instanceof NObj)) throw new TlaStepEngineFallback("an object that isn't one");
    return value.id;
  };
  const isCallable = (value: NativeValue) => {
    if (!(value instanceof NObj)) return false;
    const objectClass = heap().getClass(value.id);
    if (!CALLABLE.has(objectClass)) return false;
    return objectClass !== "proxy" || getField(heap().getSlots(value.id), FIELDS.callable) === true;
  };
  define("IsCallable", ["state", "n"], "raw", (_state: unknown, value: NativeValue) =>
    isCallable(value),
  );
  const isKey = (key: NativeValue): key is NKey => typeof key === "string" || key instanceof NSym;
  const toKey = (name: NativeValue): NKey | undefined =>
    isKey(name) ? name : typeof name === "number" ? String(name) : undefined;
  const getV = (start: NObj, key: NativeValue, receiver: NativeValue): Result => {
    if (!isKey(key)) {
      return crossing("GetV", ["state", "n", "n", "n"], [STATE, start, key, receiver]);
    }
    const h = heap();
    const found = h.findOrdinaryProperty(start, key);
    if (found !== undefined) {
      if (isData(found)) return found.value;
      if (found.get === undefined || found.get === ABSENT) return undefined;
      return callFunction(found.get, receiver, []);
    }
    if (h.resolvedObj === undefined) return undefined;
    for (let current = h.resolvedObj; ;) {
      const objectClass = heap().getClass(current.id);
      if (objectClass === "namespace" && typeof key === "string") {
        const value = getExport(current.id, key);
        if (value !== NONE) return value;
      }
      if (objectClass === "typedArray" && typeof key === "string" && INDEX_KEY.test(key)) {
        const element = typedArrays.read(current.id, Number(key));
        if (element !== undefined) return element;
      }
      if (objectClass === "proxy") {
        const proxySlots = heap().getSlots(current.id);
        const handler = fromTla(getFieldOf(proxySlots, FIELDS.handler));
        const target = fromTla(getFieldOf(proxySlots, FIELDS.target));
        if (handler instanceof NObj && target instanceof NObj) {
          const handlerClass = heap().getClass(handler.id);
          const targetClass = heap().getClass(target.id);
          if (
            typeof key === "string" &&
            handlerClass === "ordinary" &&
            targetClass === "ordinary"
          ) {
            const trap = heap().getOwn(handler.id, "get");
            if (
              trap !== undefined &&
              isData(trap) &&
              trap.value instanceof NObj &&
              heap().getClass(trap.value.id) === "builtin" &&
              valuesEqual(
                getFieldOf(heap().getSlots(trap.value.id), FIELDS.id),
                TEXT_ENCODER_GET,
              ) &&
              heap().getOwn(target.id, key) === undefined
            ) {
              if (key === "encode")
                return fromTla(getFieldOf(heap().getSlots(trap.value.id), FIELDS.data));
              if (key === "encoding") return "utf-8";
            }
          }
          if (!OWN_EXOTIC.has(targetClass) && targetClass !== "error") {
            const trap = getChainData(handler, "get");
            if (trap === undefined || trap === null) {
              current = target;
              continue;
            }
            if (
              trap !== NONE &&
              isCallable(trap) &&
              (current !== receiver ||
                (trap instanceof NObj &&
                  heap().getClass(trap.id) === "builtin" &&
                  getList(getFieldOf(heap().getSlots(trap.id), FIELDS.id))[0] === "Module"))
            ) {
              const result = callFunction(trap, handler, [target, key, receiver]);
              if (result === ABRUPT) return ABRUPT;
              const targetDesc = heap().getOwn(target.id, key);
              if (
                targetDesc !== undefined &&
                targetDesc.configurable === false &&
                ((isData(targetDesc) &&
                  targetDesc.writable === false &&
                  !isSameNative(result, targetDesc.value)) ||
                  (!isData(targetDesc) &&
                    (targetDesc.get === undefined || targetDesc.get === ABSENT) &&
                    result !== undefined))
              ) {
                return crossing("ThrowTypeError", ["state"], [STATE]);
              }
              return result;
            }
          }
        }
      }
      const isExotic =
        objectClass === "typedArray"
          ? key !== "length"
          : objectClass !== "string" && GET_EXOTIC.has(objectClass);
      if (isExotic || (objectClass === "error" && key === "message")) {
        return crossing("GetV", ["state", "n", "n", "n"], [STATE, current, key, receiver]);
      }
      const descriptor =
        heap().getOwn(current.id, key) ??
        (objectClass === "string" ? getStringIndex(current.id, key) : undefined);
      if (descriptor === undefined) {
        const proto = heap().getProto(current.id);
        if (!(proto instanceof NObj)) return undefined;
        current = proto;
        continue;
      }
      if (isData(descriptor)) return descriptor.value;
      if (descriptor.get === undefined || descriptor.get === ABSENT) return undefined;
      return callFunction(descriptor.get, receiver, []);
    }
  };
  const getStringIndex = (id: number, key: NKey) => {
    if (typeof key !== "string" || !INDEX_KEY.test(key)) return undefined;
    const units = getList(getFieldOf(heap().getSlots(id), FIELDS.data));
    const index = Number(key);
    return index < units.length
      ? dataDesc(String.fromCharCode(getNumber(units[index])), false, true, false)
      : undefined;
  };
  const getPrimitive = (value: NativeValue, key: NativeValue, receiver: NativeValue): Result => {
    if (typeof value === "string") {
      if (key === "length") return value.length;
      if (typeof key === "string" && INDEX_KEY.test(key) && Number(key) < value.length) {
        return value[Number(key)];
      }
    }
    const prototype =
      typeof value === "string"
        ? "StringPrototype"
        : typeof value === "number"
          ? "NumberPrototype"
          : typeof value === "boolean"
            ? "BooleanPrototype"
            : "SymbolPrototype";
    return getV(intrinsic(prototype), key, receiver);
  };
  const get = (target: NativeValue, key: NativeValue): Result =>
    target instanceof NObj
      ? checkFetched(getV(target, key, target))
      : crossing("Get", ["state", "n", "n"], [STATE, target, key]);
  define(
    "Get",
    ["state", "n", "n"],
    "result",
    (_state: unknown, target: NativeValue, key: NativeValue) => get(target, key),
  );
  define(
    "GetValueProperty",
    ["state", "n", "n"],
    "result",
    (_state: unknown, value: NativeValue, key: NativeValue) =>
      value instanceof NObj
        ? checkFetched(getV(value, key, value))
        : isWrapped(value) && isKey(key)
          ? checkFetched(getPrimitive(value, key, value))
          : crossing("GetValueProperty", ["state", "n", "n"], [STATE, value, key]),
  );
  define(
    "RequireObjectCoercible",
    ["state", "n"],
    "result",
    (_state: unknown, value: NativeValue) =>
      value === undefined || value === null
        ? crossing("RequireObjectCoercible", ["state", "n"], [STATE, value])
        : value,
  );
  const defineOwn = (id: number, key: NKey, descriptor: NDesc): Result | undefined => {
    const current = heap().getOwn(id, key);
    if (current === undefined) {
      if (!heap().isExtensible(id)) {
        heap().writeObject(id);
        return false;
      }
      const isAccessor = descriptor.get !== ABSENT || descriptor.set !== ABSENT;
      heap().putOwn(
        id,
        key,
        isAccessor
          ? new NDesc(
              ABSENT,
              ABSENT,
              descriptor.get === ABSENT ? undefined : descriptor.get,
              descriptor.set === ABSENT ? undefined : descriptor.set,
              descriptor.enumerable === true,
              descriptor.configurable === true,
            )
          : dataDesc(
              descriptor.value === ABSENT ? undefined : descriptor.value,
              descriptor.writable === true,
              descriptor.enumerable === true,
              descriptor.configurable === true,
            ),
      );
      return true;
    }
    const fields: NativeValue[] = [
      descriptor.value,
      descriptor.get,
      descriptor.set,
      current.value,
      current.get,
      current.set,
    ];
    if (!fields.every((field) => isPlain(field)) || heap().getClass(id) === "function") {
      return undefined;
    }
    const isAccessor = descriptor.get !== ABSENT || descriptor.set !== ABSENT;
    const isGeneric = !isAccessor && !isData(descriptor);
    const isCurrentAccessor = !isData(current);
    heap().writeObject(id);
    if (isGeneric && descriptor.enumerable === ABSENT && descriptor.configurable === ABSENT) {
      return true;
    }
    if (
      current.configurable === false &&
      (descriptor.configurable === true ||
        (descriptor.enumerable !== ABSENT && descriptor.enumerable !== current.enumerable) ||
        (!isGeneric && isAccessor !== isCurrentAccessor) ||
        (isCurrentAccessor &&
          ((descriptor.get !== ABSENT && !Object.is(descriptor.get, current.get)) ||
            (descriptor.set !== ABSENT && !Object.is(descriptor.set, current.set)))) ||
        (!isCurrentAccessor &&
          current.writable === false &&
          (descriptor.writable === true ||
            (descriptor.value !== ABSENT && !Object.is(descriptor.value, current.value)))))
    ) {
      return false;
    }
    const base =
      !isCurrentAccessor && isAccessor
        ? new NDesc(
            ABSENT,
            ABSENT,
            undefined,
            undefined,
            current.enumerable === true,
            current.configurable === true,
          )
        : isCurrentAccessor && isData(descriptor)
          ? dataDesc(undefined, false, current.enumerable === true, current.configurable === true)
          : current;
    const pick = (field: NativeValue, fallback: NativeValue) =>
      field === ABSENT ? fallback : field;
    heap().putOwn(
      id,
      key,
      new NDesc(
        pick(descriptor.value, base.value),
        pick(descriptor.writable, base.writable),
        pick(descriptor.get, base.get),
        pick(descriptor.set, base.set),
        pick(descriptor.enumerable, base.enumerable),
        pick(descriptor.configurable, base.configurable),
      ),
    );
    return true;
  };
  const defineIndex = (id: number, key: string, descriptor: NDesc): Result | undefined => {
    const length = heap().getOwn(id, "length");
    if (length === undefined || typeof length.value !== "number") return undefined;
    const index = Number(key);
    if (index >= length.value && length.writable === false) return false;
    const defined = defineOwn(id, key, descriptor);
    if (defined === undefined || defined === false) return defined;
    if (index >= length.value) {
      heap().putOwn(
        id,
        "length",
        new NDesc(
          index + 1,
          length.writable,
          length.get,
          length.set,
          length.enumerable,
          length.configurable,
        ),
      );
    }
    return true;
  };
  const dropIndex = (id: number, index: number) => {
    const key = String(index);
    const found = heap().getOwn(id, key);
    if (found === undefined) return true;
    if (found.configurable === false) return false;
    heap().dropOwn(id, key);
    return true;
  };
  const setArrayLength = (id: number, descriptor: NDesc): Result | undefined => {
    const value = descriptor.value;
    if (value === ABSENT) return defineOwn(id, "length", descriptor);
    if (typeof value !== "number" || value >>> 0 !== value) return undefined;
    const length = value >>> 0;
    const old = heap().getOwn(id, "length");
    if (old === undefined || typeof old.value !== "number") return undefined;
    const updated = new NDesc(
      length,
      descriptor.writable,
      descriptor.get,
      descriptor.set,
      descriptor.enumerable,
      descriptor.configurable,
    );
    if (length >= old.value) return defineOwn(id, "length", updated);
    if (old.writable === false) return false;
    const isWritable = descriptor.writable !== false;
    const defined = defineOwn(
      id,
      "length",
      isWritable
        ? updated
        : new NDesc(
            length,
            true,
            updated.get,
            updated.set,
            updated.enumerable,
            updated.configurable,
          ),
    );
    if (defined !== true) return defined;
    let end = length;
    if (old.value - length <= SCANNED_INDICES) {
      for (let index = old.value - 1; index >= length; index--) {
        if (!dropIndex(id, index)) {
          end = index + 1;
          break;
        }
      }
    } else {
      const indices = heap()
        .getIndexKeys(id)
        .map(Number)
        .filter((index) => index >= length)
        .sort((left, right) => right - left);
      for (const index of indices) {
        if (!dropIndex(id, index)) {
          end = index + 1;
          break;
        }
      }
    }
    heap().putOwn(
      id,
      "length",
      dataDesc(end, isWritable, old.enumerable === true, old.configurable === true),
    );
    return end === length;
  };
  const defineOwnProperty = (target: NativeValue, key: NativeValue, descriptor: NDesc): Result => {
    const id = getId(target);
    if (heap().getClass(id) === "array" && key === "length") {
      return (
        setArrayLength(id, descriptor) ??
        crossing("DefineOwnProperty", ["state", "n", "n", "n"], [STATE, target, key, descriptor])
      );
    }
    if (heap().getClass(id) === "array" && typeof key === "string" && getBucket(key) >= 0) {
      return (
        defineIndex(id, key, descriptor) ??
        crossing("DefineOwnProperty", ["state", "n", "n", "n"], [STATE, target, key, descriptor])
      );
    }
    const objectClass = heap().getClass(id);
    const isOrdinary =
      !DEFINE_EXOTIC.has(objectClass) || (objectClass === "array" && key !== "length");
    return (
      (!isOrdinary || !isKey(key) ? undefined : defineOwn(id, key, descriptor)) ??
      crossing("DefineOwnProperty", ["state", "n", "n", "n"], [STATE, target, key, descriptor])
    );
  };
  const createDataProperty = (target: NativeValue, key: NativeValue, value: NativeValue) =>
    defineOwnProperty(target, key, dataDesc(value, true, true, true));
  const createDataPropertyOrThrow = (
    target: NativeValue,
    key: NativeValue,
    value: NativeValue,
  ): Result => {
    const result = createDataProperty(target, key, value);
    if (result === ABRUPT) return ABRUPT;
    if (result === false) return crossing("ThrowTypeError", ["state"], [STATE]);
    return true;
  };
  define(
    "CreateDataProperty",
    ["state", "n", "n", "n"],
    "result",
    (_state: unknown, target: NativeValue, key: NativeValue, value: NativeValue) =>
      createDataProperty(target, key, value),
  );
  define(
    "CreateDataPropertyOrThrow",
    ["state", "n", "n", "n"],
    "result",
    (_state: unknown, target: NativeValue, key: NativeValue, value: NativeValue) =>
      createDataPropertyOrThrow(target, key, value),
  );
  const getOwnNamedData = (id: number, key: NativeValue, exotic: Set<string>) => {
    if (typeof key !== "string" || exotic.has(heap().getClass(id))) return undefined;
    const descriptor = heap().getOwn(id, key);
    return descriptor !== undefined && isData(descriptor) ? descriptor : undefined;
  };
  const SET_CLASSES = new Set([...GET_EXOTIC, "array"]);
  define(
    "PropertyValue",
    ["state", "n", "n", "raw"],
    "result",
    (_state: unknown, value: NativeValue, key: NativeValue, position: Value) => {
      if (value instanceof NObj) {
        const descriptor = getOwnNamedData(value.id, key, GET_EXOTIC);
        if (descriptor !== undefined) return descriptor.value;
        if (isKey(key)) return getV(value, key, value);
      }
      if (isWrapped(value) && isKey(key)) return getPrimitive(value, key, value);
      return crossing("PropertyValue", ["state", "n", "n", "raw"], [STATE, value, key, position]);
    },
  );
  define("ToObject", ["state", "n"], "result", (_state: unknown, value: NativeValue) =>
    value instanceof NObj ? value : crossing("ToObject", ["state", "n"], [STATE, value]),
  );
  define("OrdinaryObjectCreate", ["state", "n"], "result", (_state: unknown, proto: NativeValue) =>
    heap().getRef(heap().allocObject(proto, "ordinary", registers.constants.makeNone([true]))),
  );
  define(
    "ArrayCreate",
    ["state", "raw", "n"],
    "result",
    (_state: unknown, length: Value, proto: NativeValue) => {
      const id = heap().allocObject(proto, "array", registers.constants.makeNone([true]));
      heap().putOwn(id, "length", dataDesc(getNumber(length), true, false, false));
      return heap().getRef(id);
    },
  );

  const isDeclarative = (id: number) => DECLARATIVE_KINDS.has(heap().getKind(id));
  const getImported = (value: NativeValue): NativeValue | typeof NONE => {
    const target = toTla(value);
    const module = lookup(heap().getField(FIELDS.modules), getFieldOf(target, FIELDS.module));
    const environment = module === undefined ? 0 : getNumber(getField(module, FIELDS.env));
    if (environment === 0 || heap().getKind(environment) !== "module") return NONE;
    const found = heap().getBinding(environment, unitsToString(getFieldOf(target, FIELDS.name)));
    if (found === undefined) return NONE;
    if (getType(found.value) === "import") return getImported(found.value);
    return found.init ? found.value : NONE;
  };
  const localExportNames: Map<number, Map<string, string>> = (() => {
    const cached = cachedProgramMeta?.localExports;
    if (cached !== undefined) {
      const byFile = new Map<number, Map<string, string>>();
      for (let i = 0; i < cached.length; i++) {
        byFile.set(cached[i][0], new Map(cached[i][1]));
      }
      return byFile;
    }
    const computed = getLocalExportNames(program);
    const serialized: [number, [string, string][]][] = [];
    for (const [fileId, names] of computed) serialized.push([fileId, [...names]]);
    recordProgramFragmentMeta(natives, { localExports: serialized });
    return computed;
  })();
  const getExport = (id: number, name: string): NativeValue | typeof NONE => {
    const slots = heap().getSlots(id);
    if (getField(slots, FIELDS.deferred) !== false || name === "then") return NONE;
    const record = lookup(heap().getField(FIELDS.modules), getFieldOf(slots, FIELDS.module));
    const isSourceText = record !== undefined && getField(record, FIELDS.kind) !== "synthetic";
    const localName = isSourceText
      ? localExportNames
          .get(getNumber(getFieldOf(getFieldOf(record, FIELDS.node), FIELDS.file)))
          ?.get(name)
      : undefined;
    if (
      (localName === undefined || STEP_ENGINE_MODE === "differential") &&
      !hasSortedUnits(getList(getFieldOf(slots, FIELDS.exports)), name)
    ) {
      if (localName === undefined) return undefined;
      throw new TlaStepEngineDifferenceError(
        `The step engine reads the local export ${name}, where its namespace doesn't export it`,
      );
    }
    if (!isSourceText) return NONE;
    if (STEP_ENGINE_MODE === "differential") checkLocalExport(record, name, localName);
    const environment = getNumber(getField(record, FIELDS.env));
    if (localName === undefined || environment === 0 || heap().getKind(environment) !== "module")
      return NONE;
    const found = heap().getBinding(environment, localName);
    if (found === undefined) return NONE;
    if (getType(found.value) === "import") return getImported(found.value);
    return found.init ? found.value : NONE;
  };
  const isSameNative = (left: NativeValue, right: NativeValue) =>
    isPlain(left) && isPlain(right)
      ? Object.is(left, right)
      : valuesEqual(toTla(left), toTla(right));
  const hasOrdinaryProperty = (start: NObj, key: NKey): boolean | undefined => {
    const h = heap();
    if (h.findOrdinaryProperty(start, key) !== undefined) return true;
    return h.resolvedObj === undefined ? false : undefined;
  };
  const hasProperty = (start: NObj, key: NKey, isPureOnly = false): Result | undefined => {
    const h = heap();
    if (h.findOrdinaryProperty(start, key) !== undefined) return true;
    if (h.resolvedObj === undefined) return false;
    for (let current = h.resolvedObj; ;) {
      const objectClass = heap().getClass(current.id);
      if (objectClass === "proxy") {
        const proxySlots = heap().getSlots(current.id);
        const handler = fromTla(getFieldOf(proxySlots, FIELDS.handler));
        const target = fromTla(getFieldOf(proxySlots, FIELDS.target));
        if (!(handler instanceof NObj) || !(target instanceof NObj)) return undefined;
        const targetClass = heap().getClass(target.id);
        if (OWN_EXOTIC.has(targetClass) || targetClass === "error") return undefined;
        const trap = getChainData(handler, "has");
        if (trap === undefined || trap === null) {
          current = target;
          continue;
        }
        if (trap === NONE || !isCallable(trap)) return undefined;
        if (isPureOnly) {
          if (
            !(trap instanceof NObj) ||
            heap().getClass(trap.id) !== "builtin" ||
            getList(getFieldOf(heap().getSlots(trap.id), FIELDS.id))[0] !== "Module"
          ) {
            return undefined;
          }
        }
        const result = callFunction(trap, handler, [target, key]);
        if (result === ABRUPT) return ABRUPT;
        if (toBoolean(result)) return true;
        const targetDesc = heap().getOwn(target.id, key);
        if (
          targetDesc !== undefined &&
          (targetDesc.configurable === false || !heap().isExtensible(target.id))
        ) {
          return crossing("ThrowTypeError", ["state"], [STATE]);
        }
        return false;
      }
      if (GET_EXOTIC.has(objectClass) || objectClass === "error") return undefined;
      if (heap().getOwn(current.id, key) !== undefined) return true;
      const proto = heap().getProto(current.id);
      if (!(proto instanceof NObj)) return false;
      current = proto;
    }
  };
  const getGlobalDeclarations = (id: number) =>
    getNumber(heap().getEnvironmentField(id, "declRec"));
  const getBinding = (id: number, kind: string, name: string) => {
    if (DECLARATIVE_KINDS.has(kind)) return heap().getBinding(id, name);
    if (kind !== "global") return undefined;
    const declared = heap().getBinding(getGlobalDeclarations(id), name);
    if (declared !== undefined) return declared;
    const objectEnv = getNumber(heap().getEnvironmentField(id, "objRec"));
    const global = fromTla(heap().getEnvironmentField(objectEnv, "obj"));
    return global instanceof NObj && hasOrdinaryProperty(global, name) === true
      ? global
      : undefined;
  };
  const readBinding = (binding: NBinding | NObj, kind: string, name: string) => {
    if (binding instanceof NObj) return getV(binding, name, binding);
    if (kind === "module" && getType(binding.value) === "import") return getImported(binding.value);
    return binding.init ? binding.value : NONE;
  };
  define(
    "IdentifierValue",
    ["state", "raw", "units", "raw", "raw"],
    "result",
    (_state: unknown, start: Value, name: string, strict: Value, position: Value) => {
      const h = heap();
      const binding = h.findBinding(getNumber(start), name);
      if (binding !== undefined) {
        if (h.resolvedEnvKind !== "module") {
          if (binding.init) return binding.value;
        } else {
          const value = readBinding(binding, "module", name);
          if (value !== NONE) return value;
        }
      } else if (h.resolvedEnvKind === "global") {
        const id = h.resolvedEnvId;
        const declared = h.getBinding(getGlobalDeclarations(id), name);
        if (declared !== undefined) {
          if (declared.init) return declared.value;
        } else {
          const objectEnv = getNumber(h.getEnvironmentField(id, "objRec"));
          const global = fromTla(h.getEnvironmentField(objectEnv, "obj"));
          if (global instanceof NObj) {
            const has = hasProperty(global, name, true);
            if (has === ABRUPT) return ABRUPT;
            if (has === true) return getV(global, name, global);
          }
        }
      }
      return crossing(
        "IdentifierValue",
        ["state", "raw", "raw", "raw", "raw"],
        [STATE, start, stringToUnits(name), strict, position],
      );
    },
  );
  const getIdentifierReference = (start: number, name: string, strict: Value): Result => {
    let id = start;
    while (id !== 0) {
      const h = heap();
      const binding = h.findBinding(id, name);
      if (binding !== undefined) {
        return new NRef(new NEnvBase(h.resolvedEnvId), name, strict === true, EMPTY);
      }
      id = h.resolvedEnvId;
      if (id === 0) break;
      if (h.resolvedEnvKind === "global") {
        if (h.getBinding(getGlobalDeclarations(id), name) !== undefined) {
          return new NRef(new NEnvBase(id), name, strict === true, EMPTY);
        }
        const objectEnv = getNumber(h.getEnvironmentField(id, "objRec"));
        const global = fromTla(h.getEnvironmentField(objectEnv, "obj"));
        if (global instanceof NObj) {
          const has = hasProperty(global, name);
          if (has === ABRUPT) return ABRUPT;
          if (has === true) {
            return new NRef(new NEnvBase(id), name, strict === true, EMPTY);
          }
          if (has === false) {
            id = heap().getOuter(id);
            continue;
          }
        }
      }
      break;
    }
    if (id === 0) return new NRef(UNRESOLVABLE, name, strict === true, EMPTY);
    return crossing(
      "GetIdentifierReference",
      ["state", "raw", "raw", "raw"],
      [STATE, id, stringToUnits(name), strict],
    );
  };
  define(
    "ResolveBinding",
    ["state", "n", "units", "raw"],
    "result",
    (_state: unknown, context: NativeValue, name: string, strict: Value) =>
      getIdentifierReference(toCtx(context).lex, name, strict),
  );
  const hasThisBinding = (h: ReturnType<typeof heap>, id: number) => {
    const kind = h.getKind(id);
    if (kind === "function") return h.getEnvironmentField(id, "thisStatus") !== "lexical";
    return kind === "global" || kind === "module";
  };
  const getThisEnvironment = (start: number) => {
    const h = heap();
    let id = start;
    while (!hasThisBinding(h, id)) id = h.getOuter(id);
    return id;
  };
  define("GetThisEnvironment", ["state", "raw"], "raw", (_state: unknown, start: Value) =>
    getThisEnvironment(getNumber(start)),
  );
  define(
    "ResolveThisBinding",
    ["state", "n"],
    "result",
    (_state: unknown, context: NativeValue) => {
      const h = heap();
      const id = getThisEnvironment(toCtx(context).lex);
      const kind = h.getKind(id);
      if (kind === "module") return undefined;
      if (kind === "function" && h.getEnvironmentField(id, "thisStatus") === "uninitialized") {
        return crossing("GetThisBinding", ["state", "raw"], [STATE, id]);
      }
      return fromTla(h.getEnvironmentField(id, "this"));
    },
  );
  const initializeBinding = (id: number, name: string, value: NativeValue) => {
    if (!isDeclarative(id)) return false;
    const found = heap().getBinding(id, name);
    if (found === undefined) heap().writeEnvironment(id);
    else
      heap().setBinding(
        id,
        name,
        new NBinding(value, found.mutable, true, found.strict, found.deletable),
      );
    return true;
  };
  const createBindings = (id: number, names: string[], hasDuplicates: boolean) => {
    if (!isDeclarative(id))
      throw new TlaStepEngineFallback("CreateBindings of another environment");
    for (let index = 0; index < names.length; index++) {
      const name = names[index];
      if (heap().getBinding(id, name) !== undefined) continue;
      heap().setBinding(id, name, new NBinding(undefined, true, hasDuplicates, false, false));
    }
  };
  define(
    "CreateBindings",
    ["state", "raw", "names", "raw", "raw"],
    "state",
    (
      _state: unknown,
      environment: Value,
      names: string[],
      _strict: Value,
      hasDuplicates: Value,
    ) => {
      createBindings(getNumber(environment), names, hasDuplicates === true);
      return STATE;
    },
  );
  define(
    "CreateVarBindings",
    ["state", "raw", "names", "raw", "raw", "raw"],
    "state",
    (
      _state: unknown,
      environment: Value,
      names: string[],
      paramEnv: Value,
      copy: Value,
      copied: Value,
    ): Slot => {
      const id = getNumber(environment);
      if (names.length === 0) return STATE;
      if (copy === true || !isDeclarative(id)) {
        return crossingState(
          "CreateVarBindings",
          ["state", "raw", "raw", "raw", "raw", "raw"],
          [STATE, environment, namesToUnits(names), paramEnv, copy, copied],
        );
      }
      for (let index = 0; index < names.length; index++) {
        const name = names[index];
        heap().setBinding(id, name, new NBinding(undefined, true, false, false, false));
        initializeBinding(id, name, undefined);
      }
      return STATE;
    },
  );
  define(
    "CreateLexicalDeclarations",
    ["state", "raw", "raw", "raw"],
    "state",
    (_state: unknown, environment: Value, entries: Value, start: Value) => {
      const id = getNumber(environment);
      if (!isDeclarative(id))
        throw new TlaStepEngineFallback("declarations in another environment");
      const list = getList(entries);
      for (let index = getNumber(start); index <= list.length; index++) {
        const entry = list[index - 1];
        const isConst = getFieldOf(entry, FIELDS.isConst) === true;
        for (const units of getList(getFieldOf(entry, FIELDS.names))) {
          heap().setBinding(
            id,
            unitsToString(units),
            isConst
              ? new NBinding(undefined, false, false, true, false)
              : new NBinding(undefined, true, false, false, false),
          );
        }
      }
      return STATE;
    },
  );
  const allocDeclarative = (outer: number) =>
    heap().allocEnvironment("declarative", outer, registers.constants.declarativeEnvironment, [
      "declarative",
      outer,
    ]);
  define(
    "PlainInstantiation",
    ["state", "n", "names", "n", "raw"],
    "record",
    (
      _state: unknown,
      contextValue: NativeValue,
      names: string[],
      args: NativeValue,
      strict: Value,
    ) => {
      const context = toCtx(contextValue);
      const lex = context.lex;
      createBindings(lex, names, false);
      const values = toList(args);
      for (let index = 0; index < names.length; index++) {
        if (
          !initializeBinding(lex, names[index], index < values.length ? values[index] : undefined)
        ) {
          throw new TlaStepEngineFallback("arguments bound in another environment");
        }
      }
      if (strict === true)
        return new NRecord({ ctx: new NCtx(lex, lex, context.priv, context.func, context.gen) });
      const environment = allocDeclarative(lex);
      return new NRecord({
        ctx: new NCtx(environment, lex, context.priv, context.func, context.gen),
      });
    },
  );
  define(
    "InitializeBoundName",
    ["state", "n", "units", "n", "raw", "raw"],
    "result",
    (
      _state: unknown,
      context: NativeValue,
      name: string,
      value: NativeValue,
      environment: Value,
      strict: Value,
    ) =>
      environment !== 0 && initializeBinding(getNumber(environment), name, value)
        ? EMPTY
        : crossing(
            "InitializeBoundName",
            ["state", "n", "raw", "n", "raw", "raw"],
            [STATE, context, stringToUnits(name), value, environment, strict],
          ),
  );
  define(
    "LocalInitialize",
    ["state", "raw", "n"],
    "result",
    (_state: unknown, slot: Value, value: NativeValue) => {
      localInitialize(getNumber(slot), value);
      return EMPTY;
    },
  );
  const localInitialize = (slot: number, value: NativeValue) => {
    const frame = heap().getFrame();
    if (slot >= 1 && slot <= frame.length) frame[slot - 1] = value;
    heap().frameTla = undefined;
  };

  const getValue = (reference: NativeValue): Result => {
    if (typeof reference !== "object" || reference === null || !(reference instanceof NRef)) {
      return reference;
    }
    const base = reference.base;
    if (typeof base === "object" && base !== null) {
      if (base instanceof NLocalBase) {
        const currentHeap = registers.nativeHeap;
        const frame = currentHeap.frame ?? currentHeap.getFrame();
        const found = frame[base.slot - 1];
        if (!isUninitialized(found)) return found;
      } else if (base instanceof NObj) {
        const descriptor = getOwnNamedData(base.id, reference.name, GET_EXOTIC);
        if (descriptor !== undefined) return descriptor.value;
        const key = toKey(reference.name);
        if (key !== undefined) return getV(base, key, getThisValue(reference));
        if (reference.this === EMPTY && isRandomStringKey(reference.name)) {
          const randomKey = reference.name;
          let current: NObj = base;
          for (;;) {
            const cls = heap().getClass(current.id);
            if (cls === "proxy" && isEmptyDomProxyForRandom(current, "get", base, randomKey)) {
              return undefined;
            }
            if (GET_EXOTIC.has(cls) || cls === "error") break;
            const own = heap().getOwnRandom(current.id, randomKey);
            if (own === null) break;
            if (own !== undefined) {
              if (isData(own)) return own.value;
              if (own.get === undefined || own.get === ABSENT) return undefined;
              return callFunction(own.get, getThisValue(reference), []);
            }
            const proto = heap().getProto(current.id);
            if (!(proto instanceof NObj)) return undefined;
            current = proto;
          }
        }
      } else if (base instanceof NEnvBase && typeof reference.name === "string") {
        const kind = heap().getKind(base.env);
        if (kind === "global") {
          const declared = heap().getBinding(getGlobalDeclarations(base.env), reference.name);
          if (declared !== undefined) {
            const value = readBinding(declared, kind, reference.name);
            if (value !== NONE) return value;
          } else {
            const objectEnv = getNumber(heap().getEnvironmentField(base.env, "objRec"));
            const global = fromTla(heap().getEnvironmentField(objectEnv, "obj"));
            if (global instanceof NObj) {
              const has = hasProperty(global, reference.name, true);
              if (has === ABRUPT) return ABRUPT;
              if (has === true) return getV(global, reference.name, global);
              if (has === false && !reference.strict) return undefined;
            }
          }
        } else {
          const binding = getBinding(base.env, kind, reference.name);
          if (binding !== undefined) {
            const value = readBinding(binding, kind, reference.name);
            if (value !== NONE) return value;
          }
        }
      }
    } else if (isWrapped(base)) {
      const key = toKey(reference.name);
      if (key !== undefined) return getPrimitive(base, key, getThisValue(reference));
    }
    return crossing("GetValue", ["state", "n"], [STATE, reference]);
  };
  define("GetValue", ["state", "n"], "result", (_state: unknown, reference: NativeValue) =>
    getValue(reference),
  );
  define("GetValueThen", ["result"], "result", (result: Result) =>
    result === ABRUPT ? ABRUPT : getValue(result),
  );
  const putOwnData = (object: NObj, name: string, value: NativeValue) => {
    if (name === "prototype" && heap().getClass(object.id) === "function") return false;
    const descriptor = getOwnNamedData(object.id, name, SET_CLASSES);
    if (descriptor?.writable !== true) return false;
    heap().putOwn(
      object.id,
      name,
      new NDesc(
        value,
        descriptor.writable,
        descriptor.get,
        descriptor.set,
        descriptor.enumerable,
        descriptor.configurable,
      ),
    );
    return true;
  };
  const putValue = (reference: NativeValue, value: NativeValue): Result => {
    if (typeof reference === "object" && reference !== null && reference instanceof NRef) {
      const base = reference.base;
      const name = reference.name;
      if (typeof base === "object" && base !== null) {
        if (base instanceof NLocalBase) {
          const currentHeap = registers.nativeHeap;
          const frame = currentHeap.frame ?? currentHeap.getFrame();
          if (
            base.slot >= 1 &&
            base.slot <= frame.length &&
            !isUninitialized(frame[base.slot - 1]) &&
            !base.constant
          ) {
            frame[base.slot - 1] = value;
            currentHeap.frameTla = undefined;
            return EMPTY;
          }
        } else if (base instanceof NObj) {
          if (
            reference.this === EMPTY &&
            typeof name === "string" &&
            putOwnData(base, name, value)
          ) {
            return EMPTY;
          }
          const key = toKey(name);
          if (key !== undefined) {
            const written = setV(base, key, value, getThisValue(reference));
            if (written === ABRUPT) return ABRUPT;
            return written === false && reference.strict
              ? crossing("SetFailure", ["state", "n", "n"], [STATE, base, key])
              : EMPTY;
          }
          if (reference.this === EMPTY && isRandomStringKey(name)) {
            const baseClass = heap().getClass(base.id);
            if (!GET_EXOTIC.has(baseClass) && baseClass !== "error") {
              const own = heap().getOwnRandom(base.id, name);
              if (own !== null) {
                if (own !== undefined) {
                  if (
                    isData(own) &&
                    own.writable === true &&
                    heap().putOwnRandom(
                      base.id,
                      name,
                      new NDesc(
                        value,
                        own.writable,
                        own.get,
                        own.set,
                        own.enumerable,
                        own.configurable,
                      ),
                    )
                  ) {
                    return EMPTY;
                  }
                } else if (heap().isExtensible(base.id)) {
                  let isClear = true;
                  for (
                    let proto = heap().getProto(base.id);
                    proto instanceof NObj;
                    proto = heap().getProto(proto.id)
                  ) {
                    const protoClass = heap().getClass(proto.id);
                    if (
                      protoClass === "proxy" &&
                      isEmptyDomProxyForRandom(proto, "set", base, name)
                    ) {
                      break;
                    }
                    if (GET_EXOTIC.has(protoClass) || protoClass === "error") {
                      isClear = false;
                      break;
                    }
                    const inherited = heap().getOwnRandom(proto.id, name);
                    if (inherited !== undefined) {
                      isClear = false;
                      break;
                    }
                  }
                  if (
                    isClear &&
                    heap().putOwnRandom(base.id, name, dataDesc(value, true, true, true))
                  ) {
                    return EMPTY;
                  }
                }
              }
            }
          }
        } else if (base instanceof NEnvBase && typeof name === "string") {
          const kind = heap().getKind(base.env);
          const binding = getBinding(base.env, kind, name);
          if (binding instanceof NObj) {
            if (putOwnData(binding, name, value)) return EMPTY;
            const written = setV(binding, name, value, binding);
            if (written === ABRUPT) return ABRUPT;
            return written === false && reference.strict
              ? crossing("SetFailure", ["state", "n", "n"], [STATE, binding, name])
              : EMPTY;
          } else if (binding?.init && binding.mutable) {
            heap().setBinding(
              kind === "global" ? getGlobalDeclarations(base.env) : base.env,
              name,
              new NBinding(value, true, true, binding.strict, binding.deletable),
            );
            return EMPTY;
          }
        }
      } else if (base === UNRESOLVABLE && !reference.strict && isKey(name)) {
        const globalEnv = getNumber(heap().getField(FIELDS.globalEnv));
        const objectEnv = getNumber(heap().getEnvironmentField(globalEnv, "objRec"));
        const global = fromTla(heap().getEnvironmentField(objectEnv, "obj"));
        if (global instanceof NObj) {
          const written = setV(global, name, value, global);
          if (written === ABRUPT) return ABRUPT;
          return EMPTY;
        }
      }
    }
    return crossing("PutValue", ["state", "n", "n"], [STATE, reference, value]);
  };
  define(
    "PutValue",
    ["state", "n", "n"],
    "result",
    (_state: unknown, reference: NativeValue, value: NativeValue) => putValue(reference, value),
  );
  define("PutValueThen", ["n", "result"], "result", (reference: NativeValue, result: Result) => {
    if (result === ABRUPT) return ABRUPT;
    return putValue(reference, result) === ABRUPT ? ABRUPT : result;
  });
  const initializeReferenced = (reference: NRef, value: NativeValue): Result => {
    const base = reference.base;
    if (base instanceof NLocalBase) {
      localInitialize(base.slot, value);
      return EMPTY;
    }
    if (!(base instanceof NEnvBase)) throw new TlaStepEngineFallback("a base of another kind");
    const environment = base.env;
    const name = getString(reference.name);
    return initializeBinding(environment, name, value)
      ? EMPTY
      : crossing(
          "InitializeBinding",
          ["state", "raw", "raw", "n"],
          [STATE, environment, stringToUnits(name), value],
        );
  };
  define(
    "InitializeReferencedBinding",
    ["state", "n", "n"],
    "result",
    (_state: unknown, reference: NativeValue, value: NativeValue) =>
      initializeReferenced(toRef(reference), value),
  );
  define(
    "BindReference",
    ["state", "n", "n", "raw"],
    "result",
    (_state: unknown, reference: NativeValue, value: NativeValue, environment: Value) =>
      getNumber(environment) === NO_ENVIRONMENT
        ? putValue(reference, value)
        : initializeReferenced(toRef(reference), value),
  );
  define(
    "InitializeReferencedThen",
    ["n", "result"],
    "result",
    (reference: NativeValue, result: Result) =>
      result === ABRUPT ? ABRUPT : initializeReferenced(toRef(reference), result),
  );
  const callThisValue = (reference: NativeValue): NativeValue => {
    if (!(reference instanceof NRef)) return undefined;
    const base = reference.base;
    if (base instanceof NLocalBase || base === UNRESOLVABLE) return undefined;
    if (!(base instanceof NEnvBase)) return getThisValue(reference);
    return heap().getKind(base.env) === "object" &&
      heap().getEnvironmentField(base.env, "withEnv") === true
      ? fromTla(heap().getEnvironmentField(base.env, "obj"))
      : undefined;
  };
  define("CalleeThen", ["result"], "result", (result: Result) => {
    if (result === ABRUPT) return ABRUPT;
    const callee = getValue(result);
    if (callee === ABRUPT) return ABRUPT;
    return new NCallee(callee, callThisValue(result));
  });
  define("ReturnValueThen", ["result"], "result", (result: Result) =>
    result === ABRUPT
      ? ABRUPT
      : abrupt(new NCompletion("return", result, registers.constants.empty)),
  );
  define("ThrowAtThen", ["raw", "result"], "result", (site: Value, result: Result) =>
    result === ABRUPT
      ? ABRUPT
      : abrupt(
          new NCompletion(
            "throw",
            result,
            createRecord([
              ["kind", "throw"],
              ["site", site],
            ]),
          ),
        ),
  );
  define("IsExiting", ["state"], "raw", () => !isEmptyModel(heap().getField(FIELDS.exitCode)));
  define("UpdateEmptyThen", ["n", "result"], "result", (value: NativeValue, result: Result) => {
    if (result !== ABRUPT) return result === EMPTY ? value : result;
    const completion = heap().completion;
    return completion.value === EMPTY
      ? abrupt(new NCompletion(completion.type, value, completion.target))
      : ABRUPT;
  });
  define(
    "MemberKeyThen",
    ["n", "raw", "result"],
    "result",
    (base: NativeValue, strict: Value, result: Result) =>
      result === ABRUPT ? ABRUPT : new NRef(base, result, strict === true, EMPTY),
  );
  define("BreakTargetThen", ["result"], "result", (result: Result) => {
    if (result !== ABRUPT) return result;
    const completion = heap().completion;
    if (completion.type !== "break" || !isEmptyModel(completion.target)) return ABRUPT;
    return completion.value === EMPTY ? undefined : completion.value;
  });
  define(
    "EqualityRightThen",
    ["n", "raw", "result"],
    "result",
    (left: NativeValue, operator: Value, result: Result) => {
      if (result === ABRUPT) return ABRUPT;
      if (operator === "===" && !isHostValue(left) && !isHostValue(result)) {
        return isStrictlyEqual(left, result);
      }
      if (operator === "!==" && !isHostValue(left) && !isHostValue(result)) {
        return !isStrictlyEqual(left, result);
      }
      if (
        (operator === "==" || operator === "!=") &&
        !isHostValue(left) &&
        !isHostValue(result) &&
        !(left instanceof Raw) &&
        !(result instanceof Raw)
      ) {
        const isNullishLeft = left === null || left === undefined;
        const isNullishRight = result === null || result === undefined;
        if (isNullishLeft && isNullishRight) return operator === "==";
        if (isNullishLeft || isNullishRight) return operator === "!=";
        if (
          (typeof left === "number" && typeof result === "number") ||
          (typeof left === "string" && typeof result === "string") ||
          (typeof left === "boolean" && typeof result === "boolean") ||
          (left instanceof NObj && result instanceof NObj) ||
          (left instanceof NSym && result instanceof NSym)
        ) {
          const isEqual = isStrictlyEqual(left, result);
          return operator === "==" ? isEqual : !isEqual;
        }
      }
      return crossing("EqualityRightThen", ["n", "raw", "result"], [left, operator, result]);
    },
  );
  define(
    "RelationalRightThen",
    ["n", "raw", "result"],
    "result",
    (left: NativeValue, operator: Value, right: Result) => {
      if (right === ABRUPT) return ABRUPT;
      if (operator === "in" && right instanceof NObj) {
        const key = toKey(left);
        const has = key === undefined ? undefined : hasProperty(right, key);
        if (has !== undefined) return has;
      }
      if (operator === "instanceof" && right instanceof NObj) {
        const hasInstance = getChainData(right, hasInstanceSymbol);
        if (hasInstance !== NONE) {
          if (
            hasInstance === undefined ||
            hasInstance === null ||
            (hasInstance instanceof NObj &&
              heap().getClass(hasInstance.id) === "builtin" &&
              valuesEqual(
                getFieldOf(heap().getSlots(hasInstance.id), FIELDS.id),
                FUNCTION_HAS_INSTANCE,
              ))
          ) {
            if (heap().getClass(right.id) === "bound") {
              return crossing("InstanceofOperator", ["state", "n", "n"], [STATE, left, right]);
            }
            if (!isCallable(right)) {
              if (hasInstance === undefined || hasInstance === null) {
                return crossing("InstanceofOperator", ["state", "n", "n"], [STATE, left, right]);
              }
              return false;
            }
            if (!(left instanceof NObj)) return false;
            const proto = getChainData(right, "prototype");
            if (!(proto instanceof NObj)) {
              return crossing("OrdinaryHasInstance", ["state", "n", "n"], [STATE, right, left]);
            }
            let current: NativeValue = left;
            for (;;) {
              if (heap().getClass(current.id) === "proxy") {
                const proxySlots = heap().getSlots(current.id);
                const handler = fromTla(getFieldOf(proxySlots, FIELDS.handler));
                const target = fromTla(getFieldOf(proxySlots, FIELDS.target));
                if (
                  handler instanceof NObj &&
                  target instanceof NObj &&
                  getChainData(handler, "getPrototypeOf") === undefined
                ) {
                  current = target;
                  continue;
                }
                return crossing(
                  "OrdinaryHasInstance",
                  ["state", "n", "n"],
                  [STATE, right, current],
                );
              }
              const nextProto = heap().getProto(current.id);
              if (!(nextProto instanceof NObj)) return false;
              if (nextProto === proto) return true;
              current = nextProto;
            }
          }
          if (isCallable(hasInstance)) {
            const result = callFunction(hasInstance, right, [left]);
            return result === ABRUPT ? ABRUPT : toBoolean(result);
          }
        }
      }
      if (
        (typeof left === "number" && typeof right === "number") ||
        (typeof left === "string" && typeof right === "string")
      ) {
        switch (operator) {
          case "<":
            return left < right;
          case ">":
            return left > right;
          case "<=":
            return left <= right;
          case ">=":
            return left >= right;
          default:
        }
      }
      if (isBigInt(left) && isBigInt(right)) {
        switch (operator) {
          case "<":
            return isBigIntLess(left, right);
          case ">":
            return isBigIntLess(right, left);
          case "<=":
            return !isBigIntLess(right, left);
          case ">=":
            return !isBigIntLess(left, right);
          default:
        }
      }
      return crossing("RelationalRightThen", ["n", "raw", "result"], [left, operator, right]);
    },
  );
  define(
    "UpdateValueThen",
    ["raw", "raw", "result"],
    "result",
    (isIncrement: Value, isPostfix: Value, reference: Result) => {
      if (reference === ABRUPT) return ABRUPT;
      if (typeof reference !== "object" || reference === null || !(reference instanceof NRef)) {
        return crossing(
          "UpdateValueThen",
          ["raw", "raw", "result"],
          [isIncrement, isPostfix, reference],
        );
      }
      const base = reference.base;
      if (
        typeof base === "object" &&
        base !== null &&
        base instanceof NLocalBase &&
        !base.constant
      ) {
        const currentHeap = registers.nativeHeap;
        const frame = currentHeap.frame ?? currentHeap.getFrame();
        const index = base.slot - 1;
        if (index >= 0 && index < frame.length) {
          const old = frame[index];
          if (typeof old === "number") {
            const updated = isIncrement === true ? old + 1 : old - 1;
            frame[index] = updated;
            currentHeap.frameTla = undefined;
            return isPostfix === true ? old : updated;
          }
        }
      }
      const value = getValue(reference);
      if (value === ABRUPT) return ABRUPT;
      const old =
        typeof value === "number" || isBigInt(value)
          ? value
          : crossing("ToNumeric", ["state", "n"], [STATE, value]);
      if (old === ABRUPT) return ABRUPT;
      const delta = isIncrement === true ? 1 : -1;
      const updated = isBigInt(old)
        ? bigIntToTla(getBigInt(old) + BigInt(delta))
        : getNumber(old) + delta;
      if (putValue(reference, updated) === ABRUPT) return ABRUPT;
      return isPostfix === true ? old : updated;
    },
  );
  define(
    "CreateDataThen",
    ["n", "n", "result"],
    "result",
    (target: NativeValue, key: NativeValue, result: Result) =>
      result === ABRUPT ? ABRUPT : createDataPropertyOrThrow(target, key, result),
  );
  define(
    "ArrayElementResult",
    ["n", "n", "result"],
    "result",
    (target: NativeValue, key: NativeValue, result: Result) =>
      result === ABRUPT ? ABRUPT : createDataPropertyOrThrow(target, key, result),
  );
  define("ArrayLiteralThen", ["n", "result"], "result", (array: NativeValue, result: Result) => {
    if (result === ABRUPT) return ABRUPT;
    const id = getId(array);
    const length = heap().getOwn(id, "length");
    if (length === undefined) throw new TlaStepEngineFallback("an array without a length");
    const count = getNumber(result instanceof Raw ? result.value : result);
    heap().putOwn(
      id,
      "length",
      new NDesc(
        count,
        length.writable,
        length.get,
        length.set,
        length.enumerable,
        length.configurable,
      ),
    );
    return array;
  });

  define(
    "CodeFunctionCreate",
    ["state", "n", "raw", "raw", "raw", "raw"],
    "record",
    (
      _state: unknown,
      proto: NativeValue,
      code: Value,
      isLexicalThis: Value,
      environment: Value,
      priv: Value,
    ) => {
      const strict = getFieldOf(code, FIELDS.strict);
      const thisMode = isLexicalThis === true ? "lexical" : strict === true ? "strict" : "global";
      const empty = registers.constants.empty;
      const slots = registers.constants.makeSlots([
        heap().realmId,
        getFieldOf(code, FIELDS.kind),
        emptyTuple(),
        code,
        environment,
        priv,
        thisMode,
        strict,
        registers.constants.undefinedValue,
        "base",
        false,
        false,
        emptyTuple(),
        emptyTuple(),
        empty,
        empty,
        getFieldOf(code, FIELDS.sourceText),
      ]);
      const id = heap().allocObject(proto, "function", slots);
      heap().putOwn(
        id,
        "length",
        dataDesc(getNumber(getField(code, FIELDS.length)), false, false, true),
      );
      return new NRecord({ v: heap().getRef(id) });
    },
  );
  const getFunctionName = (name: NativeValue) => {
    if (typeof name === "string") return name;
    if (!(name instanceof NSym)) return unitsToString(getFieldOf(toTla(name), FIELDS.description));
    const description = lookup(heap().getField(FIELDS.syms), name.id);
    if (description === undefined) throw new TlaStepEngineFallback("a symbol beyond the state's");
    return getField(description, FIELDS.type) === "undefined"
      ? ""
      : `[${unitsToString(getFieldOf(description, FIELDS.value))}]`;
  };
  define(
    "SetFunctionName",
    ["state", "n", "n", "units"],
    "state",
    (_state: unknown, func: NativeValue, name: NativeValue, prefix: string) => {
      const units = getFunctionName(name);
      heap().putOwn(
        getId(func),
        "name",
        dataDesc(prefix === "" ? units : `${prefix} ${units}`, false, false, true),
      );
      return STATE;
    },
  );

  const definePropertyOrThrow = (
    target: NativeValue,
    key: NativeValue,
    descriptor: NDesc,
  ): Result => {
    const defined = defineOwnProperty(target, key, descriptor);
    if (defined === ABRUPT) return ABRUPT;
    return defined === false ? crossing("ThrowTypeError", ["state"], [STATE]) : true;
  };
  define("ToPropertyKeyThen", ["result"], "result", (result: Result) => {
    if (result === ABRUPT) return ABRUPT;
    const key = toKey(result);
    return key ?? crossing("ToPropertyKey", ["state", "n"], [STATE, result]);
  });
  define("MakeClassConstructor", ["state", "n"], "state", (_state: unknown, func: NativeValue) => {
    const id = getId(func);
    heap().setSlots(
      id,
      updateFunction(heap().getSlots(id), ["classCtor"], 0, () => true),
    );
    return STATE;
  });
  define("ClassParents", ["state", "n"], "result", (_state: unknown, superclass: NativeValue) => {
    if (superclass === null) {
      return createRecord([
        ["proto", registers.constants.nullValue],
        ["ctor", toTla(intrinsic("FunctionPrototype"))],
      ]);
    }
    if (!isConstructor(superclass)) {
      return crossing("ExtendsValueError", ["state", "n"], [STATE, superclass]);
    }
    const proto = get(superclass, "prototype");
    if (proto === ABRUPT) return ABRUPT;
    if (!(proto instanceof NObj) && proto !== null) {
      return crossing("ExtendsPrototypeError", ["state", "n"], [STATE, proto]);
    }
    return createRecord([
      ["proto", toTla(proto)],
      ["ctor", toTla(superclass)],
    ]);
  });
  define("FunctionNameUnits", ["state", "n"], "raw", (_state: unknown, name: NativeValue) =>
    stringToUnits(getFunctionName(name)),
  );
  define(
    "Alloc",
    ["state", "raw"],
    "record",
    (_state: unknown, record: Value) =>
      new NRecord({ v: heap().getRef(heap().allocRecord(record)) }),
  );
  define("ToStr", ["state", "n"], "result", (_state: unknown, value: NativeValue) =>
    isPrimitive(value) ? String(value) : crossing("ToStr", ["state", "n"], [STATE, value]),
  );
  define("CopyDataThen", ["n", "result"], "result", (target: NativeValue, result: Result) =>
    result === ABRUPT ? ABRUPT : copyDataProperties(target, result),
  );
  define(
    "CreateUnmappedArgumentsObject",
    ["state", "n"],
    "record",
    (_state: unknown, args: NativeValue) => {
      const list = toList(args);
      const id = heap().allocObject(
        intrinsic("ObjectPrototype"),
        "ordinary",
        createRecord([["argumentsData", true]]),
      );
      heap().putOwn(id, "length", dataDesc(list.length, true, false, true));
      for (let index = 0; index < list.length; index++) {
        const value = list[index];
        heap().putOwn(id, String(index), dataDesc(value, true, true, true));
      }
      heap().putOwn(
        id,
        iteratorSymbol,
        dataDesc(intrinsic("ArrayProto_values"), true, false, true),
      );
      const thrower = intrinsic("ThrowTypeError");
      heap().putOwn(id, "callee", new NDesc(ABSENT, ABSENT, thrower, thrower, false, false));
      return new NRecord({ v: heap().getRef(id) });
    },
  );
  define(
    "MakeMethod",
    ["state", "n", "n"],
    "state",
    (_state: unknown, func: NativeValue, home: NativeValue) => {
      const id = getId(func);
      heap().setSlots(
        id,
        updateFunction(heap().getSlots(id), ["home"], 0, () => toTla(home)),
      );
      return STATE;
    },
  );
  const defineElementOn = (
    home: NativeValue,
    element: NativeValue,
    isEnumerable: boolean,
  ): Result => {
    const record = toTla(element);
    const key = fromTla(getFieldOf(record, FIELDS.key));
    if (getType(key) === "private") return element;
    if (
      isKey(key) &&
      heap().getClass(getId(home)) === "function" &&
      heap().getOwn(getId(home), key) !== undefined
    ) {
      return crossing("DefineElementOn", ["n", "result", "raw"], [home, element, isEnumerable]);
    }
    const kind = getField(record, FIELDS.kind);
    const descriptor =
      kind === "method"
        ? dataDesc(fromTla(getFieldOf(record, FIELDS.value)), true, isEnumerable, true)
        : kind === "getter"
          ? new NDesc(
              ABSENT,
              ABSENT,
              fromTla(getFieldOf(record, FIELDS.get)),
              ABSENT,
              isEnumerable,
              true,
            )
          : new NDesc(
              ABSENT,
              ABSENT,
              ABSENT,
              fromTla(getFieldOf(record, FIELDS.set)),
              isEnumerable,
              true,
            );
    return definePropertyOrThrow(home, key, descriptor) === ABRUPT ? ABRUPT : element;
  };
  define(
    "DefineElementOn",
    ["n", "result", "raw"],
    "result",
    (home: NativeValue, result: Result, isEnumerable: Value) =>
      result === ABRUPT ? ABRUPT : defineElementOn(home, result, isEnumerable === true),
  );
  define(
    "DefineElementsOn",
    ["state", "n", "raw"],
    "result",
    (_state: unknown, home: NativeValue, elements: Value) => {
      for (const element of getList(elements)) {
        if (defineElementOn(home, fromTla(element), false) === ABRUPT) return ABRUPT;
      }
      return EMPTY;
    },
  );
  define(
    "CreateMethodProperty",
    ["state", "n", "n", "n"],
    "result",
    (_state: unknown, target: NativeValue, key: NativeValue, value: NativeValue) =>
      definePropertyOrThrow(target, key, dataDesc(value, true, false, true)),
  );
  define(
    "MakeConstructor",
    ["state", "n", "raw", "n"],
    "state",
    (_state: unknown, func: NativeValue, writable: Value, prototype: NativeValue) => {
      const id = getId(func);
      heap().setSlots(
        id,
        updateFunction(heap().getSlots(id), ["constructor"], 0, () => true),
      );
      let made = prototype;
      if (prototype === EMPTY) {
        const object = heap().allocObject(
          intrinsic("ObjectPrototype"),
          "ordinary",
          registers.constants.makeNone([true]),
        );
        heap().putOwn(object, "constructor", dataDesc(func, writable === true, false, true));
        made = heap().getRef(object);
      }
      heap().putOwn(id, "prototype", dataDesc(made, writable === true, false, false));
      return STATE;
    },
  );
  define(
    "AddPrivateMethods",
    ["state", "n", "raw"],
    "result",
    (_state: unknown, target: NativeValue, methods: Value) =>
      getList(methods).length === 0
        ? EMPTY
        : crossing("AddPrivateMethods", ["state", "n", "raw"], [STATE, target, methods]),
  );
  define(
    "StaticElementsEvaluation",
    ["state", "n", "raw"],
    "result",
    (_state: unknown, func: NativeValue, elements: Value) =>
      getList(elements).length === 0
        ? EMPTY
        : crossing("StaticElementsEvaluation", ["state", "n", "raw"], [STATE, func, elements]),
  );
  define(
    "NewPrivateEnvironment",
    ["state", "raw", "raw"],
    "record",
    (_state: unknown, outer: Value, names: Value) => {
      if (getList(names).length > 0) {
        return crossingRecord(
          "NewPrivateEnvironment",
          ["state", "raw", "raw"],
          [STATE, outer, names],
        );
      }
      heap().setField("privateCount", heap().getField(FIELDS.privateCount));
      return new NRecord({
        env: createRecord([
          ["outer", outer],
          ["names", registers.constants.emptyTuple],
        ]),
      });
    },
  );
  define(
    "NewDeclarativeEnvironment",
    ["state", "raw"],
    "record",
    (_state: unknown, outer: Value) =>
      new NRecord({ e: new Raw(allocDeclarative(getNumber(outer))) }),
  );
  define(
    "CreateImmutableBinding",
    ["state", "raw", "units", "raw"],
    "result",
    (_state: unknown, environment: Value, name: string, strict: Value) => {
      const id = getNumber(environment);
      if (!isDeclarative(id)) {
        return crossing(
          "CreateImmutableBinding",
          ["state", "raw", "raw", "raw"],
          [STATE, environment, stringToUnits(name), strict],
        );
      }
      heap().setBinding(id, name, new NBinding(undefined, false, false, strict === true, false));
      return EMPTY;
    },
  );
  define(
    "BlockBindNames",
    ["state", "raw", "names", "raw"],
    "state",
    (_state: unknown, environment: Value, names: string[], isConst: Value) => {
      const id = getNumber(environment);
      if (!isDeclarative(id)) {
        return crossingState(
          "BlockBindNames",
          ["state", "raw", "raw", "raw"],
          [STATE, environment, namesToUnits(names), isConst],
        );
      }
      const current = heap();
      for (let index = 0; index < names.length; index++) {
        const name = names[index];
        if (isConst === true) {
          current.setBinding(id, name, new NBinding(undefined, false, false, true, false));
        } else if (current.getBinding(id, name) === undefined) {
          current.setBinding(id, name, new NBinding(undefined, true, false, false, false));
        }
      }
      return STATE;
    },
  );
  define(
    "InitializeBinding",
    ["state", "raw", "units", "n"],
    "result",
    (_state: unknown, environment: Value, name: string, value: NativeValue) =>
      initializeBinding(getNumber(environment), name, value)
        ? EMPTY
        : crossing(
            "InitializeBinding",
            ["state", "raw", "raw", "n"],
            [STATE, environment, stringToUnits(name), value],
          ),
  );
  define("O", ["state", "n"], "raw", (_state: unknown, value: NativeValue) =>
    heap().getObjectRecord(getId(value)),
  );
  define(
    "SetO",
    ["state", "n", "raw"],
    "state",
    (_state: unknown, value: NativeValue, record: Value) => {
      heap().setObjectRecord(getId(value), record);
      return STATE;
    },
  );
  define(
    "GiveFunctionPrototype",
    ["state", "raw", "n"],
    "state",
    (_state: unknown, type: Value, func: NativeValue): Slot => {
      const id = getId(func);
      const slots = heap().getSlots(id);
      if (type !== "FunctionDeclaration" && type !== "FunctionExpression") {
        if (
          type === "GeneratorDeclaration" ||
          type === "GeneratorExpression" ||
          type === "GeneratorMethod"
        ) {
          return crossingState("GiveFunctionPrototype", ["state", "raw", "n"], [STATE, type, func]);
        }
        if (typeof type === "string" && type.startsWith("AsyncGenerator")) {
          return crossingState("GiveFunctionPrototype", ["state", "raw", "n"], [STATE, type, func]);
        }
        return STATE;
      }
      if (getField(slots, FIELDS.strict) !== true) {
        return crossingState("GiveFunctionPrototype", ["state", "raw", "n"], [STATE, type, func]);
      }
      heap().setSlots(
        id,
        updateFunction(slots, ["constructor"], 0, () => true),
      );
      const prototype = heap().allocObject(
        heap().getRef(getNumber(lookup(heap().getField(FIELDS.realm), "ObjectPrototype"))),
        "ordinary",
        registers.constants.makeNone([true]),
      );
      heap().putOwn(prototype, "constructor", dataDesc(func, true, false, true));
      heap().putOwn(id, "prototype", dataDesc(heap().getRef(prototype), true, false, false));
      return STATE;
    },
  );

  define(
    "CallNamedAt",
    ["raw", "n", "n", "result", "raw"],
    "result",
    (site: Value, func: NativeValue, thisValue: NativeValue, result: Result, text: Value) => {
      if (result === ABRUPT) return ABRUPT;
      if (!isCallable(func)) {
        return crossing(
          "CallNamedAt",
          ["raw", "n", "n", "result", "raw"],
          [site, func, thisValue, result, text],
        );
      }
      return callObjectAt(toObject(func), thisValue, result, site);
    },
  );
  define(
    "CallArgumentsAt",
    ["raw", "n", "n", "result"],
    "result",
    (site: Value, func: NativeValue, thisValue: NativeValue, result: Result) => {
      if (result === ABRUPT) return ABRUPT;
      if (!isCallable(func)) {
        return crossing(
          "CallArgumentsAt",
          ["raw", "n", "n", "result"],
          [site, func, thisValue, result],
        );
      }
      return callObjectAt(toObject(func), thisValue, result, site);
    },
  );
  define("RunJobs", ["state"], "result", () => {
    const current = heap();
    const isSettled =
      isEmptyModel(current.getField(FIELDS.exitCode)) &&
      getList(current.getField(FIELDS.jobs)).length === 0 &&
      getList(current.getField(FIELDS.waiters)).every((waiter) =>
        isEmptyModel(getFieldOf(waiter, FIELDS.deadline)),
      );
    return isSettled ? undefined : crossing("RunJobs", ["state"], [STATE]);
  });
  define("RunTasks", ["state"], "result", () =>
    getList(heap().getField(FIELDS.tasks)).length === 0
      ? undefined
      : crossing("RunTasks", ["state"], [STATE]),
  );
  define("UnhandledRejection", ["state"], "result", () =>
    heap().hasUnhandledRejection() ? crossing("UnhandledRejection", ["state"], [STATE]) : undefined,
  );
  define(
    "Call",
    ["state", "n", "n", "n"],
    "result",
    (_state: unknown, func: NativeValue, thisValue: NativeValue, args: NativeValue) => {
      const objectClass = isCallable(func) ? heap().getClass(toObject(func).id) : "";
      return objectClass === "function" || objectClass === "builtin"
        ? callObjectAt(toObject(func), thisValue, args, emptyTuple())
        : crossing("Call", ["state", "n", "n", "n"], [STATE, func, thisValue, args]);
    },
  );

  const createPerIteration = (contextValue: NativeValue, lets: Value): Result => {
    const names = getList(lets);
    if (names.length === 0) return contextValue;
    const context = toCtx(contextValue);
    const last = context.lex;
    if (!isDeclarative(last)) {
      return crossing(
        "CreatePerIterationEnvironment",
        ["state", "n", "raw"],
        [STATE, contextValue, lets],
      );
    }
    const environment = allocDeclarative(heap().getOuter(last));
    for (let index = 0; index < names.length; index++) {
      const name = unitsToString(names[index]);
      const found = heap().getBinding(last, name);
      if (found === undefined || !found.init) {
        return crossing(
          "CopyPerIterationBindings",
          ["state", "n", "raw", "raw", "raw"],
          [STATE, contextValue, last, environment, createTuple(names.slice(index))],
        );
      }
      heap().setBinding(environment, name, new NBinding(found.value, true, true, false, false));
    }
    return new NCtx(environment, context.var, context.priv, context.func, context.gen);
  };
  define(
    "CreatePerIterationEnvironment",
    ["state", "n", "raw"],
    "result",
    (_state: unknown, context: NativeValue, lets: Value) => createPerIteration(context, lets),
  );
  define(
    "InstantiateDeclarations",
    ["state", "n", "raw", "raw", "raw"],
    "state",
    (_state: unknown, context: NativeValue, environment: Value, entries: Value, start: Value) => {
      const list = getList(entries);
      for (let index = getNumber(start); index <= list.length; index++) {
        const entry = list[index - 1];
        const made = runInstantiate(natives, context, getNumber(getField(entry, FIELDS.code)));
        const value = made === ABRUPT ? heap().completion.value : made;
        const mode = getField(entry, FIELDS.mode);
        if (mode === "local") {
          localInitialize(getNumber(getField(entry, FIELDS.slot)), value);
          continue;
        }
        const units = getFieldOf(entry, FIELDS.name);
        const name = unitsToString(units);
        const id = getNumber(environment);
        if (mode !== "mutable") {
          if (!initializeBinding(id, name, value)) {
            crossing(
              "InitializeBinding",
              ["state", "raw", "raw", "n"],
              [STATE, environment, units, value],
            );
          }
          continue;
        }
        const found = isDeclarative(id) ? heap().getBinding(id, name) : undefined;
        if (found?.init === true && found.mutable) {
          heap().setBinding(
            id,
            name,
            new NBinding(value, true, true, found.strict, found.deletable),
          );
        } else {
          crossing(
            "SetMutableBinding",
            ["state", "raw", "raw", "n", "raw"],
            [STATE, environment, units, value, false],
          );
        }
      }
      return STATE;
    },
  );
  const applyBinary = (
    left: NativeValue,
    operator: Value,
    right: NativeValue,
  ): NativeValue | typeof NONE => {
    if (typeof left === "number" && typeof right === "number") {
      switch (operator) {
        case "+":
          return left + right;
        case "-":
          return left - right;
        case "*":
          return left * right;
        case "/":
          return left / right;
        case "%":
          return left % right;
        case "<<":
          return left << right;
        case ">>":
          return left >> right;
        case ">>>":
          return left >>> right;
        case "&":
          return left & right;
        case "^":
          return left ^ right;
        case "|":
          return left | right;
        default:
          return NONE;
      }
    }
    if (
      operator === "+" &&
      (typeof left === "string" || typeof right === "string") &&
      isPrimitive(left) &&
      isPrimitive(right)
    ) {
      return String(left) + String(right);
    }
    if (
      operator === "+" &&
      ((typeof left === "string" && isRandomStringVal(right)) ||
        (isRandomStringVal(left) && typeof right === "string"))
    ) {
      return concatRandomString(left, right);
    }
    if (isBigInt(left) && isBigInt(right)) {
      return applyBigInt(getBigInt(left), operator, getBigInt(right));
    }
    return NONE;
  };
  define(
    "BinaryRightThen",
    ["n", "raw", "result"],
    "result",
    (left: NativeValue, operator: Value, result: Result) => {
      if (result === ABRUPT) return ABRUPT;
      const value = applyBinary(left, operator, result);
      return value === NONE
        ? crossing("BinaryRightThen", ["n", "raw", "result"], [left, operator, result])
        : value;
    },
  );
  define(
    "CompoundThen",
    ["n", "n", "raw", "result"],
    "result",
    (reference: NativeValue, old: NativeValue, operator: Value, result: Result) => {
      if (result === ABRUPT) return ABRUPT;
      const value = applyBinary(old, operator, result);
      if (value === NONE) {
        return crossing(
          "CompoundThen",
          ["n", "n", "raw", "result"],
          [reference, old, operator, result],
        );
      }
      return putValue(reference, value) === ABRUPT ? ABRUPT : value;
    },
  );
  define("UnaryThen", ["raw", "result"], "result", (operator: Value, value: Result) => {
    if (value === ABRUPT) return ABRUPT;
    if (operator === "!") return !toBoolean(value);
    if (operator === "void") return undefined;
    if (typeof value === "number") {
      if (operator === "-") return -value;
      if (operator === "+") return value;
      if (operator === "~") return ~value;
    }
    if (isBigInt(value)) {
      if (operator === "-") return bigIntToTla(-getBigInt(value));
      if (operator === "~") return bigIntToTla(~getBigInt(value));
    }
    return crossing("UnaryThen", ["raw", "result"], [operator, value]);
  });
  const typeOf = (value: NativeValue): string | undefined => {
    if (value === null) return "object";
    if (value instanceof NObj) {
      if (value.id === isHtmlDdaId) return "undefined";
      return isCallable(value) ? "function" : "object";
    }
    if (value instanceof NSym) return "symbol";
    if (isPrimitive(value)) return getType(value);
    return isBigInt(value) ? "bigint" : undefined;
  };
  define("TypeofThen", ["result"], "result", (reference: Result) => {
    if (reference === ABRUPT) return ABRUPT;
    if (reference instanceof NRef && reference.base === UNRESOLVABLE) return "undefined";
    const value = getValue(reference);
    if (value === ABRUPT) return ABRUPT;
    return typeOf(value) ?? crossing("TypeofThen", ["result"], [value]);
  });
  const getIterator = (value: NativeValue, text: Value | undefined): Result => {
    if (!(value instanceof NObj)) {
      return text === undefined
        ? crossing("GetIterator", ["state", "n", "raw"], [STATE, value, "sync"])
        : crossing("GetIteratorNamed", ["state", "n", "raw"], [STATE, value, text]);
    }
    const method = getV(value, iteratorSymbol, value);
    if (method === ABRUPT) return ABRUPT;
    if (!isCallable(method)) {
      if (text === undefined) return crossing("ThrowTypeError", ["state"], [STATE]);
      const units = createTuple([...getList(text), ...getList(stringToUnits(" is not iterable"))]);
      return crossing("ThrowMessage", ["state", "raw", "raw"], [STATE, "TypeError", units]);
    }
    const iterator = callFunction(method, value, []);
    if (iterator === ABRUPT) return ABRUPT;
    if (!(iterator instanceof NObj))
      throw new TlaStepEngineFallback("an iterator that isn't an object");
    const next = get(iterator, "next");
    if (next === ABRUPT) return ABRUPT;
    return createRecord([
      ["kind", "js"],
      ["iterator", toTla(iterator)],
      ["next", toTla(next)],
      ["done", false],
    ]);
  };
  define(
    "GetIteratorNamed",
    ["state", "n", "raw"],
    "result",
    (_state: unknown, value: NativeValue, text: Value) => getIterator(value, text),
  );
  const getSymbol = (name: string) => {
    const symbol = fromTla(
      getGlobalValue(program, { kind: "Identifier", name, location: { line: 0, column: 0 } }),
    );
    if (!(symbol instanceof NSym)) throw new TlaStepEngineFallback(`${name} that isn't a symbol`);
    return symbol;
  };
  const iteratorSymbol = getSymbol("SymIterator@ESRuntime");
  const speciesSymbol = getSymbol("SymSpecies@ESRuntime");
  const hasInstanceSymbol = getSymbol("SymHasInstance@ESRuntime");
  const replaceSymbol = getSymbol("SymReplace@ESRuntime");
  const isConcatSpreadableSymbol = getSymbol("SymIsConcatSpreadable@ESRuntime");
  const toStringTagSymbol = getSymbol("SymToStringTag@ESRuntime");

  const iterate = (context: NativeValue, value: NativeValue): typeof ABRUPT => {
    const currentHeap = registers.nativeHeap;
    const completion = currentHeap.iterateCompletion;
    completion.value = value;
    completion.target = registers.constants.empty;
    completion.ctx = context;
    currentHeap.completion = completion;
    return ABRUPT;
  };
  define(
    "Iterate",
    ["state", "n", "n"],
    "result",
    (_state: unknown, context: NativeValue, value: NativeValue) => iterate(context, value),
  );
  define(
    "ForIncrementThen",
    ["n", "raw", "n", "result"],
    "result",
    (context: NativeValue, _loop: Value, value: NativeValue, result: Result) =>
      result === ABRUPT ? ABRUPT : iterate(context, value),
  );
  define(
    "LoopFrom",
    ["state", "n", "raw", "n", "raw"],
    "result",
    (_state: unknown, context: NativeValue, loop: Value, value: NativeValue, count: Value) =>
      count === 0
        ? runLoop(natives, context, loop, value)
        : crossing(
            "LoopFrom",
            ["state", "n", "raw", "n", "raw"],
            [STATE, context, loop, value, count],
          ),
  );
  define("ResultThen", ["n", "result"], "result", (value: NativeValue, result: Result) =>
    result === ABRUPT ? ABRUPT : value,
  );
  define("IteratorComplete", ["state", "n"], "result", (_state: unknown, target: NativeValue) => {
    const done = get(target, "done");
    return done === ABRUPT ? ABRUPT : new Raw(toBoolean(done));
  });
  define(
    "ForInOfStatementThen",
    ["n", "raw", "n", "n", "result"],
    "result",
    (
      context: NativeValue,
      loop: Value,
      iteratorRecord: NativeValue,
      value: NativeValue,
      result: Result,
    ): Slot => {
      if (result !== ABRUPT) return iterate(context, result === EMPTY ? value : result);
      const completion = heap().completion;
      if (loopContinues(completion, getFieldOf(loop, FIELDS.labels))) {
        return iterate(context, completion.value === EMPTY ? value : completion.value);
      }
      abrupt(
        completion.value === EMPTY
          ? new NCompletion(completion.type, value, completion.target)
          : completion,
      );
      return getField(loop, FIELDS.iterationKind) === "enumerate" ||
        hasNoReturnMethod(toTla(iteratorRecord))
        ? ABRUPT
        : crossing("ForInOfClose", ["raw", "n", "result"], [loop, iteratorRecord, ABRUPT]);
    },
  );
  define(
    "ForDeclarationThen",
    ["n", "raw", "result"],
    "result",
    (loopContext: NativeValue, loop: Value, result: Result) => {
      if (result === ABRUPT) return ABRUPT;
      const lets = getFieldOf(loop, FIELDS.lets);
      if (getList(lets).length === 0) return runLoop(natives, loopContext, loop, undefined);
      const context = createPerIteration(loopContext, lets);
      return context === ABRUPT ? ABRUPT : runLoop(natives, context, loop, undefined);
    },
  );
  define("LabelThen", ["raw", "result"], "result", (label: Value, result: Result) =>
    result === ABRUPT &&
    heap().completion.type === "break" &&
    valuesEqual(heap().completion.target, label)
      ? heap().completion.value
      : result,
  );
  define("AssignToThen", ["n", "result"], "result", (value: NativeValue, result: Result) =>
    result === ABRUPT ? ABRUPT : putValue(result, value),
  );
  define("ProtoSetterThen", ["n", "result"], "result", (object: NativeValue, result: Result) => {
    if (result === ABRUPT) return ABRUPT;
    if (!(result instanceof NObj) && result !== null) return EMPTY;
    const updated = setPrototypeOf(object, result);
    if (updated !== NONE) return EMPTY;
    return crossing("ProtoSetterThen", ["n", "result"], [object, result]);
  });
  define(
    "ForInOfHeadThen",
    ["n", "raw", "result"],
    "result",
    (context: NativeValue, loop: Value, result: Result) => {
      if (result === ABRUPT) return ABRUPT;
      const iterationKind = getField(loop, FIELDS.iterationKind);
      if (iterationKind === "enumerate") {
        if (result === undefined || result === null) return undefined;
        if (!(result instanceof NObj)) {
          return crossing("ForInOfHeadThen", ["n", "raw", "result"], [context, loop, result]);
        }
        const iteratorId = heap().allocObject(
          intrinsic("ForInIteratorPrototype"),
          "forInIterator",
          registers.constants.makeForInIterator([
            toTla(result),
            false,
            EMPTY_SET,
            registers.constants.emptyTuple,
          ]),
        );
        const iteratorRecord = registers.constants.makeJsIterator([
          "js",
          toTla(heap().getRef(iteratorId)),
          toTla(intrinsic("ForInIteratorPrototype_next")),
          false,
        ]);
        return runLoop(
          natives,
          context,
          updateFunction(loop, ["it"], 0, () => iteratorRecord),
          undefined,
        );
      }
      if (iterationKind !== "iterate") {
        return crossing("ForInOfHeadThen", ["n", "raw", "result"], [context, loop, result]);
      }
      const text = getField(loop, FIELDS.text);
      const iteratorRecord = getIterator(
        result,
        text === undefined || isEmptyModel(text) ? undefined : text,
      );
      if (iteratorRecord === ABRUPT) return ABRUPT;
      return runLoop(
        natives,
        context,
        updateFunction(loop, ["it"], 0, () => toTla(iteratorRecord)),
        undefined,
      );
    },
  );

  define("GetIteratorSpread", ["state", "n"], "result", (_state: unknown, value: NativeValue) => {
    if (!(value instanceof NObj)) {
      return crossing("GetIteratorSpread", ["state", "n"], [STATE, value]);
    }
    const method = getV(value, iteratorSymbol, value);
    if (method === ABRUPT) return ABRUPT;
    if (!isCallable(method)) {
      return crossing("GetIteratorSpread", ["state", "n"], [STATE, value]);
    }
    const iterator = callFunction(method, value, []);
    if (iterator === ABRUPT) return ABRUPT;
    if (!(iterator instanceof NObj)) {
      return crossing("GetIteratorSpread", ["state", "n"], [STATE, value]);
    }
    const next = get(iterator, "next");
    if (next === ABRUPT) return ABRUPT;
    return registers.constants.makeJsIterator(["js", toTla(iterator), toTla(next), false]);
  });
  define(
    "GetIterator",
    ["state", "n", "raw"],
    "result",
    (_state: unknown, value: NativeValue, kind: Value) =>
      kind === "sync"
        ? getIterator(value, undefined)
        : crossing("GetIterator", ["state", "n", "raw"], [STATE, value, kind]),
  );
  define(
    "ResolveBindingIn",
    ["state", "n", "units", "raw", "raw"],
    "result",
    (_state: unknown, context: NativeValue, name: string, environment: Value, strict: Value) =>
      getIdentifierReference(
        environment === 0 ? toCtx(context).lex : getNumber(environment),
        name,
        strict,
      ),
  );
  const setDone = (iteratorRecord: Value) =>
    updateFunction(iteratorRecord, ["done"], 0, () => true);
  const stepIterator = (iteratorRecord: Value): IteratorStep | typeof NONE | typeof ABRUPT => {
    if (getField(iteratorRecord, FIELDS.kind) !== "js") return NONE;
    const next = fromTla(getFieldOf(iteratorRecord, FIELDS.next));
    const iterator = fromTla(getFieldOf(iteratorRecord, FIELDS.iterator));
    if (
      next instanceof NObj &&
      heap().getClass(next.id) === "builtin" &&
      valuesEqual(getFieldOf(heap().getSlots(next.id), FIELDS.id), ARRAY_ITERATOR_NEXT)
    ) {
      const realmId = heap().realmId;
      enterRealm(getFieldOf(heap().getSlots(next.id), FIELDS.realm));
      const resumed = arrayIteratorResume(iterator);
      enterRealm(realmId);
      return resumed;
    }
    const result = callFunction(next, iterator, []);
    if (result === ABRUPT) return ABRUPT;
    if (!(result instanceof NObj)) {
      crossing("IteratorResultError", ["state", "n"], [STATE, result]);
      return ABRUPT;
    }
    const done = get(result, "done");
    if (done === ABRUPT) return ABRUPT;
    if (toBoolean(done)) return { value: undefined, isDone: true };
    const value = get(result, "value");
    return value === ABRUPT ? ABRUPT : { value, isDone: false };
  };
  define(
    "IteratorNextForBinding",
    ["state", "raw"],
    "iterated",
    (_state: unknown, iteratorRecord: Value) => {
      if (getField(iteratorRecord, FIELDS.done) === true)
        return new NIterated(undefined, undefined, iteratorRecord);
      const stepped = stepIterator(iteratorRecord);
      if (stepped === NONE) {
        return cross(program, "IteratorNextForBinding@ESRuntime", ["state", "raw"], "iterated", [
          STATE,
          iteratorRecord,
        ]);
      }
      if (stepped === ABRUPT) return toIterated(ABRUPT, setDone(iteratorRecord));
      return stepped.isDone
        ? new NIterated(undefined, undefined, setDone(iteratorRecord))
        : new NIterated(stepped.value, undefined, iteratorRecord);
    },
  );
  define(
    "IteratorBindThen",
    ["n", "raw", "raw", "result"],
    "iterated",
    (reference: NativeValue, environment: Value, iteratorRecord: Value, result: Result) => {
      if (result === ABRUPT) return toIterated(ABRUPT, iteratorRecord);
      const bound =
        environment === 0
          ? putValue(reference, result)
          : initializeReferenced(toRef(reference), result);
      return toIterated(bound, iteratorRecord);
    },
  );
  define("WithIt", ["result", "raw"], "iterated", (result: Result, iteratorRecord: Value) =>
    toIterated(result, iteratorRecord),
  );
  define("IteratorEndThen", ["iterated"], "result", (iterated: NIterated) => {
    const iteratorRecord = iterated.it;
    if (
      getField(iteratorRecord, FIELDS.done) === true ||
      getField(iteratorRecord, FIELDS.kind) === "list"
    ) {
      return getIteratedResult(iterated);
    }
    return hasNoReturnMethod(iteratorRecord)
      ? getIteratedResult(iterated)
      : cross(program, "IteratorEndThen@ESRuntime", ["iterated"], "result", [iterated]);
  });
  let cachedFuncSlotsShape = -1;
  let funcSlotRealm = -1;
  let funcSlotClassCtor = -1;
  let funcSlotBody = -1;
  let funcSlotEnv = -1;
  let funcSlotPriv = -1;
  let funcSlotThisMode = -1;
  let cachedBodyShape = -1;
  let bodySlotBare = -1;
  let bodySlotId = -1;
  const callObjectAt = (
    func: NObj,
    thisValue: NativeValue,
    args: NativeValue,
    site: Value,
  ): Result => {
    const h = heap();
    const funcId = func.id;
    const objectClass = h.getClass(funcId);
    if (objectClass === "function") {
      const callers = h.getCallers();
      const frame = new NFrame(func, args, thisValue, site, callers);
      h.setCallers(frame);
      const prevRealmId = h.realmId;
      const slots = h.getSlots(funcId);
      let funcRealmId: Value;
      if (typeof slots === "object" && slots.kind === "Function" && slots.shape > 0) {
        const sShape = slots.shape;
        if (sShape === cachedFuncSlotsShape) {
          funcRealmId = slots.range[funcSlotRealm];
        } else {
          const rIdx = FIELDS.realm.slots[sShape];
          funcRealmId = rIdx >= 0 ? slots.range[rIdx] : getFieldOf(slots, FIELDS.realm);
        }
      } else {
        funcRealmId = getFieldOf(slots, FIELDS.realm);
      }
      if (funcRealmId !== prevRealmId) enterRealm(funcRealmId);
      const result = ordinaryCall(func, slots, thisValue, args);
      const afterHeap = heap();
      if (funcRealmId !== prevRealmId) enterRealm(prevRealmId);
      afterHeap.setCallers(callers);
      return result;
    }
    if (objectClass === "builtin") {
      const callers = h.getCallers();
      const frame = new NFrame(func, args, thisValue, site, callers);
      h.setCallers(frame);
      const prevRealmId = h.realmId;
      const slots = h.getSlots(funcId);
      const slotsShape = typeof slots === "object" && slots.kind === "Function" ? slots.shape : 0;
      const realmSlot = slotsShape > 0 ? FIELDS.realm.slots[slotsShape] : -1;
      const funcRealmId =
        realmSlot >= 0
          ? (slots as FunctionValue).range[realmSlot]
          : getFieldOf(slots, FIELDS.realm);
      if (funcRealmId !== prevRealmId) enterRealm(funcRealmId);
      const result = callBuiltin(frame);
      const afterHeap = heap();
      if (funcRealmId !== prevRealmId) enterRealm(prevRealmId);
      afterHeap.setCallers(callers);
      return result;
    }
    if (objectClass === "bound") {
      const slots = heap().getSlots(func.id);
      const target = fromTla(getFieldOf(slots, FIELDS.target));
      if (!(target instanceof NObj)) {
        return crossing(
          "CallObjectAt",
          ["state", "n", "n", "n", "raw"],
          [STATE, func, thisValue, args, site],
        );
      }
      const boundThis = fromTla(getFieldOf(slots, FIELDS.this));
      const boundArgs = toList(fromTla(getFieldOf(slots, FIELDS.args)));
      const callArgs = toList(args);
      const mergedArgs =
        boundArgs.length === 0
          ? callArgs
          : callArgs.length === 0
            ? boundArgs
            : [...boundArgs, ...callArgs];
      return callObjectAt(target, boundThis, mergedArgs, site);
    }
    if (objectClass === "proxy") {
      if (isCallable(func)) {
        const slots = heap().getSlots(func.id);
        const handler = fromTla(getFieldOf(slots, FIELDS.handler));
        const target = fromTla(getFieldOf(slots, FIELDS.target));
        if (handler instanceof NObj && target instanceof NObj) {
          const callArgs = toList(args);
          if (
            getList(site).length > 0 &&
            heap().getClass(target.id) === "builtin" &&
            valuesEqual(getFieldOf(heap().getSlots(target.id), FIELDS.id), MODULE_REQUIRE_ID)
          ) {
            const firstArg = callArgs.length > 0 ? callArgs[0] : undefined;
            const referrer = getFieldOf(heap().getSlots(target.id), FIELDS.data);
            const referrerNode = callTla(program, moduleNodeKey, [referrer]);
            const targets = getFieldOf(referrerNode, FIELD_TARGETS);
            if (
              typeof firstArg !== "string" ||
              NODE_BUILTINS.has(firstArg) ||
              lookup(targets, toCodeUnitSequence(firstArg)) === undefined
            ) {
              return crossing(
                "CallObjectAt",
                ["state", "n", "n", "n", "raw"],
                [STATE, func, thisValue, args, site],
              );
            }
          }
          const trap = getChainData(handler, "apply");
          if (trap === undefined || trap === null) {
            return callFunction(target, thisValue, callArgs);
          }
          if (trap !== NONE && isCallable(trap)) {
            return callFunction(trap, handler, [target, thisValue, createArrayFromList(callArgs)]);
          }
        }
      }
      return crossing(
        "CallObjectAt",
        ["state", "n", "n", "n", "raw"],
        [STATE, func, thisValue, args, site],
      );
    }
    return crossing(
      "CallObjectAt",
      ["state", "n", "n", "n", "raw"],
      [STATE, func, thisValue, args, site],
    );
  };
  const enterRealm = (id: Value) => {
    const h = heap();
    if (id === h.realmId) return;
    const realms = h.getField(FIELDS.realms);
    const realm =
      typeof realms === "object" && realms.kind === "Function" && typeof id === "number"
        ? realms.range[id - 1]
        : undefined;
    if (realm === undefined) throw new TlaStepEngineFallback("a realm beyond the state's");
    h.realmId = id;
    h.setField("realm", getFieldOf(realm, FIELDS.intrinsics));
    h.setField("globalEnv", getFieldOf(realm, FIELDS.globalEnv));
  };
  const callBuiltinKey =
    program.context.environment.substitutions.get("CallBuiltin@ESRuntime") ??
    "CallBuiltin@ESRuntime";
  const stackTraceLimitKey =
    program.context.environment.substitutions.get("HostDefaultStackTraceLimit@ESRuntime") ??
    "HostDefaultStackTraceLimit@ESRuntime";
  const isModelCallBuiltin = callBuiltinKey.startsWith("ModelCallBuiltin@");
  const isProgramCallBuiltin =
    isModelCallBuiltin || callBuiltinKey.startsWith("ProgramCallBuiltin@");
  const hasClockRead = program.context.environment.definitions.has("ClockRead@ESRuntime");
  const hasRandomCall = program.context.environment.definitions.has("RandomCall@ESRuntime");
  const hostProcessKey =
    program.context.environment.substitutions.get("HostProcess@ESRuntime") ??
    "HostProcess@ESRuntime";
  let cachedHostProcessKnown: boolean | undefined;
  let cachedHostProcessKeys: Set<string> | undefined;
  const isHostProcessKnown = (): boolean => {
    if (cachedHostProcessKnown === undefined) {
      cachedHostProcessKnown = callTla(program, hostProcessKey, ["known"]) === true;
    }
    return cachedHostProcessKnown;
  };
  const getHostProcessKeys = (): Set<string> => {
    if (cachedHostProcessKeys === undefined) {
      const keysVal = callTla(program, hostProcessKey, ["keys"]);
      const set = new Set<string>();
      if (typeof keysVal === "object" && keysVal.kind === "Set") {
        for (let i = 0; i < keysVal.elements.length; i++) {
          set.add(unitsToString(keysVal.elements[i]));
        }
      }
      cachedHostProcessKeys = set;
    }
    return cachedHostProcessKeys;
  };
  const clockRead = (clock: "date" | "perf"): Value => {
    const timeRecord = heap().getField(FIELDS.time);
    const nodesFn = getFunction(getFieldOf(timeRecord, FIELDS.nodes));
    const boundsFn = getFunction(getFieldOf(timeRecord, FIELD_BOUNDS));
    const last = getNumber(getFieldOf(timeRecord, FIELD_LAST));
    const existingIds = new Set<number>();
    for (let i = 0; i < nodesFn.domain.length; i++) {
      existingIds.add(getNumber(nodesFn.domain[i]));
    }
    let k = 1;
    while (existingIds.has(k)) k++;
    const oldCount = boundsFn.domain.length;
    const oldKeys: number[] = Array.from({ length: oldCount });
    let zeroIdx = -1;
    let lastIdx = -1;
    for (let i = 0; i < oldCount; i++) {
      const key = getNumber(boundsFn.domain[i]);
      oldKeys[i] = key;
      if (key === 0) zeroIdx = i;
      if (key === last) lastIdx = i;
    }
    const dMatrix: ClockBoundNative[][] = Array.from({ length: oldCount });
    for (let i = 0; i < oldCount; i++) {
      const rowFn = getFunction(boundsFn.range[i]);
      const row: ClockBoundNative[] = Array.from({ length: oldCount });
      for (let j = 0; j < oldCount; j++) {
        row[j] = clockBoundFromTla(rowFn.range[j]);
      }
      dMatrix[i] = row;
    }
    const up0: ClockBoundNative = {
      isInf: false,
      c: clock === "perf" ? CLOCK_TOP_C : CLOCK_RANGE_C,
      ns: true,
      tla: undefined,
    };
    const down0: ClockBoundNative =
      clock === "perf"
        ? CLOCK_ZERO_NATIVE
        : { isInf: false, c: CLOCK_RANGE_C, ns: true, tla: undefined };
    const newRow: ClockBoundNative[] = Array.from({ length: oldCount });
    const zeroRow = dMatrix[zeroIdx];
    for (let j = 0; j < oldCount; j++) {
      newRow[j] = clockSumNative(up0, zeroRow[j]);
    }
    const newCol: ClockBoundNative[] = Array.from({ length: oldCount });
    const useLast = clock === "perf" && lastIdx >= 0 && lastIdx !== zeroIdx;
    for (let i = 0; i < oldCount; i++) {
      const via0 = clockSumNative(dMatrix[i][zeroIdx], down0);
      newCol[i] = useLast ? clockMinNative(via0, dMatrix[i][lastIdx]) : via0;
    }
    let insertAt = oldCount;
    for (let i = 0; i < oldCount; i++) {
      if (k < oldKeys[i]) {
        insertAt = i;
        break;
      }
    }
    const newCount = oldCount + 1;
    const newDomain: Value[] = Array.from({ length: newCount });
    for (let i = 0; i < insertAt; i++) newDomain[i] = oldKeys[i];
    newDomain[insertAt] = k;
    for (let i = insertAt; i < oldCount; i++) newDomain[i + 1] = oldKeys[i];
    const zeroBoundTla = clockBoundToTla(CLOCK_ZERO_NATIVE);
    const newBoundsRange: Value[] = Array.from({ length: newCount });
    for (let ni = 0; ni < newCount; ni++) {
      const rowValues: Value[] = Array.from({ length: newCount });
      if (ni === insertAt) {
        for (let nj = 0; nj < insertAt; nj++) rowValues[nj] = clockBoundToTla(newRow[nj]);
        rowValues[insertAt] = zeroBoundTla;
        for (let nj = insertAt; nj < oldCount; nj++) {
          rowValues[nj + 1] = clockBoundToTla(newRow[nj]);
        }
      } else {
        const oi = ni < insertAt ? ni : ni - 1;
        const origRow = dMatrix[oi];
        const colI = newCol[oi];
        for (let nj = 0; nj < newCount; nj++) {
          if (nj === insertAt) {
            rowValues[nj] = clockBoundToTla(colI);
          } else {
            const oj = nj < insertAt ? nj : nj - 1;
            rowValues[nj] = clockBoundToTla(
              clockMinNative(origRow[oj], clockSumNative(colI, newRow[oj])),
            );
          }
        }
      }
      newBoundsRange[ni] = createSortedFunction(newDomain, rowValues);
    }
    const newBounds = createSortedFunction(newDomain, newBoundsRange);
    const zeroBigInt = rawBigIntToTla(0n);
    const newNode = createRecord([
      ["clock", clock],
      ["kind", "read"],
      ["p", 0],
      ["n", 0],
      ["c", zeroBigInt],
    ]);
    let nodeInsertAt = nodesFn.domain.length;
    for (let i = 0; i < nodesFn.domain.length; i++) {
      if (k < getNumber(nodesFn.domain[i])) {
        nodeInsertAt = i;
        break;
      }
    }
    const newNodesDomain: Value[] = Array.from({ length: nodesFn.domain.length + 1 });
    const newNodesRange: Value[] = Array.from({ length: nodesFn.range.length + 1 });
    for (let i = 0; i < nodeInsertAt; i++) {
      newNodesDomain[i] = nodesFn.domain[i];
      newNodesRange[i] = nodesFn.range[i];
    }
    newNodesDomain[nodeInsertAt] = k;
    newNodesRange[nodeInsertAt] = newNode;
    for (let i = nodeInsertAt; i < nodesFn.domain.length; i++) {
      newNodesDomain[i + 1] = nodesFn.domain[i];
      newNodesRange[i + 1] = nodesFn.range[i];
    }
    let isContiguousNodes = true;
    for (let i = 0; i < newNodesDomain.length; i++) {
      if (newNodesDomain[i] !== i + 1) {
        isContiguousNodes = false;
        break;
      }
    }
    const newNodes = isContiguousNodes
      ? createTuple(newNodesRange)
      : createSortedFunction(newNodesDomain, newNodesRange);
    const nextLast = clock === "perf" ? k : last;
    let nextTime = updateFunction(timeRecord, ["nodes"], 0, () => newNodes);
    nextTime = updateFunction(nextTime, ["bounds"], 0, () => newBounds);
    if (nextLast !== last) nextTime = updateFunction(nextTime, ["last"], 0, () => nextLast);
    heap().setField("time", nextTime);
    return createRecord([
      ["type", "number"],
      ["host", "clock"],
      ["clock", clock],
      ["p", k],
      ["n", 0],
      ["c", zeroBigInt],
    ]);
  };
  const randomCall = (): Value => {
    const mathObj = intrinsic("Math");
    const slots = heap().getSlots(mathObj.id);
    const prev = getField(slots, FIELD_RANDOMS);
    const nextK = typeof prev === "number" ? prev + 1 : 1;
    const randomState = getFieldOf(slots, FIELD_RANDOM_STATE);
    heap().setSlots(
      mathObj.id,
      createRecord([
        ["randomState", randomState],
        ["randoms", nextK],
      ]),
    );
    return createRecord([
      ["type", "number"],
      ["host", "random"],
      ["id", nextK],
    ]);
  };
  const runHostReceiverBuiltin = (
    builtin: string,
    method: string,
    thisValue: Value,
    args: NativeValue[],
  ): Result | typeof NONE => {
    if (!hasRandomCall) return NONE;
    if (getField(thisValue, FIELDS.host) !== "random") return NONE;
    const type = getField(thisValue, FIELDS.type);
    if (builtin === "Number" && method === "toString" && type === "number") {
      const a1 = args.length > 0 ? args[0] : undefined;
      let radix: number;
      if (a1 === undefined) {
        radix = 10;
      } else if (typeof a1 === "number" && Number.isFinite(a1)) {
        radix = Math.trunc(a1);
        if (radix < 2 || radix > 36) return NONE;
      } else {
        return NONE;
      }
      return createRecord([
        ["type", "string"],
        ["host", "random"],
        [
          "parts",
          createTuple([
            createRecord([
              [
                "marker",
                createRecord([
                  ["id", getFieldOf(thisValue, FIELDS.id)],
                  [
                    "ops",
                    createTuple([
                      createRecord([
                        ["op", "toString"],
                        ["args", createTuple([radix])],
                      ]),
                    ]),
                  ],
                ]),
              ],
            ]),
          ]),
        ],
      ]);
    }
    if (builtin === "String" && method === "slice" && type === "string") {
      const parts = getList(getFieldOf(thisValue, FIELDS.parts));
      if (parts.length !== 1) return NONE;
      const marker = getField(parts[0], FIELD_MARKER);
      if (marker === undefined) return NONE;
      const a1 = args.length > 0 ? args[0] : undefined;
      const a2 = args.length > 1 ? args[1] : undefined;
      const st =
        a1 === undefined
          ? 0
          : typeof a1 === "number" && Number.isFinite(a1)
            ? Math.trunc(a1)
            : undefined;
      if (st === undefined || st < -0x7fffffff || st > 0x7fffffff) return NONE;
      let bounds: Value[];
      if (a2 === undefined) {
        bounds = [st];
      } else if (typeof a2 === "number" && Number.isFinite(a2)) {
        const en = Math.trunc(a2);
        if (en < -0x7fffffff || en > 0x7fffffff) return NONE;
        bounds = [st, en];
      } else {
        return NONE;
      }
      const prevOps = getList(getFieldOf(marker, FIELD_OPS));
      const nextOps = createTuple([
        ...prevOps,
        createRecord([
          ["op", "slice"],
          ["args", createTuple(bounds)],
        ]),
      ]);
      const nextMarker = updateFunction(marker, ["ops"], 0, () => nextOps);
      return createRecord([
        ["type", "string"],
        ["host", "random"],
        ["parts", createTuple([createRecord([["marker", nextMarker]])])],
      ]);
    }
    return NONE;
  };
  const crossBuiltin = (frame: NFrame, operator: string, id: Value) => {
    const caller = getFrameTla(frame);
    const receiver = getFieldOf(caller, FIELDS.this);
    const undefinedValue = registers.constants.undefinedValue;
    return crossResult(program, operator, BUILTIN_REPS, [
      STATE,
      getFieldOf(caller, FIELDS.f),
      id,
      frame.isNew ? undefinedValue : receiver,
      getFieldOf(caller, FIELDS.args),
      frame.isNew ? receiver : undefinedValue,
    ]);
  };
  const callBuiltin = (frame: NFrame): Result => {
    const func = frame.func;
    const id = getFieldOf(heap().getSlots(func.id), FIELDS.id);
    if (!isProgramCallBuiltin) return crossBuiltin(frame, callBuiltinKey, id);
    const thisValue = frame.isNew ? undefined : frame.this;
    const newTarget = frame.isNew ? frame.this : undefined;
    const pair = getList(id);
    const builtin = getString(pair[0]);
    const method = getString(pair[1]);
    if (builtin === "RegExp" && method.startsWith("legacy")) {
      return crossBuiltin(frame, callBuiltinKey, id);
    }
    const args = toList(frame.args);
    if (args.some(isHostValue)) return crossBuiltin(frame, callBuiltinKey, id);
    if (isHostValue(thisValue)) {
      const hostResult = runHostReceiverBuiltin(builtin, method, thisValue as Value, args);
      if (hostResult !== NONE) return hostResult;
      return crossBuiltin(frame, callBuiltinKey, id);
    }
    if (
      isModelCallBuiltin &&
      MUTATORS.get(builtin)?.has(method) === true &&
      thisValue instanceof NObj &&
      thisValue.id <= heap().objectMark
    ) {
      heap().isWritten = true;
    }
    const native =
      builtin === "Class" && method === "default"
        ? constructByDefault(func, args, newTarget)
        : (builtin === "Error" && method === "constructor") || builtin === "NativeError"
          ? constructError(func, args, newTarget)
          : builtin === "Module"
            ? runModuleBuiltin(method, func, thisValue, args, newTarget)
            : runBuiltin(builtin, method, thisValue, args, newTarget);
    if (native !== NONE) return native;
    const operator = LOCALE_METHODS.has(method) ? undefined : builtinOperators.get(builtin);
    if (operator === undefined) {
      return crossBuiltin(frame, "ProgramCallBuiltin@ProgramCode", id);
    }
    return crossBuiltin(frame, operator, method);
  };
  const runPrimitiveMethod = (
    builtin: string,
    method: string,
    thisValue: NativeValue,
    args: NativeValue[],
  ): Result | typeof NONE => {
    if (!args.every(isOptionalStringOrNumber)) return NONE;
    const first = args.length > 0 ? args[0] : undefined;
    const second = args.length > 1 ? args[1] : undefined;
    if (builtin === "String" && method === "fromCharCode" && args.length <= 1024) {
      if (args.every((argument) => typeof argument === "number")) {
        return String.fromCharCode(...(args as number[]));
      }
      return NONE;
    }
    if (builtin === "String" && typeof thisValue === "string") {
      switch (method) {
        case "at":
        case "charAt":
        case "charCodeAt":
        case "codePointAt":
          return isOptionalNumber(first) ? thisValue[method](first ?? 0) : NONE;
        case "includes":
        case "startsWith":
        case "endsWith":
        case "indexOf":
        case "lastIndexOf":
          return typeof first === "string" && isOptionalNumber(second)
            ? thisValue[method](first, second)
            : NONE;
        case "replace": {
          if (typeof first !== "string" || typeof second !== "string") return NONE;
          if (second.includes("$") && thisValue.length * second.length > SUBSTITUTION_UNITS_LIMIT) {
            return NONE;
          }
          const replaced = thisValue.replace(first, second);
          return replaced.length > SUBSTITUTION_UNITS_LIMIT ? NONE : replaced;
        }
        case "split":
          if (
            (first === undefined || typeof first === "string") &&
            (second === undefined ||
              (typeof second === "number" &&
                Number.isInteger(second) &&
                second >= 0 &&
                second <= 0xffffffff))
          ) {
            if (second === 0) return createArrayFromList([]);
            return createArrayFromList(
              first === undefined ? [thisValue] : thisValue.split(first, second),
            );
          }
          return NONE;
        case "slice":
        case "substring":
          return isOptionalNumber(first) && isOptionalNumber(second)
            ? thisValue[method](first ?? 0, second)
            : NONE;
        case "padStart":
        case "padEnd":
          return isOptionalNumber(first) &&
            (second === undefined || typeof second === "string") &&
            (first === undefined || first <= PAD_MOST)
            ? thisValue[method](first ?? 0, second)
            : NONE;
        case "concat":
          return args.every((argument) => typeof argument === "string")
            ? thisValue.concat(...args)
            : NONE;
        case "toLowerCase":
        case "toUpperCase":
          return LATIN1.test(thisValue) ? thisValue[method]() : NONE;
        case "trim":
        case "trimStart":
        case "trimEnd":
          return ASCII.test(thisValue) ? thisValue[method]() : NONE;
        default:
          return NONE;
      }
    }
    if (builtin === "Number" && method === "toString" && typeof thisValue === "number") {
      if (!isOptionalNumber(first)) return NONE;
      const radix = first === undefined ? 10 : Math.trunc(first) || 0;
      if (radix < 2 || radix > 36) return NONE;
      return radix === 10 || Number.isSafeInteger(thisValue)
        ? thisValue.toString(radix)
        : unitsToString(
            callTla(program, "NumToStringRadix@ESNumber", [
              getFieldOf(numberToTla(thisValue), FIELDS.value),
              radix,
            ]),
          );
    }
    const numberTest = builtin === "Number" ? NUMBER_TESTS.get(method) : undefined;
    if (numberTest !== undefined) return typeof first === "number" && numberTest(first);
    if (builtin === "NumberGlobal") {
      if (method === "isNaN" || method === "isFinite") {
        return typeof first === "number" ? globalThis[method](first) : NONE;
      }
      if (method === "parseInt" && typeof first === "string" && isOptionalNumber(second)) {
        const integer = Number.parseInt(first, second);
        // V8 can round a large integer in a nondecimal radix differently from ESNumber.tla.
        return Number.isSafeInteger(integer) || Number.isNaN(integer) ? integer : NONE;
      }
      return NONE;
    }
    const mathExact = builtin === "Math" ? MATH_EXACT.get(method) : undefined;
    if (mathExact !== undefined) return typeof first === "number" ? mathExact(first) : NONE;
    if (builtin === "Math" && !MATH_OTHERS.has(method) && typeof first === "number") {
      return fromTla(
        registers.constants.makeTyped([
          "number",
          callTla(program, "MathOf@ESRuntime", [
            method,
            getFieldOf(numberToTla(first), FIELDS.value),
          ]),
        ]),
      );
    }
    if (builtin === "Math" && method === "imul") {
      return typeof first === "number" && typeof second === "number"
        ? Math.imul(first, second)
        : NONE;
    }
    if (builtin === "Math" && (method === "max" || method === "min")) {
      const numbers = args.filter((argument) => typeof argument === "number");
      return numbers.length === args.length ? Math[method](...numbers) : NONE;
    }
    return NONE;
  };
  const setPrototypeOf = (target: NativeValue, proto: NativeValue): Result | typeof NONE => {
    if (!(proto instanceof NObj) && proto !== null) return NONE;
    if (proto instanceof NObj && heap().getClass(proto.id) === "function") return NONE;
    if (isWrapped(target)) return target;
    if (!(target instanceof NObj) || heap().getClass(target.id) === "proxy") return NONE;
    if (heap().getProto(target.id) === proto) return target;
    if (!heap().isExtensible(target.id) || heap().getClass(target.id) === "immutableProto") {
      return NONE;
    }
    for (
      let current: NativeValue = proto;
      current instanceof NObj;
      current = heap().getProto(current.id)
    ) {
      if (current === target) return NONE;
      if (heap().getClass(current.id) === "proxy") break;
    }
    heap().setProto(target.id, proto);
    return target;
  };
  const getOwnPropertyDescriptor = (
    target: NativeValue,
    name: NativeValue,
  ): Result | typeof NONE => {
    const key = toKey(name);
    if (!(target instanceof NObj) || key === undefined) return NONE;
    const objectClass = heap().getClass(target.id);
    if (OWN_EXOTIC.has(objectClass) || objectClass === "error") return NONE;
    const descriptor = heap().getOwn(target.id, key);
    if (descriptor === undefined) return undefined;
    const id = heap().allocObject(
      intrinsic("ObjectPrototype"),
      "ordinary",
      registers.constants.makeNone([true]),
    );
    const fields: [string, NativeValue][] = [
      ["value", descriptor.value],
      ["writable", descriptor.writable],
      ["get", descriptor.get],
      ["set", descriptor.set],
      ["enumerable", descriptor.enumerable],
      ["configurable", descriptor.configurable],
    ];
    for (const [field, value] of fields) {
      if (value !== ABSENT) heap().putOwn(id, field, dataDesc(value, true, true, true));
    }
    return heap().getRef(id);
  };
  const readDescriptor = (target: NativeValue): NDesc | undefined => {
    if (!(target instanceof NObj)) return undefined;
    const read = (field: string): NativeValue | undefined | typeof NONE => {
      for (
        let current: NativeValue = target;
        current instanceof NObj;
        current = heap().getProto(current.id)
      ) {
        const objectClass = heap().getClass(current.id);
        if (GET_EXOTIC.has(objectClass) || objectClass === "error") return NONE;
        const own = heap().getOwn(current.id, field);
        if (own !== undefined) return isData(own) ? own.value : NONE;
      }
      return ABSENT;
    };
    const values: NativeValue[] = [];
    for (const field of DESCRIPTOR_FIELDS) {
      const found = read(field);
      if (found === NONE) return undefined;
      values.push(found);
    }
    const enumerable = values[0];
    const configurable = values[1];
    const value = values[2];
    const writable = values[3];
    const getter = values[4];
    const setter = values[5];
    const flag = (field: NativeValue) => (field === ABSENT ? ABSENT : toBoolean(field));
    const isMethod = (field: NativeValue) =>
      field === ABSENT || field === undefined || isCallable(field);
    if (!isMethod(getter) || !isMethod(setter)) return undefined;
    if ((getter !== ABSENT || setter !== ABSENT) && (value !== ABSENT || writable !== ABSENT)) {
      return undefined;
    }
    return new NDesc(value, flag(writable), getter, setter, flag(enumerable), flag(configurable));
  };
  const defineProperty = (
    target: NativeValue,
    name: NativeValue,
    attributes: NativeValue,
  ): Result | typeof NONE => {
    const key = toKey(name);
    const descriptor = readDescriptor(attributes);
    if (!(target instanceof NObj) || key === undefined || descriptor === undefined) return NONE;
    const defined = defineOwnProperty(target, key, descriptor);
    if (defined === ABRUPT) return ABRUPT;
    return defined === false
      ? crossing("DefineFailure", ["state", "n", "n"], [STATE, target, key])
      : target;
  };
  const construct = (
    builtin: string,
    args: NativeValue[],
    newTarget: NativeValue,
  ): Result | typeof NONE => {
    const first = args.length > 0 ? args[0] : undefined;
    if (builtin === "String" && newTarget === undefined) {
      if (args.length === 0) return "";
      return typeof first === "string" ||
        typeof first === "number" ||
        typeof first === "boolean" ||
        first === undefined ||
        first === null
        ? String(first)
        : NONE;
    }
    if (builtin === "Number" && newTarget === undefined) {
      if (args.length === 0) return 0;
      if (typeof first === "number") return first;
      if (typeof first === "string") return Number(first);
      if (typeof first === "boolean") return first ? 1 : 0;
      if (first === null) return 0;
      if (first === undefined) return Number.NaN;
      if (isBigInt(first)) return Number(getBigInt(first));
      return NONE;
    }
    if (builtin === "Boolean" && newTarget === undefined) {
      return toBoolean(first);
    }
    if (builtin === "BigInt") {
      return newTarget === undefined &&
        args.every((argument) => isPlain(argument)) &&
        typeof first === "number" &&
        Number.isInteger(first)
        ? callTla(program, "BigInt@ESRuntime", [
            callTla(program, "IntegralNumberToBigInt@ESRuntime", [
              getFieldOf(numberToTla(first), FIELDS.value),
            ]),
          ])
        : NONE;
    }
    if (builtin === "Proxy") {
      if (newTarget === undefined) return crossing("ThrowTypeError", ["state"], [STATE]);
      const second = args.length > 1 ? args[1] : undefined;
      if (!(first instanceof NObj) || !(second instanceof NObj)) {
        return crossing("ThrowTypeError", ["state"], [STATE]);
      }
      return heap().getRef(
        heap().allocObject(
          null,
          "proxy",
          createRecord([
            ["callable", isCallable(first)],
            ["constructor", isConstructor(first)],
            ["handler", toTla(second)],
            ["target", toTla(first)],
          ]),
        ),
      );
    }
    if (builtin === "Date") {
      if (args.length !== 1) return NONE;
      const slots = typeof first === "number" ? clipTime(first) : getDateSlots(first);
      const prototype = getConstructedPrototype(newTarget);
      if (slots === undefined || prototype === undefined) return NONE;
      return heap().getRef(
        heap().allocObject(
          prototype,
          "date",
          typeof slots === "number"
            ? slots
            : registers.constants.makeData([getFieldOf(slots, FIELDS.data)]),
        ),
      );
    }
    const collection = COLLECTIONS.get(builtin);
    if (collection === undefined) return NONE;
    const prototype = getConstructedPrototype(newTarget);
    if (prototype === undefined) return NONE;
    if (first === undefined || first === null) {
      const data = builtin === "WeakSet" ? createSet([]) : emptyTuple();
      return heap().getRef(
        heap().allocObject(prototype, collection[0], createRecord([[collection[1], data]])),
      );
    }
    if ((builtin === "Map" || builtin === "Set") && first instanceof NObj) {
      const isMap = builtin === "Map";
      const adder = getChainData(prototype, isMap ? "set" : "add");
      const iterMethod = getChainData(first, iteratorSymbol);
      if (adder !== NONE && isCallable(adder) && iterMethod !== NONE && isCallable(iterMethod)) {
        const created = heap().getRef(
          heap().allocObject(
            prototype,
            collection[0],
            createRecord([[collection[1], emptyTuple()]]),
          ),
        );
        const iterator = callFunction(iterMethod, first, []);
        if (iterator === ABRUPT) return ABRUPT;
        if (!(iterator instanceof NObj)) return crossing("ThrowTypeError", ["state"], [STATE]);
        const next = get(iterator, "next");
        if (next === ABRUPT) return ABRUPT;
        let record: Value | undefined;
        const getRecord = () =>
          (record ??= createRecord([
            ["kind", "js"],
            ["iterator", toTla(iterator)],
            ["next", toTla(next)],
            ["done", false],
          ]));
        const closeAbrupt = (): Result =>
          hasNoReturnMethod(getRecord())
            ? ABRUPT
            : crossing("ForInOfClose", ["raw", "raw", "result"], [SYNC_LOOP, getRecord(), ABRUPT]);
        const isArrayIteratorNext =
          next instanceof NObj &&
          heap().getClass(next.id) === "builtin" &&
          valuesEqual(getFieldOf(heap().getSlots(next.id), FIELDS.id), ARRAY_ITERATOR_NEXT);
        for (;;) {
          let value: NativeValue;
          if (isArrayIteratorNext) {
            const resumed = arrayIteratorResume(iterator);
            if (resumed === ABRUPT) return ABRUPT;
            if (resumed === NONE) {
              return crossing(
                "AddFromIterator",
                ["state", "n", "raw", "n", "raw"],
                [STATE, created, getRecord(), adder, isMap],
              );
            }
            if (resumed.isDone) break;
            value = resumed.value;
          } else {
            const result = callFunction(next, iterator, []);
            if (result === ABRUPT) return ABRUPT;
            if (!(result instanceof NObj)) {
              return crossing("IteratorResultError", ["state", "n"], [STATE, result]);
            }
            const done = get(result, "done");
            if (done === ABRUPT) return ABRUPT;
            if (toBoolean(done)) break;
            const found = get(result, "value");
            if (found === ABRUPT) return ABRUPT;
            value = found;
          }
          if (isMap) {
            if (!(value instanceof NObj)) {
              crossing("ThrowTypeError", ["state"], [STATE]);
              return closeAbrupt();
            }
            const entryKey = get(value, "0");
            if (entryKey === ABRUPT) return closeAbrupt();
            const entryValue = get(value, "1");
            if (entryValue === ABRUPT) return closeAbrupt();
            if (callFunction(adder, created, [entryKey, entryValue]) === ABRUPT)
              return closeAbrupt();
          } else if (callFunction(adder, created, [value]) === ABRUPT) {
            return closeAbrupt();
          }
        }
        return created;
      }
    }
    return NONE;
  };
  const getConstructedPrototype = (newTarget: NativeValue) => {
    if (!(newTarget instanceof NObj)) return undefined;
    const objectClass = heap().getClass(newTarget.id);
    const prototype =
      CALLABLE.has(objectClass) && objectClass !== "proxy"
        ? heap().getOwn(newTarget.id, "prototype")
        : undefined;
    return prototype !== undefined && isData(prototype) && prototype.value instanceof NObj
      ? prototype.value
      : undefined;
  };
  const getDateSlots = (value: NativeValue) =>
    value instanceof NObj && heap().getClass(value.id) === "date"
      ? heap().getStoredSlots(value.id)
      : undefined;
  const getLocalTime = (slots: Value) =>
    numberFromTla(
      callTla(program, "LocalTime@ESRuntime", [
        getFieldOf(
          typeof slots === "number" ? toTla(slots) : getFieldOf(slots, FIELDS.data),
          FIELDS.value,
        ),
      ]),
    );
  const runDateMethod = (
    method: string,
    thisValue: NativeValue,
    args: NativeValue[],
  ): Result | typeof NONE => {
    if (method === "now") {
      if (hasClockRead) return clockRead("date");
      const clock = getNumber(heap().getField(FIELD_CLOCK));
      heap().setField("clock", clock + 1);
      return clock;
    }
    const slots = getDateSlots(thisValue);
    const time =
      slots === undefined || typeof slots === "number"
        ? slots
        : fromTla(getFieldOf(slots, FIELDS.data));
    if (slots === undefined || typeof time !== "number" || !(thisValue instanceof NObj))
      return NONE;
    if (method === "getTime" || method === "valueOf") return time;
    const isUtc = method.startsWith("getUTC");
    const readField = method.startsWith("get")
      ? DATE_FIELDS.get(method.slice(isUtc ? 6 : 3))
      : undefined;
    if (readField !== undefined) {
      return Number.isNaN(time) ? time : readField(new Date(isUtc ? time : getLocalTime(slots)));
    }
    if (method === "getTimezoneOffset") {
      return Number.isNaN(time) ? time : (time - getLocalTime(slots)) / MS_PER_MINUTE;
    }
    if (method !== "setTime" || typeof args[0] !== "number") return NONE;
    const clipped = clipTime(args[0]);
    heap().setSlots(thisValue.id, clipped);
    return clipped;
  };
  const symbolFor = (key: string): Result => {
    const description = toTla(key);
    const registry = heap().getField(FIELDS.symbolRegistry);
    const found = getList(registry).find((entry) =>
      valuesEqual(getFieldOf(entry, FIELDS.key), description),
    );
    if (found !== undefined) return fromTla(getFieldOf(found, FIELDS.symbol));
    const syms = getList(heap().getField(FIELDS.syms));
    const symbol = heap().getSymbol(syms.length + 1);
    heap().setField("syms", createTuple([...syms, description]));
    heap().setField(
      "symbolRegistry",
      createTuple([
        ...getList(registry),
        createRecord([
          ["key", description],
          ["symbol", toTla(symbol)],
        ]),
      ]),
    );
    return symbol;
  };
  const runCollectionMethod = (
    builtin: string,
    method: string,
    target: NativeValue,
    key: NativeValue,
    value: NativeValue,
  ): Result | typeof NONE => {
    const isMap = builtin === "Map";
    if (!(target instanceof NObj) || heap().getClass(target.id) !== (isMap ? "map" : "set")) {
      return NONE;
    }
    if (method !== "size" && method !== "clear" && !isPlain(key)) return NONE;
    const current = heap();
    const data = current.getCollection(target.id, isMap ? FIELDS.mapData : FIELDS.setData);
    if (data === undefined) return NONE;
    switch (method) {
      case "size":
        return data.size;
      case "has":
        return data.has(key);
      case "get":
        return data.get(key);
      case "clear":
        data.clear();
        current.writeObject(target.id);
        return undefined;
      case "delete":
        if (!data.delete(key)) return false;
        current.writeObject(target.id);
        return true;
      case "add":
      case "set":
        if (data.put(key, value)) current.writeObject(target.id);
        return target;
      default:
        return NONE;
    }
  };
  const createArrayFromList = (values: NativeValue[]) => {
    const id = heap().allocObject(
      intrinsic("ArrayPrototype"),
      "array",
      registers.constants.makeNone([true]),
    );
    heap().putOwn(id, "length", dataDesc(values.length, true, false, false));
    for (let index = 0; index < values.length; index++) {
      heap().putOwn(id, String(index), dataDesc(values[index], true, true, true));
    }
    return heap().getRef(id);
  };
  const hasOrdinaryKeys = (target: NativeValue): target is NObj => {
    if (!(target instanceof NObj)) return false;
    const kind = heap().getClass(target.id);
    return !GET_EXOTIC.has(kind) && kind !== "error";
  };
  const getEnumerableProperties = (target: NObj, method: "keys" | "values" | "entries"): Result => {
    const keys = heap().getOwnKeys(target.id, "strings");
    const items: NativeValue[] = [];
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      const descriptor = heap().getOwn(target.id, key);
      if (descriptor?.enumerable !== true) continue;
      if (method === "keys") {
        items.push(key);
        continue;
      }
      const value = checkFetched(isData(descriptor) ? descriptor.value : getV(target, key, target));
      if (value === ABRUPT) return ABRUPT;
      items.push(method === "values" ? value : createArrayFromList([key, value]));
    }
    return createArrayFromList(items);
  };
  const setOrThrow = (target: NObj, key: NKey, value: NativeValue) => {
    const written = setV(target, key, value, target);
    return written === false
      ? crossing("SetFailure", ["state", "n", "n"], [STATE, target, key])
      : written;
  };
  const setLength = (target: NObj, length: number, result: NativeValue): Result =>
    setOrThrow(target, "length", length) === ABRUPT ? ABRUPT : result;
  const pushArray = (target: NativeValue, items: NativeValue[]): Result | typeof NONE => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== "array") return NONE;
    const length = heap().getOwn(target.id, "length");
    if (length === undefined || !isData(length) || typeof length.value !== "number") return NONE;
    const newLength = length.value + items.length;
    if (newLength > Number.MAX_SAFE_INTEGER) return NONE;
    for (let index = 0; index < items.length; index++) {
      if (setOrThrow(target, String(length.value + index), items[index]) === ABRUPT) return ABRUPT;
    }
    const after = heap().getOwn(target.id, "length");
    if (
      after !== undefined &&
      isData(after) &&
      after.value === newLength &&
      after.writable === true
    ) {
      return newLength;
    }
    return setLength(target, newLength, newLength);
  };
  const popArray = (target: NativeValue): Result | typeof NONE => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== "array") return NONE;
    const length = heap().getOwn(target.id, "length");
    if (length === undefined || !isData(length) || typeof length.value !== "number") return NONE;
    if (length.value === 0) return setLength(target, 0, undefined);
    const key = String(length.value - 1);
    const last = heap().getOwn(target.id, key);
    if (last === undefined || !isData(last) || last.configurable !== true) return NONE;
    heap().dropOwn(target.id, key);
    return setLength(target, length.value - 1, last.value);
  };
  const shiftArray = (target: NativeValue): Result | typeof NONE => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== "array") return NONE;
    const length = heap().getOwn(target.id, "length");
    if (
      length === undefined ||
      !isData(length) ||
      typeof length.value !== "number" ||
      length.writable !== true
    ) {
      return NONE;
    }
    const len = length.value;
    if (len === 0) return setLength(target, 0, undefined);
    if (len === 1) {
      const first = heap().getOwn(target.id, "0");
      if (first === undefined || !isData(first) || first.configurable !== true) return NONE;
      heap().dropOwn(target.id, "0");
      return setLength(target, 0, first.value);
    }
    if (len > CREATE_LIST_FROM_ARRAY_LIKE_LIMIT) return NONE;
    const values: NativeValue[] = Array.from({ length: len });
    const enums: boolean[] = Array.from({ length: len });
    for (let index = 0; index < len; index++) {
      const own = heap().getOwn(target.id, String(index));
      if (
        own === undefined ||
        !isData(own) ||
        own.configurable !== true ||
        (index < len - 1 && own.writable !== true)
      ) {
        return NONE;
      }
      values[index] = own.value;
      enums[index] = own.enumerable === true;
    }
    for (let index = 0; index < len - 1; index++) {
      heap().putOwn(
        target.id,
        String(index),
        dataDesc(values[index + 1], true, enums[index], true),
      );
    }
    heap().dropOwn(target.id, String(len - 1));
    return setLength(target, len - 1, values[0]);
  };
  const createCollectionIterator = (
    isMap: boolean,
    method: string,
    target: NativeValue,
  ): Result | typeof NONE => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== (isMap ? "map" : "set")) {
      return NONE;
    }
    const kind = method === "entries" ? "key+value" : method === "keys" ? "key" : "value";
    const id = heap().allocObject(
      intrinsic(isMap ? "MapIteratorPrototype" : "SetIteratorPrototype"),
      isMap ? "mapIterator" : "setIterator",
      createRecord([
        ["collection", toTla(target)],
        ["index", 0],
        ["kind", kind],
      ]),
    );
    return heap().getRef(id);
  };
  const collectionIteratorNext = (target: NativeValue, isMap: boolean): Result | typeof NONE => {
    const expectedClass = isMap ? "mapIterator" : "setIterator";
    if (!(target instanceof NObj) || heap().getClass(target.id) !== expectedClass) return NONE;
    const slots = heap().getSlots(target.id);
    const collection = fromTla(getFieldOf(slots, FIELDS.collection));
    if (collection === undefined) return createIterResult(undefined, true);
    if (!(collection instanceof NObj)) return NONE;
    const startIndex = getNumber(getFieldOf(slots, FIELDS.index));
    const kind = getString(getFieldOf(slots, FIELDS.kind));
    const field = isMap ? FIELDS.mapData : FIELDS.setData;
    const data = heap().getCollection(collection.id, field);
    let foundIndex = -1;
    let entry: Value | undefined;
    if (data !== undefined) {
      const length = data.length;
      for (let pos = startIndex; pos < length; pos++) {
        const candidate = data.getEntry(pos);
        if (!isEmptyModel(candidate)) {
          foundIndex = pos;
          entry = candidate;
          break;
        }
      }
    } else {
      const list = getList(getFieldOf(heap().getSlots(collection.id), field));
      for (let pos = startIndex; pos < list.length; pos++) {
        const candidate = list[pos];
        if (!isEmptyModel(candidate)) {
          foundIndex = pos;
          entry = candidate;
          break;
        }
      }
    }
    if (foundIndex === -1 || entry === undefined) {
      heap().setSlots(
        target.id,
        updateFunction(slots, ["collection"], 0, () => registers.constants.undefinedValue),
      );
      return createIterResult(undefined, true);
    }
    heap().setSlots(
      target.id,
      updateFunction(slots, ["index"], 0, () => foundIndex + 1),
    );
    const key = fromTla(isMap ? getFieldOf(entry, FIELDS.key) : entry);
    const value = fromTla(isMap ? getFieldOf(entry, FIELDS.value) : entry);
    if (kind === "key") return createIterResult(key, false);
    if (kind === "value") return createIterResult(value, false);
    return createIterResult(createArrayFromList([key, value]), false);
  };
  const parseJson = (text: NativeValue, reviver: NativeValue): Result | typeof NONE => {
    if (typeof text !== "string" || text.length > MAXIMUM_ARRAY_LENGTH || isCallable(reviver)) {
      return NONE;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) return NONE;
      throw error;
    }
    if (isPrimitive(value)) return value;
    return Array.isArray(value) && value.every(isPrimitive) ? createArrayFromList(value) : NONE;
  };
  const stringifyJson = (
    value: NativeValue,
    replacer: NativeValue,
    space: NativeValue,
  ): Result | typeof NONE => {
    if (replacer !== undefined || space !== undefined) return NONE;
    const stack: number[] = [];
    const serialize = (val: NativeValue): string | undefined | typeof NONE => {
      if (val === undefined || val instanceof NSym) return undefined;
      if (val === null) return "null";
      if (typeof val === "boolean") return val ? "true" : "false";
      if (typeof val === "number") return Number.isFinite(val) ? String(val) : "null";
      if (typeof val === "string") return JSON.stringify(val);
      if (!(val instanceof NObj)) return NONE;
      const cls = heap().getClass(val.id);
      if (cls !== "ordinary" && cls !== "array") return NONE;
      if (isCallable(val)) return undefined;
      const toJson = getChainData(val, "toJSON");
      if (toJson === NONE || isCallable(toJson)) return NONE;
      if (stack.includes(val.id)) return NONE;
      stack.push(val.id);
      if (cls === "array") {
        const dense = readPureDenseArray(val);
        if (dense === undefined) {
          stack.pop();
          return NONE;
        }
        const parts: string[] = Array.from({ length: dense.length });
        for (let i = 0; i < dense.length; i++) {
          const elem = serialize(dense[i]);
          if (elem === NONE) {
            stack.pop();
            return NONE;
          }
          parts[i] = elem === undefined ? "null" : elem;
        }
        stack.pop();
        return `[${parts.join(",")}]`;
      }
      if (!hasOrdinaryKeys(val)) {
        stack.pop();
        return NONE;
      }
      const keys = heap().getOwnKeys(val.id, "strings");
      const parts: string[] = [];
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i] as string;
        const desc = heap().getOwn(val.id, key);
        if (desc === undefined || !desc.enumerable) continue;
        if (!isData(desc)) {
          stack.pop();
          return NONE;
        }
        const serialized = serialize(desc.value);
        if (serialized === NONE) {
          stack.pop();
          return NONE;
        }
        if (serialized !== undefined) {
          parts.push(`${JSON.stringify(key)}:${serialized}`);
        }
      }
      stack.pop();
      return `{${parts.join(",")}}`;
    };
    const serialized = serialize(value);
    if (serialized === NONE) return NONE;
    const wrapper = heap().allocObject(
      intrinsic("ObjectPrototype"),
      "ordinary",
      registers.constants.makeNone([true]),
    );
    heap().putOwn(wrapper, "", dataDesc(value, true, true, true));
    return serialized;
  };
  const includesArray = (
    target: NativeValue,
    searchElement: NativeValue,
    fromIndex: NativeValue,
  ): Result | typeof NONE => {
    if (!isOptionalNumber(fromIndex)) return NONE;
    if (isHostValue(searchElement) || searchElement instanceof Raw) return NONE;
    const dense = readPureDenseArray(target);
    if (dense === undefined) return NONE;
    const length = dense.length;
    if (length === 0) return false;
    const start = getRelativeIndex(fromIndex, length, 0);
    const searchIsNaN = typeof searchElement === "number" && Number.isNaN(searchElement);
    const searchIsObj = searchElement instanceof NObj;
    const searchIsSym = searchElement instanceof NSym;
    const searchIsBigInt = isBigInt(searchElement);
    const searchBigInt = searchIsBigInt ? getBigInt(searchElement) : 0n;
    for (let i = start; i < length; i++) {
      const elem = dense[i];
      if (isHostValue(elem) || elem instanceof Raw) return NONE;
      if (elem === searchElement) return true;
      if (searchIsNaN) {
        if (typeof elem === "number" && Number.isNaN(elem)) return true;
      } else if (searchIsObj) {
        if (elem instanceof NObj && elem.id === searchElement.id) return true;
      } else if (searchIsSym) {
        if (elem instanceof NSym && elem.id === searchElement.id) return true;
      } else if (searchIsBigInt) {
        if (isBigInt(elem) && getBigInt(elem) === searchBigInt) return true;
      }
    }
    return false;
  };
  const forEachCollection = (
    isMap: boolean,
    target: NativeValue,
    callback: NativeValue,
    thisArg: NativeValue,
  ): Result | typeof NONE => {
    if (
      !(target instanceof NObj) ||
      heap().getClass(target.id) !== (isMap ? "map" : "set") ||
      !isCallable(callback)
    ) {
      return NONE;
    }
    const field = isMap ? FIELDS.mapData : FIELDS.setData;
    for (let index = 0; ; index++) {
      const current = heap();
      const data = current.getCollection(target.id, field);
      let entry: Value;
      if (data !== undefined) {
        if (index >= data.length) return undefined;
        entry = data.getEntry(index);
      } else {
        const entries = getList(getFieldOf(current.getSlots(target.id), field));
        if (index >= entries.length) return undefined;
        entry = entries[index];
      }
      if (isEmptyModel(entry)) continue;
      const callArgs: NativeValue[] = isMap
        ? [fromTla(getFieldOf(entry, FIELDS.value)), fromTla(getFieldOf(entry, FIELDS.key)), target]
        : [fromTla(entry), fromTla(entry), target];
      if (callFunction(callback, thisArg, callArgs) === ABRUPT) return ABRUPT;
    }
  };
  const createIterResult = (value: NativeValue, isDone: boolean) => {
    const result = heap().allocObject(
      intrinsic("ObjectPrototype"),
      "ordinary",
      registers.constants.makeNone([true]),
    );
    heap().putOwn(result, "value", dataDesc(value, true, true, true));
    heap().putOwn(result, "done", dataDesc(isDone, true, true, true));
    return heap().getRef(result);
  };
  const forInIteratorNext = (target: NativeValue): Result | typeof NONE => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== "forInIterator") return NONE;
    const slots = heap().getSlots(target.id);
    let current = fromTla(getFieldOf(slots, FIELDS.object));
    if (current === null) return createIterResult(undefined, true);
    let isVisited = getFieldOf(slots, FIELDS.visited) === true;
    const visitedValue = getFieldOf(slots, FIELDS.visitedKeys);
    if (typeof visitedValue !== "object" || visitedValue.kind !== "Set") return NONE;
    const visitedSet = new Set<string>();
    const visitedList: Value[] = [];
    for (const element of visitedValue.elements) {
      const text = fromTla(element);
      if (typeof text !== "string") return NONE;
      visitedSet.add(text);
      visitedList.push(element);
    }
    let remaining: string[] | undefined;
    if (isVisited) {
      const list = getList(getFieldOf(slots, FIELDS.remaining));
      remaining = [];
      for (let index = 0; index < list.length; index++) {
        const text = fromTla(list[index]);
        if (typeof text !== "string") return NONE;
        remaining.push(text);
      }
    }
    let isDirty = false;
    const saveState = (nextRemaining: readonly NKey[], nextStart: number) => {
      const tail: Value[] = [];
      for (let index = nextStart; index < nextRemaining.length; index++) {
        tail.push(toTla(nextRemaining[index]));
      }
      heap().setSlots(
        target.id,
        registers.constants.makeForInIterator([
          toTla(current),
          isVisited,
          visitedList.length === 0 ? EMPTY_SET : createSet(visitedList),
          tail.length === 0 ? registers.constants.emptyTuple : createTuple(tail),
        ]),
      );
    };
    for (;;) {
      if (current === null) {
        if (isDirty) saveState([], 0);
        return createIterResult(undefined, true);
      }
      if (!hasOrdinaryKeys(current)) {
        if (isDirty) saveState(remaining ?? [], 0);
        return NONE;
      }
      const keys: readonly NKey[] = remaining ?? heap().getOwnKeys(current.id, "strings");
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        if (typeof key !== "string" || visitedSet.has(key)) continue;
        const descriptor = heap().getOwn(current.id, key);
        if (descriptor === undefined) continue;
        visitedSet.add(key);
        visitedList.push(toTla(key));
        if (descriptor.enumerable !== true) {
          isDirty = true;
          continue;
        }
        isVisited = true;
        saveState(keys, index + 1);
        return createIterResult(key, false);
      }
      current = heap().getProto(current.id);
      isVisited = false;
      remaining = undefined;
      isDirty = true;
    }
  };
  const bindFunction = (
    target: NativeValue,
    boundThis: NativeValue,
    boundArgs: NativeValue[],
  ): Result | typeof NONE => {
    if (!(target instanceof NObj) || !isCallable(target)) return NONE;
    const objectClass = heap().getClass(target.id);
    if (OWN_EXOTIC.has(objectClass) || objectClass === "proxy") return NONE;
    const ownLength = heap().getOwn(target.id, "length");
    if (ownLength !== undefined && !isData(ownLength)) return NONE;
    const rawName = getChainData(target, "name");
    if (rawName === NONE) return NONE;
    let boundLength = 0;
    if (ownLength !== undefined && typeof ownLength.value === "number") {
      const value = ownLength.value;
      if (value === Number.POSITIVE_INFINITY) boundLength = Number.POSITIVE_INFINITY;
      else if (value !== Number.NEGATIVE_INFINITY && !Number.isNaN(value)) {
        const adjusted = Math.trunc(value) - boundArgs.length;
        boundLength = adjusted < 0 ? 0 : adjusted + 0;
      }
    }
    const boundName = typeof rawName === "string" ? `bound ${rawName}` : "bound ";
    const prototype = heap().getProto(target.id);
    const id = heap().allocObject(
      prototype,
      "bound",
      registers.constants.makeBoundSlots([
        toTla(target),
        toTla(boundThis),
        toTla(boundArgs),
        isConstructor(target),
      ]),
    );
    heap().putOwn(id, "length", dataDesc(boundLength, false, false, true));
    heap().putOwn(id, "name", dataDesc(boundName, false, false, true));
    return heap().getRef(id);
  };
  const toCodeUnitSequence = (text: string) =>
    text.length === 0 ? registers.constants.emptyTuple : stringToUnits(text);
  const isBuiltinGetter = (descriptor: NDesc | undefined, id: Value) =>
    descriptor !== undefined &&
    descriptor.get instanceof NObj &&
    heap().getClass(descriptor.get.id) === "builtin" &&
    valuesEqual(getFieldOf(heap().getSlots(descriptor.get.id), FIELDS.id), id);
  const regExpBuiltinExec = (target: NativeValue, input: NativeValue): Result | typeof NONE => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== "regexp") return NONE;
    if (typeof input !== "string") return NONE;
    const ownLastIndex = heap().getOwn(target.id, "lastIndex");
    if (
      ownLastIndex === undefined ||
      !isData(ownLastIndex) ||
      typeof ownLastIndex.value !== "number"
    ) {
      return NONE;
    }
    const slots = heap().getSlots(target.id);
    const foldedSingles = getFieldOf(slots, FIELDS.foldedSingles);
    if (
      typeof foldedSingles !== "object" ||
      foldedSingles.kind !== "Set" ||
      foldedSingles.elements.length > 0
    ) {
      return NONE;
    }
    const flags = unitsToString(getFieldOf(slots, FIELDS.flags));
    if (flags.includes("d") || flags.includes("v")) return NONE;
    const groups = getList(getFieldOf(slots, FIELDS.groups));
    for (let index = 0; index < groups.length; index++) {
      if (!isModelValue(getFieldOf(groups[index], FIELDS.name))) return NONE;
    }
    const source = unitsToString(getFieldOf(slots, FIELDS.source));
    let compiled: RegExp;
    try {
      compiled = new RegExp(source, flags);
    } catch {
      return NONE;
    }
    const isGlobal = flags.includes("g");
    const isSticky = flags.includes("y");
    const rawLastIndex = ownLastIndex.value;
    const clampedIndex =
      !isGlobal && !isSticky
        ? 0
        : rawLastIndex <= 0 || Number.isNaN(rawLastIndex)
          ? 0
          : rawLastIndex >= Number.MAX_SAFE_INTEGER
            ? Number.MAX_SAFE_INTEGER
            : Math.trunc(rawLastIndex);
    compiled.lastIndex = clampedIndex;
    const match = clampedIndex > input.length ? null : compiled.exec(input);
    if (match === null) {
      if (isGlobal || isSticky) {
        if (setOrThrow(target, "lastIndex", 0) === ABRUPT) return ABRUPT;
      }
      return null;
    }
    const end = match.index + match[0].length;
    if (isGlobal || isSticky) {
      if (setOrThrow(target, "lastIndex", end) === ABRUPT) return ABRUPT;
    }
    if (getFieldOf(slots, FIELDS.realm) === heap().realmId) {
      const wasWritten = heap().isWritten;
      const constructor = intrinsic("RegExp");
      const constructorSlots = heap().getSlots(constructor.id);
      const isLegacy = getFieldOf(slots, FIELDS.legacy) === true;
      let nextData: Value = registers.constants.empty;
      if (isLegacy) {
        const parens: Value[] = [];
        for (let index = 1; index <= 9; index++) {
          const capture = match[index];
          parens.push(
            capture === undefined ? registers.constants.emptyTuple : toCodeUnitSequence(capture),
          );
        }
        const lastCapture = match.length <= 1 ? undefined : match[match.length - 1];
        nextData = registers.constants.makeLegacyRegExp([
          toCodeUnitSequence(input),
          toCodeUnitSequence(match[0]),
          lastCapture === undefined
            ? registers.constants.emptyTuple
            : toCodeUnitSequence(lastCapture),
          toCodeUnitSequence(input.slice(0, match.index)),
          toCodeUnitSequence(input.slice(end)),
          createTuple(parens),
        ]);
      }
      heap().setSlots(
        constructor.id,
        updateFunction(constructorSlots, ["data"], 0, () => nextData),
      );
      heap().isWritten = wasWritten;
    }
    const values: NativeValue[] = [];
    values.length = match.length;
    for (let index = 0; index < match.length; index++) values[index] = match[index];
    const array = createArrayFromList(values);
    heap().putOwn(array.id, "index", dataDesc(match.index, true, true, true));
    heap().putOwn(array.id, "input", dataDesc(input, true, true, true));
    heap().putOwn(array.id, "groups", dataDesc(undefined, true, true, true));
    return array;
  };
  const applyReplaceTemplate = (
    matched: string,
    input: string,
    position: number,
    captures: (string | undefined)[],
    template: string,
  ): string | undefined => {
    if (!template.includes("$")) {
      return template.length > SUBSTITUTION_UNITS_LIMIT ? undefined : template;
    }
    let out = "";
    const length = template.length;
    for (let index = 0; index < length; index++) {
      let piece: string;
      if (template.charCodeAt(index) !== 36 || index + 1 >= length) {
        piece = template[index];
      } else {
        const next = template.charCodeAt(index + 1);
        if (next === 36) {
          piece = "$";
          index++;
        } else if (next === 38) {
          piece = matched;
          index++;
        } else if (next === 96) {
          piece = input.slice(0, position);
          index++;
        } else if (next === 39) {
          piece = input.slice(position + matched.length);
          index++;
        } else if (next >= 48 && next <= 57) {
          const firstDigit = next - 48;
          const secondDigit = index + 2 < length ? template.charCodeAt(index + 2) - 48 : -1;
          let capIndex = firstDigit;
          let consumed = 1;
          if (
            secondDigit >= 0 &&
            secondDigit <= 9 &&
            firstDigit * 10 + secondDigit > 0 &&
            firstDigit * 10 + secondDigit <= captures.length
          ) {
            capIndex = firstDigit * 10 + secondDigit;
            consumed = 2;
          }
          if (capIndex > 0 && capIndex <= captures.length) {
            piece = captures[capIndex - 1] ?? "";
            index += consumed;
          } else {
            piece = "$";
          }
        } else {
          piece = "$";
        }
      }
      if (out.length + piece.length > SUBSTITUTION_UNITS_LIMIT) return undefined;
      out += piece;
    }
    return out;
  };
  const advanceStringIndex = (input: string, index: number, isUnicode: boolean) => {
    if (!isUnicode || index + 1 >= input.length) return index + 1;
    const lead = input.charCodeAt(index);
    if (lead >= 0xd800 && lead <= 0xdbff) {
      const trail = input.charCodeAt(index + 1);
      if (trail >= 0xdc00 && trail <= 0xdfff) return index + 2;
    }
    return index + 1;
  };
  const regExpReplace = (
    target: NativeValue,
    input: NativeValue,
    replaceValue: NativeValue,
  ): Result | typeof NONE => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== "regexp") return NONE;
    if (typeof input !== "string") return NONE;
    const isFunctional = isCallable(replaceValue);
    if (!isFunctional && typeof replaceValue !== "string") return NONE;
    const regExpProto = intrinsic("RegExpPrototype");
    if (heap().getProto(target.id) !== regExpProto) return NONE;
    if (
      heap().getOwn(target.id, "exec") !== undefined ||
      heap().getOwn(target.id, "flags") !== undefined
    ) {
      return NONE;
    }
    const execMethod = getChainData(target, "exec");
    if (
      !(execMethod instanceof NObj) ||
      heap().getClass(execMethod.id) !== "builtin" ||
      !valuesEqual(getFieldOf(heap().getSlots(execMethod.id), FIELDS.id), REGEXP_EXEC)
    ) {
      return NONE;
    }
    if (!isBuiltinGetter(heap().getOwn(regExpProto.id, "flags"), REGEXP_FLAGS)) return NONE;
    for (let index = 0; index < REGEXP_FLAG_GETTERS.length; index++) {
      const getter = REGEXP_FLAG_GETTERS[index];
      if (
        heap().getOwn(target.id, getter.flagName) !== undefined ||
        !isBuiltinGetter(heap().getOwn(regExpProto.id, getter.flagName), getter.id)
      ) {
        return NONE;
      }
    }
    const ownLastIndex = heap().getOwn(target.id, "lastIndex");
    if (
      ownLastIndex === undefined ||
      !isData(ownLastIndex) ||
      typeof ownLastIndex.value !== "number"
    ) {
      return NONE;
    }
    const slots = heap().getSlots(target.id);
    const foldedSingles = getFieldOf(slots, FIELDS.foldedSingles);
    if (
      typeof foldedSingles !== "object" ||
      foldedSingles.kind !== "Set" ||
      foldedSingles.elements.length > 0
    ) {
      return NONE;
    }
    const flags = unitsToString(getFieldOf(slots, FIELDS.flags));
    if (flags.includes("d") || flags.includes("v")) return NONE;
    const groups = getList(getFieldOf(slots, FIELDS.groups));
    for (let index = 0; index < groups.length; index++) {
      if (!isModelValue(getFieldOf(groups[index], FIELDS.name))) return NONE;
    }
    const isGlobal = flags.includes("g");
    const isFullUnicode = flags.includes("u");
    if (isGlobal && setOrThrow(target, "lastIndex", 0) === ABRUPT) return ABRUPT;
    const results: NObj[] = [];
    for (;;) {
      const execResult = regExpBuiltinExec(target, input);
      if (execResult === NONE) return NONE;
      if (execResult === ABRUPT) return ABRUPT;
      if (execResult === null) break;
      const matchObj = toObject(execResult);
      results.push(matchObj);
      if (!isGlobal) break;
      const matched = getChainData(matchObj, "0");
      if (matched === "") {
        const lastIdx = getChainData(target, "lastIndex");
        if (typeof lastIdx !== "number") throw new TlaStepEngineFallback("regexp lastIndex");
        const nextIdx = advanceStringIndex(input, Math.trunc(lastIdx) || 0, isFullUnicode);
        if (setOrThrow(target, "lastIndex", nextIdx) === ABRUPT) return ABRUPT;
      }
    }
    if (results.length === 0) return input;
    let out = "";
    let nextSourcePos = 0;
    for (let index = 0; index < results.length; index++) {
      const matchObj = results[index];
      const matchLen = getOrdinaryLength(matchObj) ?? 0;
      const matched = String(getChainData(matchObj, "0") ?? "");
      const rawPos = getChainData(matchObj, "index");
      const position = Math.max(
        0,
        Math.min(typeof rawPos === "number" ? Math.trunc(rawPos) : 0, input.length),
      );
      const captures: (string | undefined)[] = [];
      for (let cap = 1; cap < matchLen; cap++) {
        const value = getChainData(matchObj, String(cap));
        captures.push(value === undefined ? undefined : String(value));
      }
      let replacement: string;
      if (isFunctional) {
        const callArgs: NativeValue[] = [matched, ...captures, position, input];
        const callRes = callFunction(replaceValue, undefined, callArgs);
        if (callRes === ABRUPT) return ABRUPT;
        if (typeof callRes === "string") replacement = callRes;
        else if (
          typeof callRes === "number" ||
          typeof callRes === "boolean" ||
          callRes === null ||
          callRes === undefined
        ) {
          replacement = String(callRes);
        } else {
          throw new TlaStepEngineFallback("regexp functional replace non-primitive return");
        }
      } else if (typeof replaceValue === "string") {
        const substituted = applyReplaceTemplate(matched, input, position, captures, replaceValue);
        if (substituted === undefined) {
          throw new TlaStepEngineFallback("regexp replacement past the substitution limit");
        }
        replacement = substituted;
      } else {
        return NONE;
      }
      if (position >= nextSourcePos) {
        out += input.slice(nextSourcePos, position) + replacement;
        nextSourcePos = position + matched.length;
      }
    }
    return nextSourcePos < input.length ? out + input.slice(nextSourcePos) : out;
  };
  const runRegExpMethod = (
    method: string,
    thisValue: NativeValue,
    first: NativeValue,
    second: NativeValue,
  ): Result | typeof NONE => {
    if (method === "exec") return regExpBuiltinExec(thisValue, first);
    if (method === "replace") return regExpReplace(thisValue, first, second);
    if (method !== "test") return NONE;
    if (!(thisValue instanceof NObj) || heap().getClass(thisValue.id) !== "regexp") return NONE;
    if (typeof first !== "string") return NONE;
    const execMethod = getChainData(thisValue, "exec");
    if (
      !(execMethod instanceof NObj) ||
      heap().getClass(execMethod.id) !== "builtin" ||
      !valuesEqual(getFieldOf(heap().getSlots(execMethod.id), FIELDS.id), REGEXP_EXEC)
    ) {
      return NONE;
    }
    const result = regExpBuiltinExec(thisValue, first);
    if (result === NONE || result === ABRUPT) return result;
    return result !== null;
  };
  const textEncode = (thisValue: NativeValue, input: NativeValue): Result | typeof NONE => {
    if (!(thisValue instanceof NObj) || heap().getClass(thisValue.id) !== "proxy") return NONE;
    const target = fromTla(getFieldOf(heap().getSlots(thisValue.id), FIELDS.target));
    if (!(target instanceof NObj) || !valuesEqual(heap().getSlots(target.id), TEXT_ENCODER_SLOTS)) {
      return NONE;
    }
    const text = input === undefined ? "" : typeof input === "string" ? input : undefined;
    if (text === undefined) return NONE;
    const uint8ArrayPrototype = getConstructedPrototype(intrinsic("Uint8Array"));
    const arrayBufferPrototype = getConstructedPrototype(intrinsic("ArrayBuffer"));
    if (uint8ArrayPrototype === undefined || arrayBufferPrototype === undefined) return NONE;
    const bytes = UTF8_ENCODER.encode(text);
    if (bytes.length > MAX_DATA_BLOCK_BYTES) return NONE;
    const pages: Value[] = [];
    for (let offset = 0; offset < bytes.length; offset += DATA_BLOCK_PAGE_SIZE) {
      const end = Math.min(offset + DATA_BLOCK_PAGE_SIZE, bytes.length);
      const page: number[] = [];
      page.length = end - offset;
      for (let index = offset; index < end; index++) page[index - offset] = bytes[index];
      pages.push(createTuple(page));
    }
    const constants = registers.constants;
    const typedArrayId = heap().allocObject(
      uint8ArrayPrototype,
      "typedArray",
      constants.makeTypedArraySlots([constants.undefinedValue, "Uint8Array", 0, 0, 0]),
    );
    const bufferId = heap().allocObject(
      arrayBufferPrototype,
      "arrayBuffer",
      constants.makeArrayBufferSlots([
        constants.makeDataBlock([
          bytes.length,
          pages.length === 0 ? constants.emptyTuple : createTuple(pages),
        ]),
        false,
        false,
        false,
        constants.empty,
      ]),
    );
    const bufferRef = heap().getRef(bufferId);
    heap().setSlots(
      typedArrayId,
      constants.makeTypedArraySlots([
        toTla(bufferRef),
        "Uint8Array",
        bytes.length,
        0,
        bytes.length,
      ]),
    );
    return heap().getRef(typedArrayId);
  };
  const joinArray = (target: NativeValue, separatorValue: NativeValue): Result | typeof NONE => {
    const length = getOrdinaryLength(target);
    if (
      length === undefined ||
      (separatorValue !== undefined && typeof separatorValue !== "string")
    ) {
      return NONE;
    }
    const separator = separatorValue === undefined ? "," : separatorValue;
    if (length === 0) return "";
    const object = toObject(target);
    const parts: string[] = [];
    parts.length = length;
    for (let index = 0; index < length; index++) {
      const value = getChainData(object, String(index));
      if (value === NONE) return NONE;
      if (value === undefined || value === null) {
        parts[index] = "";
      } else if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        parts[index] = String(value);
      } else {
        return NONE;
      }
    }
    return parts.join(separator);
  };
  const createBuiltinObject = (
    id: Value,
    length: number,
    name: string,
    isConstruct: boolean,
    data: Value,
  ) => {
    const objectId = heap().allocObject(
      intrinsic("FunctionPrototype"),
      "builtin",
      createRecord([
        ["constructor", isConstruct],
        ["data", data],
        ["id", id],
        ["initialName", toCodeUnitSequence(name)],
        ["realm", heap().realmId],
      ]),
    );
    heap().putOwn(objectId, "length", dataDesc(length, false, false, true));
    heap().putOwn(objectId, "name", dataDesc(name, false, false, true));
    return heap().getRef(objectId);
  };
  const createStoppingProxy = (
    target: NObj,
    name: string,
    allowed: readonly { trap: string; method: string; data?: Value }[],
  ) => {
    const handlerId = heap().allocObject(null, "ordinary", registers.constants.makeNone([true]));
    const stop = createBuiltinObject(MODULE_HOST_STOP_ID, 0, "", false, toCodeUnitSequence(name));
    const stopDesc = dataDesc(stop, true, true, true);
    for (let index = 0; index < COMMONJS_TRAPS.length; index++) {
      heap().putOwn(handlerId, COMMONJS_TRAPS[index], stopDesc);
    }
    const empty = registers.constants.empty;
    for (let index = 0; index < allowed.length; index++) {
      const entry = allowed[index];
      const trapFn = createBuiltinObject(
        createTuple(["Module", entry.method]),
        0,
        "",
        false,
        entry.data ?? empty,
      );
      heap().putOwn(handlerId, entry.trap, dataDesc(trapFn, true, true, true));
    }
    const handler = heap().getRef(handlerId);
    const proxyId = heap().allocObject(
      null,
      "proxy",
      createRecord([
        ["callable", isCallable(target)],
        ["constructor", isConstructor(target)],
        ["handler", toTla(handler)],
        ["target", toTla(target)],
      ]),
    );
    return heap().getRef(proxyId);
  };
  const noPrivateEnvironment = createRecord([
    ["names", emptyTuple()],
    ["outer", registers.constants.nullValue],
  ]);
  const moduleNodeKey =
    program.context.environment.substitutions.get("ModuleNode@ESRuntime") ?? "ModuleNode@ESRuntime";
  const requireCommonJsFile = (targetId: Value, parent: Value): Result | typeof NONE => {
    const required = heap().getField(FIELDS.required);
    const existing = lookup(required, targetId);
    if (existing !== undefined) {
      if (getField(existing, FIELDS.loaded) === true) {
        const mod = fromTla(getFieldOf(existing, FIELDS.module));
        return mod instanceof NObj ? getV(mod, "exports", mod) : NONE;
      }
      return NONE;
    }
    const node = callTla(program, moduleNodeKey, [targetId]);
    if (getField(node, FIELDS.kind) !== "commonjs") return NONE;
    const code = getFieldOf(node, FIELDS.code);
    if (isModelValue(code)) return NONE;
    const objectProto = intrinsic("ObjectPrototype");
    const noneSlots = registers.constants.makeNone([true]);
    const exportsId = heap().allocObject(objectProto, "ordinary", noneSlots);
    const exportsObj = heap().getRef(exportsId);
    const moduleId = heap().allocObject(objectProto, "ordinary", noneSlots);
    const moduleObj = heap().getRef(moduleId);
    heap().putOwn(moduleId, "exports", dataDesc(exportsObj, true, true, true));
    const requireObj = createBuiltinObject(MODULE_REQUIRE_ID, 1, "require", true, targetId);
    const moduleProxy = createStoppingProxy(moduleObj, "module", [
      { trap: "get", method: "moduleExportsGet" },
      { trap: "set", method: "moduleExportsSet" },
    ]);
    const requireProxy = createStoppingProxy(requireObj, "require", [
      { trap: "apply", method: "requireApply" },
    ]);
    const strict = getFieldOf(code, FIELDS.strict);
    const thisMode = strict === true ? "strict" : "global";
    const empty = registers.constants.empty;
    const fnSlots = registers.constants.makeSlots([
      heap().realmId,
      getFieldOf(code, FIELDS.kind),
      emptyTuple(),
      code,
      heap().getField(FIELDS.globalEnv),
      noPrivateEnvironment,
      thisMode,
      strict,
      registers.constants.undefinedValue,
      "base",
      false,
      false,
      emptyTuple(),
      emptyTuple(),
      empty,
      empty,
      getFieldOf(code, FIELDS.sourceText),
    ]);
    const fnId = heap().allocObject(intrinsic("FunctionPrototype"), "function", fnSlots);
    heap().putOwn(
      fnId,
      "length",
      dataDesc(getNumber(getField(code, FIELDS.length)), false, false, true),
    );
    const fnObj = heap().getRef(fnId);
    const entry = createRecord([
      ["loaded", false],
      ["module", toTla(moduleObj)],
      ["parent", parent],
    ]);
    heap().setField(
      "required",
      combineFunctions(
        createFunction([[targetId, entry]]),
        getFunction(heap().getField(FIELDS.required)),
      ),
    );
    const filename = unitsToString(getFieldOf(node, FIELD_FILENAME));
    const dirname = unitsToString(getFieldOf(node, FIELD_DIRNAME));
    const callResult = callFunction(fnObj, exportsObj, [
      exportsObj,
      requireProxy,
      moduleProxy,
      filename,
      dirname,
    ]);
    if (callResult === ABRUPT) {
      const currentRequired = getFunction(heap().getField(FIELDS.required));
      const pairs: [Value, Value][] = [];
      for (let index = 0; index < currentRequired.domain.length; index++) {
        const key = currentRequired.domain[index];
        if (!valuesEqual(key, targetId)) pairs.push([key, currentRequired.range[index]]);
      }
      heap().setField("required", pairs.length === 0 ? emptyTuple() : createFunction(pairs));
      return ABRUPT;
    }
    heap().setField(
      "required",
      updateFunction(heap().getField(FIELDS.required), [targetId, "loaded"], 0, () => true),
    );
    return getV(moduleObj, "exports", moduleObj);
  };
  const readDomTablesFromStored = (): DomTablesNative | undefined => {
    const kindsDef = getTlaDefinition(program, "HostDomKinds@ProgramCode");
    const membersDef = getTlaDefinition(program, "HostDomMembers@ProgramCode");
    const optionalDef = getTlaDefinition(program, "HostDomOptional@ProgramCode");
    if (kindsDef === undefined || membersDef === undefined || optionalDef === undefined) {
      return undefined;
    }
    const kindsStored = getStoredBody(kindsDef);
    const membersStored = getStoredBody(membersDef);
    const optionalStored = getStoredBody(optionalDef);
    if (kindsStored === undefined || membersStored === undefined || optionalStored === undefined) {
      return undefined;
    }
    const resolveNode = (
      code: StoredCodeView,
      node: number,
    ): { code: StoredCodeView; node: number } | undefined => {
      let currentCode = code;
      let currentNode = node;
      for (let hops = 0; hops < 8; hops++) {
        const kind = currentCode.kinds[currentNode];
        if (kind === CODE_KINDS.Definition) {
          const count = currentCode.counts[currentNode];
          if (count === 0) return undefined;
          currentNode = currentCode.operands[currentCode.firsts[currentNode] + count - 1];
          continue;
        }
        if (kind === CODE_KINDS.Identifier) {
          const refName = currentCode.texts[currentCode.names[currentNode]];
          const fastTree =
            currentCode === kindsStored.stored.code
              ? findStoredTreeByName(kindsStored.stored, refName)
              : -1;
          if (fastTree !== -1) {
            currentNode = kindsStored.stored.bodyNodes[fastTree];
            continue;
          }
          const refDef = getTlaDefinition(program, `${refName}@ProgramCode`);
          if (refDef === undefined) return undefined;
          const refStored = getStoredBody(refDef);
          if (refStored === undefined) return undefined;
          currentCode = refStored.stored.code;
          currentNode = refStored.stored.bodyNodes[refStored.tree];
          continue;
        }
        return { code: currentCode, node: currentNode };
      }
      return undefined;
    };
    const readUnitsString = (code: StoredCodeView, node: number): string | undefined => {
      const resolved = resolveNode(code, node);
      if (resolved === undefined) return undefined;
      const resolvedCode = resolved.code;
      const resolvedNode = resolved.node;
      const kind = resolvedCode.kinds[resolvedNode];
      if (kind === CODE_KINDS.Units) return resolvedCode.texts[resolvedCode.names[resolvedNode]];
      if (
        kind === CODE_KINDS.Apply &&
        resolvedCode.counts[resolvedNode] === 1 &&
        resolvedCode.texts[resolvedCode.names[resolvedNode]] === "StringUnits"
      ) {
        const arg = resolvedCode.operands[resolvedCode.firsts[resolvedNode]];
        if (resolvedCode.kinds[arg] === CODE_KINDS.String) {
          return resolvedCode.texts[resolvedCode.names[arg]];
        }
      }
      if (kind === CODE_KINDS.Tuple) {
        const count = resolvedCode.counts[resolvedNode];
        if (count === 0) return "";
        const first = resolvedCode.firsts[resolvedNode];
        const codes: number[] = Array.from({ length: count });
        for (let index = 0; index < count; index++) {
          const elem = resolvedCode.operands[first + index];
          if (resolvedCode.kinds[elem] !== CODE_KINDS.Number) return undefined;
          codes[index] = Number(resolvedCode.texts[resolvedCode.names[elem]]);
        }
        return String.fromCharCode(...codes);
      }
      return undefined;
    };
    const readStringSet = (
      code: StoredCodeView,
      node: number,
      isUnits: boolean,
    ): string[] | undefined => {
      const resolved = resolveNode(code, node);
      if (resolved === undefined) return undefined;
      const resolvedCode = resolved.code;
      const resolvedNode = resolved.node;
      if (resolvedCode.kinds[resolvedNode] !== CODE_KINDS.SetEnumeration) return undefined;
      const first = resolvedCode.firsts[resolvedNode];
      const count = resolvedCode.counts[resolvedNode];
      const result: string[] = Array.from({ length: count });
      for (let index = 0; index < count; index++) {
        const elem = resolvedCode.operands[first + index];
        if (isUnits) {
          const text = readUnitsString(resolvedCode, elem);
          if (text === undefined) return undefined;
          result[index] = text;
        } else {
          const elemResolved = resolveNode(resolvedCode, elem);
          if (
            elemResolved === undefined ||
            elemResolved.code.kinds[elemResolved.node] !== CODE_KINDS.String
          ) {
            return undefined;
          }
          result[index] = elemResolved.code.texts[elemResolved.code.names[elemResolved.node]];
        }
      }
      return result;
    };
    const kinds = new Map<string, string[]>();
    const visitKinds = (code: StoredCodeView, node: number): boolean => {
      const resolved = resolveNode(code, node);
      if (resolved === undefined) return false;
      const resolvedCode = resolved.code;
      const resolvedNode = resolved.node;
      if (resolvedCode.kinds[resolvedNode] !== CODE_KINDS.Apply) return false;
      const op = resolvedCode.texts[resolvedCode.names[resolvedNode]];
      const first = resolvedCode.firsts[resolvedNode];
      const count = resolvedCode.counts[resolvedNode];
      if (op === "@@" && count === 2) {
        // Right first so left overrides right, matching TLA+ @@ semantics.
        return (
          visitKinds(resolvedCode, resolvedCode.operands[first + 1]) &&
          visitKinds(resolvedCode, resolvedCode.operands[first])
        );
      }
      if (op === ":>" && count === 2) {
        const key = readUnitsString(resolvedCode, resolvedCode.operands[first]);
        const owners = readStringSet(resolvedCode, resolvedCode.operands[first + 1], false);
        if (key === undefined || owners === undefined) return false;
        kinds.set(key, owners);
        return true;
      }
      return false;
    };
    if (!visitKinds(kindsStored.stored.code, kindsStored.stored.bodyNodes[kindsStored.tree])) {
      return undefined;
    }
    const membersResolved = resolveNode(
      membersStored.stored.code,
      membersStored.stored.bodyNodes[membersStored.tree],
    );
    if (
      membersResolved === undefined ||
      membersResolved.code.kinds[membersResolved.node] !== CODE_KINDS.Record
    ) {
      return undefined;
    }
    const members = new Map<string, Set<string>>();
    const membersCode = membersResolved.code;
    const membersFirst = membersCode.firsts[membersResolved.node];
    const membersCount = membersCode.counts[membersResolved.node];
    for (let index = 0; index < membersCount; index++) {
      const fieldNode = membersCode.operands[membersFirst + index];
      if (
        membersCode.kinds[fieldNode] !== CODE_KINDS.Field ||
        membersCode.counts[fieldNode] !== 1
      ) {
        return undefined;
      }
      const owner = membersCode.texts[membersCode.names[fieldNode]];
      const namesList = readStringSet(
        membersCode,
        membersCode.operands[membersCode.firsts[fieldNode]],
        true,
      );
      if (namesList === undefined) return undefined;
      members.set(owner, new Set(namesList));
    }
    const optionalList = readStringSet(
      optionalStored.stored.code,
      optionalStored.stored.bodyNodes[optionalStored.tree],
      true,
    );
    if (optionalList === undefined) return undefined;
    const initials = new Set<number>();
    for (const memberSet of members.values()) {
      for (const member of memberSet) {
        if (member.length > 0) initials.add(member.charCodeAt(0));
      }
    }
    return { kinds, members, optional: new Set(optionalList), initials };
  };
  let domTablesCache: DomTablesNative | null | undefined;
  const recordDomTables = (cacheKey: string | undefined, value: DomTablesNative | null) => {
    if (cacheKey === undefined) return;
    if (value === null) {
      recordCachedDomTablesJson(cacheKey, null);
      return;
    }
    const json: CachedDomTablesJson = {
      kinds: [...value.kinds.entries()],
      members: [...value.members.entries()].map(([owner, set]) => [owner, [...set]]),
      optional: [...value.optional],
    };
    recordCachedDomTablesJson(cacheKey, json);
  };
  const getDomTables = (): DomTablesNative | null => {
    if (domTablesCache !== undefined) return domTablesCache;
    const cacheKey = program.context.environment.programCodeCacheKey;
    const cachedJson = getCachedDomTablesJson(cacheKey);
    if (cachedJson !== undefined) {
      if (cachedJson === null) {
        domTablesCache = null;
        return null;
      }
      const kinds = new Map<string, string[]>();
      for (let i = 0; i < cachedJson.kinds.length; i++) {
        const [k, v] = cachedJson.kinds[i];
        kinds.set(k, v as string[]);
      }
      const members = new Map<string, Set<string>>();
      const initials = new Set<number>();
      for (let i = 0; i < cachedJson.members.length; i++) {
        const [owner, names] = cachedJson.members[i];
        members.set(owner, new Set(names));
        for (let j = 0; j < names.length; j++) {
          if (names[j].length > 0) initials.add(names[j].charCodeAt(0));
        }
      }
      domTablesCache = { kinds, members, optional: new Set(cachedJson.optional), initials };
      return domTablesCache;
    }
    const env = program.context.environment;
    if (
      !env.definitions.has("HostDomKinds@ProgramCode") &&
      !env.replacedDefinitions.has("HostDomKinds@ProgramCode")
    ) {
      domTablesCache = null;
      recordDomTables(cacheKey, null);
      return null;
    }
    const fromStored = readDomTablesFromStored();
    if (fromStored !== undefined) {
      domTablesCache = fromStored;
      recordDomTables(cacheKey, fromStored);
      return fromStored;
    }
    const kindsVal = getFunction(callTla(program, "HostDomKinds@ProgramCode", []));
    const membersVal = getFunction(callTla(program, "HostDomMembers@ProgramCode", []));
    const optionalVal = callTla(program, "HostDomOptional@ProgramCode", []);
    const kinds = new Map<string, string[]>();
    for (let index = 0; index < kindsVal.domain.length; index++) {
      const key = unitsToString(kindsVal.domain[index]);
      const ownersVal = kindsVal.range[index];
      const owners: string[] = [];
      if (typeof ownersVal === "object" && ownersVal.kind === "Set") {
        for (let ownerIdx = 0; ownerIdx < ownersVal.elements.length; ownerIdx++) {
          owners.push(getString(ownersVal.elements[ownerIdx]));
        }
      }
      kinds.set(key, owners);
    }
    const members = new Map<string, Set<string>>();
    for (let index = 0; index < membersVal.domain.length; index++) {
      const owner = getString(membersVal.domain[index]);
      const setVal = membersVal.range[index];
      const names = new Set<string>();
      if (typeof setVal === "object" && setVal.kind === "Set") {
        for (let nameIdx = 0; nameIdx < setVal.elements.length; nameIdx++) {
          names.add(unitsToString(setVal.elements[nameIdx]));
        }
      }
      members.set(owner, names);
    }
    const optional = new Set<string>();
    if (typeof optionalVal === "object" && optionalVal.kind === "Set") {
      for (let index = 0; index < optionalVal.elements.length; index++) {
        optional.add(unitsToString(optionalVal.elements[index]));
      }
    }
    const initials = new Set<number>();
    for (const memberSet of members.values()) {
      for (const member of memberSet) {
        if (member.length > 0) initials.add(member.charCodeAt(0));
      }
    }
    domTablesCache = { kinds, members, optional, initials };
    recordDomTables(cacheKey, domTablesCache);
    return domTablesCache;
  };
  const domOwnText = (object: NObj, key: string): string | undefined => {
    const descriptor = heap().getOwn(object.id, key);
    return descriptor !== undefined && isData(descriptor) && typeof descriptor.value === "string"
      ? descriptor.value
      : undefined;
  };
  const hasDomOwners = (
    kind: NativeValue,
    receiver: NativeValue,
    key: NativeValue,
  ): "empty" | "nonOptional" | "stop" | undefined => {
    if (typeof key !== "string") {
      if (!isRandomStringKey(key)) return "empty";
      const tables = getDomTables();
      if (tables === null) return "empty";
      const parts = getList(getFieldOf(key, FIELDS.parts));
      if (parts.length > 0) {
        const lead = getField(parts[0], FIELDS.units);
        if (lead !== undefined) {
          const leadUnits = getList(lead);
          if (
            leadUnits.length > 0 &&
            typeof leadUnits[0] === "number" &&
            !tables.initials.has(leadUnits[0])
          ) {
            return "empty";
          }
        }
      }
      return undefined;
    }
    const tables = getDomTables();
    if (tables === null) return "empty";
    if (typeof kind !== "string") return undefined;
    let kindKey: string;
    let fallbackKey: string;
    if (kind !== "node") {
      kindKey = kind;
      fallbackKey = "";
    } else if (receiver instanceof NObj && heap().getClass(receiver.id) !== "proxy") {
      const namespace = domOwnText(receiver, "namespaceURI");
      const local = domOwnText(receiver, "localName");
      const name = domOwnText(receiver, "nodeName");
      if (namespace !== undefined && local !== undefined) {
        kindKey = `${namespace} ${local}`;
        fallbackKey = namespace;
      } else if (namespace === undefined && name !== undefined) {
        kindKey = name;
        fallbackKey = "";
      } else {
        kindKey = "#node";
        fallbackKey = "";
      }
    } else {
      kindKey = "#node";
      fallbackKey = "";
    }
    const owners =
      tables.kinds.get(kindKey) ?? tables.kinds.get(fallbackKey) ?? tables.kinds.get("");
    if (owners === undefined || owners.length === 0) return "empty";
    let isMatched = false;
    for (let index = 0; index < owners.length; index++) {
      if (tables.members.get(owners[index])?.has(key) === true) {
        isMatched = true;
        break;
      }
    }
    if (!isMatched) return "empty";
    return !tables.optional.has(key) ? "nonOptional" : "stop";
  };
  const isEmptyDomProxyForRandom = (
    proxyObj: NObj,
    trapName: "get" | "set",
    receiver: NObj,
    key: Value,
  ): boolean => {
    if (!isProgramCallBuiltin) return false;
    const proxySlots = heap().getSlots(proxyObj.id);
    const handler = fromTla(getFieldOf(proxySlots, FIELDS.handler));
    const target = fromTla(getFieldOf(proxySlots, FIELDS.target));
    if (!(handler instanceof NObj) || !(target instanceof NObj)) return false;
    if (heap().getClass(handler.id) !== "ordinary" || heap().getProto(handler.id) !== null) {
      return false;
    }
    const trap = heap().getOwn(handler.id, trapName);
    if (trap === undefined || !isData(trap) || !(trap.value instanceof NObj)) return false;
    const trapFn = trap.value;
    if (heap().getClass(trapFn.id) !== "builtin") return false;
    const trapSlots = heap().getSlots(trapFn.id);
    if (
      !valuesEqual(getFieldOf(trapSlots, FIELDS.id), trapName === "get" ? DOM_GET_ID : DOM_SET_ID)
    ) {
      return false;
    }
    const kind = fromTla(getFieldOf(trapSlots, FIELDS.data));
    if (hasDomOwners(kind, receiver, key) !== "empty") return false;
    const targetClass = heap().getClass(target.id);
    if (
      GET_EXOTIC.has(targetClass) ||
      targetClass === "error" ||
      heap().getProto(target.id) !== null
    ) {
      return false;
    }
    return heap().getOwnRandom(target.id, key) === undefined;
  };
  const readPureDenseArray = (list: NativeValue): NativeValue[] | undefined => {
    if (!(list instanceof NObj) || heap().getClass(list.id) !== "array") return undefined;
    const lengthDesc = heap().getOwn(list.id, "length");
    if (
      lengthDesc === undefined ||
      !isData(lengthDesc) ||
      typeof lengthDesc.value !== "number" ||
      !Number.isInteger(lengthDesc.value) ||
      lengthDesc.value < 0 ||
      lengthDesc.value > CREATE_LIST_FROM_ARRAY_LIKE_LIMIT
    ) {
      return undefined;
    }
    const length = lengthDesc.value;
    const values: NativeValue[] = Array.from({ length });
    for (let index = 0; index < length; index++) {
      const own = heap().getOwn(list.id, String(index));
      if (own === undefined || !isData(own)) return undefined;
      values[index] = own.value;
    }
    return values;
  };
  const runModuleBuiltin = (
    method: string,
    func: NObj,
    thisValue: NativeValue,
    args: NativeValue[],
    newTarget: NativeValue,
  ): Result | typeof NONE => {
    const first = args.length > 0 ? args[0] : undefined;
    const second = args.length > 1 ? args[1] : undefined;
    const third = args.length > 2 ? args[2] : undefined;
    const fourth = args.length > 3 ? args[3] : undefined;
    if (method === "asyncResourceGet") {
      if (second === "runInAsyncScope") {
        return fromTla(getFieldOf(getFieldOf(heap().getSlots(func.id), FIELDS.data), FIELDS.run));
      }
      if (second === "emitDestroy") {
        return fromTla(
          getFieldOf(getFieldOf(heap().getSlots(func.id), FIELDS.data), FIELDS.destroy),
        );
      }
      return NONE;
    }
    if (method === "asyncRun" || method === "asyncDestroy") {
      const list = readPureDenseArray(third);
      if (
        list === undefined ||
        !(second instanceof NObj) ||
        heap().getClass(second.id) !== "proxy"
      ) {
        return NONE;
      }
      const target = fromTla(getFieldOf(heap().getSlots(second.id), FIELDS.target));
      if (
        !(target instanceof NObj) ||
        getField(heap().getSlots(target.id), FIELD_ASYNC_RESOURCE) === undefined
      ) {
        return NONE;
      }
      if (method === "asyncDestroy") return second;
      const savedDesc = heap().getOwn(target.id, "contextFrame");
      if (savedDesc === undefined || !isData(savedDesc)) return NONE;
      const prevFrame = heap().getField(FIELDS.contextFrame);
      heap().setField("contextFrame", toTla(savedDesc.value));
      const fn = list.length > 0 ? list[0] : undefined;
      const callThis = list.length > 1 ? list[1] : undefined;
      const callArgs = list.length > 2 ? list.slice(2) : [];
      try {
        return callFunction(fn, callThis, callArgs);
      } finally {
        heap().setField("contextFrame", prevFrame);
      }
    }
    if (method === "asyncResourceClassGet") {
      return (second === "name" || second === "length") && first instanceof NObj
        ? getV(first, second, first)
        : NONE;
    }
    if (method === "asyncResourceConstruct") {
      const list = readPureDenseArray(second);
      if (
        list !== undefined &&
        first instanceof NObj &&
        third instanceof NObj &&
        heap().getClass(third.id) === "proxy"
      ) {
        const proxyTarget = fromTla(getFieldOf(heap().getSlots(third.id), FIELDS.target));
        if (proxyTarget instanceof NObj && proxyTarget.id === first.id) {
          return constructObjectAt(first, list, first, emptyTuple());
        }
      }
      return NONE;
    }
    if (method === "asyncResource") {
      if (
        !(newTarget instanceof NObj) ||
        newTarget.id !== func.id ||
        typeof first !== "string" ||
        (second !== undefined && !(second instanceof NObj))
      ) {
        return NONE;
      }
      if (second instanceof NObj) {
        const trigger = get(second, "triggerAsyncId");
        if (trigger === ABRUPT) return ABRUPT;
        if (trigger !== undefined) return NONE;
        const manual = get(second, "requireManualDestroy");
        if (manual === ABRUPT) return ABRUPT;
      }
      const instanceId = heap().allocObject(null, "ordinary", ASYNC_RESOURCE_SLOTS);
      const contextFrame = fromTla(heap().getField(FIELDS.contextFrame));
      heap().putOwn(instanceId, "contextFrame", dataDesc(contextFrame, true, true, true));
      const data = getFieldOf(heap().getSlots(func.id), FIELDS.data);
      return createStoppingProxy(heap().getRef(instanceId), "AsyncResource", [
        { trap: "get", method: "asyncResourceGet", data },
      ]);
    }
    if (method === "textEncode") return textEncode(thisValue, first);
    if (method === "hostGlobal") {
      return fromTla(getFieldOf(heap().getSlots(func.id), FIELDS.data));
    }
    if (method === "domGet") {
      const kind = fromTla(getFieldOf(heap().getSlots(func.id), FIELDS.data));
      if (first instanceof NObj && hasDomOwners(kind, third, second) === "empty") {
        return getV(first, second, third);
      }
      return NONE;
    }
    if (method === "domSet") {
      const kind = fromTla(getFieldOf(heap().getSlots(func.id), FIELDS.data));
      if (
        first instanceof NObj &&
        isKey(second) &&
        hasDomOwners(kind, fourth, second) === "empty"
      ) {
        return setV(first, second, third, fourth);
      }
      return NONE;
    }
    if (method === "domHas") {
      const kind = fromTla(getFieldOf(heap().getSlots(func.id), FIELDS.data));
      const status = hasDomOwners(kind, undefined, second);
      if (status === "empty" && first instanceof NObj && isKey(second)) {
        return hasProperty(first, second) ?? NONE;
      }
      if (status === "nonOptional" && kind !== "node") return true;
      return NONE;
    }
    if (method === "replaceableGet") {
      const cell = fromTla(getFieldOf(heap().getSlots(func.id), FIELDS.data));
      if (cell instanceof NObj) {
        return fromTla(getFieldOf(heap().getSlots(cell.id), FIELDS.value));
      }
      return NONE;
    }
    if (method === "replaceableSet") {
      const cell = fromTla(getFieldOf(heap().getSlots(func.id), FIELDS.data));
      const values = readPureDenseArray(third);
      if (cell instanceof NObj && values !== undefined) {
        const nextVal = values.length > 0 ? values[0] : undefined;
        heap().setSlots(
          cell.id,
          updateFunction(heap().getSlots(cell.id), ["value"], 0, () => toTla(nextVal)),
        );
        return undefined;
      }
      return NONE;
    }
    if (method === "queueMicrotask") {
      const values = readPureDenseArray(third);
      if (values !== undefined && values.length > 0 && isCallable(values[0])) {
        const jobs = getList(heap().getField(FIELDS.jobs));
        heap().setField(
          "jobs",
          createTuple([
            ...jobs,
            createRecord([
              ["kind", "microtask"],
              ["callback", toTla(values[0])],
              ["contextFrame", heap().getField(FIELDS.contextFrame)],
            ]),
          ]),
        );
        return undefined;
      }
      return NONE;
    }
    if (method === "hostMethodGet") {
      return (second === "name" || second === "length") && first instanceof NObj
        ? getV(first, second, first)
        : NONE;
    }
    if (method === "hostGet") {
      if (first instanceof NObj) {
        if (second === hasInstanceSymbol && isCallable(first)) {
          const fnProto = intrinsic("FunctionPrototype");
          return getV(fnProto, hasInstanceSymbol, fnProto);
        }
        if (second !== "name" && second !== "length" && isKey(second)) {
          const own = heap().getOwn(first.id, second);
          if (own !== undefined && isData(own)) return own.value;
        }
      }
      return NONE;
    }
    if (method === "processGet") {
      if (second === toStringTagSymbol) return "process";
      if (first instanceof NObj && typeof second === "string") {
        if (second === "getBuiltinModule" || second === "hrtime" || second === "exit") {
          return getV(first, second, first);
        }
        if (isHostProcessKnown()) {
          if (PROCESS_KEYS.has(second)) return getV(first, second, first);
          if (!VARYING_PROCESS_KEYS.has(second) && !getHostProcessKeys().has(second)) {
            return getV(first, second, first);
          }
        }
      }
      return NONE;
    }
    if (method === "performanceNow") {
      if (hasClockRead && second instanceof NObj && heap().getClass(second.id) === "proxy") {
        const data = fromTla(getFieldOf(heap().getSlots(func.id), FIELDS.data));
        const target = fromTla(getFieldOf(heap().getSlots(second.id), FIELDS.target));
        if (data instanceof NObj && target instanceof NObj && target.id === data.id) {
          return clockRead("perf");
        }
      }
      return NONE;
    }
    if (method === "asyncHooksGet") {
      return first instanceof NObj && (second === "AsyncResource" || second === "AsyncLocalStorage")
        ? getV(first, second, first)
        : NONE;
    }
    if (method === "getBuiltinModule") {
      const values = readPureDenseArray(third);
      if (values !== undefined) {
        const modName = values[0];
        if (modName === "node:process" || modName === "process") {
          return fromTla(getFieldOf(heap().getSlots(func.id), FIELDS.data));
        }
        if (modName === "tla-ts:dom") {
          const kindVal = toTla(values.length > 1 ? values[1] : undefined);
          const handlerId = heap().allocObject(
            null,
            "ordinary",
            registers.constants.makeNone([true]),
          );
          const domTraps: readonly (readonly [string, string])[] = [
            ["get", "domGet"],
            ["set", "domSet"],
            ["has", "domHas"],
          ];
          for (let i = 0; i < domTraps.length; i++) {
            const trapFn = createBuiltinObject(
              createTuple(["Module", domTraps[i][1]]),
              0,
              "",
              false,
              kindVal,
            );
            heap().putOwn(handlerId, domTraps[i][0], dataDesc(trapFn, true, true, true));
          }
          const handler = heap().getRef(handlerId);
          const objProto = intrinsic("ObjectPrototype");
          return heap().getRef(
            heap().allocObject(
              null,
              "proxy",
              createRecord([
                ["callable", false],
                ["constructor", false],
                ["handler", toTla(handler)],
                ["target", toTla(objProto)],
              ]),
            ),
          );
        }
        if (modName === "node:util" || modName === "util") {
          const existing = lookup(heap().getField(FIELDS.required), -1);
          if (existing !== undefined) {
            const modObj = fromTla(getFieldOf(existing, FIELDS.module));
            if (modObj instanceof NObj) return getV(modObj, "exports", modObj);
            return NONE;
          }
          const targetId = heap().allocObject(
            null,
            "ordinary",
            registers.constants.makeNone([true]),
          );
          const proxy = createStoppingProxy(heap().getRef(targetId), "util", [
            { trap: "get", method: "utilGet" },
          ]);
          const moduleId = heap().allocObject(
            intrinsic("ObjectPrototype"),
            "ordinary",
            registers.constants.makeNone([true]),
          );
          heap().putOwn(moduleId, "exports", dataDesc(proxy, true, true, true));
          const moduleRef = heap().getRef(moduleId);
          heap().setField(
            "required",
            combineFunctions(
              createFunction([
                [
                  -1,
                  createRecord([
                    ["module", toTla(moduleRef)],
                    ["loaded", true],
                  ]),
                ],
              ]),
              getFunction(heap().getField(FIELDS.required)),
            ),
          );
          return proxy;
        }
      }
      return NONE;
    }
    if (method === "hostConstruct") {
      if (first instanceof NObj && third instanceof NObj && heap().getClass(third.id) === "proxy") {
        const proxyTarget = fromTla(getFieldOf(heap().getSlots(third.id), FIELDS.target));
        const targetSlots = heap().getSlots(first.id);
        const tid = getField(targetSlots, FIELDS.id);
        if (
          proxyTarget instanceof NObj &&
          proxyTarget.id === first.id &&
          tid !== undefined &&
          valuesEqual(tid, createTuple(["Module", "hostQuietConstructor"]))
        ) {
          const list = readPureDenseArray(second);
          if (list !== undefined) {
            const nameUnits = getFieldOf(targetSlots, FIELDS.data);
            const name = unitsToString(nameUnits);
            if (name === "TextEncoder") {
              const instanceId = heap().allocObject(
                null,
                "ordinary",
                createRecord([["hostName", nameUnits]]),
              );
              const encode = createBuiltinObject(
                createTuple(["Module", "textEncode"]),
                0,
                "encode",
                false,
                registers.constants.empty,
              );
              return createStoppingProxy(heap().getRef(instanceId), "TextEncoder", [
                { trap: "get", method: "textEncoderGet", data: toTla(encode) },
              ]);
            }
            if (
              name === "ReadableStream" &&
              (list.length === 0 ||
                (list[0] === undefined && (list.length < 2 || list[1] === undefined)))
            ) {
              const instanceId = heap().allocObject(
                null,
                "ordinary",
                createRecord([["hostName", nameUnits]]),
              );
              const instanceRef = heap().getRef(instanceId);
              return heap().getRef(
                heap().allocObject(
                  null,
                  "proxy",
                  createRecord([
                    ["callable", false],
                    ["constructor", false],
                    ["handler", heap().getField(FIELDS.hostHandler)],
                    ["target", toTla(instanceRef)],
                  ]),
                ),
              );
            }
            if (name === "TextDecoder") {
              const label =
                list.length === 0 || list[0] === undefined
                  ? "utf-8"
                  : typeof list[0] === "string"
                    ? list[0]
                    : undefined;
              const opts = list.length > 1 ? list[1] : undefined;
              if (
                (label === "utf-8" ||
                  label === "utf8" ||
                  label === "unicode-1-1-utf-8" ||
                  label === "unicode11utf8" ||
                  label === "unicode20utf8" ||
                  label === "x-unicode20utf8") &&
                (opts === undefined || opts === null)
              ) {
                const instanceId = heap().allocObject(
                  null,
                  "ordinary",
                  createRecord([["hostName", nameUnits]]),
                );
                const instanceRef = heap().getRef(instanceId);
                return heap().getRef(
                  heap().allocObject(
                    null,
                    "proxy",
                    createRecord([
                      ["callable", false],
                      ["constructor", false],
                      ["handler", heap().getField(FIELDS.hostHandler)],
                      ["target", toTla(instanceRef)],
                    ]),
                  ),
                );
              }
            }
          }
        }
      }
      return NONE;
    }
    if (method === "utilGet") {
      if (second === "TextEncoder") {
        const own = heap().getOwn(intrinsic("GlobalObject").id, "TextEncoder");
        if (own !== undefined && isData(own) && own.value instanceof NObj) {
          const val = own.value;
          if (heap().getClass(val.id) === "proxy") {
            const target = fromTla(getFieldOf(heap().getSlots(val.id), FIELDS.target));
            if (target instanceof NObj) {
              const targetSlots = heap().getSlots(target.id);
              const tid = getField(targetSlots, FIELDS.id);
              if (
                tid !== undefined &&
                valuesEqual(tid, createTuple(["Module", "hostQuietConstructor"])) &&
                unitsToString(getFieldOf(targetSlots, FIELDS.data)) === "TextEncoder"
              ) {
                return val;
              }
            }
          }
        }
      }
      return NONE;
    }
    if (method === "consoleGet") {
      return first instanceof NObj && typeof second === "string" && CONSOLE_METHODS.has(second)
        ? getV(first, second, first)
        : NONE;
    }
    if (method === "performanceGet") {
      return first instanceof NObj && second === "now" ? getV(first, second, first) : NONE;
    }
    if (method === "navigatorGet") {
      return first instanceof NObj &&
        (typeof second !== "string" || !NAVIGATOR_STOP_KEYS.has(second))
        ? getV(first, second, third)
        : NONE;
    }
    if (method === "requireApply") {
      return isCallable(first) ? applyFunction(first, second, third) : NONE;
    }
    if (method === "moduleExportsGet") {
      return second === "exports" && first instanceof NObj ? getV(first, "exports", first) : NONE;
    }
    if (method === "moduleExportsSet") {
      if (second !== "exports" || !(first instanceof NObj)) return NONE;
      return setOrThrow(first, "exports", third) === ABRUPT ? ABRUPT : true;
    }
    if (method === "require") {
      if (typeof first !== "string" || NODE_BUILTINS.has(first)) return NONE;
      const referrer = getFieldOf(heap().getSlots(func.id), FIELDS.data);
      const referrerNode = callTla(program, moduleNodeKey, [referrer]);
      const targets = getFieldOf(referrerNode, FIELD_TARGETS);
      const targetId = lookup(targets, toCodeUnitSequence(first));
      if (targetId === undefined) return NONE;
      return requireCommonJsFile(targetId, referrer);
    }
    return NONE;
  };
  const runBuiltin = (
    builtin: string,
    method: string,
    thisValue: NativeValue,
    args: NativeValue[],
    newTarget: NativeValue,
  ): Result | typeof NONE => {
    const first = args.length > 0 ? args[0] : undefined;
    const second = args.length > 1 ? args[1] : undefined;
    if (method === "constructor") {
      return builtin === "Array"
        ? constructArray(args, newTarget)
        : construct(builtin, args, newTarget);
    }
    if (builtin === "JSON" && method === "parse") return parseJson(first, second);
    if (builtin === "JSON" && method === "stringify") {
      return stringifyJson(first, second, args.length > 2 ? args[2] : undefined);
    }
    if (builtin === "Math" && method === "random" && hasRandomCall) return randomCall();
    if (builtin === "Symbol" && method === "for" && typeof first === "string") {
      return symbolFor(first);
    }
    if ((builtin === "Map" || builtin === "Set") && method === "forEach") {
      return forEachCollection(builtin === "Map", thisValue, first, second);
    }
    if (COLLECTION_METHODS.get(builtin)?.has(method) === true) {
      return runCollectionMethod(builtin, method, thisValue, first, second);
    }
    if (builtin === "RegExp") return runRegExpMethod(method, thisValue, first, second);
    if (
      builtin === "String" &&
      method === "replace" &&
      typeof thisValue === "string" &&
      first instanceof NObj
    ) {
      const replacer = getChainData(first, replaceSymbol);
      if (
        replacer instanceof NObj &&
        heap().getClass(replacer.id) === "builtin" &&
        valuesEqual(getFieldOf(heap().getSlots(replacer.id), FIELDS.id), REGEXP_REPLACE)
      ) {
        return regExpReplace(first, thisValue, second);
      }
      if (replacer !== NONE && isCallable(replacer)) {
        return callFunction(replacer, first, [thisValue, second]);
      }
    }
    if (builtin === "ForInIterator" && method === "next") return forInIteratorNext(thisValue);
    if (builtin === "SetIterator" && method === "next") {
      return collectionIteratorNext(thisValue, false);
    }
    if (builtin === "MapIterator" && method === "next") {
      return collectionIteratorNext(thisValue, true);
    }
    if (builtin === "Set" && (method === "values" || method === "entries")) {
      return createCollectionIterator(false, method, thisValue);
    }
    if (builtin === "Map" && (method === "values" || method === "keys" || method === "entries")) {
      return createCollectionIterator(true, method, thisValue);
    }
    if (builtin === "Module" && method === "textEncode") return textEncode(thisValue, first);
    if (builtin === "Date") return runDateMethod(method, thisValue, args);
    if (
      builtin === "TypedArray" &&
      thisValue instanceof NObj &&
      heap().getClass(thisValue.id) === "typedArray"
    ) {
      if (method === "length") return typedArrays.getLength(thisValue.id) ?? NONE;
      if (method === "sort" && first === undefined && typedArrays.sort(thisValue.id))
        return thisValue;
      if (
        method === "fill" &&
        isPrimitive(first) &&
        second === undefined &&
        args[2] === undefined &&
        typedArrays.fill(thisValue.id, Number(first))
      )
        return thisValue;
    }
    if (builtin === "Function" && method === "call") {
      return isCallable(thisValue) ? callFunction(thisValue, first, args.slice(1)) : NONE;
    }
    if (builtin === "Function" && method === "apply" && isCallable(thisValue)) {
      return applyFunction(thisValue, first, second);
    }
    if (builtin === "Function" && method === "bind") {
      return bindFunction(thisValue, first, args.slice(1));
    }
    if (builtin === "Array" && method === "fill") {
      return fillArray(thisValue, first, second, args.length > 2 ? args[2] : undefined);
    }
    if (builtin === "Array" && method === "push") return pushArray(thisValue, args);
    if (builtin === "Array" && method === "pop") return popArray(thisValue);
    if (builtin === "Array" && method === "shift") return shiftArray(thisValue);
    if (builtin === "Array" && method === "join") return joinArray(thisValue, first);
    if (builtin === "Array" && method === "includes")
      return includesArray(thisValue, first, second);
    const primitive = runPrimitiveMethod(builtin, method, thisValue, args);
    if (primitive !== NONE) return primitive;
    if (builtin === "Object") {
      switch (method) {
        case "keys":
        case "values":
        case "entries":
          return hasOrdinaryKeys(first) ? getEnumerableProperties(first, method) : NONE;
        case "getOwnPropertyNames":
        case "getOwnPropertySymbols": {
          if (!hasOrdinaryKeys(first)) return NONE;
          const kind = method === "getOwnPropertyNames" ? "strings" : "symbols";
          return createArrayFromList(heap().getOwnKeys(first.id, kind));
        }
      }
      if (
        method === "getPrototypeOf" &&
        first instanceof NObj &&
        heap().getClass(first.id) !== "proxy"
      ) {
        return heap().getProto(first.id);
      }
      if (
        method === "create" &&
        ((first instanceof NObj && heap().getClass(first.id) !== "function") || first === null) &&
        second === undefined
      ) {
        return heap().getRef(
          heap().allocObject(first, "ordinary", registers.constants.makeNone([true])),
        );
      }
      if (method === "assign" && first instanceof NObj) return assignSources(first, args.slice(1));
      if (method === "is" && isPlain(first) && isPlain(second)) return Object.is(first, second);
      if (method === "setPrototypeOf") return setPrototypeOf(first, second);
      if (method === "getOwnPropertyDescriptor") return getOwnPropertyDescriptor(first, second);
      if (method === "defineProperty") return defineProperty(first, second, args[2]);
      if (method === "hasOwn" && first instanceof NObj) {
        const key = toKey(second);
        if (key === undefined) return NONE;
        const objectClass = heap().getClass(first.id);
        if (OWN_EXOTIC.has(objectClass) || objectClass === "error") return NONE;
        return heap().getOwn(first.id, key) !== undefined;
      }
      if (method === "hasOwnProperty" && thisValue instanceof NObj) {
        const key = toKey(first);
        if (key === undefined) return NONE;
        const objectClass = heap().getClass(thisValue.id);
        if (OWN_EXOTIC.has(objectClass) || objectClass === "error") return NONE;
        return heap().getOwn(thisValue.id, key) !== undefined;
      }
      return NONE;
    }
    if (
      builtin === "Array" &&
      (method === "every" || method === "some" || method === "forEach" || method === "find")
    ) {
      return visitArray(method, thisValue, first, second);
    }
    if (builtin === "Array" && method === "values" && thisValue instanceof NObj) {
      return heap().getRef(
        heap().allocObject(
          intrinsic("ArrayIteratorPrototype"),
          "arrayIterator",
          registers.constants.makeArrayIterator([
            toTla(thisValue),
            getFieldOf(numberToTla(0), FIELDS.value),
            "value",
            "suspended",
          ]),
        ),
      );
    }
    if (builtin === "ArrayIterator" && method === "next") return arrayIteratorNext(thisValue);
    if (builtin === "Array" && method === "map") return mapArray(thisValue, first, second);
    if (builtin === "Array" && method === "filter") return filterArray(thisValue, first, second);
    if (builtin === "Array" && method === "concat") return concatArray(thisValue, args);
    if (builtin === "Array" && method === "flatMap") return flatMapArray(thisValue, first, second);
    if (builtin === "Array" && method === "isArray") {
      if (!(first instanceof NObj)) return false;
      const objectClass = heap().getClass(first.id);
      return objectClass === "proxy" ? NONE : objectClass === "array";
    }
    if (builtin === "Array" && (method === "reduce" || method === "reduceRight")) {
      return reduceArray(method, thisValue, args);
    }
    if (builtin === "Array" && method === "sort") return sortArray(thisValue, first);
    if (builtin === "Array" && method === "from") {
      return arrayFrom(thisValue, first, second, args.length > 2 ? args[2] : undefined);
    }
    if (builtin === "Array" && (method === "slice" || method === "splice")) {
      return method === "slice"
        ? sliceArray(thisValue, first, second)
        : spliceArray(thisValue, args);
    }
    if (builtin === "Reflect" && method === "ownKeys") {
      return hasOrdinaryKeys(first) ? createArrayFromList(heap().getOwnKeys(first.id)) : NONE;
    }
    if (builtin === "Reflect" && method === "defineProperty") {
      const key = toKey(second);
      const descriptor = readDescriptor(args[2]);
      if (!(first instanceof NObj) || key === undefined || descriptor === undefined) return NONE;
      return defineOwnProperty(first, key, descriptor);
    }
    if (builtin !== "WeakMap" && builtin !== "WeakSet") return NONE;
    if (!(thisValue instanceof NObj) || !(first instanceof NObj)) return NONE;
    const isMap = builtin === "WeakMap";
    if (heap().getClass(thisValue.id) !== (isMap ? "weakMap" : "weakSet")) return NONE;
    const slots = heap().getSlots(thisValue.id);
    const field = isMap ? FIELDS.weakMapData : FIELDS.weakSetData;
    const data = getFieldOf(slots, field);
    const key = toTla(first);
    if (isMap) {
      const position = findRecordKey(data, key);
      const found =
        position === undefined
          ? lookup(data, key)
          : position === -1
            ? undefined
            : getFunction(data).range[position];
      if (method === "get") return found === undefined ? undefined : fromTla(found);
      if (method === "has") return found !== undefined;
      if (method !== "set") return NONE;
      const value = toTla(second);
      const written =
        position === -1
          ? insertRecordKey(slots, getFunction(data), key, value)
          : position !== undefined
            ? setFunctionValue(getFunction(data), position, value)
            : found === undefined
              ? combineFunctions(createFunction([[key, value]]), getFunction(data))
              : updateFunction(data, [key], 0, () => value);
      heap().setSlots(
        thisValue.id,
        updateFunction(slots, [field.name], 0, () => written),
      );
      return thisValue;
    }
    if (typeof data !== "object" || data.kind !== "Set") return NONE;
    const isMember = data.elements.some((element) => valuesEqual(element, key));
    if (method === "has") return isMember;
    if (method !== "add") return NONE;
    const written = isMember ? data : createSet([...data.elements, key]);
    heap().setSlots(
      thisValue.id,
      updateFunction(slots, [field.name], 0, () => written),
    );
    return thisValue;
  };
  const setWithOwn = (
    start: NObj,
    key: NKey,
    value: NativeValue,
    receiver: NativeValue,
    startOwn: NDesc | undefined,
  ): Result => {
    let current = start;
    let own = startOwn;
    for (;;) {
      if (own === undefined) {
        const proto = heap().getProto(current.id);
        if (!(proto instanceof NObj)) {
          own = dataDesc(undefined, true, true, true);
          continue;
        }
        if (GET_EXOTIC.has(heap().getClass(proto.id))) {
          return setV(proto, key, value, receiver);
        }
        current = proto;
        own = heap().getOwn(proto.id, key);
        continue;
      }
      if (isData(own)) {
        if (own.writable !== true) return false;
        if (!(receiver instanceof NObj)) return false;
        if (OWN_EXOTIC.has(heap().getClass(receiver.id))) break;
        const existing = heap().getOwn(receiver.id, key);
        if (existing === undefined)
          return defineOwnProperty(receiver, key, dataDesc(value, true, true, true));
        if (existing.get !== ABSENT || existing.set !== ABSENT || existing.writable !== true)
          return false;
        return defineOwnProperty(
          receiver,
          key,
          new NDesc(value, ABSENT, ABSENT, ABSENT, ABSENT, ABSENT),
        );
      }
      if (own.set === undefined || own.set === ABSENT) return false;
      return callFunction(own.set, receiver, [value]) === ABRUPT ? ABRUPT : true;
    }
    return crossing(
      "OrdinarySetWithOwnDescriptor",
      ["state", "n", "n", "n", "n", "n"],
      [STATE, current, key, value, receiver, own],
    );
  };
  const setV = (target: NObj, key: NKey, value: NativeValue, receiver: NativeValue): Result => {
    const objectClass = heap().getClass(target.id);
    if (!GET_EXOTIC.has(objectClass)) {
      return setWithOwn(target, key, value, receiver, heap().getOwn(target.id, key));
    }
    if (objectClass === "proxy") {
      const proxySlots = heap().getSlots(target.id);
      const handler = fromTla(getFieldOf(proxySlots, FIELDS.handler));
      const innerTarget = fromTla(getFieldOf(proxySlots, FIELDS.target));
      if (handler instanceof NObj && innerTarget instanceof NObj) {
        const targetClass = heap().getClass(innerTarget.id);
        if (!OWN_EXOTIC.has(targetClass) && targetClass !== "error") {
          const trap = getChainData(handler, "set");
          if (trap === undefined || trap === null) {
            return setV(innerTarget, key, value, receiver);
          }
          if (trap !== NONE && isCallable(trap)) {
            const result = callFunction(trap, handler, [innerTarget, key, value, receiver]);
            if (result === ABRUPT) return ABRUPT;
            if (!toBoolean(result)) return false;
            const targetDesc = heap().getOwn(innerTarget.id, key);
            if (
              targetDesc !== undefined &&
              targetDesc.configurable === false &&
              ((isData(targetDesc) &&
                targetDesc.writable === false &&
                !isSameNative(value, targetDesc.value)) ||
                (!isData(targetDesc) &&
                  (targetDesc.set === undefined || targetDesc.set === ABSENT)))
            ) {
              return crossing("ThrowTypeError", ["state"], [STATE]);
            }
            return true;
          }
        }
      }
    }
    if (
      objectClass === "typedArray" &&
      target === receiver &&
      typeof key === "string" &&
      isPrimitive(value) &&
      INDEX_KEY.test(key) &&
      typedArrays.write(target.id, Number(key), Number(value))
    ) {
      return true;
    }
    return crossing("SetV", ["state", "n", "n", "n", "n"], [STATE, target, key, value, receiver]);
  };
  const copyOwnProperties = (target: NObj, source: NObj, mode: "assign" | "spread"): Result => {
    const keys = heap().getOwnKeys(source.id);
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      const descriptor = heap().getOwn(source.id, key);
      if (descriptor?.enumerable !== true) continue;
      const value = checkFetched(isData(descriptor) ? descriptor.value : getV(source, key, source));
      if (value === ABRUPT) return ABRUPT;
      if (mode === "spread") {
        if (createDataPropertyOrThrow(target, key, value) === ABRUPT) return ABRUPT;
        continue;
      }
      if (setOrThrow(target, key, value) === ABRUPT) return ABRUPT;
    }
    return target;
  };
  const assignSources = (target: NObj, sources: NativeValue[]): Result => {
    for (let index = 0; index < sources.length; index++) {
      const source = sources[index];
      if (source === undefined || source === null) continue;
      if (!hasOrdinaryKeys(source)) {
        return crossing(
          "AssignSources",
          ["state", "n", "n"],
          [STATE, target, sources.slice(index)],
        );
      }
      if (copyOwnProperties(target, source, "assign") === ABRUPT) return ABRUPT;
    }
    return target;
  };
  const copyDataProperties = (target: NativeValue, source: NativeValue): Result => {
    if (source === undefined || source === null) return target;
    if (!(target instanceof NObj) || !hasOrdinaryKeys(source)) {
      return crossing("CopyDataProperties", ["state", "n", "n", "n"], [STATE, target, source, []]);
    }
    return copyOwnProperties(target, source, "spread");
  };

  const isConstructor = (value: NativeValue) =>
    value instanceof NObj &&
    CALLABLE.has(heap().getClass(value.id)) &&
    getField(heap().getSlots(value.id), FIELDS.constructor) === true;
  const constructObjectAt = (
    func: NObj,
    args: NativeValue,
    newTarget: NativeValue,
    site: Value,
  ): Result => {
    const objectClass = heap().getClass(func.id);
    if (objectClass === "bound") {
      const slots = heap().getSlots(func.id);
      const target = fromTla(getFieldOf(slots, FIELDS.target));
      if (!(target instanceof NObj)) {
        return crossing(
          "ConstructObjectAt",
          ["state", "n", "n", "n", "raw"],
          [STATE, func, args, newTarget, site],
        );
      }
      const boundArgs = toList(fromTla(getFieldOf(slots, FIELDS.args)));
      const callArgs = toList(args);
      const mergedArgs =
        boundArgs.length === 0
          ? callArgs
          : callArgs.length === 0
            ? boundArgs
            : [...boundArgs, ...callArgs];
      return constructObjectAt(target, mergedArgs, newTarget === func ? target : newTarget, site);
    }
    if (objectClass === "builtin") {
      const h = heap();
      const callers = h.getCallers();
      const frame = new NFrame(func, args, newTarget, site, callers, true);
      h.setCallers(frame);
      const prevRealmId = h.realmId;
      const funcRealmId = getFieldOf(h.getSlots(func.id), FIELDS.realm);
      if (funcRealmId !== prevRealmId) enterRealm(funcRealmId);
      const result = callBuiltin(frame);
      const afterHeap = heap();
      if (funcRealmId !== prevRealmId) enterRealm(prevRealmId);
      afterHeap.setCallers(callers);
      return result;
    }
    if (objectClass === "proxy") {
      if (isConstructor(func)) {
        const slots = heap().getSlots(func.id);
        const handler = fromTla(getFieldOf(slots, FIELDS.handler));
        const target = fromTla(getFieldOf(slots, FIELDS.target));
        if (handler instanceof NObj && target instanceof NObj) {
          const trap = getChainData(handler, "construct");
          if (trap === undefined || trap === null) {
            return constructObjectAt(target, args, newTarget, site);
          }
          if (trap !== NONE && isCallable(trap)) {
            const result = callFunction(trap, handler, [
              target,
              createArrayFromList(toList(args)),
              newTarget,
            ]);
            if (result === ABRUPT) return ABRUPT;
            if (!(result instanceof NObj)) return crossing("ThrowTypeError", ["state"], [STATE]);
            return result;
          }
        }
      }
      return crossing(
        "ConstructObjectAt",
        ["state", "n", "n", "n", "raw"],
        [STATE, func, args, newTarget, site],
      );
    }
    if (objectClass !== "function") {
      return crossing(
        "ConstructObjectAt",
        ["state", "n", "n", "n", "raw"],
        [STATE, func, args, newTarget, site],
      );
    }
    const callers = heap().getCallers();
    const realmId = heap().realmId;
    heap().setCallers(new NFrame(func, args, newTarget, site, callers, true));
    const result = ordinaryConstruct(func, toList(args), newTarget);
    enterRealm(realmId);
    heap().setCallers(callers);
    return result;
  };
  const getRealmIntrinsic = (func: NObj, name: string) => {
    const objectClass = heap().getClass(func.id);
    if (objectClass !== "builtin" && objectClass !== "function" && objectClass !== "wrapped") {
      throw new TlaStepEngineFallback("the realm of a bound function or a proxy");
    }
    const realms = heap().getField(FIELDS.realms);
    const id = getFieldOf(heap().getSlots(func.id), FIELDS.realm);
    const realm =
      typeof realms === "object" && realms.kind === "Function" && typeof id === "number"
        ? realms.range[id - 1]
        : undefined;
    if (realm === undefined) throw new TlaStepEngineFallback("a realm beyond the state's");
    return heap().getRef(getNumber(lookup(getFieldOf(realm, FIELDS.intrinsics), name)));
  };
  const ordinaryConstruct = (func: NObj, args: NativeValue[], newTarget: NativeValue): Result => {
    const slots = heap().getSlots(func.id);
    const isBase = getField(slots, FIELDS.ctorKind) === "base";
    let thisValue: NativeValue = EMPTY;
    if (isBase) {
      if (!(newTarget instanceof NObj)) {
        return crossing(
          "OrdinaryConstruct",
          ["state", "n", "n", "n"],
          [STATE, func, args, newTarget],
        );
      }
      const proto = get(newTarget, "prototype");
      if (proto === ABRUPT) return ABRUPT;
      const none =
        newTarget === func
          ? registers.constants.makeMadeBy([true, toTla(func)])
          : registers.constants.makeNone([true]);
      thisValue = heap().getRef(
        heap().allocObject(
          proto instanceof NObj ? proto : getRealmIntrinsic(newTarget, "ObjectPrototype"),
          "ordinary",
          none,
        ),
      );
    }
    const callerRealm = heap().realmId;
    const callers = heap().getCallers();
    enterRealm(getFieldOf(slots, FIELDS.realm));
    const environment = newFunctionEnvironment(func, slots, newTarget);
    const context = new NCtx(environment, environment, getFieldOf(slots, FIELDS.priv), func, null);
    if (isBase) {
      const mode = getFieldOf(slots, FIELDS.thisMode);
      if (mode === "strict") bindThis(environment, thisValue);
      else if (mode !== "lexical") throw new TlaStepEngineFallback("a sloppy constructor's this");
      const initialized = initializeInstanceElements(toObject(thisValue), func);
      if (initialized === ABRUPT) {
        enterRealm(callerRealm);
        heap().setCallers(callers);
        return ABRUPT;
      }
    }
    const result = runCode(
      natives,
      getNumber(getFieldOf(getFieldOf(slots, FIELDS.body), FIELDS.id)),
      func,
      context,
      args,
    );
    enterRealm(callerRealm);
    heap().setCallers(callers);
    if (result === ABRUPT) {
      const completion = heap().completion;
      if (completion.type === "tailcall") throw new TlaStepEngineFallback("a tail call");
      if (completion.type !== "return") return ABRUPT;
      if (completion.value instanceof NObj) return completion.value;
      if (isBase) return thisValue;
      if (completion.value !== undefined) return crossing("DerivedReturnError", ["state"], [STATE]);
    } else if (isBase) return thisValue;
    return getThisBinding(environment);
  };
  const newFunctionEnvironment = (func: NObj, slots: Value, newTarget: NativeValue) => {
    const constants = registers.constants;
    const environment = getNumber(getFieldOf(slots, FIELDS.env));
    return heap().allocEnvironment("function", environment, constants.functionEnvironment, [
      "function",
      environment,
      constants.undefinedValue,
      getFieldOf(slots, FIELDS.thisMode) === "lexical" ? "lexical" : "uninitialized",
      toTla(func),
      toTla(newTarget),
    ]);
  };
  const bindThis = (environment: number, value: NativeValue) => {
    heap().setEnvironmentField(environment, "this", toTla(value));
    heap().setEnvironmentField(environment, "thisStatus", "initialized");
  };
  const getThisBinding = (environment: number): Result =>
    heap().getEnvironmentField(environment, "thisStatus") === "uninitialized"
      ? crossing("GetThisBinding", ["state", "raw"], [STATE, environment])
      : fromTla(heap().getEnvironmentField(environment, "this"));
  const initializeInstanceElements = (target: NObj, constructor: NativeValue): Result => {
    const slots = heap().getSlots(getId(constructor));
    const methods = getField(slots, FIELDS.privateMethods);
    if (methods !== undefined && getList(methods).length > 0) {
      return crossing(
        "InitializeInstanceElements",
        ["state", "n", "n"],
        [STATE, target, constructor],
      );
    }
    const initializers = getField(slots, FIELDS.initializers);
    if (
      callInitializers(target, initializers === undefined ? [] : getInitializers(initializers)) ===
      ABRUPT
    ) {
      return ABRUPT;
    }
    const fields = getField(slots, FIELDS.fields);
    for (const field of fields === undefined ? [] : getList(fields)) {
      const key = fromTla(
        getFieldOf(
          field,
          getField(field, FIELDS.kind) === "accessor" ? FIELDS.storage : FIELDS.key,
        ),
      );
      if (!isKey(key) || getList(getFieldOf(field, FIELDS.initializers)).length > 0) {
        const result = crossing(
          "InitializeFieldOrAccessor",
          ["state", "n", "raw"],
          [STATE, target, field],
        );
        if (result === ABRUPT) return ABRUPT;
        continue;
      }
      const init = getFieldOf(field, FIELDS.init);
      const value = isEmptyModel(init) ? undefined : callFunction(fromTla(init), target, []);
      if (value === ABRUPT) return ABRUPT;
      if (createDataPropertyOrThrow(target, key, value) === ABRUPT) return ABRUPT;
      if (callInitializers(target, getInitializers(getFieldOf(field, FIELDS.extra))) === ABRUPT)
        return ABRUPT;
    }
    return EMPTY;
  };
  const getInitializers = (list: Value): NativeValue[] =>
    isEmptyModel(list)
      ? []
      : toList(fromTla(getFieldOf(heap().getSlots(getId(fromTla(list))), FIELDS.initializers)));
  const callInitializers = (receiver: NativeValue, functions: NativeValue[]): Result => {
    for (const func of functions) if (callFunction(func, receiver, []) === ABRUPT) return ABRUPT;
    return EMPTY;
  };
  const callFunction = (func: NativeValue, thisValue: NativeValue, args: NativeValue[]): Result => {
    const objectClass = isCallable(func) ? heap().getClass(toObject(func).id) : "";
    return objectClass === "function" ||
      objectClass === "builtin" ||
      objectClass === "bound" ||
      objectClass === "proxy"
      ? callObjectAt(toObject(func), thisValue, args, emptyTuple())
      : crossing("Call", ["state", "n", "n", "n"], [STATE, func, thisValue, args]);
  };
  const applyFunction = (
    func: NativeValue,
    thisValue: NativeValue,
    list: NativeValue,
  ): Result | typeof NONE => {
    if (list === undefined || list === null) return callFunction(func, thisValue, []);
    if (!(list instanceof NObj)) return NONE;
    const listClass = heap().getClass(list.id);
    if (listClass !== "ordinary" && listClass !== "array") return NONE;
    const length = heap().getOwn(list.id, "length");
    if (
      length === undefined ||
      !isData(length) ||
      typeof length.value !== "number" ||
      !Number.isInteger(length.value) ||
      length.value < 0 ||
      length.value > CREATE_LIST_FROM_ARRAY_LIKE_LIMIT
    ) {
      return NONE;
    }
    const values: NativeValue[] = Array.from({ length: length.value });
    for (let index = 0; index < values.length; index++) {
      const value = checkFetched(getV(list, String(index), list));
      if (value === ABRUPT) return ABRUPT;
      values[index] = value;
    }
    return callFunction(func, thisValue, values);
  };
  define(
    "NewNamedAt",
    ["raw", "n", "result", "raw"],
    "result",
    (site: Value, constructor: NativeValue, result: Result, text: Value) => {
      if (result === ABRUPT) return ABRUPT;
      if (!isConstructor(constructor)) {
        return crossing(
          "NewNamedAt",
          ["raw", "n", "result", "raw"],
          [site, constructor, result, text],
        );
      }
      return constructObjectAt(toObject(constructor), result, constructor, site);
    },
  );
  define(
    "SuperCallAt",
    ["raw", "raw", "n", "n", "result"],
    "result",
    (site: Value, thisEnv: Value, func: NativeValue, newTarget: NativeValue, result: Result) => {
      if (result === ABRUPT) return ABRUPT;
      if (!isConstructor(func)) {
        return crossing(
          "SuperCallAt",
          ["raw", "raw", "n", "n", "result"],
          [site, thisEnv, func, newTarget, result],
        );
      }
      const made = constructObjectAt(toObject(func), result, newTarget, site);
      if (made === ABRUPT) return ABRUPT;
      const environment = getNumber(thisEnv);
      if (heap().getEnvironmentField(environment, "thisStatus") === "initialized") {
        return crossing("BindThisValue", ["state", "raw", "n"], [STATE, environment, made]);
      }
      bindThis(environment, made);
      const initialized = initializeInstanceElements(
        toObject(made),
        fromTla(heap().getEnvironmentField(environment, "fn")),
      );
      return initialized === ABRUPT ? ABRUPT : made;
    },
  );

  const visitArray = (
    method: string,
    target: NativeValue,
    callback: NativeValue,
    thisArg: NativeValue,
  ): Result | typeof NONE => {
    if (
      !(target instanceof NObj) ||
      heap().getClass(target.id) !== "array" ||
      !isCallable(callback)
    ) {
      return NONE;
    }
    for (
      let current: NativeValue = target;
      current instanceof NObj;
      current = heap().getProto(current.id)
    ) {
      const objectClass = heap().getClass(current.id);
      if (GET_EXOTIC.has(objectClass) || objectClass === "error") return NONE;
    }
    const length = heap().getOwn(target.id, "length");
    if (length === undefined || !isData(length) || typeof length.value !== "number") return NONE;
    for (let index = 0; index < length.value; index++) {
      const key = String(index);
      if (method !== "find" && !hasIndex(target, key)) continue;
      const value = checkFetched(getV(target, key, target));
      if (value === ABRUPT) return ABRUPT;
      const result = callFunction(callback, thisArg, [value, index, target]);
      if (result === ABRUPT) return ABRUPT;
      if (method === "every" && !toBoolean(result)) return false;
      if ((method === "some" || method === "find") && toBoolean(result)) {
        return method === "some" ? true : value;
      }
    }
    return method === "every" ? true : method === "some" ? false : undefined;
  };
  const intrinsic = (name: string) =>
    heap().getRef(getNumber(lookup(heap().getField(FIELDS.realm), name)));
  const arrayIteratorResume = (target: NativeValue): IteratorStep | typeof NONE | typeof ABRUPT => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== "arrayIterator") return NONE;
    const slots = heap().getSlots(target.id);
    const kind = getField(slots, FIELDS.kind);
    if (getField(slots, FIELDS.state) === "completed") return { value: undefined, isDone: true };
    const iterated = fromTla(getFieldOf(slots, FIELDS.iterated));
    if (kind !== "value" && kind !== "key") return NONE;
    if (!(iterated instanceof NObj && heap().getClass(iterated.id) === "array")) return NONE;
    const length = heap().getOwn(iterated.id, "length");
    const next = numberFromTla(getFieldOf(slots, FIELDS.next));
    if (length === undefined || !isData(length) || typeof length.value !== "number") return NONE;
    if (next >= length.value) {
      heap().setSlots(
        target.id,
        updateFunction(slots, ["state"], 0, () => "completed"),
      );
      return { value: undefined, isDone: true };
    }
    heap().setSlots(
      target.id,
      updateFunction(slots, ["next"], 0, () => getFieldOf(numberToTla(next + 1), FIELDS.value)),
    );
    if (kind === "key") return { value: next, isDone: false };
    const found = checkFetched(getV(iterated, String(next), iterated));
    return found === ABRUPT ? ABRUPT : { value: found, isDone: false };
  };
  const arrayIteratorNext = (target: NativeValue): Result | typeof NONE => {
    const resumed = arrayIteratorResume(target);
    if (resumed === NONE || resumed === ABRUPT) return resumed;
    const result = heap().allocObject(
      intrinsic("ObjectPrototype"),
      "ordinary",
      registers.constants.makeNone([true]),
    );
    heap().putOwn(result, "value", dataDesc(resumed.value, true, true, true));
    heap().putOwn(result, "done", dataDesc(resumed.isDone, true, true, true));
    return heap().getRef(result);
  };
  define(
    "IteratorToList",
    ["state", "raw", "n"],
    "result",
    (_state: unknown, iteratorRecord: Value, acc: NativeValue) => {
      const items = toList(acc).slice();
      if (getField(iteratorRecord, FIELDS.kind) === "list") {
        const rest = getList(getFieldOf(iteratorRecord, FIELDS.list));
        for (let index = 0; index < rest.length; index++) items.push(fromTla(rest[index]));
        return items;
      }
      for (;;) {
        const stepped = stepIterator(iteratorRecord);
        if (stepped === NONE) {
          return crossing(
            "IteratorToList",
            ["state", "raw", "raw"],
            [STATE, iteratorRecord, createTuple(items.map(toTla))],
          );
        }
        if (stepped === ABRUPT) return ABRUPT;
        if (stepped.isDone) return items;
        items.push(stepped.value);
      }
    },
  );
  define(
    "SpreadIntoArray",
    ["state", "n", "raw", "raw"],
    "result",
    (_state: unknown, array: NativeValue, iterator: Value, start: Value) => {
      for (let index = getNumber(start); ; index++) {
        const stepped = stepIterator(iterator);
        if (stepped === NONE) {
          return crossing(
            "SpreadIntoArray",
            ["state", "n", "raw", "raw"],
            [STATE, array, iterator, index],
          );
        }
        if (stepped === ABRUPT) return ABRUPT;
        if (stepped.isDone) return new Raw(index);
        if (createDataPropertyOrThrow(array, String(index), stepped.value) === ABRUPT) {
          return ABRUPT;
        }
      }
    },
  );
  const getOrdinaryLength = (target: NativeValue) => {
    if (!(target instanceof NObj) || heap().getClass(target.id) !== "array") return undefined;
    for (
      let current: NativeValue = target;
      current instanceof NObj;
      current = heap().getProto(current.id)
    ) {
      const objectClass = heap().getClass(current.id);
      if (GET_EXOTIC.has(objectClass) || objectClass === "error") return undefined;
    }
    const length = heap().getOwn(target.id, "length");
    return length !== undefined && isData(length) && typeof length.value === "number"
      ? length.value
      : undefined;
  };
  const getChainData = (target: NObj, key: NKey): NativeValue | typeof NONE => {
    const h = heap();
    const own = h.findOrdinaryProperty(target, key);
    if (own !== undefined) return isData(own) ? own.value : NONE;
    return h.resolvedObj === undefined ? undefined : NONE;
  };
  const hasNoReturnMethod = (iteratorRecord: Value) => {
    const iterator = fromTla(getFieldOf(iteratorRecord, FIELDS.iterator));
    const method = iterator instanceof NObj ? getChainData(iterator, "return") : NONE;
    return method === undefined || method === null;
  };
  const arraySpeciesCreate = (target: NObj, length: number): NObj | typeof NONE => {
    const array = intrinsic("Array");
    if (getChainData(target, "constructor") !== array) return NONE;
    const slots = heap().getSlots(array.id);
    if (getField(slots, FIELDS.realm) !== heap().realmId) return NONE;
    const species = heap().getOwn(array.id, speciesSymbol);
    const getter = species === undefined ? undefined : species.get;
    if (
      !(getter instanceof NObj) ||
      heap().getClass(getter.id) !== "builtin" ||
      !valuesEqual(getFieldOf(heap().getSlots(getter.id), FIELDS.id), ARRAY_SPECIES)
    ) {
      return NONE;
    }
    const prototype = heap().getOwn(array.id, "prototype");
    if (prototype === undefined || !isData(prototype) || !(prototype.value instanceof NObj)) {
      return NONE;
    }
    const id = heap().allocObject(prototype.value, "array", registers.constants.makeNone([true]));
    heap().putOwn(id, "length", dataDesc(length, true, false, false));
    return heap().getRef(id);
  };
  const flatMapArray = (
    target: NativeValue,
    callback: NativeValue,
    thisArg: NativeValue,
  ): Result | typeof NONE => {
    const length = getOrdinaryLength(target);
    if (length === undefined || !isCallable(callback)) return NONE;
    const made = arraySpeciesCreate(toObject(target), 0);
    if (made === NONE) return NONE;
    let targetIndex = 0;
    for (let index = 0; index < length; index++) {
      const key = String(index);
      if (!hasIndex(toObject(target), key)) continue;
      const value = checkFetched(getV(toObject(target), key, target));
      if (value === ABRUPT) return ABRUPT;
      const mapped = callFunction(callback, thisArg, [value, index, target]);
      if (mapped === ABRUPT) return ABRUPT;
      if (mapped instanceof NObj && heap().getClass(mapped.id) === "array") {
        const innerLength = getOrdinaryLength(mapped);
        if (innerLength === undefined)
          throw new TlaStepEngineFallback("flatMap inner array length");
        for (let innerIndex = 0; innerIndex < innerLength; innerIndex++) {
          const innerKey = String(innerIndex);
          if (!hasIndex(mapped, innerKey)) continue;
          const innerValue = checkFetched(getV(mapped, innerKey, mapped));
          if (innerValue === ABRUPT) return ABRUPT;
          if (createDataPropertyOrThrow(made, String(targetIndex++), innerValue) === ABRUPT) {
            return ABRUPT;
          }
        }
      } else if (mapped instanceof NObj && heap().getClass(mapped.id) === "proxy") {
        throw new TlaStepEngineFallback("flatMap returned a proxy");
      } else if (createDataPropertyOrThrow(made, String(targetIndex++), mapped) === ABRUPT) {
        return ABRUPT;
      }
    }
    return made;
  };
  const mapArray = (
    target: NativeValue,
    callback: NativeValue,
    thisArg: NativeValue,
  ): Result | typeof NONE => {
    const length = getOrdinaryLength(target);
    if (length === undefined || !isCallable(callback)) return NONE;
    const made = arraySpeciesCreate(toObject(target), length);
    if (made === NONE) return NONE;
    for (let index = 0; index < length; index++) {
      const key = String(index);
      if (!hasIndex(toObject(target), key)) continue;
      const value = checkFetched(getV(toObject(target), key, target));
      if (value === ABRUPT) return ABRUPT;
      const result = callFunction(callback, thisArg, [value, index, target]);
      if (result === ABRUPT) return ABRUPT;
      if (createDataPropertyOrThrow(made, key, result) === ABRUPT) return ABRUPT;
    }
    return made;
  };
  const filterArray = (
    target: NativeValue,
    callback: NativeValue,
    thisArg: NativeValue,
  ): Result | typeof NONE => {
    const length = getOrdinaryLength(target);
    if (length === undefined || !isCallable(callback)) return NONE;
    const made = arraySpeciesCreate(toObject(target), 0);
    if (made === NONE) return NONE;
    let to = 0;
    for (let index = 0; index < length; index++) {
      const key = String(index);
      if (!hasIndex(toObject(target), key)) continue;
      const value = checkFetched(getV(toObject(target), key, target));
      if (value === ABRUPT) return ABRUPT;
      const selected = callFunction(callback, thisArg, [value, index, target]);
      if (selected === ABRUPT) return ABRUPT;
      if (toBoolean(selected)) {
        if (createDataPropertyOrThrow(made, String(to++), value) === ABRUPT) return ABRUPT;
      }
    }
    return made;
  };
  const getSpreadLength = (item: NObj): number | false | typeof NONE => {
    const spreadable = getChainData(item, isConcatSpreadableSymbol);
    if (spreadable === NONE) return NONE;
    const objectClass = heap().getClass(item.id);
    if (spreadable === undefined && objectClass === "proxy") return NONE;
    if (spreadable === undefined ? objectClass !== "array" : !toBoolean(spreadable)) return false;
    return getOrdinaryLength(item) ?? NONE;
  };
  const concatArray = (target: NativeValue, args: NativeValue[]): Result | typeof NONE => {
    if (!(target instanceof NObj)) return NONE;
    const items: NativeValue[] = [target, ...args];
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (item instanceof NObj && getSpreadLength(item) === NONE) return NONE;
    }
    const made = arraySpeciesCreate(target, 0);
    if (made === NONE) return NONE;
    let outIndex = 0;
    for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
      const item = items[itemIndex];
      const length = item instanceof NObj ? getSpreadLength(item) : false;
      if (length === NONE)
        throw new TlaStepEngineFallback("a concat item went exotic during the copy");
      if (length !== false && item instanceof NObj) {
        for (let index = 0; index < length; index++) {
          const key = String(index);
          if (!hasIndex(item, key)) continue;
          const value = checkFetched(getV(item, key, item));
          if (value === ABRUPT) return ABRUPT;
          if (createDataPropertyOrThrow(made, String(outIndex + index), value) === ABRUPT) {
            return ABRUPT;
          }
        }
        outIndex += length;
      } else if (createDataPropertyOrThrow(made, String(outIndex++), item) === ABRUPT) {
        return ABRUPT;
      }
    }
    return setOrThrow(made, "length", outIndex) === ABRUPT ? ABRUPT : made;
  };
  const fillArray = (
    target: NativeValue,
    value: NativeValue,
    start: NativeValue,
    end: NativeValue,
  ): Result | typeof NONE => {
    const length = getOrdinaryLength(target);
    if (length === undefined || !isOptionalNumber(start) || !isOptionalNumber(end)) return NONE;
    const array = toObject(target);
    let index = getRelativeIndex(start, length, 0);
    const final = getRelativeIndex(end, length, length);
    const element = dataDesc(value, true, true, true);
    for (; index < final; index++) {
      const key = String(index);
      const own = heap().getOwn(array.id, key);
      if (own === undefined) {
        if (!heap().isExtensible(array.id) || hasOrdinaryProperty(array, key) !== false) break;
      } else if (own.writable !== true || own.enumerable !== true || own.configurable !== true) {
        break;
      }
      heap().putOwn(array.id, key, element);
    }
    for (; index < final; index++) {
      if (setOrThrow(array, String(index), value) === ABRUPT) return ABRUPT;
    }
    return array;
  };
  const sliceArray = (
    target: NativeValue,
    start: NativeValue,
    end: NativeValue,
  ): Result | typeof NONE => {
    const length = getOrdinaryLength(target);
    if (length === undefined || !isOptionalNumber(start) || !isOptionalNumber(end)) return NONE;
    const first = getRelativeIndex(start, length, 0);
    const final = getRelativeIndex(end, length, length);
    const count = Math.max(final - first, 0);
    const made = arraySpeciesCreate(toObject(target), count);
    if (made === NONE) return NONE;
    for (let index = first; index < final; index++) {
      const key = String(index);
      if (!hasIndex(toObject(target), key)) continue;
      const value = checkFetched(getV(toObject(target), key, target));
      if (value === ABRUPT) return ABRUPT;
      if (createDataPropertyOrThrow(made, String(index - first), value) === ABRUPT) {
        return ABRUPT;
      }
    }
    heap().putOwn(made.id, "length", dataDesc(count, true, false, false));
    return made;
  };
  const hasIndex = (target: NObj, key: string) => {
    const isPresent = hasOrdinaryProperty(target, key);
    if (isPresent === undefined)
      throw new TlaStepEngineFallback("an array whose prototype went exotic");
    return isPresent;
  };
  const moveIndex = (target: NObj, source: number, destination: number): Result => {
    const sourceKey = String(source);
    const destinationKey = String(destination);
    if (!hasIndex(target, sourceKey)) {
      return dropIndex(target.id, destination)
        ? true
        : crossing("ThrowTypeError", ["state"], [STATE]);
    }
    const value = checkFetched(getV(target, sourceKey, target));
    if (value === ABRUPT) return ABRUPT;
    return setOrThrow(target, destinationKey, value);
  };
  const spliceArray = (target: NativeValue, args: NativeValue[]): Result | typeof NONE => {
    const length = getOrdinaryLength(target);
    const start = args.length > 0 ? args[0] : undefined;
    const count = args.length > 1 ? args[1] : undefined;
    if (length === undefined || !isOptionalNumber(start) || !isOptionalNumber(count)) return NONE;
    const first = getRelativeIndex(start, length, 0);
    const itemCount = Math.max(args.length - 2, 0);
    const deleteCount =
      args.length === 0
        ? 0
        : args.length === 1
          ? length - first
          : Math.min(
              Math.max(count === undefined ? 0 : Math.trunc(getNumber(count)) || 0, 0),
              length - first,
            );
    const newLength = length - deleteCount + itemCount;
    const array = toObject(target);
    const made = arraySpeciesCreate(array, deleteCount);
    if (made === NONE) return NONE;
    for (let index = first; index < first + deleteCount; index++) {
      const key = String(index);
      if (!hasIndex(array, key)) continue;
      const value = checkFetched(getV(array, key, target));
      if (value === ABRUPT) return ABRUPT;
      if (createDataPropertyOrThrow(made, String(index - first), value) === ABRUPT) return ABRUPT;
    }
    heap().putOwn(made.id, "length", dataDesc(deleteCount, true, false, false));
    const moveCount = length - deleteCount - first;
    if (itemCount < deleteCount) {
      for (let index = 0; index < moveCount; index++) {
        const moved = moveIndex(array, first + deleteCount + index, first + itemCount + index);
        if (moved !== true) return moved;
      }
      for (let index = length - 1; index >= newLength; index--) {
        if (!dropIndex(array.id, index)) return crossing("ThrowTypeError", ["state"], [STATE]);
      }
    } else if (deleteCount < itemCount) {
      for (let index = 0; index < moveCount; index++) {
        const moved = moveIndex(array, length - 1 - index, newLength - 1 - index);
        if (moved !== true) return moved;
      }
    }
    for (let index = 0; index < itemCount; index++) {
      if (setOrThrow(array, String(first + index), args[index + 2]) === ABRUPT) return ABRUPT;
    }
    return setLength(array, newLength, made);
  };
  const getStackTraceLimit = (): Value | typeof NONE => {
    let current: NativeValue = intrinsic("Error");
    while (current instanceof NObj) {
      if (heap().getClass(current.id) === "proxy") return -1;
      const own = heap().getOwn(current.id, "stackTraceLimit");
      if (own !== undefined) {
        if (!isData(own)) return -1;
        if (typeof own.value !== "number") return isPlain(own.value) ? -1 : NONE;
        const limit = Math.trunc(own.value) || 0;
        return limit >= 2_147_483_647 ? 2_147_483_647 : limit < 0 ? 0 : limit;
      }
      current = heap().getProto(current.id);
    }
    return callTla(program, stackTraceLimitKey, [1]);
  };
  const constructError = (
    func: NObj,
    args: NativeValue[],
    newTarget: NativeValue,
  ): Result | typeof NONE => {
    const target = newTarget === undefined ? func : newTarget;
    const message = args.length > 0 ? args[0] : undefined;
    const options = args.length > 1 ? args[1] : undefined;
    if (
      !(target instanceof NObj) ||
      !(
        message === undefined ||
        message === null ||
        typeof message === "string" ||
        typeof message === "number" ||
        typeof message === "boolean"
      )
    ) {
      return NONE;
    }
    const hasCause = options instanceof NObj ? hasOrdinaryProperty(options, "cause") : false;
    const ownCause =
      hasCause === true && options instanceof NObj ? heap().getOwn(options.id, "cause") : undefined;
    if (hasCause === undefined || (hasCause && (ownCause === undefined || !isData(ownCause)))) {
      return NONE;
    }
    const targetClass = heap().getClass(target.id);
    const prototype =
      targetClass === "function" || targetClass === "builtin"
        ? heap().getOwn(target.id, "prototype")
        : undefined;
    if (prototype === undefined || !isData(prototype) || !(prototype.value instanceof NObj)) {
      return NONE;
    }
    const limit = getStackTraceLimit();
    if (limit === NONE) return NONE;
    const empty = registers.constants.empty;
    const id = heap().allocObject(prototype.value, "error", createRecord([["data", empty]]));
    const stack = heap().getSlots(intrinsic("ErrorPrototype").id);
    heap().putOwn(
      id,
      "stack",
      new NDesc(
        ABSENT,
        ABSENT,
        fromTla(getFieldOf(stack, FIELDS.stackGet)),
        fromTla(getFieldOf(stack, FIELDS.stackSet)),
        false,
        true,
      ),
    );
    if (message !== undefined)
      heap().putOwn(id, "message", dataDesc(String(message), true, false, true));
    if (ownCause !== undefined)
      heap().putOwn(id, "cause", dataDesc(ownCause.value, true, false, true));
    const trace = createRecord([
      ["callers", heap().getCallersTla()],
      ["target", toTla(target)],
      ["limit", limit],
      ["task", heap().getField(FIELDS.task)],
      ["realm", heap().realmId],
    ]);
    heap().setSlots(
      id,
      createRecord(
        target.id === func.id
          ? [
              ["data", empty],
              ["trace", trace],
              ["madeBy", toTla(target)],
            ]
          : [
              ["data", empty],
              ["trace", trace],
            ],
      ),
    );
    return heap().getRef(id);
  };
  const constructArray = (args: NativeValue[], newTarget: NativeValue): Result | typeof NONE => {
    if (newTarget !== undefined && newTarget !== intrinsic("Array")) return NONE;
    const first = args.length > 0 ? args[0] : undefined;
    if (args.length !== 1 || typeof first !== "number") return createArrayFromList(args);
    const length = first >>> 0;
    if (length !== first) return NONE;
    const made = createArrayFromList([]);
    heap().putOwn(made.id, "length", dataDesc(length, true, false, false));
    return made;
  };
  const reduceArray = (
    method: string,
    target: NativeValue,
    args: NativeValue[],
  ): Result | typeof NONE => {
    const length = getOrdinaryLength(target);
    const callback = args.length > 0 ? args[0] : undefined;
    if (length === undefined || !isCallable(callback)) return NONE;
    const object = toObject(target);
    const step = method === "reduce" ? 1 : -1;
    const bound = method === "reduce" ? length : -1;
    let index = method === "reduce" ? 0 : length - 1;
    let accumulator: Result = args.length > 1 ? args[1] : undefined;
    if (args.length < 2) {
      while (index !== bound && !hasIndex(object, String(index))) {
        index += step;
      }
      if (index === bound) return NONE;
      accumulator = checkFetched(getV(object, String(index), target));
      if (accumulator === ABRUPT) return ABRUPT;
      index += step;
    }
    for (; index !== bound; index += step) {
      const key = String(index);
      if (!hasIndex(object, key)) continue;
      const value = checkFetched(getV(object, key, target));
      if (value === ABRUPT) return ABRUPT;
      accumulator = callFunction(callback, undefined, [accumulator, value, index, target]);
      if (accumulator === ABRUPT) return ABRUPT;
    }
    return accumulator;
  };
  const arrayFrom = (
    constructor: NativeValue,
    items: NativeValue,
    mapper: NativeValue,
    thisArg: NativeValue,
  ): Result | typeof NONE => {
    if (mapper !== undefined && !isCallable(mapper)) return NONE;
    if (constructor !== intrinsic("Array") || !(items instanceof NObj)) return NONE;
    const method = getChainData(items, iteratorSymbol);
    if (method === NONE || !isCallable(method)) return NONE;
    const made = createArrayFromList([]);
    const iterator = callFunction(method, items, []);
    if (iterator === ABRUPT) return ABRUPT;
    if (!(iterator instanceof NObj)) return crossing("ThrowTypeError", ["state"], [STATE]);
    const next = get(iterator, "next");
    if (next === ABRUPT) return ABRUPT;
    const record = createRecord([
      ["kind", "js"],
      ["iterator", toTla(iterator)],
      ["next", toTla(next)],
      ["done", false],
    ]);
    const isArrayIteratorNext =
      next instanceof NObj &&
      heap().getClass(next.id) === "builtin" &&
      valuesEqual(getFieldOf(heap().getSlots(next.id), FIELDS.id), ARRAY_ITERATOR_NEXT);
    let index = 0;
    for (; ; index++) {
      let value: NativeValue;
      if (isArrayIteratorNext) {
        const resumed = arrayIteratorResume(iterator);
        if (resumed === ABRUPT) return ABRUPT;
        if (resumed === NONE) {
          return crossing(
            "ArrayFromIterator",
            ["state", "n", "raw", "n", "n", "raw"],
            [STATE, made, record, mapper, thisArg, getFieldOf(numberToTla(index), FIELDS.value)],
          );
        }
        if (resumed.isDone) break;
        value = resumed.value;
      } else {
        const result = callFunction(next, iterator, []);
        if (result === ABRUPT) return ABRUPT;
        if (!(result instanceof NObj)) {
          return crossing("IteratorResultError", ["state", "n"], [STATE, result]);
        }
        const done = get(result, "done");
        if (done === ABRUPT) return ABRUPT;
        if (toBoolean(done)) break;
        const found = get(result, "value");
        if (found === ABRUPT) return ABRUPT;
        value = found;
      }
      const mapped = mapper === undefined ? value : callFunction(mapper, thisArg, [value, index]);
      const written =
        mapped === ABRUPT ? ABRUPT : createDataPropertyOrThrow(made, String(index), mapped);
      if (written === ABRUPT) {
        return hasNoReturnMethod(record)
          ? ABRUPT
          : crossing("ForInOfClose", ["raw", "raw", "result"], [SYNC_LOOP, record, ABRUPT]);
      }
    }
    const length = heap().getOwn(made.id, "length");
    if (length !== undefined && isData(length) && length.value === index && length.writable) {
      return made;
    }
    return setLength(made, index, made);
  };
  const compareElements = (
    left: NativeValue,
    right: NativeValue,
    comparator: NativeValue,
  ): number | typeof ABRUPT => {
    if (comparator !== undefined) {
      const called = callFunction(comparator, undefined, [left, right]);
      if (called === ABRUPT) return ABRUPT;
      const order =
        typeof called === "number" ? called : crossing("ToNumber", ["state", "n"], [STATE, called]);
      if (order === ABRUPT) return ABRUPT;
      const number = getNumber(order);
      return Number.isNaN(number) ? 0 : number;
    }
    const leftText = toSortString(left);
    if (leftText === ABRUPT) return ABRUPT;
    const rightText = toSortString(right);
    if (rightText === ABRUPT) return ABRUPT;
    return leftText < rightText ? -1 : rightText < leftText ? 1 : 0;
  };
  const toSortString = (value: NativeValue): string | typeof ABRUPT => {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    ) {
      return String(value);
    }
    const text = crossing("ToStr", ["state", "n"], [STATE, value]);
    return text === ABRUPT ? ABRUPT : getString(text);
  };
  const isSortedBefore = (
    left: NativeValue,
    right: NativeValue,
    comparator: NativeValue,
  ): boolean | typeof ABRUPT => {
    const order = compareElements(left, right, comparator);
    return order === ABRUPT ? ABRUPT : order < 0;
  };
  const insertionSort = (
    values: NativeValue[],
    comparator: NativeValue,
    low: number,
    start: number,
    high: number,
  ): typeof ABRUPT | undefined => {
    for (let current = start; current < high; current++) {
      const pivot = values[current];
      let left = low;
      let right = current;
      while (left < right) {
        const middle = left + Math.floor((right - left) / 2);
        const isBefore = isSortedBefore(pivot, values[middle], comparator);
        if (isBefore === ABRUPT) return ABRUPT;
        if (isBefore) right = middle;
        else left = middle + 1;
      }
      for (let index = current; index > left; index--) values[index] = values[index - 1];
      values[left] = pivot;
    }
    return undefined;
  };
  const countRun = (values: NativeValue[], comparator: NativeValue): number | typeof ABRUPT => {
    if (values.length === 1) return 1;
    const isDescending = isSortedBefore(values[1], values[0], comparator);
    if (isDescending === ABRUPT) return ABRUPT;
    let end = 2;
    for (; end < values.length; end++) {
      const isBefore = isSortedBefore(values[end], values[end - 1], comparator);
      if (isBefore === ABRUPT) return ABRUPT;
      if (isBefore !== isDescending) break;
    }
    if (isDescending) {
      for (let left = 0, right = end - 1; left < right; left++, right--) {
        const swapped = values[left];
        values[left] = values[right];
        values[right] = swapped;
      }
    }
    return end;
  };
  const sortArray = (target: NativeValue, comparator: NativeValue): Result | typeof NONE => {
    if (comparator !== undefined && !isCallable(comparator)) return NONE;
    const length = getOrdinaryLength(target);
    if (length === undefined || length >= 64) return NONE;
    const object = toObject(target);
    const items: NativeValue[] = [];
    for (let index = 0; index < length; index++) {
      const key = String(index);
      if (!hasIndex(object, key)) continue;
      const value = checkFetched(getV(object, key, target));
      if (value === ABRUPT) return ABRUPT;
      items.push(value);
    }
    const sorted = items.filter((item) => item !== undefined);
    if (sorted.length >= 8) {
      const run = countRun(sorted, comparator);
      if (run === ABRUPT || insertionSort(sorted, comparator, 0, run, sorted.length) === ABRUPT) {
        return ABRUPT;
      }
    } else if (insertionSort(sorted, comparator, 0, 1, sorted.length) === ABRUPT) {
      return ABRUPT;
    }
    for (let index = 0; index < items.length; index++) {
      const value = index < sorted.length ? sorted[index] : undefined;
      if (setOrThrow(object, String(index), value) === ABRUPT) return ABRUPT;
    }
    for (let index = items.length; index < length; index++) {
      if (heap().getOwn(object.id, String(index)) === undefined) continue;
      return crossing(
        "DeleteIndices",
        ["state", "n", "raw", "raw", "raw"],
        [
          STATE,
          object,
          getFieldOf(numberToTla(index), FIELDS.value),
          getFieldOf(numberToTla(length), FIELDS.value),
          1,
        ],
      );
    }
    return object;
  };
  const constructByDefault = (
    func: NObj,
    args: NativeValue[],
    newTarget: NativeValue,
  ): Result | typeof NONE => {
    if (!(newTarget instanceof NObj)) return NONE;
    let made: Result;
    if (getField(heap().getSlots(func.id), FIELDS.ctorKind) === "derived") {
      const parent = heap().getProto(func.id);
      if (!isConstructor(parent)) return NONE;
      made = constructObjectAt(toObject(parent), args, newTarget, emptyTuple());
    } else {
      const prototype = heap().getOwn(newTarget.id, "prototype");
      if (
        heap().getClass(newTarget.id) === "proxy" ||
        prototype === undefined ||
        !isData(prototype) ||
        !(prototype.value instanceof NObj)
      ) {
        return NONE;
      }
      const slots =
        newTarget === func
          ? registers.constants.makeMadeBy([true, toTla(func)])
          : registers.constants.makeNone([true]);
      made = heap().getRef(heap().allocObject(prototype.value, "ordinary", slots));
    }
    if (made === ABRUPT) return ABRUPT;
    return initializeInstanceElements(toObject(made), func) === ABRUPT ? ABRUPT : made;
  };
  const builtinOperators = new Map<string, string>();
  if (cachedProgramMeta?.builtinOperators !== undefined) {
    for (let i = 0; i < cachedProgramMeta.builtinOperators.length; i++) {
      builtinOperators.set(
        cachedProgramMeta.builtinOperators[i][0],
        cachedProgramMeta.builtinOperators[i][1],
      );
    }
  } else {
    const dispatch = getTlaDefinition(program, "ProgramCallBuiltin@ProgramCode");
    let cases = dispatch?.kind === "Operator" ? dispatch.body : undefined;
    while (cases?.kind === "If") cases = cases.alternative;
    for (const arm of cases?.kind === "Case" ? cases.arms : []) {
      const name = arm.condition.kind === "Apply" ? arm.condition.args[1] : undefined;
      if (name?.kind === "String" && arm.body.kind === "Apply")
        builtinOperators.set(name.value, arm.body.operator);
    }
    recordProgramFragmentMeta(natives, { builtinOperators: [...builtinOperators] });
  }
  const getFieldFast = (record: Value, field: Field): Value => {
    if (typeof record === "object" && record.kind === "Function") {
      const shape = record.shape;
      if (shape > 0) {
        const slot = field.slots[shape];
        if (slot >= 0) return record.range[slot];
      }
    }
    return getFieldOf(record, field);
  };
  const ordinaryCall = (
    func: NObj,
    slots: Value,
    thisValue: NativeValue,
    args: NativeValue,
  ): Result => {
    const h = heap();
    const size = h.environmentSize;
    const result = ordinaryCallRun(func, slots, thisValue, args);
    const after = heap();
    if (result === ABRUPT && after.completion.type === "tailcall") {
      throw new TlaStepEngineFallback("a tail call");
    }
    if (!(after.envsHeld > size || after.environmentSize === size))
      after.truncateEnvironments(size);
    return result;
  };
  const ordinaryCallRun = (
    func: NObj,
    slots: Value,
    thisValue: NativeValue,
    args: NativeValue,
  ): Result => {
    let body: Value;
    let closure: number;
    let priv: Value;
    let mode: Value;
    if (typeof slots === "object" && slots.kind === "Function" && slots.shape > 0) {
      const sShape = slots.shape;
      if (sShape !== cachedFuncSlotsShape && cachedFuncSlotsShape === -1) {
        const rIdx = FIELDS.realm.slots[sShape];
        const cIdx = FIELDS.classCtor.slots[sShape];
        const bIdx = FIELDS.body.slots[sShape];
        const eIdx = FIELDS.env.slots[sShape];
        const pIdx = FIELDS.priv.slots[sShape];
        const mIdx = FIELDS.thisMode.slots[sShape];
        if (rIdx >= 0 && cIdx >= 0 && bIdx >= 0 && eIdx >= 0 && pIdx >= 0 && mIdx >= 0) {
          cachedFuncSlotsShape = sShape;
          funcSlotRealm = rIdx;
          funcSlotClassCtor = cIdx;
          funcSlotBody = bIdx;
          funcSlotEnv = eIdx;
          funcSlotPriv = pIdx;
          funcSlotThisMode = mIdx;
        }
      }
      if (sShape === cachedFuncSlotsShape) {
        const range = slots.range;
        if (range[funcSlotClassCtor] === true) {
          return crossing(
            "OrdinaryCallRun",
            ["state", "n", "n", "n"],
            [STATE, func, thisValue, args],
          );
        }
        body = range[funcSlotBody];
        closure = getNumber(range[funcSlotEnv]);
        priv = range[funcSlotPriv];
        mode = range[funcSlotThisMode];
      } else {
        if (getFieldFast(slots, FIELDS.classCtor) === true) {
          return crossing(
            "OrdinaryCallRun",
            ["state", "n", "n", "n"],
            [STATE, func, thisValue, args],
          );
        }
        body = getFieldFast(slots, FIELDS.body);
        closure = getNumber(getFieldFast(slots, FIELDS.env));
        priv = getFieldFast(slots, FIELDS.priv);
        mode = getFieldFast(slots, FIELDS.thisMode);
      }
    } else {
      if (getFieldFast(slots, FIELDS.classCtor) === true) {
        return crossing(
          "OrdinaryCallRun",
          ["state", "n", "n", "n"],
          [STATE, func, thisValue, args],
        );
      }
      body = getFieldFast(slots, FIELDS.body);
      closure = getNumber(getFieldFast(slots, FIELDS.env));
      priv = getFieldFast(slots, FIELDS.priv);
      mode = getFieldFast(slots, FIELDS.thisMode);
    }
    let isBare: boolean;
    let bodyId: number;
    if (typeof body === "object" && body.kind === "Function" && body.shape > 0) {
      const bShape = body.shape;
      if (bShape !== cachedBodyShape && cachedBodyShape === -1) {
        const iIdx = FIELDS.id.slots[bShape];
        const bareIdx = FIELDS.bare.slots[bShape];
        if (iIdx >= 0) {
          cachedBodyShape = bShape;
          bodySlotId = iIdx;
          bodySlotBare = bareIdx;
        }
      }
      if (bShape === cachedBodyShape) {
        isBare = bodySlotBare >= 0 && body.range[bodySlotBare] === true;
        bodyId = getNumber(body.range[bodySlotId]);
      } else {
        const bareSlot = FIELDS.bare.slots[bShape];
        isBare =
          bareSlot >= 0 ? body.range[bareSlot] === true : getField(body, FIELDS.bare) === true;
        const idSlot = FIELDS.id.slots[bShape];
        bodyId = getNumber(idSlot >= 0 ? body.range[idSlot] : getFieldOf(body, FIELDS.id));
      }
    } else {
      isBare = getField(body, FIELDS.bare) === true;
      bodyId = getNumber(getFieldOf(body, FIELDS.id));
    }
    let context: NCtx;
    if (isBare) context = new NCtx(closure, closure, priv, func, null);
    else {
      if (mode !== "strict" && mode !== "lexical")
        throw new TlaStepEngineFallback("a sloppy function's this");
      const constants = registers.constants;
      const isStrictThis = mode === "strict";
      const environment = heap().allocEnvironment(
        "function",
        closure,
        constants.functionEnvironment,
        [
          "function",
          closure,
          isStrictThis ? toTla(thisValue) : constants.undefinedValue,
          isStrictThis ? "initialized" : "lexical",
          toTla(func),
          constants.undefinedValue,
        ],
      );
      context = new NCtx(environment, environment, priv, func, null);
    }
    const result = runCode(
      natives,
      bodyId,
      func,
      context,
      Array.isArray(args) ? args : toList(args),
    );
    if (result !== ABRUPT) return undefined;
    const completion = heap().completion;
    return completion.type === "return" ? completion.value : ABRUPT;
  };
  define("ModuleAt", ["state", "raw"], "raw", (_state: unknown, id: Value) => {
    const module = lookup(heap().getField(FIELDS.modules), id);
    if (module === undefined) throw new TlaStepEngineFallback("a module that isn't loaded");
    return module;
  });
  define("ModuleContext", ["raw"], "n", (environment: Value) => {
    const id = getNumber(environment);
    return new NCtx(id, id, registers.constants.noPrivateEnvironment, null, null);
  });
  define("ScriptContext", ["state"], "n", () => {
    const id = getNumber(heap().getField(FIELDS.globalEnv));
    return new NCtx(id, id, registers.constants.noPrivateEnvironment, null, null);
  });
  let hasInitializedActionHelpers = false;
  let hasActionHelpers = true;
  const checkHasActionHelpers = () => {
    if (!hasInitializedActionHelpers) {
      hasInitializedActionHelpers = true;
      const renderedComponents = getTlaDefinition(program, "RenderedComponents@ProgramCode");
      const renderedHooks = getTlaDefinition(program, "RenderedHooks@ProgramCode");
      hasActionHelpers = !(
        renderedComponents?.kind === "Operator" &&
        renderedComponents.params.length === 0 &&
        renderedComponents.body.kind === "SetEnumeration" &&
        renderedComponents.body.elements.length === 0 &&
        renderedHooks?.kind === "Operator" &&
        renderedHooks.params.length === 0 &&
        renderedHooks.body.kind === "SetEnumeration" &&
        renderedHooks.body.elements.length === 0
      );
    }
    return hasActionHelpers;
  };
  define("CreateArrayFromList", ["state", "n"], "result", (_state: unknown, values: NativeValue) =>
    createArrayFromList(toList(values)),
  );
  const getModelPort = (name: string) => {
    const port = ports.get(name);
    if (port === undefined) throw new TlaStepEngineFallback(`a model call without ${name}`);
    return port;
  };
  const readModelBinding = (name: string): Result => {
    const context = getFragment(natives, "ModelContext@ProgramCode");
    if (context === null) throw new TlaStepEngineFallback("a model context that doesn't compile");
    const reference = getModelPort("ResolveBinding").run(
      STATE,
      toNative(runFragment(context, [])),
      name,
      true,
    );
    return reference === ABRUPT ? ABRUPT : getValue(toNative(reference));
  };
  define("BindingValue", ["state", "raw"], "result", (_state: unknown, name: Value) =>
    readModelBinding(unitsToString(name)),
  );
  const settleModel = (result: Slot): Slot => {
    const settle = getFragment(natives, "SettleJobs@ProgramCode");
    if (settle === null) throw new TlaStepEngineFallback("SettleJobs that doesn't compile");
    const settled = result === ABRUPT ? ABRUPT : runFragment(settle, []);
    if (!isEmptyModel(heap().getField(FIELDS.exitCode))) {
      throw new TlaStepEngineFallback("a checked call that exits");
    }
    return settled === ABRUPT ? ABRUPT : result;
  };
  define(
    "ModelCall",
    ["state", "raw", "n"],
    "result",
    (_state: unknown, name: Value, args: NativeValue) => {
      const text = unitsToString(name);
      if (text.startsWith("module.exports.")) {
        throw new TlaStepEngineFallback("a model call of module.exports");
      }
      const func = readModelBinding(text);
      const helper = checkHasActionHelpers()
        ? callTla(program, "ActionHelper@ProgramCode", [name])
        : registers.constants.emptyTuple;
      const isPlainCall = getList(helper).length === 0;
      const target =
        func === ABRUPT || isPlainCall ? func : readModelBinding(unitsToString(helper));
      const result =
        target === ABRUPT
          ? ABRUPT
          : getModelPort("Call").run(
              STATE,
              target,
              undefined,
              isPlainCall ? toList(args) : [toNative(func), ...toList(args)],
            );
      return settleModel(result);
    },
  );
  define(
    "PathCall",
    ["state", "raw", "raw", "n"],
    "result",
    (_state: unknown, path: Value, isNew: Value, args: NativeValue) => {
      const names = getList(path);
      let value = readModelBinding(unitsToString(names[0]));
      let thisValue: NativeValue = undefined;
      for (let index = 1; index < names.length && value !== ABRUPT; index++) {
        if (!(value instanceof NObj)) {
          throw new TlaStepEngineFallback("a constructor read from a value that isn't an object");
        }
        thisValue = value;
        value = get(value, unitsToString(names[index]));
      }
      if (value === ABRUPT) return ABRUPT;
      if (isNew !== false || !isCallable(value)) {
        throw new TlaStepEngineFallback("a path call of a constructor or of no function");
      }
      return settleModel(getModelPort("Call").run(STATE, value, thisValue, toList(args)));
    },
  );
  define("Completed", ["result"], "result", (result: Result) => {
    if (result === ABRUPT && heap().completion.type === "throw") {
      throw new TlaStepEngineFallback("a model call that throws");
    }
    return result;
  });

  const RM_FIELDS = {
    requests: createField("requests"),
    phases: createField("phases"),
    imports: createField("imports"),
    exports: createField("exports"),
    hasTopLevelAwait: createField("hasTopLevelAwait"),
    targets: createField("targets"),
    specifier: createField("specifier"),
    attributes: createField("attributes"),
    request: createField("request"),
    phase: createField("phase"),
    form: createField("form"),
    exportName: createField("exportName"),
    localName: createField("localName"),
    importName: createField("importName"),
    isNamespace: createField("isNamespace"),
    isDeferred: createField("isDeferred"),
    isSource: createField("isSource"),
    resolve: createField("resolve"),
    reject: createField("reject"),
    state: createField("state"),
    namespace: createField("namespace"),
    moduleIds: createField("moduleIds"),
    fulfillReactions: createField("fulfillReactions"),
    isHandled: createField("isHandled"),
  };
  const RM_SHAPES = {
    cellSlots: createShape(["reject", "resolve"]),
    promiseCellSlots: createShape(["promise"]),
    promiseSlots: createShape([
      "fulfillReactions",
      "isHandled",
      "rejectReactions",
      "result",
      "state",
    ]),
    capability: createShape(["promise", "reject", "resolve"]),
    localExport: createShape(["exportName", "localName"]),
    indirectExport: createShape([
      "exportName",
      "importName",
      "isDeferred",
      "isNamespace",
      "isSource",
      "request",
    ]),
    starExport: createShape(["request"]),
    namespaceSlots: createShape(["deferred", "exports", "module"]),
    importTarget: createShape(["module", "name", "type"]),
    moduleRecord: createShape([
      "asyncOrder",
      "asyncParents",
      "capability",
      "cycleRoot",
      "deferredNamespace",
      "dfsAncestorIndex",
      "env",
      "error",
      "hasTLA",
      "imports",
      "indirectExports",
      "kind",
      "loaded",
      "localExports",
      "meta",
      "moduleSource",
      "namespace",
      "node",
      "pendingAsync",
      "phases",
      "requests",
      "starExports",
      "status",
      "value",
    ]),
  };
  const PROMISE_CAPABILITY_EXECUTOR_ID = createTuple(["Promise", "capabilityExecutor"]);
  const PROMISE_RESOLVE_FN_ID = createTuple(["Promise", "resolveFunction"]);
  const PROMISE_REJECT_FN_ID = createTuple(["Promise", "rejectFunction"]);

  define("RunModuleNode", ["state", "raw"], "result", (_state: unknown, rootNode: Value) => {
    const h = heap();
    const constants = registers.constants;
    const empty = constants.empty;
    const emptySeq = constants.emptyTuple;
    const undefinedVal = constants.undefinedValue;
    const existingModules = getList(h.getField(FIELDS.modules));
    if (existingModules.length > 0) {
      throw new TlaStepEngineFallback("RunModuleNode with pre-loaded modules");
    }
    if (getField(rootNode, FIELDS.kind) !== "module") {
      throw new TlaStepEngineFallback("RunModuleNode of non-source module");
    }

    interface ModEntry {
      m: number;
      node: Value;
      fileId: number;
      requests: Value[];
      phases: Value[];
      imports: Value[];
      localExports: Value;
      indirectExports: Value;
      starExports: Value;
      localExportMap: Map<string, Value>;
      indirectExportMap: Map<
        string,
        {
          request: Value;
          isNamespace: boolean;
          isDeferred: boolean;
          isSource: boolean;
          importName: Value;
          importNameKey: string;
        }
      >;
      starRequests: Value[];
      loaded: Value;
      loadedByReqKey: Map<string, number>;
      status: string;
      env: number;
      cycleRoot: number;
      namespace: Value;
      capability: Value;
      dfsAncestorIndex: number;
      dirty: boolean;
    }

    const mods: ModEntry[] = [];
    const tlaModules: Value[] = [];
    const fileToMod = new Map<number, number>();
    let moduleIds = h.getField(RM_FIELDS.moduleIds);
    const realmId = h.realmId;

    const getRequestKey = (req: Value): string => {
      const spec = unitsToString(getFieldOf(req, RM_FIELDS.specifier));
      const attrs = getFieldOf(req, RM_FIELDS.attributes);
      if (!isFunctionValue(attrs) || (Array.isArray(attrs.domain) && attrs.domain.length === 0)) {
        return spec;
      }
      throw new TlaStepEngineFallback("module request with import attributes");
    };

    const buildTlaMod = (mod: ModEntry): Value =>
      RM_SHAPES.moduleRecord([
        0,
        emptySeq,
        mod.capability,
        mod.cycleRoot,
        empty,
        mod.dfsAncestorIndex,
        mod.env,
        empty,
        false,
        getFieldOf(mod.node, RM_FIELDS.imports),
        mod.indirectExports,
        "source",
        mod.loaded,
        mod.localExports,
        empty,
        empty,
        mod.namespace,
        mod.node,
        0,
        getFieldOf(mod.node, RM_FIELDS.phases),
        getFieldOf(mod.node, RM_FIELDS.requests),
        mod.starExports,
        mod.status,
        undefinedVal,
      ]);

    const flushModules = (): Value => {
      for (let i = 0; i < mods.length; i++) {
        if (mods[i].dirty) {
          tlaModules[i] = buildTlaMod(mods[i]);
          mods[i].dirty = false;
        }
      }
      const tuple = createTuple(tlaModules);
      h.setField("modules", tuple);
      return tuple;
    };

    const syncModulesAfterBody = (flushed: Value) => {
      const current = h.getField(FIELDS.modules);
      if (current === flushed) return;
      const list = getList(current);
      if (list.length !== mods.length) {
        throw new TlaStepEngineFallback("module body loaded additional modules");
      }
      for (let i = 0; i < list.length; i++) {
        if (list[i] !== tlaModules[i]) {
          tlaModules[i] = list[i];
          const ns = getFieldOf(list[i], RM_FIELDS.namespace);
          mods[i].namespace = ns;
          const meta = getField(list[i], createField("meta"));
          if (meta !== undefined && !isEmptyModel(meta)) {
            throw new TlaStepEngineFallback("module body initialized import.meta");
          }
        }
      }
    };

    const loadModuleNode = (node: Value): number => {
      if (getField(node, FIELDS.kind) !== "module") {
        throw new TlaStepEngineFallback("RunModuleNode imported non-source module");
      }
      if (getFieldOf(node, RM_FIELDS.hasTopLevelAwait) === true) {
        throw new TlaStepEngineFallback("RunModuleNode with top-level await");
      }
      const fileVal = getFieldOf(node, FIELDS.file);
      const fileId = getNumber(fileVal);
      const existing = fileToMod.get(fileId);
      if (existing !== undefined) return existing;

      const imports = getList(getFieldOf(node, RM_FIELDS.imports));
      const exportsList = getList(getFieldOf(node, RM_FIELDS.exports));
      const importByLocal = new Map<string, Value>();
      for (let i = 0; i < imports.length; i++) {
        const imp = imports[i];
        const lk = unitsToString(getFieldOf(imp, RM_FIELDS.localName));
        if (!importByLocal.has(lk)) importByLocal.set(lk, imp);
      }

      const localExportsArr: Value[] = [];
      const indirectExportsArr: Value[] = [];
      const starExportsArr: Value[] = [];
      const localExportMap = new Map<string, Value>();
      const indirectExportMap = new Map<
        string,
        {
          request: Value;
          isNamespace: boolean;
          isDeferred: boolean;
          isSource: boolean;
          importName: Value;
          importNameKey: string;
        }
      >();
      const starRequests: Value[] = [];

      for (let i = 0; i < exportsList.length; i++) {
        const e = exportsList[i];
        const form = getString(getFieldOf(e, RM_FIELDS.form));
        if (form === "local") {
          const localName = getFieldOf(e, RM_FIELDS.localName);
          const localKey = unitsToString(localName);
          const exportName = getFieldOf(e, RM_FIELDS.exportName);
          const exportKey = unitsToString(exportName);
          const imp = importByLocal.get(localKey);
          if (imp === undefined) {
            localExportsArr.push(RM_SHAPES.localExport([exportName, localName]));
            if (!localExportMap.has(exportKey)) localExportMap.set(exportKey, localName);
          } else {
            const req = getFieldOf(imp, RM_FIELDS.request);
            const isNs = getFieldOf(imp, RM_FIELDS.isNamespace) === true;
            const isDef = isNs && getField(imp, RM_FIELDS.isDeferred) === true;
            const isSrc = getFieldOf(imp, RM_FIELDS.isSource) === true;
            const impName = getFieldOf(imp, RM_FIELDS.importName);
            indirectExportsArr.push(
              RM_SHAPES.indirectExport([exportName, impName, isDef, isNs, isSrc, req]),
            );
            if (!indirectExportMap.has(exportKey)) {
              indirectExportMap.set(exportKey, {
                request: req,
                isNamespace: isNs,
                isDeferred: isDef,
                isSource: isSrc,
                importName: impName,
                importNameKey: isNs || isSrc ? "" : unitsToString(impName),
              });
            }
          }
        } else if (form === "name" || form === "namespace") {
          const exportName = getFieldOf(e, RM_FIELDS.exportName);
          const exportKey = unitsToString(exportName);
          const req = getFieldOf(e, RM_FIELDS.request);
          const isNs = form === "namespace";
          const impName = getFieldOf(e, RM_FIELDS.importName);
          indirectExportsArr.push(
            RM_SHAPES.indirectExport([exportName, impName, false, isNs, false, req]),
          );
          if (!indirectExportMap.has(exportKey)) {
            indirectExportMap.set(exportKey, {
              request: req,
              isNamespace: isNs,
              isDeferred: false,
              isSource: false,
              importName: impName,
              importNameKey: isNs ? "" : unitsToString(impName),
            });
          }
        } else if (form === "star") {
          const req = getFieldOf(e, RM_FIELDS.request);
          starExportsArr.push(RM_SHAPES.starExport([req]));
          starRequests.push(req);
        } else {
          throw new TlaStepEngineFallback(`unknown export form ${form}`);
        }
      }

      const m = mods.length + 1;
      const entry: ModEntry = {
        m,
        node,
        fileId,
        requests: getList(getFieldOf(node, RM_FIELDS.requests)),
        phases: getList(getFieldOf(node, RM_FIELDS.phases)),
        imports,
        localExports: createTuple(localExportsArr),
        indirectExports: createTuple(indirectExportsArr),
        starExports: createTuple(starExportsArr),
        localExportMap,
        indirectExportMap,
        starRequests,
        loaded: emptySeq,
        loadedByReqKey: new Map(),
        status: "new",
        env: 0,
        cycleRoot: 0,
        namespace: empty,
        capability: empty,
        dfsAncestorIndex: 0,
        dirty: true,
      };
      mods.push(entry);
      tlaModules.push(empty);
      fileToMod.set(fileId, m);
      const idKey = createTuple([realmId, fileVal]);
      moduleIds = combineFunctions(createFunction([[idKey, m]]), getFunction(moduleIds));
      return m;
    };

    const newPromiseCapability = (): {
      promise: NObj;
      resolveCellId: number;
      record: Value;
    } => {
      const promiseCtor = intrinsic("Promise");
      if (!(promiseCtor instanceof NObj) || h.getClass(promiseCtor.id) !== "builtin") {
        throw new TlaStepEngineFallback("Promise is not builtin constructor");
      }
      const promiseProto = get(promiseCtor, "prototype");
      if (promiseProto === ABRUPT) {
        throw new TlaStepEngineFallback("Promise.prototype threw");
      }
      const protoObj = promiseProto instanceof NObj ? promiseProto : intrinsic("PromisePrototype");
      const cellId = h.allocObject(null, "cell", RM_SHAPES.cellSlots([undefinedVal, undefinedVal]));
      const cellRef = h.getRef(cellId);
      createBuiltinObject(PROMISE_CAPABILITY_EXECUTOR_ID, 2, "", false, toTla(cellRef));
      const promiseId = h.allocObject(
        protoObj,
        "promise",
        RM_SHAPES.promiseSlots([emptySeq, false, emptySeq, undefinedVal, "pending"]),
      );
      const promiseRef = h.getRef(promiseId);
      const promiseTla = toTla(promiseRef);
      const resolveCellId = h.allocObject(null, "cell", RM_SHAPES.promiseCellSlots([promiseTla]));
      const resolveCellTla = toTla(h.getRef(resolveCellId));
      const resolveFn = createBuiltinObject(PROMISE_RESOLVE_FN_ID, 1, "", false, resolveCellTla);
      const rejectFn = createBuiltinObject(PROMISE_REJECT_FN_ID, 1, "", false, resolveCellTla);
      const resolveTla = toTla(resolveFn);
      const rejectTla = toTla(rejectFn);
      h.setSlots(cellId, RM_SHAPES.cellSlots([rejectTla, resolveTla]));
      return {
        promise: promiseRef,
        resolveCellId,
        record: RM_SHAPES.capability([promiseTla, rejectTla, resolveTla]),
      };
    };

    const fulfillCapabilityWithUndefined = (cap: { promise: NObj; resolveCellId: number }) => {
      const pSlots = h.getSlots(cap.promise.id);
      const reactions = getList(getFieldOf(pSlots, RM_FIELDS.fulfillReactions));
      if (reactions.length > 0) {
        throw new TlaStepEngineFallback("promise capability has fulfill reactions");
      }
      const isHandled = getFieldOf(pSlots, RM_FIELDS.isHandled);
      h.setSlots(cap.resolveCellId, RM_SHAPES.promiseCellSlots([empty]));
      h.setSlots(
        cap.promise.id,
        RM_SHAPES.promiseSlots([emptySeq, isHandled, emptySeq, undefinedVal, "fulfilled"]),
      );
    };

    // Phase 1: LoadModuleNode + LoadRequestedModules
    const rootM = loadModuleNode(rootNode);
    const loadCap = newPromiseCapability();
    const visitedLoad = new Set<number>();
    const visitedLoadOrder: number[] = [];

    const innerLoad = (m: number) => {
      const mod = mods[m - 1];
      if (mod.status !== "new" || visitedLoad.has(m)) return;
      visitedLoad.add(m);
      visitedLoadOrder.push(m);
      const targets = getFieldOf(mod.node, RM_FIELDS.targets);
      for (let i = 0; i < mod.requests.length; i++) {
        const req = mod.requests[i];
        const reqKey = getRequestKey(req);
        let targetM = mod.loadedByReqKey.get(reqKey);
        if (targetM === undefined) {
          const specVal = getFieldOf(req, RM_FIELDS.specifier);
          const targetFileId = lookup(targets, specVal);
          if (targetFileId === undefined) {
            throw new TlaStepEngineFallback("unresolved module specifier");
          }
          const targetNode = callTla(program, moduleNodeKey, [targetFileId]);
          targetM = loadModuleNode(targetNode);
          mod.loadedByReqKey.set(reqKey, targetM);
          mod.loaded = combineFunctions(createFunction([[req, targetM]]), getFunction(mod.loaded));
          mod.dirty = true;
        }
        innerLoad(targetM);
      }
    };
    innerLoad(rootM);
    for (let i = 0; i < visitedLoadOrder.length; i++) {
      const mod = mods[visitedLoadOrder[i] - 1];
      if (mod.status === "new") {
        mod.status = "unlinked";
        mod.dirty = true;
      }
    }
    h.setField("moduleIds", moduleIds);
    flushModules();
    fulfillCapabilityWithUndefined(loadCap);

    // Export resolution helpers (100% matching 88-modules.tla)
    type ResolveOutcome =
      | { kind: "null" }
      | { kind: "ambiguous" }
      | {
          kind: "binding";
          module: number;
          name: Value;
          nameKey: string;
          namespace: boolean;
          deferred: boolean;
          source: boolean;
        };

    const resolveExport = (
      m: number,
      nameVal: Value,
      nameKey: string,
      visited: Set<string>,
    ): ResolveOutcome => {
      const pairKey = `${m}\0${nameKey}`;
      if (visited.has(pairKey)) return { kind: "null" };
      visited.add(pairKey);
      const mod = mods[m - 1];
      const localName = mod.localExportMap.get(nameKey);
      if (localName !== undefined) {
        return {
          kind: "binding",
          module: m,
          name: localName,
          nameKey: unitsToString(localName),
          namespace: false,
          deferred: false,
          source: false,
        };
      }
      const indirect = mod.indirectExportMap.get(nameKey);
      if (indirect !== undefined) {
        const targetM = mod.loadedByReqKey.get(getRequestKey(indirect.request));
        if (targetM === undefined) throw new TlaStepEngineFallback("missing loaded module");
        if (indirect.isNamespace) {
          return {
            kind: "binding",
            module: targetM,
            name: emptySeq,
            nameKey: "",
            namespace: true,
            deferred: indirect.isDeferred,
            source: false,
          };
        }
        if (indirect.isSource) {
          return {
            kind: "binding",
            module: targetM,
            name: emptySeq,
            nameKey: "",
            namespace: false,
            deferred: false,
            source: true,
          };
        }
        return resolveExport(targetM, indirect.importName, indirect.importNameKey, visited);
      }
      if (nameKey === "default") return { kind: "null" };
      let starRes: ResolveOutcome = { kind: "null" };
      for (let i = 0; i < mod.starRequests.length; i++) {
        const targetM = mod.loadedByReqKey.get(getRequestKey(mod.starRequests[i]));
        if (targetM === undefined) throw new TlaStepEngineFallback("missing star module");
        const r = resolveExport(targetM, nameVal, nameKey, visited);
        if (r.kind === "ambiguous") return r;
        if (r.kind === "null") continue;
        if (starRes.kind === "null") {
          starRes = r;
        } else if (
          starRes.module !== r.module ||
          starRes.nameKey !== r.nameKey ||
          starRes.namespace !== r.namespace ||
          starRes.deferred !== r.deferred ||
          starRes.source !== r.source
        ) {
          return { kind: "ambiguous" };
        }
      }
      return starRes;
    };

    const getExportedNames = (m: number, visited: Set<number>): Value[] => {
      if (visited.has(m)) return [];
      visited.add(m);
      const mod = mods[m - 1];
      const names: Value[] = [];
      const seen = new Set<string>();
      const localList = getList(mod.localExports);
      for (let i = 0; i < localList.length; i++) {
        const en = getFieldOf(localList[i], RM_FIELDS.exportName);
        names.push(en);
        seen.add(unitsToString(en));
      }
      const indList = getList(mod.indirectExports);
      for (let i = 0; i < indList.length; i++) {
        const en = getFieldOf(indList[i], RM_FIELDS.exportName);
        names.push(en);
        seen.add(unitsToString(en));
      }
      for (let i = 0; i < mod.starRequests.length; i++) {
        const targetM = mod.loadedByReqKey.get(getRequestKey(mod.starRequests[i]));
        if (targetM === undefined) throw new TlaStepEngineFallback("missing star module");
        const more = getExportedNames(targetM, visited);
        for (let j = 0; j < more.length; j++) {
          const key = unitsToString(more[j]);
          if (key !== "default" && !seen.has(key)) {
            seen.add(key);
            names.push(more[j]);
          }
        }
      }
      return names;
    };

    const getOrCreateNamespace = (m: number): NObj => {
      const mod = mods[m - 1];
      if (!isEmptyModel(mod.namespace)) {
        const existing = fromTla(mod.namespace);
        if (existing instanceof NObj) return existing;
        throw new TlaStepEngineFallback("invalid namespace object");
      }
      const allNames = getExportedNames(m, new Set());
      const pairs: { key: string; value: Value }[] = [];
      for (let i = 0; i < allNames.length; i++) {
        const nv = allNames[i];
        const nk = unitsToString(nv);
        if (resolveExport(m, nv, nk, new Set()).kind === "binding") {
          pairs.push({ key: nk, value: nv });
        }
      }
      pairs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const sorted: Value[] = [];
      let prev: string | undefined;
      for (let i = 0; i < pairs.length; i++) {
        if (pairs[i].key !== prev) {
          prev = pairs[i].key;
          sorted.push(pairs[i].value);
        }
      }
      const nsId = h.allocObject(
        null,
        "namespace",
        RM_SHAPES.namespaceSlots([false, createTuple(sorted), m]),
      );
      h.ext[nsId] = false;
      h.putOwn(nsId, toStringTagSymbol, dataDesc("Module", false, false, false));
      const nsRef = h.getRef(nsId);
      mod.namespace = toTla(nsRef);
      mod.dirty = true;
      return nsRef;
    };

    // Phase 2: ModuleLink (InnerModuleLinking + InitializeEnvironment + ProgramModuleDeclarations)
    const linkStack: number[] = [];
    let linkIndex = 0;
    const globalEnv = getNumber(h.getField(FIELDS.globalEnv));

    const innerLink = (m: number) => {
      const mod = mods[m - 1];
      if (
        mod.status === "linking" ||
        mod.status === "linked" ||
        mod.status === "evaluating-async" ||
        mod.status === "evaluated"
      ) {
        return;
      }
      const myIndex = linkIndex++;
      mod.status = "linking";
      mod.dfsAncestorIndex = myIndex;
      mod.dirty = true;
      linkStack.push(m);
      for (let i = 0; i < mod.requests.length; i++) {
        const targetM = mod.loadedByReqKey.get(getRequestKey(mod.requests[i]))!;
        innerLink(targetM);
        const targetMod = mods[targetM - 1];
        if (targetMod.status === "linking" && targetMod.dfsAncestorIndex < mod.dfsAncestorIndex) {
          mod.dfsAncestorIndex = targetMod.dfsAncestorIndex;
          mod.dirty = true;
        }
      }
      // InitializeEnvironment
      const indList = getList(mod.indirectExports);
      for (let i = 0; i < indList.length; i++) {
        const en = getFieldOf(indList[i], RM_FIELDS.exportName);
        if (resolveExport(m, en, unitsToString(en), new Set()).kind !== "binding") {
          throw new TlaStepEngineFallback("unresolvable indirect export");
        }
      }
      const envId = h.allocEnvironment("module", globalEnv, constants.moduleEnvironment, [
        "module",
        globalEnv,
        m,
      ]);
      h.envsHeld = h.environmentSize;
      mod.env = envId;
      mod.dirty = true;
      // BindImports
      for (let i = 0; i < mod.imports.length; i++) {
        const imp = mod.imports[i];
        const isSrc = getFieldOf(imp, RM_FIELDS.isSource) === true;
        const isNs = getFieldOf(imp, RM_FIELDS.isNamespace) === true;
        const isDef = isNs && getField(imp, RM_FIELDS.isDeferred) === true;
        if (isSrc || isDef) {
          throw new TlaStepEngineFallback("source or deferred import");
        }
        const targetM = mod.loadedByReqKey.get(getRequestKey(getFieldOf(imp, RM_FIELDS.request)))!;
        const localName = unitsToString(getFieldOf(imp, RM_FIELDS.localName));
        if (isNs) {
          const nsObj = getOrCreateNamespace(targetM);
          h.setBinding(envId, localName, new NBinding(nsObj, false, true, true, false));
        } else {
          const impName = getFieldOf(imp, RM_FIELDS.importName);
          const res = resolveExport(targetM, impName, unitsToString(impName), new Set());
          if (res.kind !== "binding" || res.source || res.deferred) {
            throw new TlaStepEngineFallback("unresolvable or special import");
          }
          if (res.namespace) {
            const nsObj = getOrCreateNamespace(res.module);
            h.setBinding(envId, localName, new NBinding(nsObj, false, true, true, false));
          } else {
            const target = RM_SHAPES.importTarget([res.module, res.name, "import"]);
            h.setBinding(envId, localName, new NBinding(target, false, true, true, false));
          }
        }
      }
      // Run ProgramModuleDeclarations natively on the same NativeHeap!
      const flushed = flushModules();
      const moduleCtx = new NCtx(envId, envId, constants.noPrivateEnvironment, null, null);
      const declFrag = getHookFragment(
        natives,
        "ProgramModuleDeclarations@ProgramCode",
        [h.state, empty, mod.node],
        mod.fileId,
      );
      if (declFrag === null) {
        throw new TlaStepEngineFallback(`ModuleDeclarations ${mod.fileId} did not compile`);
      }
      const declResult = runFragment(declFrag, [moduleCtx, fromTla(mod.node)]);
      if (declResult === ABRUPT) {
        throw new TlaStepEngineFallback(`ModuleDeclarations ${mod.fileId} threw`);
      }
      syncModulesAfterBody(flushed);

      if (mod.dfsAncestorIndex === myIndex) {
        for (;;) {
          const top = linkStack.pop()!;
          const topMod = mods[top - 1];
          topMod.status = "linked";
          topMod.dirty = true;
          if (top === m) break;
        }
      }
    };
    innerLink(rootM);

    // Phase 3: ModuleEvaluate (InnerModuleEvaluation + ExecuteModule -> ProgramRunBody)
    const evalCap = newPromiseCapability();
    mods[rootM - 1].capability = evalCap.record;
    mods[rootM - 1].dirty = true;
    const evalStack: number[] = [];
    let evalIndex = 0;

    const innerEval = (m: number) => {
      const mod = mods[m - 1];
      if (
        mod.status === "evaluating" ||
        mod.status === "evaluating-async" ||
        mod.status === "evaluated"
      ) {
        return;
      }
      const myIndex = evalIndex++;
      mod.status = "evaluating";
      mod.dfsAncestorIndex = myIndex;
      mod.dirty = true;
      evalStack.push(m);

      // BuildEvaluationList
      const seenEval = new Set<number>();
      for (let i = 0; i < mod.phases.length; i++) {
        const p = mod.phases[i];
        const phaseStr = getString(getFieldOf(p, RM_FIELDS.phase));
        if (phaseStr !== "evaluation") {
          throw new TlaStepEngineFallback(`non-evaluation phase ${phaseStr}`);
        }
        const targetM = mod.loadedByReqKey.get(getRequestKey(getFieldOf(p, RM_FIELDS.request)))!;
        if (seenEval.has(targetM)) continue;
        seenEval.add(targetM);
        innerEval(targetM);
        const targetMod = mods[targetM - 1];
        if (
          targetMod.status === "evaluating" &&
          targetMod.dfsAncestorIndex < mod.dfsAncestorIndex
        ) {
          mod.dfsAncestorIndex = targetMod.dfsAncestorIndex;
          mod.dirty = true;
        }
      }

      // ExecuteModule -> ProgramRunBody natively on the same NativeHeap!
      const flushed = flushModules();
      const bodyVal = getFieldOf(mod.node, FIELDS.body);
      const bodyCodeId = getNumber(getFieldOf(bodyVal, FIELDS.code));
      const moduleCtx = new NCtx(mod.env, mod.env, constants.noPrivateEnvironment, null, null);
      const bodyFrag = getHookFragment(
        natives,
        "ProgramRunBody@ProgramCode",
        [h.state, empty, bodyVal],
        bodyCodeId,
      );
      if (bodyFrag === null) {
        throw new TlaStepEngineFallback(`RunBody ${bodyCodeId} did not compile`);
      }
      const bodyResult = runFragment(bodyFrag, [moduleCtx, fromTla(bodyVal)]);
      if (bodyResult === ABRUPT) {
        throw new TlaStepEngineFallback(`RunBody ${bodyCodeId} threw`);
      }
      syncModulesAfterBody(flushed);

      if (mod.dfsAncestorIndex === myIndex) {
        for (;;) {
          const top = evalStack.pop()!;
          const topMod = mods[top - 1];
          topMod.status = "evaluated";
          topMod.cycleRoot = m;
          topMod.dirty = true;
          if (top === m) break;
        }
      }
    };
    innerEval(rootM);
    flushModules();
    fulfillCapabilityWithUndefined(evalCap);
    return evalCap.promise;
  });

  return natives;
};
