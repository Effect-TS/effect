import type { BoundPattern, Expression } from "./ast";
import type { Substitution } from "./config";
import { TlaConfigError, TlaEvaluationError, UNEXPECTED_EXCEPTION } from "./errors";
import { EXIT_STATUS, setExitCode } from "./exit-codes";
import { MESSAGE_CODE, withProcessException } from "./tlc/messages";
import { evaluate, getBuiltin, getConfigNameDefinition, type Environment } from "./evaluate";
import { parenthesizedRanges } from "./parser";
import { getKeyName } from "./resolve";
import {
  convertAndCacheSet,
  compareReceiver,
  compareValues,
  createChangedFunction,
  createEnumeratedSet,
  createFunction,
  createModelValue,
  createSet,
  createSortedFunction,
  createSortedSet,
  formatValue,
  getRepeatedKey,
  getWrittenElements,
  hasTypedModelValues,
  isEnumerable,
  isEnumeratedSet,
  isEqualLikeTlc,
  isFunctionValue,
  isModelValue,
  isSetValue,
  normalizeUnsortedFunction,
  setTrace,
  sortWrittenPairsLikeTlc,
  toFiniteFunction,
  toFiniteSet,
  type ModelValue,
  type Value,
} from "./values";

export type Images = Map<string, ModelValue>;

const getPermutationKey = (permutation: Images) =>
  [...permutation]
    .map((entry) => `${entry[0]}>${entry[1].name}`)
    .sort()
    .join(",");

const composePermutations = (first: Images, second: Images) => {
  const composed: Images = new Map();
  const names = new Set([...first.keys(), ...second.keys()]);
  for (const name of names) {
    const image = first.get(name);
    const mapped = image && second.get(image.name);
    if (mapped) {
      if (!isEqualLikeTlc(createModelValue(name), mapped)) composed.set(name, mapped);
      continue;
    }
    const result = image ?? second.get(name);
    if (result) composed.set(name, result);
  }
  return composed;
};

const createSymmetryError = (message: string) =>
  setExitCode(new TlaEvaluationError(`${UNEXPECTED_EXCEPTION}${message}`), EXIT_STATUS.error);

const toImages = (value: Value) => {
  const functionValue = toFiniteFunction(value);
  const permutation: Images = new Map();
  for (const [index, key] of functionValue.domain.entries()) {
    const image = functionValue.range[index];
    if (!isModelValue(key) || !isModelValue(image)) {
      throw new TlaEvaluationError("Symmetry function must have model values as domain and range.");
    }
    if (!isEqualLikeTlc(key, image)) permutation.set(key.name, image);
  }
  return permutation;
};

const getBoundImage = (pattern: BoundPattern, set: Expression | undefined) => {
  const names = pattern.kind === "Name" ? pattern.name : `<<${pattern.names.join(",")}>>`;
  return set ? `${names}\\in${getOperandImage(set)}` : names;
};

const getExpressionImage = (expression: Expression): string => {
  if (expression.kind === "Identifier") return getKeyName(expression.name);
  if (expression.kind === "Number") return expression.text ?? String(expression.value);
  if (expression.kind === "SetEnumeration") {
    return `{${expression.elements.map(getOperandImage).join(",")}}`;
  }
  if (expression.kind === "Choose") {
    return `CHOOSE${getBoundImage(expression.pattern, expression.set)}:${getOperandImage(expression.body)}`;
  }
  if (expression.kind === "Tuple")
    return `<<${expression.elements.map(getOperandImage).join(",")}>>`;
  if (expression.kind === "Record") {
    const fields = expression.fields.map(
      (field) => `${field.name}|->${getOperandImage(field.value)}`,
    );
    return `[${fields.join(",")}]`;
  }
  if (expression.kind === "FunctionConstruction") {
    const bounds = expression.bounds.map((bound) => getBoundImage(bound.pattern, bound.set));
    return `[${bounds.join(",")}|->${getOperandImage(expression.body)}]`;
  }
  if (expression.kind !== "Apply") return "";
  const args = expression.args.map(getOperandImage);
  const operator = getKeyName(expression.operator);
  return /^[A-Za-z_]/.test(operator) ? `${operator}(${args.join(",")})` : args.join(operator);
};

// SANY gives a parenthesized expression the syntax node inside the parentheses, so only an operand keeps them.
const getOperandImage = (expression: Expression) =>
  parenthesizedRanges.has(expression)
    ? `(${getExpressionImage(expression)})`
    : getExpressionImage(expression);

const isPermutations = (
  expression: Expression,
): expression is Expression & { kind: "Apply"; args: [Expression] } =>
  expression.kind === "Apply" &&
  getKeyName(expression.operator) === "Permutations" &&
  expression.args.length === 1;

export const getSymmetryGroup = (
  name: string,
  environment: Environment,
  substitutions: Substitution[],
): Images[] | undefined => {
  const key = environment.rootKeys.get(name);
  // Deviation from TLC: TLC throws a ClassCastException for a [Mod] <- of a symmetry whose body is a literal.
  const definition = key === undefined ? undefined : getConfigNameDefinition(key, environment);
  if (
    key === undefined ||
    (definition === undefined &&
      !environment.constants.has(key) &&
      getBuiltin(key, environment) === undefined)
  ) {
    throw new TlaConfigError(
      `The symmetry function ${name} specified in the configuration file\nis not defined in the specification.`,
    );
  }
  if (environment.constants.has(key) || definition?.kind !== "Operator") {
    throw createSymmetryError(`The symmetry function ${name} must specify a set of permutations.`);
  }
  const evaluateConstant = (expression: Expression) =>
    evaluate(expression, { environment, scope: undefined, state: undefined, next: undefined });
  const value = withProcessException(() => evaluateConstant(definition.body));
  if (!isEnumeratedSet(value)) {
    throw createSymmetryError("The symmetry operator must specify a set of functions.");
  }
  const elements = withProcessException(() => toFiniteSet(value).elements);
  // Deviation from TLC: Tool#getSymmetryPerms asks for each value to be a FcnRcdValue, so it rejects a tuple, a record and a function it keeps lazy.
  if (!elements.every(isFunctionValue)) {
    throw createSymmetryError("The symmetry values must be function records.");
  }
  const body = definition.body;
  // Deviation from TLC: Tool#getSymmetryPerms casts the definition's body to an OpApplNode, so a LET body throws a ClassCastException.
  const permutedSets =
    body.kind === "Apply" ? body.args : body.kind === "SetEnumeration" ? body.elements : [];
  const configNames = new Map(
    substitutions
      .filter((substitution) => substitution.module === undefined)
      .map((substitution) => [substitution.target, substitution.name]),
  );
  const warnSmallSets = (offenders: Expression[]) => {
    if (offenders.length === 0) return;
    const names = offenders.map((offender) => {
      const image = isPermutations(offender)
        ? getOperandImage(offender.args[0])
        : getExpressionImage(offender);
      return configNames.get(image) ?? image;
    });
    const isPlural = offenders.length > 1;
    environment.runtime.warn(
      MESSAGE_CODE.symmetrySetTooSmall,
      `The set${isPlural ? "s" : ""} ${names.join(", and ")} ${isPlural ? "have" : "has"} been defined to be a symmetry set but contain${isPlural ? "" : "s"} less than two elements.`,
    );
  };
  // Deviation from TLC: MVPerms#permutationSubgroup sizes a util.Set one below the number of permutations, which throws for fewer than two.
  if (permutedSets.length >= elements.length) {
    warnSmallSets(permutedSets);
    return undefined;
  }
  const group = new Map<string, Images>();
  withProcessException(() => {
    for (const permutation of elements.map(toImages)) {
      if (permutation.size > 0) group.set(getPermutationKey(permutation), permutation);
    }
    const generators = [...group.values()];
    let frontierStart = 0;
    while (frontierStart < group.size) {
      const members = [...group.values()];
      const end = members.length;
      for (const generator of generators) {
        for (const member of members.slice(frontierStart, end)) {
          const composed = composePermutations(generator, member);
          const innerKey = getPermutationKey(composed);
          if (composed.size > 0 && !group.has(innerKey)) group.set(innerKey, composed);
        }
      }
      frontierStart = end;
    }
  });
  const movedNames = new Set(
    [...group.values()].flatMap((images) => [...images.values()].map((image) => image.name)),
  );
  const substitutedNames = new Set(substitutions.map((substitution) => substitution.name));
  warnSmallSets(
    permutedSets.filter((node) => {
      if (!isPermutations(node)) return false;
      const operand = node.args[0];
      if (operand.kind !== "Identifier" || substitutedNames.has(getKeyName(operand.name))) {
        return false;
      }
      const set = evaluateConstant(operand);
      return (
        typeof set === "object" &&
        set.kind === "Set" &&
        !set.elements.some((element) => isModelValue(element) && movedNames.has(element.name))
      );
    }),
  );
  if (group.size === 0) return undefined;
  return [...group.values()];
};

const permuteElements = (elements: Value[], images: Images, depth: number) => {
  for (let index = 0; index < elements.length; index++) {
    const element = elements[index];
    const permuted = permuteValueAbove(element, images, depth);
    if (permuted === element) continue;
    const result = elements.slice(0, index);
    result.push(permuted);
    for (let rest = index + 1; rest < elements.length; rest++) {
      result.push(permuteValueAbove(elements[rest], images, depth));
    }
    return result;
  }
  return undefined;
};

const permuteSortedElements = (elements: Value[], images: Images, depth: number) => {
  const kept: Value[] = [];
  const moved: Value[] = [];
  for (const element of elements) {
    const permuted = permuteValueAbove(element, images, depth);
    if (permuted === element) kept.push(element);
    else moved.push(permuted);
  }
  if (moved.length === 0) return undefined;
  moved.sort(compareValues);
  const merged: Value[] = [];
  let keptIndex = 0;
  let movedIndex = 0;
  while (keptIndex < kept.length && movedIndex < moved.length) {
    merged.push(
      compareValues(kept[keptIndex], moved[movedIndex]) < 0
        ? kept[keptIndex++]
        : moved[movedIndex++],
    );
  }
  while (keptIndex < kept.length) merged.push(kept[keptIndex++]);
  while (movedIndex < moved.length) merged.push(moved[movedIndex++]);
  return merged;
};

export const isPermutation = (images: Images) => {
  const targets = new Set([...images.values()].map((image) => image.name));
  return targets.size === images.size && [...targets].every((name) => images.has(name));
};

// TLC's FcnRcdValue#permute keeps every key, so a symmetry that maps two keys to one fails where TLC sorts the function.
const createRepeatedKeyError = (domain: Value[]) =>
  new TlaEvaluationError(
    `The value\n${formatValue(getRepeatedKey(domain) ?? domain[0])}\noccurs multiple times in the function domain.`,
  );

export const permuteValue = (value: Value, images: Images): Value =>
  permuteValueAbove(value, images, setTrace.sets?.length ?? 0);

// TLC builds a permuted value unsorted and sorts it in compareTo, where neither it nor what holds it has a source.
const dropPermutedReceivers = (depth: number) => {
  if (setTrace.sets) setTrace.sets.length = depth;
};

const permuteValueAbove = (value: Value, images: Images, depth: number): Value => {
  if (typeof value !== "object") return value;
  const kind = value.kind;
  if (kind === "ModelValue") return images.get(value.name) ?? value;
  const sets = setTrace.sets;
  sets?.push(value);
  // TLC's SetEnumValue#permute maps the elements in the order it holds them and sorts the result only when it reads it, which can throw for typed model values.
  if ((kind === "Set" || kind === "MixedSet") && hasTypedModelValues()) {
    const written = permuteElements(getWrittenElements(value), images, depth);
    sets?.pop();
    return written ? createEnumeratedSet(written) : value;
  }
  if (kind === "Set") {
    const elements = permuteSortedElements(value.elements, images, depth);
    sets?.pop();
    return elements ? createSortedSet(elements) : value;
  }
  if (kind === "Function" || (kind === "LazyFunction" && isEnumerable(value.domain))) {
    const functionValue = toFiniteFunction(value);
    normalizeUnsortedFunction(functionValue);
    const domain = permuteElements(functionValue.domain, images, depth);
    const range = permuteElements(functionValue.range, images, depth) ?? functionValue.range;
    sets?.pop();
    if (domain) {
      const pairs = domain.map((key, index): [Value, Value] => [key, range[index]]);
      try {
        // TLC's FcnRcdValue#permute builds a function whose keys moved unnormalized, and sorts it as it compares it.
        const permuted = hasTypedModelValues()
          ? sortWrittenPairsLikeTlc(pairs)
          : createFunction(pairs);
        if (permuted.domain.length < domain.length) throw createRepeatedKeyError(domain);
        const isSameDomain = permuted.domain.every(
          (key, index) => key === functionValue.domain[index],
        );
        return isSameDomain ? createSortedFunction(functionValue.domain, permuted.range) : permuted;
      } catch (error) {
        dropPermutedReceivers(depth);
        throw error;
      }
    }
    return range === functionValue.range
      ? functionValue
      : createChangedFunction(functionValue, range);
  }
  if (kind === "Interval" || !isSetValue(value) || !isEnumerable(value)) {
    sets?.pop();
    return value;
  }
  const set = convertAndCacheSet(value);
  const elements = permuteElements(set.elements, images, depth);
  sets?.pop();
  if (!elements) return set;
  try {
    return createSet(elements);
  } catch (error) {
    dropPermutedReceivers(depth);
    throw error;
  }
};

export const getRepresentative = (
  state: Value[],
  permutations: Images[],
  order: number[],
): Value[] => {
  let smallest = state;
  // TLC's compareTo adds its receiver's source to an error under it, so a replay that names the sources compares as TLC does.
  const isTraced = setTrace.sets !== undefined;
  for (const images of permutations) {
    const permuted = state.slice();
    let comparison = 0;
    for (const index of order) {
      permuted[index] = permuteValue(state[index], images);
      if (comparison === 0) {
        comparison = isTraced
          ? compareReceiver(permuted[index], smallest[index])
          : compareValues(permuted[index], smallest[index]);
      }
      if (comparison > 0) break;
    }
    if (comparison < 0) smallest = permuted;
  }
  return smallest;
};
