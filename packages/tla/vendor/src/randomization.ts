import { createModuleArgumentError, defineOperator, getValue, overrideWithJava } from "./builtins";
import { TlaEvaluationError } from "./errors";
import type { Builtin } from "./evaluate";
import { getHashMapOrder, getLongHash } from "./java-hash";
import { parseJavaDouble } from "./java-string";
import type { CheckerRuntime } from "./runtime";
import { getTlcFingerprint } from "./tlc/fingerprint";
import {
  getEnumeratedFactors,
  getNormalizedElements,
  getRandomSubset,
  type JavaRandom,
} from "./tlc/random";
import {
  createEnumeratedSet,
  createSet,
  getCardinality,
  isTlcEnumerable,
  isFiniteSet,
  isOverriddenSet,
  isSetValue,
  getMaximumSetSize,
  getSetBoundMessage,
  markNormalized,
  MAXIMUM_JAVA_ARRAY_LENGTH,
  toFiniteSet,
  type Value,
} from "./values";

const RANDOM_SUBSET_SIGNATURE =
  "public static tlc2.value.impl.Value tlc2.module.Randomization.RandomSubset(tlc2.value.impl.Value,tlc2.value.impl.Value)";

const getCount = (value: Value, position: string, name: string) => {
  if (typeof value !== "number" || value < 0) {
    throw createModuleArgumentError(position, name, "nonnegative integer", value);
  }
  return value;
};

// TLC's getRandomSetOfSubsets adds each subset to a HashSet sized picks * probability, whose hashCode fingerprints it and so sorts every set it holds, and returns the subsets unsorted in the HashSet's order.
const tossSubsets = (elements: Value[], picks: number, probability: number, random: JavaRandom) => {
  const subsets = new Map<bigint, Value>();
  for (let pick = 0; pick < picks; pick++) {
    const subset = createSet(elements.filter(() => random.nextDouble() < probability));
    markNormalized(subset);
    const fingerprint = getTlcFingerprint([subset]);
    if (!subsets.has(fingerprint)) subsets.set(fingerprint, subset);
  }
  return createEnumeratedSet(
    getHashMapOrder(
      subsets.values(),
      (subset) => getLongHash(getTlcFingerprint([subset])),
      Math.trunc(picks * probability),
    ),
  );
};

const getRandomSetOfSubsets = (args: Value[], runtime: CheckerRuntime) => {
  const name = "RandomSetOfSubsets";
  const picks = getCount(getValue(args, 0, name), "first", name);
  const size = getCount(getValue(args, 1, name), "second", name);
  const set = getValue(args, 2, name);
  if (!isTlcEnumerable(set) || !isFiniteSet(set)) {
    throw createModuleArgumentError("third", name, "finite set", set);
  }
  const elements = getNormalizedElements(set);
  if (elements.length < 31 && picks > 2 ** elements.length) {
    throw createModuleArgumentError(
      "first",
      name,
      `nonnegative integer that is smaller than the subset's size of 2^${elements.length}`,
      picks,
    );
  }
  if (elements.length < size) {
    throw createModuleArgumentError(
      "second",
      name,
      "nonnegative integer in range 0..Cardinality(S)",
      size,
    );
  }
  return tossSubsets(
    elements,
    picks,
    elements.length === 0 ? 0 : size / elements.length,
    runtime.getRandom(),
  );
};

// TLC's Java class names the operator RandomSubsetSetProbability in its errors.
export const createRandomSubsetSet = (runtime: CheckerRuntime) =>
  defineOperator("RandomSubsetSet", 3, (args) => {
    const name = "RandomSubsetSetProbability";
    const picks = getCount(getValue(args, 0, name), "first", name);
    const text = getValue(args, 1, name);
    if (typeof text !== "string") {
      throw createModuleArgumentError(
        "second",
        name,
        "string literal representing a probability",
        text,
      );
    }
    const probability = parseJavaDouble(text);
    if (probability === undefined || probability < 0 || probability > 1) {
      throw createModuleArgumentError(
        "second",
        name,
        "string literal does not represent a parsable probability",
        text,
      );
    }
    const set = getValue(args, 2, name);
    if (!isSetValue(set) || isOverriddenSet(set) || !isFiniteSet(set)) {
      throw createModuleArgumentError("third", name, "finite set", set);
    }
    const size = getCardinality(set);
    if (32 - Math.clz32(picks) > size && picks > 1 << size) {
      throw createModuleArgumentError(
        "first",
        name,
        `nonnegative integer that is smaller than the subset's size of 2^${size}`,
        picks,
      );
    }
    return tossSubsets(toFiniteSet(set).elements, picks, probability, runtime.getRandom());
  });

const ALLOCATING_FIRST_KINDS = new Set(["Interval", "FunctionSet", "RecordSet", "ProductSet"]);

export const createRandomizationOperators = (runtime: CheckerRuntime): Builtin[] => [
  overrideWithJava(
    defineOperator("RandomSubset", 2, (args) => {
      // Deviation from TLC: Randomization#RandomSubset passes a negative count to new ValueVec, which throws a NegativeArraySizeException.
      const count = getCount(getValue(args, 0, "RandomSubset"), "first", "RandomSubset");
      const set = getValue(args, 1, "RandomSubset");
      if (!isTlcEnumerable(set) || !isFiniteSet(set)) {
        throw createModuleArgumentError("second", "RandomSubset", "a finite set", set);
      }
      const factors = getEnumeratedFactors(set, runtime.version);
      if (factors) {
        const size = factors.reduce<number>(
          (total, factor) => total * toFiniteSet(factor).elements.length,
          1,
        );
        if (size > getMaximumSetSize()) {
          throw new TlaEvaluationError(getSetBoundMessage());
        }
      }
      // TLC's getRandomSubset allocates new ValueVec(k) after toSetEnum, or first for an interval or a SetOfFcnsOrRcdsValue, and the JVM refuses an array past 2^31 - 3.
      if (runtime.version === "master" && count > MAXIMUM_JAVA_ARRAY_LENGTH) {
        if (typeof set !== "object" || !ALLOCATING_FIRST_KINDS.has(set.kind)) toFiniteSet(set);
        throw new TlaEvaluationError("Requested array size exceeds VM limit");
      }
      return createEnumeratedSet(getRandomSubset(count, set, runtime.getRandom(), runtime.version));
    }),
    RANDOM_SUBSET_SIGNATURE,
  ),
  overrideWithJava(
    defineOperator("RandomSetOfSubsets", 3, (args) => getRandomSetOfSubsets(args, runtime)),
    "public static tlc2.value.impl.Value tlc2.module.Randomization.RandomSetOfSubsets(tlc2.value.impl.Value,tlc2.value.impl.Value,tlc2.value.impl.Value)",
  ),
];
