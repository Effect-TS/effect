import {
  getDefinitionExpressions,
  getOpDefBody,
  isLocallyResolved,
  type Bound,
  type Definition,
  type Expression,
  type LetExpression,
  type SourceRange,
} from "./ast";
import { getDefinitionLevel } from "./dependencies";
import {
  createStackOverflowError,
  TlaEvaluationError,
  TlaStackOverflowError,
  UNEXPECTED_EVAL_EXCEPTION,
} from "./errors";
import {
  bindDefinitions,
  getLetSites,
  bindUncachedArguments,
  evaluate,
  forEachBinding,
  forEachBoundElement,
  getBoundElements,
  getBodyLiteral,
  getDefinition,
  hasLookupValue,
  getReevaluatedDefinitions,
  hasStartupValue,
  getUnchangedVariables,
  isUnchangedState,
  lookupScope,
  resolveApplyOperator,
  resolveGlobalOperator,
  resolveOperator,
  NULL_STATE,
  type Closure,
  type Context,
  type Environment,
  type Scope,
} from "./evaluate";
import { getRootKey } from "./root-key";
import { describeNode, describeRange } from "./describe-expression";
import { getLetDefinition, letDefinitions } from "./coverage";
import {
  frameSubstitutions,
  getActionPredicate,
  getSubstitutedName,
  getSubstitutedOccurrence,
  hasSubstitutedName,
  mapChildren,
  substitutionFrames,
  withBoundFrames,
} from "./instances";
import { getArity, getKeyName, untracedExpressions } from "./resolve";
import { EMPTY_STATE } from "./runtime";
import {
  ACTION_LEVEL,
  CONSTANT_LEVEL,
  createBoundScope,
  TEMPORAL_LEVEL,
  VARIABLE_LEVEL,
} from "./levels";
import { isEnabled } from "./successors";
import { EXIT_STATUS, setExitCode } from "./exit-codes";
import { isEvalException } from "./tlc/messages";
import {
  createBoolean,
  createJunction,
  createPair,
  createUnary,
  getLiveLevel,
  type LiveAction,
  type LiveEnabled,
  type LiveExpression,
  type LiveState,
} from "./tableau";
import { isEqualLikeTlc, type Value } from "./values";
import { withRangeEnd } from "./source-location";

export interface ScopedExpression {
  expression: Expression;
  scope: Scope | undefined;
}

export interface TheoremReference {
  name: string;
  range: SourceRange;
}

interface ExpandedExpression extends ScopedExpression {
  name: string | undefined;
  path: string[];
  frames: Expression[];
  theorem?: TheoremReference;
  argumentFreeDefinition?: Definition;
  substitutions: LetExpression[];
  predicate: Expression;
}

export interface TemporalProperty extends ScopedExpression {
  name: string;
}

interface ExpandedSubstitutions {
  expression: LetExpression;
  scope: Scope | undefined;
}

interface Expansion {
  name: string | undefined;
  path: string[];
  expanding: Set<Definition>;
  isSubstituted: boolean;
  frames: Expression[];
  substitutions: ExpandedSubstitutions[];
}

const MAXIMUM_EXPANSION_DEPTH = 100;

const isWithinScope = (outer: Scope | undefined, scope: Scope | undefined): boolean =>
  scope !== undefined && (scope === outer || isWithinScope(outer, scope.parent));

export const withExpandedSubstitutions = (
  substitutions: LetExpression[],
  expression: Expression,
  frames: Expression[],
  environment: Environment,
) => {
  const lets = environment.boundSubstitutions.lets;
  const wrapped = substitutions.reduceRight((body: Expression, substitution) => {
    const bound = { ...substitution, body };
    const owner = lets.get(substitution);
    if (owner) lets.set(bound, owner);
    return bound;
  }, expression);
  return withBoundFrames(wrapped, frames, environment.boundSubstitutions);
};

export const createTautologyError = () =>
  setExitCode(
    new TlaEvaluationError("Temporal formula is a tautology (its negation is unsatisfiable)."),
    EXIT_STATUS.livenessEvaluationFailure,
  );

const TEMPORAL_OPERATORS = new Set(["~>", "-+->"]);

export const getReferenceName = (
  reference: Expression & { kind: "Identifier" | "Apply" },
  key: string,
  environment: Environment,
) => {
  const written = reference.writtenKey;
  return written === undefined
    ? environment.instanceNames.get(key)
    : (environment.instanceNames.get(written) ?? getDefinition(written, environment)?.name);
};

const JUNCTIONS = new Map<string, "And" | "Or">([
  ["/\\", "And"],
  ["\\/", "Or"],
]);

const getConstantContext = (environment: Environment, scope: Scope | undefined): Context => ({
  environment,
  scope,
  state: EMPTY_STATE,
  next: undefined,
});

const createCannotHandleError = (expression: Expression, inner?: string) =>
  new TlaEvaluationError(
    `TLC cannot handle the temporal formula ${describeRange(expression)}${inner === undefined ? "" : `:\n${inner}`}`,
  );

// TLC reads the level SANY gives a node, which counts a formal parameter as a constant whatever its argument.
export const getSanyLevel = (
  expression: Expression,
  scope: Scope | undefined,
  environment: Environment,
) => {
  const bindings: [string, Definition | undefined][] = [];
  for (let node = scope; node; node = node.parent) {
    bindings.unshift([node.name, letDefinitions.get(node)]);
  }
  return environment.sanyLevels.analyze(expression, createBoundScope(bindings)).level;
};

const readOwnBound = (definition: Definition, environment: Environment) => {
  const called = new Set<Definition>();
  const bound = Math.max(
    ...getDefinitionExpressions(definition).map((item) =>
      getLevel(item, undefined, environment, new Set(), new Map(), true, called),
    ),
  );
  return { bound, called: [...called] };
};

const getDefinitionBound = (
  definition: Definition,
  environment: Environment,
  calledDefinitions: Set<Definition> | undefined,
): number => {
  const known = environment.levelBounds.get(definition);
  if (known !== undefined) return known;
  if (calledDefinitions !== undefined) {
    calledDefinitions.add(definition);
    return CONSTANT_LEVEL;
  }
  const own = new Map<Definition, { bound: number; called: Definition[] }>();
  const indexes = new Map<Definition, number>();
  const lowLinks = new Map<Definition, number>();
  const cycle: Definition[] = [];
  const onCycle = new Set<Definition>();
  const pending = [{ definition, next: 0 }];
  const visit = (entered: Definition) => {
    indexes.set(entered, indexes.size);
    lowLinks.set(entered, indexes.get(entered) ?? 0);
    cycle.push(entered);
    onCycle.add(entered);
    own.set(entered, readOwnBound(entered, environment));
  };
  visit(definition);
  while (pending.length > 0) {
    const frame = pending[pending.length - 1];
    const called = own.get(frame.definition)?.called ?? [];
    if (frame.next < called.length) {
      const callee = called[frame.next++];
      if (environment.levelBounds.has(callee)) continue;
      if (!indexes.has(callee)) {
        visit(callee);
        pending.push({ definition: callee, next: 0 });
      } else if (onCycle.has(callee)) {
        lowLinks.set(
          frame.definition,
          Math.min(lowLinks.get(frame.definition) ?? 0, indexes.get(callee) ?? 0),
        );
      }
      continue;
    }
    pending.pop();
    const parent = pending.at(-1);
    if (parent !== undefined) {
      lowLinks.set(
        parent.definition,
        Math.min(lowLinks.get(parent.definition) ?? 0, lowLinks.get(frame.definition) ?? 0),
      );
    }
    if (lowLinks.get(frame.definition) !== indexes.get(frame.definition)) continue;
    const members = cycle.splice(cycle.indexOf(frame.definition));
    for (const member of members) onCycle.delete(member);
    const bound = Math.max(
      ...members.flatMap((member) => {
        const read = own.get(member);
        return [
          read?.bound ?? CONSTANT_LEVEL,
          ...(read?.called ?? []).map(
            (callee) => environment.levelBounds.get(callee) ?? CONSTANT_LEVEL,
          ),
        ];
      }),
    );
    for (const member of members) environment.levelBounds.set(member, bound);
  }
  return environment.levelBounds.get(definition) ?? CONSTANT_LEVEL;
};

export const getLevel = (
  expression: Expression,
  scope: Scope | undefined,
  environment: Environment,
  shadowed = new Set<string>(),
  bindingLevels = new Map<object, number>(),
  isLevelBound = false,
  calledDefinitions?: Set<Definition>,
): number => {
  const getBodyLevel = (binding: object, body: Expression, bodyScope: Scope | undefined) => {
    const known = bindingLevels.get(binding);
    if (known !== undefined) return isLevelBound ? CONSTANT_LEVEL : known;
    bindingLevels.set(binding, CONSTANT_LEVEL);
    const level = getLevel(
      body,
      bodyScope,
      environment,
      new Set(),
      bindingLevels,
      isLevelBound,
      calledDefinitions,
    );
    bindingLevels.set(binding, level);
    return level;
  };
  const getBindingLevel = (name: string, isArgument: boolean) => {
    const binding = lookupScope(scope, name);
    if (!binding) return undefined;
    if (binding.kind === "Value") return CONSTANT_LEVEL;
    if (binding.kind === "Thunk") {
      return binding.isReleased
        ? CONSTANT_LEVEL
        : getBodyLevel(binding, binding.expression, binding.scope);
    }
    const operator = binding.operator;
    return operator.kind === "Closure" && !(isArgument && operator.params.length > 0)
      ? getBodyLevel(operator, operator.body, operator.scope)
      : CONSTANT_LEVEL;
  };
  const getGlobalLevel = (name: string, isArgument: boolean) => {
    if (environment.variableIndex.has(name)) return VARIABLE_LEVEL;
    if (environment.constants.has(name)) return CONSTANT_LEVEL;
    const definition = getDefinition(name, environment);
    // TLC's getLevelBound counts a theorem's arguments but not its body, and it looks a definition up as the value startup stored for it.
    if (
      definition &&
      isLevelBound &&
      (environment.theorems.has(name) ||
        hasStartupValue(definition, environment) ||
        (isArgument && getArity(definition) > 0))
    ) {
      return CONSTANT_LEVEL;
    }
    if (definition && isLevelBound) {
      return getDefinitionBound(definition, environment, calledDefinitions);
    }
    if (definition) return getDefinitionLevel(definition, environment);
    const builtin = environment.builtins.get(environment.substitutions.get(name) ?? name);
    if (!builtin) return undefined;
    if (isArgument && builtin.arity > 0) return CONSTANT_LEVEL;
    if (builtin.isActionLevel) return ACTION_LEVEL;
    return builtin.isStateLevel && !builtin.isLevelConstant ? VARIABLE_LEVEL : CONSTANT_LEVEL;
  };
  const getNameLevel = (name: string, node: Expression) => {
    // TLC's getLevelBound takes any name a root variable shares for that variable.
    if (isLevelBound && environment.variableIndex.has(name)) return VARIABLE_LEVEL;
    if (shadowed.has(name)) return CONSTANT_LEVEL;
    // TLC's getLevelBound takes an operator argument for a constant.
    const isArgument = isLevelBound && node.kind === "Identifier";
    if (isLocallyResolved(node)) {
      return (
        getBindingLevel(name, isArgument) ?? getGlobalLevel(name, isArgument) ?? CONSTANT_LEVEL
      );
    }
    return getGlobalLevel(name, isArgument) ?? getBindingLevel(name, isArgument) ?? CONSTANT_LEVEL;
  };
  const getChildrenLevel = (node: Expression) => {
    let level = CONSTANT_LEVEL;
    mapChildren(node, (child, bound) => {
      level = Math.max(
        level,
        getLevel(
          child,
          scope,
          environment,
          bound.length === 0 ? shadowed : new Set([...shadowed, ...bound]),
          bindingLevels,
          isLevelBound,
          calledDefinitions,
        ),
      );
      return child;
    });
    return level;
  };
  // TLC's getLevelBoundAppl returns 1 for a substituted declaration named like a root variable.
  if (isLevelBound && hasSubstitutedName(expression, environment.variableIndex)) {
    return VARIABLE_LEVEL;
  }
  switch (expression.kind) {
    case "Prime":
    case "Unchanged":
    case "BoxAction":
    case "AngleAction":
      return ACTION_LEVEL;
    case "Enabled":
    case "EnabledVariable":
      return VARIABLE_LEVEL;
    case "Always":
    case "Eventually":
    case "WeakFairness":
    case "StrongFairness":
      return TEMPORAL_LEVEL;
    case "UnboundedQuantifier":
      return expression.isTemporal ? TEMPORAL_LEVEL : getChildrenLevel(expression);
    // TLC's level bound counts a LET's definitions, though SANY levels a LET by its body.
    case "Let": {
      if (!isLevelBound) {
        return getLevel(
          expression.body,
          bindLetDefinitions(expression, scope, environment),
          environment,
          shadowed,
          bindingLevels,
          isLevelBound,
        );
      }
      const aliases = expression.definitions.filter(
        (definition) => "standardDefinition" in definition,
      );
      if (aliases.length === 0) return getChildrenLevel(expression);
      // TLC's getLevelBound reads a standard operator's TLA+ definition, not the builtin a LET instance's alias forwards to.
      return Math.max(
        getLevel(
          {
            ...expression,
            definitions: expression.definitions.filter(
              (definition) => !("standardDefinition" in definition),
            ),
          },
          scope,
          environment,
          new Set([...shadowed, ...aliases.map((alias) => alias.name)]),
          bindingLevels,
          isLevelBound,
          calledDefinitions,
        ),
        ...aliases
          .flatMap((alias) => getDefinitionExpressions(alias.standardDefinition))
          .map((item) => getBodyLevel(item, item, undefined)),
      );
    }
    case "Identifier":
      return getNameLevel(expression.name, expression);
    case "OperatorReference":
      return isLevelBound ? CONSTANT_LEVEL : getNameLevel(expression.operator, expression);
    case "Lambda":
      return isLevelBound ? CONSTANT_LEVEL : getChildrenLevel(expression);
    case "Apply": {
      if (TEMPORAL_OPERATORS.has(expression.operator)) return TEMPORAL_LEVEL;
      if (expression.operator === "\\cdot") return ACTION_LEVEL;
      const operatorLevel = getNameLevel(expression.operator, expression);
      const argumentLevels = expression.args.map((argument) =>
        getLevel(
          argument,
          scope,
          environment,
          shadowed,
          bindingLevels,
          isLevelBound,
          calledDefinitions,
        ),
      );
      const level = Math.max(operatorLevel, ...argumentLevels);
      const operator =
        isLevelBound || isLocallyResolved(expression)
          ? undefined
          : environment.getOperatorLevels(expression.operator);
      if (operator?.formals.length !== expression.args.length) return level;
      let callLevel = operator.level;
      for (let index = 0; index < argumentLevels.length; index++) {
        if (operator.weights[index] === 1) callLevel = Math.max(callLevel, argumentLevels[index]);
      }
      return callLevel;
    }
    default:
      return getChildrenLevel(expression);
  }
};

export const getLevelBound = (
  expression: Expression,
  scope: Scope | undefined,
  environment: Environment,
) => getLevel(expression, scope, environment, new Set(), new Map(), true);

const getUnrolledElements = (bounds: Bound[], context: Context) => {
  try {
    return getBoundElements(bounds, context);
  } catch (error) {
    if (!(error instanceof TlaEvaluationError)) throw error;
    if (!isEvalException(error)) return undefined;
    throw setExitCode(
      new TlaEvaluationError(`${UNEXPECTED_EVAL_EXCEPTION}${error.message}`),
      EXIT_STATUS.error,
    );
  }
};

export const expandTemporal = (
  expression: Expression,
  scope: Scope | undefined,
  environment: Environment,
  isProperty: boolean,
  expansion: Expansion = {
    name: undefined,
    path: [],
    expanding: new Set(),
    isSubstituted: false,
    frames: [],
    substitutions: [],
  },
): ExpandedExpression[] => {
  const expand = (
    child: Expression,
    childScope: Scope | undefined,
    childName = expansion.name,
    childExpanding = expansion.expanding,
    definition?: Definition,
    substitutions = expansion.substitutions,
    pathName?: string,
  ): ExpandedExpression[] =>
    expandTemporal(child, childScope, environment, isProperty, {
      name: childName,
      path: pathName === undefined ? expansion.path : [...expansion.path, pathName],
      expanding: childExpanding,
      isSubstituted:
        expansion.isSubstituted ||
        (definition !== undefined && environment.substitutedDefinitions.has(definition)),
      frames: [
        ...expansion.frames,
        ...(substitutionFrames.get(child) ?? []).filter(
          (frame) => !expansion.frames.includes(frame),
        ),
      ],
      substitutions,
    });
  const getLeaf = (
    theorem?: TheoremReference,
    argumentFreeDefinition?: Definition,
    whole = expression,
  ): ExpandedExpression[] => [
    {
      expression,
      scope,
      name: expansion.name,
      path: expansion.path,
      frames: expansion.frames,
      theorem,
      argumentFreeDefinition,
      substitutions: expansion.substitutions.flatMap((item) =>
        isWithinScope(item.scope, scope) ? [item.expression] : [],
      ),
      predicate:
        expansion.frames.find((frame) => frameSubstitutions.has(frame)) ??
        getActionPredicate(whole),
    },
  ];
  const getTheoremReference = (
    reference: Expression & { kind: "Identifier" | "Apply" },
    key: string,
  ): TheoremReference | undefined => {
    const isLocal = isLocallyResolved(reference);
    const letDefinition = isLocal ? getLetDefinition(key, scope) : undefined;
    const range = isLocal
      ? letDefinition?.kind === "Operator" && letDefinition.theoremRange
      : environment.theorems.get(key);
    if (!range) return undefined;
    const written = reference.writtenKey;
    const original = getDefinition(key, environment);
    return {
      name: getReferenceName(reference, key, environment) ?? original?.name ?? getKeyName(key),
      range:
        (written !== undefined && environment.theorems.get(written)) ||
        (expansion.isSubstituted && original?.location.range) ||
        range,
    };
  };
  if (expression.kind === "And") {
    // TLC names a conjunct by its position in SANY's body, which keeps the declaration a substitute replaced.
    return expression.operands.flatMap((operand) =>
      expand(operand, scope, describeRange(getSubstitutedOccurrence(operand) ?? operand)),
    );
  }
  if (expression.kind === "Label") return expand(expression.body, scope);
  if (expression.kind === "Selection") return expand(expression.expression, scope);
  if (expression.kind === "Let" && environment.runtime.version !== "1.7.4") {
    const bound = bindLetDefinitions(expression, scope, environment);
    const lets = environment.boundSubstitutions.lets;
    const owner = lets.get(expression);
    const impure = owner
      ? getReevaluatedDefinitions(expression.definitions, environment).impure
      : new Set<Definition>();
    const definitions = expression.definitions.filter((definition) => impure.has(definition));
    const substitution = { ...expression, definitions };
    if (owner && definitions.length > 0) lets.set(substitution, owner);
    const substitutions =
      definitions.length > 0
        ? [...expansion.substitutions, { expression: substitution, scope: bound }]
        : expansion.substitutions;
    return expand(expression.body, bound, undefined, undefined, undefined, substitutions);
  }
  if (expression.kind === "Identifier") {
    const isSubstitute = getSubstitutedName(expression) !== undefined;
    // TLC never takes a VARIABLE's substitute apart, and SANY keeps one at most state-level.
    if (isSubstitute && getLevelBound(expression, scope, environment) <= VARIABLE_LEVEL) {
      return getLeaf();
    }
    const binding = isLocallyResolved(expression) ? lookupScope(scope, expression.name) : undefined;
    const theorem = getTheoremReference(expression, expression.name);
    if (theorem) return getLeaf(theorem);
    if (binding?.kind === "Thunk" && !binding.isReleased) {
      if (
        environment.definitionThunks.has(binding) &&
        getBodyLiteral(binding.expression, environment) !== undefined
      ) {
        return getLeaf();
      }
      return expand(
        binding.expression,
        binding.scope,
        environment.definitionThunks.has(binding) && !isSubstitute
          ? (getReferenceName(expression, expression.name, environment) ?? expression.name)
          : expansion.name,
      );
    }
    const operator = binding?.kind === "Operator" ? binding.operator : undefined;
    if (operator?.kind === "Closure" && operator.params.length === 0) {
      return expand(operator.body, operator.scope, isSubstitute ? expansion.name : expression.name);
    }
    const definition = environment.constants.has(expression.name)
      ? undefined
      : getDefinition(expression.name, environment);
    const isConfigSubstitute = environment.substitutions.has(expression.name);
    if (
      !binding &&
      (definition?.kind === "Function" ||
        (definition?.kind === "Operator" && definition.params.length === 0)) &&
      (isConfigSubstitute || !hasLookupValue(definition, environment))
    ) {
      if (expansion.expanding.has(definition)) {
        throw createStackOverflowError();
      }
      if (
        !isProperty &&
        definition.kind === "Operator" &&
        getLevelBound(definition.body, undefined, environment) === VARIABLE_LEVEL
      ) {
        return getLeaf(undefined, undefined, definition.body);
      }
      const writtenName = isConfigSubstitute ? getKeyName(expression.name) : definition.name;
      return expand(
        getOpDefBody(definition),
        undefined,
        getReferenceName(expression, expression.name, environment) ?? writtenName,
        new Set([...expansion.expanding, definition]),
        definition,
        undefined,
        definition.kind === "Operator" ? writtenName : undefined,
      );
    }
  }
  // A parameterized INSTANCE passes its parameters to each theorem it copies, which SANY's body names with none.
  if (expression.kind === "Apply" && expression.writtenKey !== undefined) {
    const theorem = getTheoremReference(expression, expression.operator);
    if (theorem) return getLeaf(theorem);
  }
  const context = getConstantContext(environment, scope);
  if (expression.kind === "Apply" && environment.runtime.version !== "1.7.4") {
    const operator = resolveApplyOperator(expression, context);
    const definition = isLocallyResolved(expression)
      ? undefined
      : getDefinition(expression.operator, environment);
    // SANY sets getInRecursive only on the definition a RECURSIVE declaration names, and an INSTANCE's copy is a new one, which a LET reaches through its instance's `!`.
    const isRecursive = definition
      ? definition.isRecursive && !environment.substitutedDefinitions.has(definition)
      : isLocallyResolved(expression) &&
        getLetDefinition(expression.operator, scope)?.isRecursive === true &&
        !expression.operator.includes("!");
    const isOwnArgumentFree =
      operator?.kind === "Closure" &&
      operator.params.every((param) => environment.instanceParams.has(param));
    // TLC's lookup finds an override on an instanced body through its SubstInNode, so processConfigProps keeps the call.
    const isOverridden =
      operator?.kind === "Closure" &&
      untracedExpressions.has(operator.body) &&
      operator.body.kind === "Apply" &&
      resolveApplyOperator(operator.body, getConstantContext(environment, operator.scope))?.kind !==
        "Closure";
    const isExpandable =
      operator?.kind === "Closure" &&
      operator.params.length === expression.args.length &&
      !isRecursive &&
      !isOverridden &&
      (!expansion.isSubstituted || isOwnArgumentFree);
    if (isExpandable) {
      const isArgumentFree = expansion.isSubstituted && isOwnArgumentFree;
      if (isArgumentFree && definition && hasLookupValue(definition, environment)) {
        return getLeaf(undefined, definition);
      }
      if (getBodyLiteral(operator.body, environment) !== undefined) return getLeaf();
      const bound = bindUncachedArguments(operator, expression.args, context);
      if (
        !isProperty &&
        isArgumentFree &&
        getLevelBound(operator.body, bound, environment) === VARIABLE_LEVEL
      ) {
        return getLeaf();
      }
      return expand(
        operator.body,
        bound,
        getReferenceName(expression, expression.operator, environment) ??
          (expansion.isSubstituted && definition
            ? definition.name
            : getKeyName(expression.operator)),
        expansion.expanding,
        definition,
      );
    }
  }
  const isUnrolled =
    isProperty &&
    environment.runtime.version !== "1.7.4" &&
    expression.kind === "Forall" &&
    expression.bounds.every((bound) => getLevel(bound.set, scope, environment) === CONSTANT_LEVEL);
  const sets = isUnrolled ? getUnrolledElements(expression.bounds, context) : undefined;
  if (isUnrolled && sets) {
    const expanded: ExpandedExpression[] = [];
    forEachBoundElement(expression.bounds, sets, scope, (boundScope) => {
      expanded.push(
        ...expand(
          expression.body,
          boundScope,
          describeRange(getSubstitutedOccurrence(expression.body) ?? expression.body),
        ),
      );
      return false;
    });
    if (expanded.length === 0) throw createTautologyError();
    return expanded;
  }
  return getLeaf();
};

// TLC takes a formula apart through a LET without binding its definitions, so it evaluates an impure one again at each reference.
export const bindLetDefinitions = (
  expression: Expression & { kind: "Let" },
  scope: Scope | undefined,
  environment: Environment,
) => {
  const bound = bindDefinitions(
    expression.definitions,
    getConstantContext(environment, scope),
    getReevaluatedDefinitions(expression.definitions, environment),
    getLetSites(expression.definitions),
  );
  for (let current = bound; current && current !== scope; current = current.parent) {
    if (current.binding.kind === "Thunk") environment.definitionThunks.add(current.binding);
    const name = current.name;
    const definition = expression.definitions.find((item) => item.name === name);
    if (definition) letDefinitions.set(current, definition);
    if (definition?.isRecursive) environment.recursiveLetBodies.add(definition.body);
  }
  return bound;
};

const isRecursiveClosure = (operator: Closure, environment: Environment) => {
  if (environment.recursiveLetBodies.has(operator.body)) return true;
  const definition = getDefinition(getRootKey(operator.name, environment), environment);
  return definition?.body === operator.body && definition.isRecursive;
};

export const toLiveExpression = (
  root: Expression,
  rootScope: Scope | undefined,
  environment: Environment,
): LiveExpression => {
  const is174 = environment.runtime.version === "1.7.4";
  const getSubscriptVariables = (subscript: Expression) =>
    getUnchangedVariables(subscript, environment)?.map((variable) => variable.index);
  const toAtom = (
    expression: Expression,
    scope: Scope | undefined,
    level: number,
  ): LiveExpression => {
    const atomLevel =
      level === CONSTANT_LEVEL && !is174 ? getLevelBound(expression, scope, environment) : level;
    if (atomLevel === CONSTANT_LEVEL) {
      const value = evaluate(expression, getConstantContext(environment, scope));
      if (typeof value !== "boolean") {
        throw new TlaEvaluationError(
          `TLC expected a boolean value, but did not find one. ${describeNode(expression)}`,
        );
      }
      return createBoolean(value);
    }
    if (atomLevel === VARIABLE_LEVEL) return { kind: "State", expression, scope };
    if (expression.kind === "AngleAction") {
      return {
        kind: "Action",
        expression: expression.action,
        subscript: expression.subscript,
        subscriptVariables: getSubscriptVariables(expression.subscript),
        scope,
      };
    }
    return {
      kind: "Action",
      expression,
      subscript: undefined,
      subscriptVariables: undefined,
      scope,
    };
  };

  let expansionDepth = 0;

  const expand = (
    body: Expression,
    bodyScope: Scope | undefined,
    expression: Expression,
    scope: Scope | undefined,
  ) => {
    if (expansionDepth >= MAXIMUM_EXPANSION_DEPTH) {
      throw createStackOverflowError();
    }
    expansionDepth++;
    const result = convert(body, bodyScope);
    expansionDepth--;
    const level = getLiveLevel(result);
    // Deviation from TLC: Liveness#astToLive takes a temporal call with a constant body for an action, which classifyExpr rejects.
    const isConstantTemporal =
      level === CONSTANT_LEVEL && getLevel(expression, scope, environment) > ACTION_LEVEL;
    return level > ACTION_LEVEL || isConstantTemporal ? result : toAtom(expression, scope, level);
  };

  const convertCall = (
    expression: Expression & { kind: "Identifier" | "Apply" },
    scope: Scope | undefined,
  ) => {
    const name = expression.kind === "Identifier" ? expression.name : expression.operator;
    const context = getConstantContext(environment, scope);
    const binding =
      isLocallyResolved(expression) || getDefinition(name, environment) === undefined
        ? lookupScope(scope, name)
        : undefined;
    if (
      binding?.kind === "Thunk" &&
      !binding.isReleased &&
      environment.definitionThunks.has(binding)
    ) {
      return expandCall(expression, scope, () =>
        expand(binding.expression, binding.scope, expression, scope),
      );
    }
    const definition = binding ? undefined : getDefinition(name, environment);
    if (definition && hasStartupValue(definition, environment)) {
      return toCallAtom(expression, scope);
    }
    const operator =
      binding?.kind === "Operator"
        ? binding.operator
        : binding
          ? undefined
          : isLocallyResolved(expression)
            ? resolveOperator(name, context)
            : resolveGlobalOperator(name, environment);
    const args = expression.kind === "Apply" ? expression.args : [];
    const junction =
      operator?.kind === "Builtin" && args.length === 2 ? JUNCTIONS.get(operator.name) : undefined;
    if (junction) {
      const operands = args.map((argument) => convert(argument, scope));
      return toWhole(expression, scope, createJunction(junction, operands));
    }
    if (operator?.kind !== "Closure") return toCallAtom(expression, scope);
    const isRecursive = isRecursiveClosure(operator, environment);
    if (isRecursive && !is174 && getLevelBound(expression, scope, environment) <= ACTION_LEVEL) {
      return toCallAtom(expression, scope);
    }
    return expandCall(
      expression,
      scope,
      () => {
        // TLC 1.7.4 evaluates the arguments of an operator it expands.
        if (is174) {
          for (const argument of args.filter(
            (innerArgument) =>
              innerArgument.kind !== "Lambda" && innerArgument.kind !== "OperatorReference",
          ))
            evaluate(argument, context);
        }
        return expand(
          operator.body,
          bindUncachedArguments(operator, args, context),
          expression,
          scope,
        );
      },
      isRecursive,
    );
  };

  const toCallAtom = (expression: Expression, scope: Scope | undefined) => {
    const level = getLevel(expression, scope, environment);
    if (level > ACTION_LEVEL) throw createCannotHandleError(expression);
    return toAtom(expression, scope, level);
  };

  const expandCall = (
    expression: Expression,
    scope: Scope | undefined,
    expandBody: () => LiveExpression,
    isRecursive = false,
  ) => {
    try {
      return expandBody();
    } catch (error) {
      const isRethrown = error instanceof TlaStackOverflowError || (isRecursive && !is174);
      if (!(error instanceof TlaEvaluationError) || isRethrown) throw error;
      return toCallAtom(expression, scope);
    }
  };

  const convertQuantifier = (
    expression: Expression & { kind: "Forall" | "Exists" },
    scope: Scope | undefined,
  ) => {
    const level = getLevel(expression, scope, environment);
    const operands: LiveExpression[] = [];
    const isForall = expression.kind === "Forall";
    try {
      forEachBinding(expression.bounds, getConstantContext(environment, scope), (boundScope) => {
        operands.push(convert(expression.body, boundScope));
        return false;
      });
    } catch (error) {
      if (!(error instanceof TlaEvaluationError) || error instanceof TlaStackOverflowError) {
        throw error;
      }
      if (level <= ACTION_LEVEL) return toAtom(expression, scope, level);
      throw createCannotHandleError(
        expression,
        isForall && !isEvalException(error) ? error.message : undefined,
      );
    }
    if (operands.length === 0) return createBoolean(isForall);
    return toWhole(expression, scope, createJunction(isForall ? "And" : "Or", operands));
  };

  const toWhole = (expression: Expression, scope: Scope | undefined, parts: LiveExpression) => {
    const level = getLiveLevel(parts);
    return level > ACTION_LEVEL ? parts : toAtom(expression, scope, level);
  };

  // SANY parses `a /\ b /\ c` as `(a /\ b) /\ c`, so TLC takes a prefix below the temporal level as one formula.
  const convertJunction = (
    expression: Expression & { kind: "And" | "Or" },
    scope: Scope | undefined,
  ) => {
    const operands = expression.operands;
    const range = expression.location.range;
    const prefixEnds = expression.prefixEnds;
    if (expression.isBulleted || !range || !prefixEnds) {
      return toWhole(
        expression,
        scope,
        createJunction(
          expression.kind,
          operands.map((operand) => convert(operand, scope)),
        ),
      );
    }
    return operands.slice(1).reduce(
      (prefix, operand, index) => {
        const node =
          index === operands.length - 2
            ? expression
            : {
                ...expression,
                operands: operands.slice(0, index + 2),
                prefixEnds: prefixEnds.slice(0, index + 1),
                location: {
                  ...expression.location,
                  range: withRangeEnd(range, prefixEnds[index]),
                },
              };
        return toWhole(
          node,
          scope,
          createJunction(expression.kind, [prefix, convert(operand, scope)]),
        );
      },
      convert(operands[0], scope),
    );
  };

  // TLC's Liveness#astToLive tries an IF guard on no state at any level, and translates both branches when that fails.
  const evaluateGuard = (condition: Expression, scope: Scope | undefined) => {
    try {
      return evaluate(condition, getConstantContext(environment, scope));
    } catch (error) {
      if (!(error instanceof TlaEvaluationError) || error instanceof TlaStackOverflowError) {
        throw error;
      }
      return undefined;
    }
  };

  // These forms and calls are translated part by part at every level, so TLC evaluates a constant part of a called definition at startup; any other form below the temporal level is an atom.
  const convert = (expression: Expression, scope: Scope | undefined): LiveExpression => {
    const level = getLevel(expression, scope, environment);
    switch (expression.kind) {
      case "Label":
        return convert(expression.body, scope);
      case "Selection":
        return convert(expression.expression, scope);
      case "Let":
        return convert(expression.body, bindLetDefinitions(expression, scope, environment));
      case "Apply": {
        const args = expression.args;
        if (expression.operator === "~" && !isLocallyResolved(expression)) {
          return toWhole(expression, scope, createUnary("Not", convert(args[0], scope)));
        }
        if (expression.operator === "=>") {
          return toWhole(
            expression,
            scope,
            createPair("Or", createUnary("Not", convert(args[0], scope)), convert(args[1], scope)),
          );
        }
        break;
      }
      case "And":
      case "Or":
        return convertJunction(expression, scope);
      case "Forall":
      case "Exists":
        return convertQuantifier(expression, scope);
      case "If": {
        const guard = is174 ? undefined : evaluateGuard(expression.condition, scope);
        if (typeof guard === "boolean") {
          return convert(guard ? expression.consequent : expression.alternative, scope);
        }
        const condition = convert(expression.condition, scope);
        return toWhole(
          expression,
          scope,
          createPair(
            "Or",
            createPair("And", condition, convert(expression.consequent, scope)),
            createPair(
              "And",
              createUnary("Not", condition),
              convert(expression.alternative, scope),
            ),
          ),
        );
      }
    }
    if (level <= ACTION_LEVEL) {
      return expression.kind === "Identifier" || expression.kind === "Apply"
        ? convertCall(expression, scope)
        : toAtom(expression, scope, level);
    }
    switch (expression.kind) {
      case "Identifier":
        return convertCall(expression, scope);
      case "Apply":
        return expression.operator === "~>"
          ? createUnary(
              "Always",
              createPair(
                "Or",
                createUnary("Not", convert(expression.args[0], scope)),
                createUnary("Eventually", convert(expression.args[1], scope)),
              ),
            )
          : convertCall(expression, scope);
      case "Always":
      case "Eventually":
        return createUnary(expression.kind, convert(expression.expression, scope));
      case "WeakFairness":
      case "StrongFairness": {
        const step: Expression = {
          kind: "AngleAction",
          action: expression.action,
          subscript: expression.subscript,
          location: expression.action.location,
        };
        const enabled: LiveEnabled = { kind: "Enabled", step: expression.enabled ?? step, scope };
        const disabled = createUnary("Not", enabled);
        const taken: LiveExpression = {
          kind: "Action",
          expression: expression.action,
          subscript: expression.subscript,
          subscriptVariables: getSubscriptVariables(expression.subscript),
          scope,
          enabled,
        };
        if (expression.kind === "WeakFairness") {
          return createUnary(
            "Always",
            createUnary("Eventually", createPair("Or", disabled, taken)),
          );
        }
        return createPair(
          "Or",
          createUnary("Eventually", createUnary("Always", disabled)),
          createUnary("Always", createUnary("Eventually", taken)),
        );
      }
      default:
        throw createCannotHandleError(expression);
    }
  };

  return convert(root, rootScope);
};

export interface LiveAtoms<State> {
  holdsState: (atom: LiveState | LiveEnabled, state: State) => boolean;
  holdsAction: (atom: LiveAction, state: State, next: State) => boolean;
}

export const isUnchangedStep = (
  atom: LiveAction,
  state: Value[],
  next: Value[],
  environment: Environment,
) => {
  const scope = atom.scope;
  const subscript = atom.subscript;
  // The tracing replay evaluates the subscript, whose tuple TLC names in the frames.
  const variables = environment.callStack ? undefined : atom.subscriptVariables;
  return (
    subscript !== undefined &&
    (variables
      ? isUnchangedState(variables, state, next)
      : isEqualLikeTlc(
          evaluate(subscript, { environment, scope, state, next: undefined }),
          evaluate(subscript, { environment, scope, state: next, next: NULL_STATE }),
        ))
  );
};

export const getInterpretedAtoms = (environment: Environment): LiveAtoms<Value[]> => ({
  holdsState: (atom, state) => {
    const context = { environment, scope: atom.scope, state, next: undefined };
    const value =
      atom.kind === "State" ? evaluate(atom.expression, context) : isEnabled(atom.step, context);
    if (typeof value !== "boolean") {
      throw new TlaEvaluationError("A state predicate was evaluated to a non-boolean value.");
    }
    return value;
  },
  holdsAction: (atom, state, next) => {
    if (isUnchangedStep(atom, state, next, environment)) return false;
    const value = evaluate(atom.expression, { environment, scope: atom.scope, state, next });
    if (typeof value !== "boolean") {
      throw new TlaEvaluationError("Encountered an action predicate that's not a boolean.");
    }
    return value;
  },
});

export const evaluateLive = <State>(
  expression: LiveExpression,
  state: State,
  next: State | undefined,
  atoms: LiveAtoms<State>,
  stateCache: Map<LiveExpression, boolean>,
): boolean => {
  const recurse = (operand: LiveExpression) =>
    evaluateLive(operand, state, next, atoms, stateCache);
  switch (expression.kind) {
    case "Boolean":
      return expression.value;
    case "State":
    case "Enabled": {
      const cached = stateCache.get(expression);
      if (cached !== undefined) return cached;
      const value = atoms.holdsState(expression, state);
      stateCache.set(expression, value);
      return value;
    }
    case "Action":
      return next !== undefined && atoms.holdsAction(expression, state, next);
    case "Not":
      return !recurse(expression.body);
    case "And":
      return expression.operands.every(recurse);
    case "Or":
      return expression.operands.some(recurse);
    case "Next":
      return evaluateLive(expression.body, next ?? state, undefined, atoms, new Map());
    case "Always":
    case "Eventually":
      throw new TlaEvaluationError("TLC cannot evaluate a temporal formula in a single step");
  }
};

const getNextPosition = (path: Value[][], cycleStart: number, position: number) =>
  position + 1 < path.length ? position + 1 : cycleStart;

export const evaluateOnLasso = (
  expression: LiveExpression,
  path: Value[][],
  cycleStart: number,
  position: number,
  atoms: LiveAtoms<Value[]>,
): boolean => {
  switch (expression.kind) {
    case "Not":
      return !evaluateOnLasso(expression.body, path, cycleStart, position, atoms);
    case "And":
      for (let index = 0; index < expression.operands.length; index++) {
        if (!evaluateOnLasso(expression.operands[index], path, cycleStart, position, atoms))
          return false;
      }
      return true;
    case "Or":
      for (let index = 0; index < expression.operands.length; index++) {
        if (evaluateOnLasso(expression.operands[index], path, cycleStart, position, atoms))
          return true;
      }
      return false;
    case "Next":
      return evaluateOnLasso(
        expression.body,
        path,
        cycleStart,
        getNextPosition(path, cycleStart, position),
        atoms,
      );
    case "Always":
      for (let index = Math.min(position, cycleStart); index < path.length; index++) {
        if (!evaluateOnLasso(expression.body, path, cycleStart, index, atoms)) return false;
      }
      return true;
    case "Eventually":
      for (let index = Math.min(position, cycleStart); index < path.length; index++) {
        if (evaluateOnLasso(expression.body, path, cycleStart, index, atoms)) return true;
      }
      return false;
    case "Boolean":
      return expression.value;
    case "State":
    case "Enabled":
      return atoms.holdsState(expression, path[position]);
    case "Action":
      return atoms.holdsAction(
        expression,
        path[position],
        path[getNextPosition(path, cycleStart, position)],
      );
  }
};
