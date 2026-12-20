import { TlaSetBoundError } from "./errors";
import {
  addBoundedElement,
  compareValues,
  computeLikeTlcOnFailure,
  createEnumeratedSet,
  createNormalizedSet,
  createSetOperation,
  createSortedSet,
  forEachElement,
  getCardinality,
  getMaximumSetSize,
  getSetBoundMessage,
  getSortedDifference,
  getSortedIntersection,
  getSortedUnion,
  getWrittenElements,
  hasTypedModelValues,
  isBeyondSetBound,
  isElementOf,
  isEmptySet,
  isMixedSet,
  isNormalizedSet,
  isReducibleSet,
  markSortedSet,
  markStreamedSet,
  setNormalized,
  toFiniteSet,
  type IntervalValue,
  type MixedSetValue,
  type SetOperationValue,
  type SetValue,
  type Value,
} from "./values";

type ReducibleSet = SetValue | MixedSetValue | IntervalValue;

const isNormalizedReducible = (set: ReducibleSet) =>
  set.kind === "Interval" || isNormalizedSet(set);

const combineReducible = (
  operator: SetOperationValue["operator"],
  set: ReducibleSet,
  other: Value,
  onDraw: (() => void) | undefined,
): Value => {
  if (set.kind === "Interval") getCardinality(set);
  const elements = set.kind === "Interval" ? set : getWrittenElements(set);
  if (operator !== "\\cup") {
    const isKept = operator === "\\cap";
    const kept: Value[] = [];
    forEachElement(elements, (element) => {
      if (isElementOf(element, other) === isKept) addBoundedElement(kept, element);
    });
    return isNormalizedReducible(set) ? createNormalizedSet(kept) : createEnumeratedSet(kept);
  }
  if (isEmptySet(set)) return other;
  if (!isReducibleSet(other)) {
    return markStreamedSet(createSetOperation(operator, set, other, undefined));
  }
  const union: Value[] = [];
  forEachElement(elements, (element) => addBoundedElement(union, element));
  markSortedSet(other);
  forEachElement(other.kind === "Interval" ? other : toFiniteSet(other).elements, (element) => {
    onDraw?.();
    if (!isElementOf(element, set)) addBoundedElement(union, element);
  });
  return createEnumeratedSet(union);
};

export const combineSets = (
  operator: SetOperationValue["operator"],
  left: Value,
  right: Value,
  onDraw: (() => void) | undefined,
): Value => {
  const isFilteredByInterval =
    operator !== "\\cup" &&
    typeof right === "object" &&
    right.kind === "Interval" &&
    typeof left === "object" &&
    left.kind !== "Interval";
  // TLC's SetEnumValue#diff and #cap ask only the right operand about each element of an unsorted set, in written order.
  const isFilteredInWrittenOrder =
    operator !== "\\cup" &&
    typeof left === "object" &&
    left.kind === "Set" &&
    left.writtenElements !== undefined &&
    !isNormalizedSet(left);
  if (
    isReducibleSet(left) &&
    isReducibleSet(right) &&
    !isMixedSet(left) &&
    !isMixedSet(right) &&
    !isFilteredByInterval &&
    !isFilteredInWrittenOrder &&
    !hasTypedModelValues() &&
    !isBeyondSetBound(left) &&
    !isBeyondSetBound(right)
  ) {
    if (operator === "\\cup" && isEmptySet(left)) return right;
    const merge =
      operator === "\\cup"
        ? getSortedUnion
        : operator === "\\cap"
          ? getSortedIntersection
          : getSortedDifference;
    return computeLikeTlcOnFailure(
      (finiteLeft, finiteRight) => {
        const leftSet = toFiniteSet(finiteLeft);
        const rightSet = toFiniteSet(finiteRight);
        const merged = merge(leftSet, rightSet);
        if (operator === "\\cup") {
          // TLC's SetEnumValue#cup and IntervalValue#cup enumerate the right operand, which sorts it in place.
          markSortedSet(finiteRight);
          const written = getWrittenElements(leftSet);
          const added = getSortedDifference(rightSet, leftSet).elements;
          const isSorted =
            written === leftSet.elements &&
            (added.length === 0 || compareValues(written[written.length - 1], added[0]) < 0);
          if (written.length + added.length > getMaximumSetSize()) {
            throw new TlaSetBoundError(getSetBoundMessage());
          }
          if (isSorted && !isNormalizedSet(leftSet)) return merged;
          const union = merged === leftSet ? createSortedSet(merged.elements) : merged;
          if (!isSorted) union.writtenElements = [...written, ...added];
          return union;
        }
        if (merged === leftSet && isNormalizedSet(leftSet)) return merged;
        const kept = merged === leftSet ? createSortedSet(merged.elements) : merged;
        setNormalized(kept, isNormalizedReducible(finiteLeft));
        return kept;
      },
      (reducibleLeft, reducibleRight) =>
        combineReducible(operator, reducibleLeft, reducibleRight, onDraw),
      left,
      right,
    );
  }
  if (isReducibleSet(left)) return combineReducible(operator, left, right, onDraw);
  if (operator !== "\\" && isReducibleSet(right))
    return combineReducible(operator, right, left, onDraw);
  return markStreamedSet(createSetOperation(operator, left, right, undefined));
};
