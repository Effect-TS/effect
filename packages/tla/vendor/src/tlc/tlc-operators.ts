import { TlaAssertionError, TlaModuleError, TlaOutOfMemoryError } from "../errors";
import type { Builtin, Context } from "../evaluate";
import { prettyPrint, prettyPrintT } from "../pretty-print";
import {
  defineConstant,
  defineHigherOrderOperator,
  defineLazyOperator,
  defineOperator,
  createModuleArgumentError,
  defineStateOperator,
  getOperator,
  getThunk,
  getValue,
  overrideWithJava,
  getSetArgumentElements,
} from "../builtins";
import {
  EMPTY_STATE,
  getNamedRegisters,
  NAMED_REGISTER_PREFIX,
  PERIODIC_STATE,
  type CheckerRuntime,
} from "../runtime";
import { advancePermutation } from "../permutation";
import { createActionRecord, createTlcRecord, setTlcValue } from "./tlcext-operators";
import { getRandomElement } from "./random";
import {
  ANY_SET,
  createFunction,
  createNormalizedSet,
  createSortedFunction,
  createTuple,
  combineFunctions,
  formatNormalizedCopies,
  formatSortingSets,
  formatValue,
  getFunctionClass,
  getSequenceElements,
  isFunctionValue,
  MAXIMUM_ARRAY_LENGTH,
  normalizeDeeply,
  setCostModel,
  toFiniteFunction,
  toChargedFiniteSet,
  toFunctionRecord,
  type Value,
  rankString,
} from "../values";
import { getFingerprintPolynomial } from "./fingerprint";
import { zeroPad } from "./messages";

const formatCalendarVersion = (date: Date) =>
  `${date.getUTCFullYear()}.${zeroPad(date.getUTCMonth() + 1)}.${zeroPad(date.getUTCDate())}.${zeroPad(date.getUTCHours())}${zeroPad(date.getUTCMinutes())}${zeroPad(date.getUTCSeconds())}`;

// Deviation from TLC: IdThread#getLocalValues sizes its copy by idx + 1, which overflows for register 2147483647, so TLCGet("all") drops that register.
export const getRegisterFunction = <Key extends Value>(workerRegisters: Map<Key, Value>[]) =>
  createFunction(
    [...workerRegisters[0].keys()].map((key): [Value, Value] => [
      key,
      createTuple(
        workerRegisters.map((registers) => {
          const value = registers.get(key);
          // Deviation from TLC: AbstractChecker#getAllValues and Simulator#getAllValues put null in the tuple of a worker that never set the first worker's register, which TLC's operators then crash on or compare unequal.
          if (value === undefined) throw new TlaModuleError(`TLCGet(${key}) was undefined.`);
          return value;
        }),
      ),
    ]),
  );

const getWorkers = (runtime: CheckerRuntime) =>
  Array.from({ length: runtime.workers }, (_value, index) =>
    index === 0 ? runtime : (runtime.idleWorker ?? runtime),
  );

const CHECKER_KEYS = new Set([
  "diameter",
  "generated",
  "distinct",
  "queue",
  "stats",
  "config",
  "all",
  "all:named",
]);
const TLC_174_KEYS = new Set(["diameter", "distinct", "queue", "duration", "level"]);
const CHECKER_KEYS_174 = new Set(["diameter", "distinct", "queue", "level"]);

export const getCheckerConfigStrings = (seed: bigint) => [
  "bfs",
  String(seed),
  String(BigInt.asIntN(64, getFingerprintPolynomial())),
];

const getRuntimeValue = (
  runtime: CheckerRuntime,
  key: string,
  state: (Value | undefined)[] | undefined,
) => {
  const isUndefined =
    runtime.version === "1.7.4"
      ? !TLC_174_KEYS.has(key) || (!runtime.isStarted && CHECKER_KEYS_174.has(key))
      : (!runtime.isStarted || state === EMPTY_STATE) && CHECKER_KEYS.has(key);
  if (isUndefined) throw new TlaModuleError(`TLCGet(${key}) was undefined.`);
  const simulated = runtime.getSimulationValue?.(key, state);
  if (simulated !== undefined) return simulated;
  const duration = Math.floor((Date.now() - runtime.startedAt) / 1000);
  switch (key) {
    case "level":
      return state === undefined
        ? 0
        : state === EMPTY_STATE || state === PERIODIC_STATE
          ? 1
          : runtime.getLevel(state);
    case "diameter":
      return runtime.diameter;
    case "generated":
      return runtime.generatedStates;
    case "distinct":
      return runtime.distinctStates;
    case "queue":
      return runtime.queueSize;
    case "duration":
      return duration;
    case "stats":
      return createTlcRecord([
        ["queue", runtime.queueSize],
        ["distinct", runtime.distinctStates],
        ["initial", runtime.initialStates],
        ["generated", runtime.generatedStates],
        ["diameter", runtime.diameter],
        ["duration", duration],
        ["worker", 0],
      ]);
    case "config":
      return createTlcRecord([
        ["mode", "bfs"],
        ["deadlock", runtime.checkDeadlock],
        ["worker", runtime.workers],
        ["seed", String(runtime.seed)],
        ["fingerprint", String(BigInt.asIntN(64, getFingerprintPolynomial()))],
        ["install", "unknown"],
      ]);
    case "revision": {
      const now = new Date();
      return createTlcRecord([
        ["count", 0],
        ["timestamp", Math.floor(now.getTime() / 1000)],
        ["date", rankString(`${now.toISOString().slice(0, 19)}.${now.getUTCMilliseconds()}Z`)],
        ["tag", "development"],
        ["calver", rankString(formatCalendarVersion(new Date(runtime.startedAt)))],
      ]);
    }
    case "spec":
      return runtime.getSpecification();
    case "action":
      return createActionRecord(undefined);
    case "all":
      return getRegisterFunction(getWorkers(runtime).map((worker) => worker.registers));
    case "all:named":
      return getRegisterFunction(getWorkers(runtime).map((worker) => getNamedRegisters(worker)));
  }
  if (key.startsWith(NAMED_REGISTER_PREFIX)) {
    const value = state === EMPTY_STATE ? undefined : getNamedRegisters(runtime).get(key);
    if (value === undefined) throw new TlaModuleError(`TLCGet(${key}) was undefined.`);
    return value;
  }
  if (key.startsWith("-D")) return rankString(runtime.properties.get(key.slice(2)) ?? key);
  throw new TlaModuleError(`TLCGet(${key}) was undefined.`);
};

const getTlcValue = (runtime: CheckerRuntime, key: Value, context: Context | undefined) => {
  // Deviation from TLC: under -dfid, a register read or set before the search, as in ASSUME or Init, reaches a DFIDWorker that DFIDModelChecker hasn't created and throws a NullPointerException.
  if (typeof key === "number" && key >= 0) {
    const value = context?.state === EMPTY_STATE ? undefined : runtime.registers.get(key);
    if (value === undefined) throw new TlaModuleError(`TLCGet(${key}) was undefined.`);
    return value;
  }
  if (typeof key !== "string") {
    throw new TlaModuleError(
      `The argument of TLCGet should be a nonnegative integer, but instead it is:\n${prettyPrint(formatValue(key))}`,
    );
  }
  return getRuntimeValue(runtime, key, context?.state);
};

const convertLikeTlcEval = (value: Value): Value => {
  if (typeof value !== "object") return value;
  switch (value.kind) {
    case "Function": {
      if (value.functionClass === undefined) return value;
      const record = toFunctionRecord(value);
      return setCostModel(createSortedFunction(record.domain, record.range), value.costModel);
    }
    case "ModelValue":
    case "MixedSet":
    case "InfiniteSet":
    case "SequenceSet":
      return value;
    case "LazyFunction":
      return toFiniteFunction(value);
    default:
      return toChargedFiniteSet(value);
  }
};

export const createTlcOperators = (
  print: (text: string) => void,
  runtime: CheckerRuntime,
): Builtin[] => [
  defineOperator("Print", 2, (args) => {
    print(
      formatNormalizedCopies([getValue(args, 0, "Print"), getValue(args, 1, "Print")])
        .map(prettyPrint)
        .join("  "),
    );
    return getValue(args, 1, "Print");
  }),
  defineOperator("PrintT", 1, (args) => {
    print(
      prettyPrintT(formatNormalizedCopies([getValue(args, 0, "PrintT")])[0], runtime.hasUserFile),
    );
    return true;
  }),
  defineOperator("Assert", 2, (args) => {
    if (getValue(args, 0, "Assert") !== true) {
      const message = getValue(args, 1, "Assert");
      throw new TlaAssertionError(
        `The first argument of Assert evaluated to FALSE; the second argument was:\n${prettyPrint(formatValue(message))}`,
        typeof message === "string",
      );
    }
    return true;
  }),
  defineOperator("JavaTime", 0, () => Math.floor(Date.now() / 1000) & 0x7fffffff),
  defineOperator(":>", 2, (args) =>
    createFunction([[getValue(args, 0, ":>"), getValue(args, 1, ":>")]]),
  ),
  defineOperator("@@", 2, (args) => {
    const leftValue = getValue(args, 0, "@@");
    const rightValue = getValue(args, 1, "@@");
    const left = isFunctionValue(leftValue) ? toFunctionRecord(leftValue) : undefined;
    const right = isFunctionValue(rightValue) ? toFunctionRecord(rightValue) : undefined;
    if (!left) throw createModuleArgumentError("first", "@@", "function", leftValue);
    if (!right) throw createModuleArgumentError("second", "@@", "function", rightValue);
    return combineFunctions(left, right);
  }),
  defineOperator("ToString", 1, (args) =>
    rankString(formatSortingSets(getValue(args, 0, "ToString"))),
  ),
  {
    ...defineLazyOperator("TLCEval", 1, (args, context) => {
      const value = convertLikeTlcEval(getThunk(args, 0, "TLCEval")());
      if (context === undefined) normalizeDeeply(value);
      return value;
    }),
    isStateLevel: false,
  },
  defineOperator("Permutations", 1, (args) => {
    const elements = getSetArgumentElements(
      getValue(args, 0, "Permutations"),
      "Permutations",
      "a finite set",
    );
    let count = 1;
    for (let size = 2; size <= elements.length; size++) {
      count *= size;
      if (count > MAXIMUM_ARRAY_LENGTH) throw new TlaOutOfMemoryError();
    }
    const domain = Array.from(elements);
    const order = new Int32Array(domain.length);
    for (let index = 0; index < order.length; index++) order[index] = index;
    const functions: Value[] = [];
    functions.length = count;
    let position = 0;
    do {
      const range: Value[] = [];
      range.length = domain.length;
      for (let index = 0; index < order.length; index++) range[index] = domain[order[index]];
      functions[position++] = createSortedFunction(domain, range);
    } while (advancePermutation(order, 0, order.length));
    return domain.length === 0
      ? createNormalizedSet(functions)
      : { kind: "MixedSet", elements: functions };
  }),
  defineHigherOrderOperator("SortSeq", 2, (args) => {
    const sequence = getValue(args, 0, "SortSeq");
    const elements = getSequenceElements(sequence);
    if (!elements) throw createModuleArgumentError("first", "SortSeq", "natural number", sequence);
    const operator = getOperator(args, 1, "SortSeq");
    // TLC's SortSeq returns an empty TupleValue itself, which keeps the source the call stack replay gave it.
    if (elements.length === 0 && getFunctionClass(sequence) === "tuple") return sequence;
    const precedes = (left: Value, right: Value) => {
      const result = operator.call([left, right]);
      if (typeof result === "boolean") return result;
      throw createModuleArgumentError("second", "SortSeq", "boolean function", result);
    };
    const sorted = elements.slice(0, 1);
    for (const element of elements.slice(1)) {
      let position = sorted.length;
      while (position > 0 && precedes(element, sorted[position - 1])) position--;
      sorted.splice(position, 0, element);
    }
    return createTuple(sorted);
  }),
  runtime.version === "1.7.4"
    ? overrideWithJava(
        {
          ...defineStateOperator("TLCGet", 1, (args, context) =>
            getTlcValue(runtime, getValue(args, 0, "TLCGet"), context),
          ),
          isLevelConstant: true,
        },
        "public static tlc2.value.impl.Value tlc2.module.TLC.TLCGet(tlc2.value.impl.Value)",
      )
    : overrideWithJava(
        defineLazyOperator("TLCGet", 1, (args, context) =>
          getTlcValue(runtime, getThunk(args, 0, "TLCGet")(), context),
        ),
        "public static tlc2.value.impl.Value tlc2.module.TLCGetSet.TLCGetEval(tlc2.tool.impl.Tool,tla2sany.semantic.ExprOrOpArgNode[],tlc2.util.Context,tlc2.tool.TLCState,tlc2.tool.TLCState,int,tlc2.tool.coverage.CostModel)",
      ),
  {
    ...defineStateOperator("TLCSet", 2, (args, context) => {
      setTlcValue(
        runtime,
        getValue(args, 0, "TLCSet"),
        getValue(args, 1, "TLCSet"),
        context?.state,
      );
      return true;
    }),
    isStateLevel: false,
  },
  defineConstant("Any", ANY_SET),
  defineOperator("RandomElement", 1, (args) =>
    getRandomElement(getValue(args, 0, "RandomElement"), runtime.getRandom()),
  ),
];
