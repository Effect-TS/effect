import type { Natives } from "./js-tla-native";
import { TlaEvaluationError, TlaModuleError } from "./errors";
import { combineSets } from "./set-operations";
import {
  checkJavaArity,
  createModuleArgumentError,
  createOverflowError,
  defineArithmetic,
  defineBinary,
  defineComparison,
  defineConstant,
  defineHigherOrderOperator,
  defineOperator,
  getBoolean,
  getOperator,
  getThunk,
  getJavaSignature,
  getJavaInteger,
  getValue,
  isOutOfRange,
  overrideWithJava,
} from "./builtins";
import type { Builtin, Context } from "./evaluate";
import { prettyPrint } from "./pretty-print";
import type { CheckerRuntime } from "./runtime";
import { BAGS_OPERATORS } from "./bags";
import { createIoUtilsOperators, createJsonOperators, type FileSystem } from "./json";
import { createTlcTraceOperators } from "./tlc/value-stream";
import { createRandomizationOperators, createRandomSubsetSet } from "./randomization";
import {
  createPossibleOperators,
  createTlcExtOperators,
  createTraceStateOperator,
} from "./tlc/tlcext-operators";
import { createTlcOperators } from "./tlc/tlc-operators";
import { TLC_JAVA_METHODS } from "./tlc/jar-data";
import {
  appendPageRecord,
  addBoundedElement,
  ANY_SET,
  createUnsortedCopy,
  isCanonicalPage,
  stringToUnits,
  TextUnits,
  truncatePage,
  createSet,
  copySequence,
  createTuple,
  formatValue,
  getCardinality,
  getChargedSet,
  getDomainLikeTlc,
  getFunctionClass,
  someStreamedElement,
  isElementOf,
  isIntervalSubset,
  getSequenceElements,
  isEnumerable,
  isFiniteSet,
  isFunctionValue,
  isOverriddenSet,
  computeLikeTlcOnFailure,
  markNormalized,
  markStreamedSet,
  isSetValue,
  setCostModel,
  toFiniteSet,
  getSortedUnion,
  getTupleCostModel,
  getValueKey,
  getWrittenElements,
  isEqualLikeTlc,
  createEnumeratedSet,
  createUnion,
  EMPTY_SET,
  hasTypedModelValues,
  isEnumeratedSet,
  isMixedSet,
  type MixedSetValue,
  type SetOperationValue,
  type SetValue,
  type Value,
  rankString,
} from "./values";
import type { TlcVersion } from "./tlc/version";
import { hasSanyStandardModule } from "./sany/standard-loader";
import { getCommunityOverrides } from "./community-modules";

const BOOLEAN_SET = createSet([false, true]);
markNormalized(BOOLEAN_SET);

const getBalancedUnion = (sets: SetValue[], start: number, end: number): SetValue => {
  if (end - start === 1) return sets[start];
  const middle = (start + end) >> 1;
  return getSortedUnion(getBalancedUnion(sets, start, middle), getBalancedUnion(sets, middle, end));
};

const SET_OPERATORS: SetOperationValue["operator"][] = ["\\cup", "\\cap", "\\"];

const defineShortCircuit = (
  name: string,
  compute: (left: boolean, right: () => boolean) => boolean,
): Builtin => {
  const getArgument = (args: Value[], index: number) =>
    getBoolean([getThunk(args, index, name)()], 0, name);
  return {
    ...defineOperator(name, 2, (args) => compute(getArgument(args, 0), () => getArgument(args, 1))),
    evaluateBinary: undefined,
    isLazy: true,
  };
};

export const CORE_OPERATORS: Builtin[] = [
  defineConstant("TRUE", true),
  defineConstant("FALSE", false),
  defineConstant("BOOLEAN", BOOLEAN_SET),
  overrideWithJava(
    defineConstant("STRING", { kind: "InfiniteSet", name: "STRING" }),
    "public static tlc2.value.impl.Value tlc2.module.Strings.STRING()",
  ),
  defineBinary("=", isEqualLikeTlc),
  defineBinary("#", (left, right) => !isEqualLikeTlc(left, right)),
  defineOperator("~", 1, (args) => !getBoolean(args, 0, "~")),
  defineOperator("<=>", 2, (args) => getBoolean(args, 0, "<=>") === getBoolean(args, 1, "<=>")),
  defineShortCircuit("/\\", (left, right) => left && right()),
  defineShortCircuit("\\/", (left, right) => left || right()),
  defineShortCircuit("=>", (left, right) => !left || right()),
  defineOperator("\\in", 2, (args) =>
    isElementOf(getValue(args, 0, "\\in"), getValue(args, 1, "\\in")),
  ),
  defineOperator(
    "\\notin",
    2,
    (args) => !isElementOf(getValue(args, 0, "\\notin"), getValue(args, 1, "\\notin")),
  ),
  defineBinary("\\subseteq", (left, right) => {
    if (typeof left === "object" && left.kind === "Interval") {
      return isIntervalSubset(left, right, isElementOf);
    }
    if (!isSetValue(left)) {
      throw new TlaEvaluationError(`\\subseteq expects a set but received ${formatValue(left)}`);
    }
    const isPowerSets =
      typeof left === "object" &&
      left.kind === "Subset" &&
      typeof right === "object" &&
      right.kind === "Subset" &&
      isEnumerable(left.base);
    const streamed = isPowerSets ? left.base : left;
    const superset = isPowerSets ? right.base : right;
    return !someStreamedElement(streamed, (element) => !isElementOf(element, superset));
  }),
  ...SET_OPERATORS.map((operator) =>
    defineOperator(operator, 2, (args) =>
      combineSets(operator, getValue(args, 0, operator), getValue(args, 1, operator), undefined),
    ),
  ),
  defineOperator("SUBSET", 1, (args) => ({
    kind: "Subset",
    base: getValue(args, 0, "SUBSET"),
    cost: undefined,
  })),
  defineOperator("UNION", 1, (args) => {
    const outer = getValue(args, 0, "UNION");
    const written = isEnumeratedSet(outer) ? getWrittenElements(outer) : [];
    const sets = written.filter(isEnumeratedSet);
    if (!isEnumeratedSet(outer) || sets.length !== written.length) {
      return markStreamedSet(createUnion(outer, undefined));
    }
    const added: Value[] = [];
    for (let setIndex = 0; setIndex < sets.length; setIndex++) {
      const elements = getWrittenElements(sets[setIndex]);
      for (let index = 0; index < elements.length; index++) added.push(elements[index]);
    }
    const getUnionLikeTlc = () => {
      const union: MixedSetValue = { kind: "MixedSet", elements: [] };
      for (const member of added) {
        if (!isElementOf(member, union)) addBoundedElement(union.elements, member);
      }
      return createEnumeratedSet(union.elements);
    };
    if (isMixedSet(outer) || sets.some(isMixedSet) || hasTypedModelValues())
      return getUnionLikeTlc();
    if (sets.length === 0) return EMPTY_SET;
    // eslint-disable-next-line unicorn/no-new-array
    const convertedSets = new Array<SetValue>(sets.length);
    for (let index = 0; index < sets.length; index++)
      convertedSets[index] = toFiniteSet(sets[index]);
    return computeLikeTlcOnFailure(
      (finiteSets: SetValue[]) =>
        createUnsortedCopy(getBalancedUnion(finiteSets, 0, finiteSets.length), added),
      getUnionLikeTlc,
      convertedSets,
      undefined,
    );
  }),
  defineOperator("DOMAIN", 1, (args) => {
    const value = getValue(args, 0, "DOMAIN");
    if (!isFunctionValue(value)) {
      throw new TlaEvaluationError(`DOMAIN expects a function but received ${formatValue(value)}`);
    }
    return getDomainLikeTlc(value);
  }),
];

const NEG_SIGNATURE = getJavaSignature("Integers", "Neg", "IntValue", 1);

const createArithmeticOperators = (module: string) => {
  const dotDotSignature = getJavaSignature(module, "DotDot", "IntervalValue", 2);
  return [
    defineArithmetic(module, "+", "Plus", (left, right) => left + right),
    defineArithmetic(module, "-", "Minus", (left, right) => left - right),
    defineArithmetic(module, "*", "Times", (left, right) => left * right),
    defineArithmetic(module, "^", "Expt", (base, exponent) => {
      if (exponent < 0) {
        throw new TlaModuleError(
          `The second argument of ^ should be a natural number, but instead it is:\n${exponent}`,
        );
      }
      if (base === 0 && exponent === 0) throw new TlaModuleError("0^0 is undefined.");
      return base ** exponent;
    }),
    defineArithmetic(module, "\\div", "Divide", (left, right) => {
      if (right === 0) throw new TlaModuleError("The second argument of \\div is 0.");
      const quotient = Math.floor(left / right);
      if (isOutOfRange(quotient)) throw createOverflowError(`${left} \\div ${right}`);
      return quotient;
    }),
    defineArithmetic(module, "%", "Mod", (left, right) => {
      if (right <= 0) {
        throw new TlaModuleError(
          `The second argument of % should be a positive number, but instead it is:\n${right}`,
        );
      }
      return ((left % right) + right) % right;
    }),
    checkJavaArity(
      defineBinary("..", (low, high) => {
        // TLC's MethodHandle casts the last argument first.
        const highNumber = getJavaInteger(high, dotDotSignature);
        return { kind: "Interval", low: getJavaInteger(low, dotDotSignature), high: highNumber };
      }),
      dotDotSignature,
    ),
  ];
};

const NATURALS_ARITHMETIC = createArithmeticOperators("Naturals");

const INTEGERS_ARITHMETIC = createArithmeticOperators("Integers");

export const getIntegersArithmetic = (builtin: Builtin) => {
  const index = NATURALS_ARITHMETIC.indexOf(builtin);
  return index === -1 ? undefined : INTEGERS_ARITHMETIC[index];
};

// TLC's Naturals#GEQ names itself > in its errors.
const createComparisonOperators = (module: string) => {
  const getSignature = (method: string, result = "tlc2.value.IBoolValue") =>
    `public static ${result} tlc2.module.${module}.${method}(tlc2.value.impl.Value,tlc2.value.impl.Value)`;
  const isIntegers = module === "Integers";
  return [
    overrideWithJava(
      defineComparison("<", (left, right) => left < right),
      getSignature("LT"),
    ),
    overrideWithJava(
      defineComparison(">", (left, right) => left > right),
      isIntegers ? getSignature("GT", "tlc2.value.impl.BoolValue") : getSignature("GT"),
    ),
    overrideWithJava(
      defineComparison("<=", (left, right) => left <= right),
      getSignature("LE"),
    ),
    overrideWithJava(
      defineComparison(">=", (left, right) => left >= right, isIntegers ? ">=" : ">"),
      getSignature("GEQ"),
    ),
  ];
};

const NAT = { kind: "InfiniteSet", name: "Nat" } as const;

const NATURALS_OPERATORS = [
  overrideWithJava(defineConstant("Nat", NAT), getJavaSignature("Naturals", "Nat", "Value", 0)),
  ...NATURALS_ARITHMETIC,
  ...createComparisonOperators("Naturals"),
];

const INTEGERS_OPERATORS = [
  overrideWithJava(defineConstant("Nat", NAT), getJavaSignature("Integers", "Nat", "Value", 0)),
  overrideWithJava(
    defineConstant("Int", { kind: "InfiniteSet", name: "Int" }),
    getJavaSignature("Integers", "Int", "Value", 0),
  ),
  ...INTEGERS_ARITHMETIC,
  ...createComparisonOperators("Integers"),
  checkJavaArity(
    defineOperator("-.", 1, (args) => {
      const value = getJavaInteger(getValue(args, 0, "-"), NEG_SIGNATURE);
      if (isOutOfRange(-value)) throw createOverflowError(`-${value}`);
      return -value;
    }),
    NEG_SIGNATURE,
  ),
];

const getSequenceArgument = (args: Value[], index: number, message: string) => {
  const value = getValue(args, index, message);
  const elements = getSequenceElements(value);
  if (!elements) throw new TlaModuleError(`${message}\n${prettyPrint(formatValue(value))}`);
  return elements;
};

const getSequenceOrString = (args: Value[], index: number, message: string) => {
  const value = getValue(args, index, message);
  return typeof value === "string" ? value : getSequenceArgument(args, index, message);
};

const getSequenceView = (args: Value[], operator: "Len" | "Tail" | "SubSeq") => {
  const value = args[0];
  if (value instanceof TextUnits || typeof value === "string") return value;
  if (typeof value === "object" && value.kind === "Function" && value.functionClass === "tuple") {
    return value.range;
  }
  const position = operator === "SubSeq" ? "first " : "";
  return getSequenceArgument(args, 0, getSequenceMessage(position, operator));
};

const getSubSeqIndex = (args: Value[], index: number, position: string) => {
  const value = getValue(args, index, "SubSeq");
  if (typeof value !== "number") {
    throw createModuleArgumentError(position, "SubSeq", "natural number", value);
  }
  return value;
};

const sliceSequence = (sequence: string | Value[] | TextUnits, start: number, end?: number) => {
  if (sequence instanceof TextUnits) return stringToUnits(sequence.text.slice(start, end));
  return typeof sequence === "string"
    ? rankString(sequence.slice(start, end))
    : createTuple(sequence.slice(start, end));
};

const getSequenceMessage = (position: string, name: string) =>
  `The ${position}argument of ${name} should be a sequence, but instead it is:`;

const getEvaluatingMessage = (form: string, kind: string) =>
  `Evaluating an expression of the form ${form} when s is not a ${kind}:`;

const withJavaMethods = (module: string, operators: Builtin[]) => {
  const methods = TLC_JAVA_METHODS.get(module);
  if (!methods) return operators;
  return operators.map((operator) => {
    const signature = methods.get(operator.name);
    return signature ? overrideWithJava(operator, signature) : operator;
  });
};

const CONCAT_LEFT_SEQUENCE_MESSAGE = getEvaluatingMessage("s \\o t", "sequence");
const CONCAT_RIGHT_SEQUENCE_MESSAGE = getEvaluatingMessage("t \\o s", "sequence");
const CONCAT_RIGHT_STRING_MESSAGE = getEvaluatingMessage("t \\o s", "string");
const APPEND_174_MESSAGE = getEvaluatingMessage("Append(v, s)", "sequence");
const APPEND_18_MESSAGE = getEvaluatingMessage("Append(s, v)", "sequence");
const HEAD_MESSAGE = getSequenceMessage("", "Head");

const createSequencesOperators = (version: TlcVersion) => {
  const appendMessage = version === "1.7.4" ? APPEND_174_MESSAGE : APPEND_18_MESSAGE;
  return withJavaMethods("Sequences", [
    defineOperator("Seq", 1, (args) => ({ kind: "SequenceSet", base: getValue(args, 0, "Seq") })),
    defineOperator("Len", 1, (args) => getSequenceView(args, "Len").length),
    defineOperator("\\o", 2, (args) => {
      const first = args[0];
      const second = args[1];
      if (first instanceof TextUnits && second instanceof TextUnits) {
        return stringToUnits(first.text + second.text);
      }
      if (
        typeof first === "object" &&
        first.kind === "Function" &&
        first.functionClass === "tuple" &&
        typeof second === "object" &&
        second.kind === "Function" &&
        second.functionClass === "tuple"
      ) {
        if (first instanceof TextUnits) {
          if (second.range.length === 0) return first;
        } else if (second instanceof TextUnits) {
          if (first.range.length === 0) return second;
        } else {
          const leftRange = first.range;
          const rightRange = second.range;
          const leftLength = leftRange.length;
          const rightLength = rightRange.length;
          if (leftLength === 0) return second;
          if (rightLength === 0) return first;
          // eslint-disable-next-line unicorn/no-new-array
          const combined = new Array<Value>(leftLength + rightLength);
          for (let index = 0; index < leftLength; index++) combined[index] = leftRange[index];
          for (let index = 0; index < rightLength; index++) {
            combined[leftLength + index] = rightRange[index];
          }
          return createTuple(combined);
        }
      }
      const left = getSequenceOrString(args, 0, CONCAT_LEFT_SEQUENCE_MESSAGE);
      if (typeof left !== "string") {
        const right = getSequenceArgument(args, 1, CONCAT_RIGHT_SEQUENCE_MESSAGE);
        const kept =
          left.length === 0
            ? getValue(args, 1, "\\o")
            : right.length === 0
              ? getValue(args, 0, "\\o")
              : undefined;
        if (kept !== undefined && getFunctionClass(kept) === "tuple") return kept;
        return setCostModel(createTuple(left.concat(right)), getTupleCostModel(kept));
      }
      const right = getValue(args, 1, "\\o");
      if (typeof right !== "string") {
        throw new TlaModuleError(
          `${CONCAT_RIGHT_STRING_MESSAGE}\n${prettyPrint(formatValue(right))}`,
        );
      }
      return rankString(left + right);
    }),
    defineOperator("Append", 2, (args) => {
      const first = args[0];
      const item = args[1];
      if (
        typeof first === "object" &&
        first.kind === "Function" &&
        first.functionClass === "tuple" &&
        first.costModel === undefined &&
        item !== undefined &&
        !isCanonicalPage(first)
      ) {
        const range = first.range;
        const length = range.length;
        // eslint-disable-next-line unicorn/no-new-array
        const next = new Array<Value>(length + 1);
        for (let index = 0; index < length; index++) next[index] = range[index];
        next[length] = item;
        return createTuple(next);
      }
      const sequence = getValue(args, 0, appendMessage);
      const value = getValue(args, 1, "Append");
      if (isCanonicalPage(sequence)) return appendPageRecord(sequence, value);
      const elements = getSequenceArgument(args, 0, appendMessage);
      const next = elements.slice();
      next.push(value);
      return createTuple(next);
    }),
    defineOperator("Head", 1, (args) => {
      const elements = getSequenceArgument(args, 0, HEAD_MESSAGE);
      if (elements.length === 0)
        throw new TlaModuleError("Attempted to apply Head to the empty sequence.");
      return elements[0];
    }),
    defineOperator("Tail", 1, (args) => {
      const sequence = getSequenceView(args, "Tail");
      if (sequence.length === 0)
        throw new TlaModuleError("Attempted to apply Tail to the empty sequence.");
      return sliceSequence(sequence, 1);
    }),
    defineOperator("SubSeq", 3, (args) => {
      const first = args[0];
      if (isCanonicalPage(first)) {
        const start = getSubSeqIndex(args, 1, "second");
        const end = getSubSeqIndex(args, 2, "third");
        if (start === 1 && end >= 1 && end <= first.records.length) return truncatePage(first, end);
      }
      const sequence = getSequenceView(args, "SubSeq");
      const start = getSubSeqIndex(args, 1, "second");
      const end = getSubSeqIndex(args, 2, "third");
      if (start > end) return sliceSequence(sequence, 0, 0);
      const outOfDomain =
        start < 1 || start > sequence.length
          ? { position: "second", value: start }
          : end > sequence.length
            ? { position: "third", value: end }
            : undefined;
      if (outOfDomain) {
        throw new TlaModuleError(
          `The ${outOfDomain.position} argument of SubSeq must be in the domain of its first argument:\n${prettyPrint(formatValue(getValue(args, 0, "SubSeq")))}\n, but instead it is\n${outOfDomain.value}`,
        );
      }
      if (
        start === 1 &&
        end === sequence.length &&
        typeof first === "object" &&
        first.kind === "Function"
      ) {
        return copySequence(first);
      }
      return sliceSequence(sequence, start - 1, end);
    }),
    defineHigherOrderOperator("SelectSeq", 2, (args) => {
      const test = getOperator(args, 1, "SelectSeq");
      return createTuple(
        getSequenceArgument(args, 0, getSequenceMessage("first ", "SelectSeq")).filter(
          (element) => {
            const result = test.call([element]);
            if (typeof result !== "boolean") {
              throw new TlaModuleError(
                `The second argument of SelectSeq should be a boolean-valued operator, but instead it is:\n<Operator ${test.name}>`,
              );
            }
            return result;
          },
        ),
      );
    }),
  ]);
};

const createFiniteSetsOperators = (version: TlcVersion) =>
  withJavaMethods("FiniteSets", [
    defineOperator("IsFiniteSet", 1, (args) => isFiniteSet(getValue(args, 0, "IsFiniteSet"))),
    defineOperator("Cardinality", 1, (args) => {
      const set = getValue(args, 0, "Cardinality");
      if (
        !isSetValue(set) ||
        (typeof set === "object" && (set.kind === "InfiniteSet" || set.kind === "SequenceSet"))
      ) {
        throw new TlaModuleError(
          `Attempted to compute cardinality of the value\n${prettyPrint(formatValue(set))}`,
        );
      }
      return getCardinality(set, version, getChargedSet(set)?.cost?.charges);
    }),
  ]);

const TRANSITIVE_CLOSURE_OPERATORS = [
  overrideWithJava(
    defineOperator("Warshall", 1, (args) => {
      const relation = getValue(args, 0, "Warshall");
      if (!isSetValue(relation) || isOverriddenSet(relation)) {
        throw new TlaModuleError(
          `Applying TransitiveClosure to the following value,\nwhich is not an enumerable set:\n${prettyPrint(formatValue(relation))}`,
        );
      }
      // TLC sizes the relation, which normalizes it.
      getCardinality(relation);
      const nodes: Value[] = [];
      const nodeIndices = new Map<string, number>();
      const getNodeIndex = (node: Value) => {
        const key = getValueKey(node);
        const index = nodeIndices.get(key) ?? nodes.length;
        if (index === nodes.length) {
          nodeIndices.set(key, index);
          nodes.push(node);
        }
        return index;
      };
      const edges = toFiniteSet(relation).elements.map((edge) => {
        const ends = getSequenceElements(edge);
        if (ends?.length !== 2) {
          throw new TlaModuleError(
            `Attempted to apply TransitiveClosure to a set containing\nthe following value:\n${prettyPrint(formatValue(edge))}`,
          );
        }
        return [getNodeIndex(ends[0]), getNodeIndex(ends[1])];
      });
      const matrix = nodes.map(() => nodes.map(() => false));
      for (const edge of edges) {
        matrix[edge[0]][edge[1]] = true;
      }
      for (let middle = 0; middle < nodes.length; middle++) {
        for (let from = 0; from < nodes.length; from++) {
          if (!matrix[from][middle]) continue;
          for (let target = 0; target < nodes.length; target++) {
            if (matrix[middle][target]) matrix[from][target] = true;
          }
        }
      }
      return createEnumeratedSet(
        nodes.flatMap((from, fromIndex) =>
          nodes.flatMap((target, toIndex) =>
            matrix[fromIndex][toIndex] ? [createTuple([from, target])] : [],
          ),
        ),
      );
    }),
    "public static tlc2.value.impl.Value tlc2.module.TransitiveClosure.Warshall(tlc2.value.impl.Value)",
  ),
];

export const getJavaOverrides = (
  name: string,
  print: (text: string) => void,
  runtime: CheckerRuntime,
  files: FileSystem,
  evaluateReplaced: (name: string, args: Value[], context: Context | undefined) => Value,
  getVariableNames: () => string[],
  overriddenModules: ReadonlySet<string> | undefined,
  environmentVariables: ReadonlyMap<string, string>,
  definitionNames: readonly string[],
  natives: Natives | undefined,
) => {
  const community = overriddenModules?.has(name)
    ? getCommunityOverrides(name, files, environmentVariables)
    : undefined;
  if (name === "IOUtils") {
    return [...createIoUtilsOperators(files, evaluateReplaced), ...(community ?? [])];
  }
  if (community) return community;
  if (name === "TransitiveClosure") return TRANSITIVE_CLOSURE_OPERATORS;
  const nativeOverrides = natives?.getOverrides(name, evaluateReplaced, definitionNames);
  if (nativeOverrides) return nativeOverrides;
  if (name === "AnySet") {
    return [
      overrideWithJava(
        defineConstant("ANY", ANY_SET),
        "public static tlc2.value.impl.Value tlc2.module.AnySet.ANY()",
      ),
    ];
  }
  if (name === "_TLCTrace") {
    return [...createTlcTraceOperators(files, getVariableNames), createTraceStateOperator(runtime)];
  }
  if (name === "_JsonTrace") return [createTraceStateOperator(runtime)];
  if (!hasSanyStandardModule(name, runtime.version)) return undefined;
  const operators = getStandardOperators(name, print, runtime, files);
  return name === "Randomization" && operators
    ? [...operators, createRandomSubsetSet(runtime)]
    : operators;
};

export const STANDARD_DEPENDENCIES = new Map([
  ["Integers", ["Naturals"]],
  ["Sequences", ["Naturals"]],
  ["FiniteSets", ["Naturals", "Sequences"]],
  ["TLC", ["Naturals", "Sequences", "FiniteSets"]],
  ["_Possible", ["TLC", "TLCExt", "Naturals", "Sequences", "FiniteSets", "Integers"]],
  ["Json", ["Sequences", "FiniteSets", "TLC", "Naturals"]],
  ["TLCExt", ["TLC", "Integers", "Naturals", "Sequences", "FiniteSets"]],
]);

export const STANDARD_EXTENDS = new Map([["Integers", ["Naturals"]]]);

export const getStandardOperators = (
  name: string,
  print: (text: string) => void,
  runtime: CheckerRuntime,
  files: FileSystem,
): Builtin[] | undefined => {
  switch (name) {
    case "Naturals":
      return NATURALS_OPERATORS;
    case "Integers":
      return INTEGERS_OPERATORS;
    case "Sequences":
      return createSequencesOperators(runtime.version);
    case "FiniteSets":
      return createFiniteSetsOperators(runtime.version);
    case "TLC":
      return withJavaMethods("TLC", createTlcOperators(print, runtime));
    case "Randomization":
      return createRandomizationOperators(runtime);
    case "_Possible":
      return createPossibleOperators(print, runtime);
    case "Json":
      return createJsonOperators(files);
    case "Bags":
      return withJavaMethods("Bags", BAGS_OPERATORS);
    case "TLCExt":
      return withJavaMethods("TLCExt", createTlcExtOperators(runtime));
    default:
      return undefined;
  }
};
