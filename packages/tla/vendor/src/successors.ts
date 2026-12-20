import {
  getChildren,
  isAssumeProve,
  isLocallyResolved,
  type Definition,
  type Expression,
  type QuantifierExpression,
} from "./ast";
import { getReadVariables, isActionLevel } from "./dependencies";
import {
  TlaIllegalStateError,
  TlaIncompleteSuccessorError,
  TlaUnassignedError,
  TlaInvariantError,
} from "./errors";
import { EXIT_STATUS, setExitCode } from "./exit-codes";
import {
  bindLazyArguments,
  bindDefinitions,
  bindOperatorArguments,
  bindValue,
  compileArgumentScope,
  evaluate,
  expectBooleanBody,
  forEachBinding,
  forEachBoundElement,
  getBoundElements,
  getBoundScopes,
  getBodyLiteral,
  getCalledBody,
  getLazyFunction,
  toKeepLazyContext,
  getDefinition,
  getElementAt,
  getElementCount,
  getEntryEvaluator,
  getLetSites,
  getMissingArgumentDescriber,
  getQuantifierElements,
  getReevaluatedDefinitions,
  hasStartupValue,
  getStaticVariableIndex,
  getSubstituteClosure,
  getUnassignedVariables,
  getUncachedDefinitions,
  getUnchangedVariables,
  toEnabledUnchangedOrder,
  getZeroArityBody,
  hasCachedValue,
  isActionCompositionEnabled,
  isUnchangedState,
  lookupScope,
  mapBoundSets,
  resolveApplyOperator,
  resolveGlobalOperator,
  toEmptyContext,
  toUnspecifiedSubscriptError,
  type Context,
  type Environment,
  type Evaluator,
  type Scope,
  type State,
  type UnchangedVariable,
  isComplete,
} from "./evaluate";
import { forEachChild } from "./instances";
import { createRandomInterval, getRandomSubset, nextPrime, type JavaRandom } from "./tlc/random";
import {
  bindUnchangedApplication,
  createBoundValueError,
  createRunError,
  createUnassignedConjunctError,
  findChangedVariable,
  getCaseGuardMessage,
  getCaseOtherMessage,
  getEnabledFailure,
  getFunctionResultMessage,
  getIfConditionMessage,
  getImpliesConditionMessage,
  getNonFunctionMessage,
  getNotEnumerableMessage,
  getRelationMessage,
  holdsValue,
  isAssignedShortcut,
  replayEnabled,
  warnChangedUnchanged,
} from "./tlc/replay";
import {
  applyFunction,
  createTuple,
  getStreamedElements,
  isElementOf,
  isEqualLikeTlc,
  isFunctionValue,
  isReceiverEqual,
  isTlcEnumerable,
  markSortedSet,
  someStreamedElement,
  type Value,
} from "./values";

export interface Successor {
  state: Value[];
  action: string | undefined;
  fingerprint?: Int32Array;
}

export interface SuccessorGenerator {
  random: JavaRandom;
  kept: number;
}

interface Run {
  environment: Environment;
  isInit: boolean;
  isEnabled: boolean;
  current: State | undefined;
  isStopped: boolean;
  generator: SuccessorGenerator | undefined;
  successors: number;
  onUnsatisfied?: (state: Value[], conjunct: Expression) => void;
  onGenerated?: (count: number) => void;
  initPredicates: ReadonlyMap<Expression, Expression> | undefined;
}

type Continuation = (partial: State, action: string | undefined) => void;

export type Runner = (
  run: Run,
  scope: Scope | undefined,
  partial: State,
  action: string | undefined,
  isFixed: boolean,
  onComplete: Continuation,
) => void;

type Conjunct = { expression: Expression } & (
  | { kind: "Guard"; isAction: boolean }
  | { kind: "Assign"; index: number; value: Expression; isAction: boolean }
  | { kind: "Unchanged"; variables: UnchangedVariable[]; enabledVariables: UnchangedVariable[] }
  | { kind: "Branch"; runner: Runner }
);

const getContext = (run: Run, scope: Scope | undefined, partial: State) =>
  run.isInit
    ? { environment: run.environment, scope, state: partial, next: undefined, isNaming: true }
    : { environment: run.environment, scope, state: run.current, next: partial, isNaming: true };

const assign = (partial: State, index: number, value: Value) => {
  const copy = partial.slice();
  copy[index] = value;
  return copy;
};

const holds = (run: Run, expression: Expression, context: Context) =>
  holdsValue(run, expression, evaluate(expression, context));

const holdsUnchanged = (run: Run, unchanged: Expression, context: Context) => {
  try {
    return holds(run, unchanged, context);
  } catch (error) {
    if (run.isEnabled && error instanceof TlaUnassignedError) return error;
    throw error;
  }
};

const toEmptyNextContext = (context: Context): Context => ({
  environment: context.environment,
  scope: context.scope,
  state: context.next,
  next: undefined,
});

const evaluatePrimed = (expression: Expression, context: Context) => {
  const runtime = context.environment.runtime;
  const outerControl = runtime.evalControl;
  runtime.evalControl = "Primed";
  try {
    return evaluate(expression, context);
  } finally {
    runtime.evalControl = outerControl;
  }
};

const holdsEnabledUnchanged = (expression: Expression, context: Context) => {
  try {
    const before = evaluate(expression, toEmptyContext(context));
    const after = evaluatePrimed(expression, toEmptyNextContext(context));
    return isReceiverEqual(before, after);
  } catch (error) {
    if (error instanceof TlaUnassignedError) return error;
    throw error;
  }
};

const evaluateCached = (
  evaluators: (Evaluator | undefined)[],
  index: number,
  expression: Expression,
  context: Context,
) =>
  context.environment.callStack
    ? evaluate(expression, context)
    : (evaluators[index] ??= getEntryEvaluator(expression, context.environment))(context);

const isAssignmentOperator = (operator: string) =>
  operator === "=" || operator === "\\in" || operator === "\\subseteq";

const getRunner = (expression: Expression, environment: Environment, isInit: boolean): Runner => {
  const runners = isInit ? environment.initRunners : environment.nextRunners;
  const cached = runners.get(expression);
  if (cached) return cached;
  const deterministic = compileAction(expression, environment, isInit);
  const random = isInit ? undefined : compileRandomAction(expression, environment);
  const runner: Runner = random
    ? (run, scope, partial, action, isFixed, onComplete) =>
        (run.generator ? random : deterministic)(run, scope, partial, action, isFixed, onComplete)
    : deterministic;
  runners.set(expression, runner);
  return runner;
};

const getAssignableIndex = (target: Expression, environment: Environment, isInit: boolean) =>
  getStaticVariableIndex(target, environment, !isInit);

export const isMembershipStep = (expression: Expression, environment: Environment) =>
  expression.kind === "Apply" &&
  expression.operator === "\\in" &&
  getAssignableIndex(expression.args[0], environment, false) !== undefined &&
  !isActionLevel(expression.args[1], environment);

const getRuntimeVariableIndex = (
  expression: Expression,
  scope: Scope | undefined,
  partial: State,
  run: Run,
  isPrimed: boolean,
): number | undefined => {
  if (expression.kind === "Prime" && isPrimed) {
    return getRuntimeVariableIndex(expression.expression, scope, partial, run, false);
  }
  if (expression.kind === "Label") {
    return getRuntimeVariableIndex(expression.body, scope, partial, run, isPrimed);
  }
  if (expression.kind === "Let") {
    const letScope = bindDefinitions(expression.definitions, getContext(run, scope, partial));
    return getRuntimeVariableIndex(expression.body, letScope, partial, run, isPrimed);
  }
  if (expression.kind === "Apply" && expression.resolution?.isSubstitute) {
    const closure = getSubstituteClosure(expression, scope);
    if (!closure) return undefined;
    const callScope = bindOperatorArguments(
      closure,
      expression.args,
      getContext(run, scope, partial),
    );
    return getRuntimeVariableIndex(closure.body, callScope, partial, run, isPrimed);
  }
  if (expression.kind !== "Identifier") {
    return expression.kind === "EnabledVariable" && !isPrimed
      ? run.environment.variableIndex.get(expression.name)
      : undefined;
  }
  const binding = lookupScope(scope, expression.name);
  if (binding?.kind === "Thunk" && !binding.isReleased) {
    return getRuntimeVariableIndex(binding.expression, binding.scope, partial, run, isPrimed);
  }
  const local = binding?.kind === "Operator" ? binding.operator : undefined;
  if (local?.kind === "Closure" && local.params.length === 0) {
    return getRuntimeVariableIndex(local.body, local.scope, partial, run, isPrimed);
  }
  if (binding) return undefined;
  const index = run.environment.variableIndex.get(expression.name);
  if (index !== undefined) return isPrimed ? undefined : index;
  const definition = getZeroArityBody(expression.name, run.environment);
  if (!definition) return undefined;
  return getRuntimeVariableIndex(definition.body, undefined, partial, run, isPrimed);
};

const isPossiblyAssignable = (target: Expression, isInit: boolean) =>
  target.kind === "Let" ||
  (target.kind === "Identifier" && (isInit || isLocallyResolved(target))) ||
  (target.kind === "Apply" && target.resolution?.isSubstitute === true) ||
  (!isInit && target.kind === "Prime");

const ACTION_KINDS = new Set([
  "Label",
  "Selection",
  "And",
  "Or",
  "Exists",
  "Forall",
  "If",
  "Case",
  "Let",
  "Unchanged",
  "BoxAction",
  "AngleAction",
  "FunctionApplication",
]);

const isGuard = (expression: Expression, environment: Environment, isInit: boolean) => {
  if (ACTION_KINDS.has(expression.kind)) return false;
  if (expression.kind === "Identifier") {
    return (
      (!isInit && environment.variableIndex.has(expression.name)) ||
      environment.constants.has(expression.name)
    );
  }
  if (expression.kind !== "Apply") return true;
  if (expression.operator === "=>") return false;
  if (isAssignmentOperator(expression.operator)) {
    if (isPossiblyAssignable(expression.args[0], isInit)) return false;
    if (getAssignableIndex(expression.args[0], environment, isInit) !== undefined) return false;
  }
  if (isLocallyResolved(expression)) return false;
  const definition = environment.definitions.get(
    environment.substitutions.get(expression.operator) ?? expression.operator,
  );
  return definition === undefined && environment.builtins.has(expression.operator);
};

const NO_NAMES: ReadonlySet<string> = new Set();

const getReadLocals = (
  expression: Expression,
  bound: ReadonlySet<string>,
): string[] | undefined => {
  if (isLocallyResolved(expression)) {
    if (expression.kind !== "Identifier") return undefined;
    return bound.has(expression.name) ? [] : [expression.name];
  }
  const names: string[] = [];
  let isReadOnly = true;
  forEachChild(expression, (child, childNames) => {
    const childLocals = isReadOnly
      ? getReadLocals(child, childNames.length === 0 ? bound : new Set([...bound, ...childNames]))
      : [];
    if (childLocals) names.push(...childLocals);
    else isReadOnly = false;
  });
  return isReadOnly ? names : undefined;
};

export const hasBranches = (
  expression: Expression,
  environment: Environment,
  visited: Set<Definition>,
): boolean => {
  if (expression.kind === "Or" || expression.kind === "Exists") return true;
  const name =
    expression.kind === "Identifier"
      ? expression.name
      : expression.kind === "Apply"
        ? expression.operator
        : undefined;
  const definition =
    name === undefined || isLocallyResolved(expression)
      ? undefined
      : getDefinition(name, environment);
  if (definition && !visited.has(definition)) {
    visited.add(definition);
    if (hasBranches(definition.body, environment, visited)) return true;
  }
  return getChildren(expression).some((child) => hasBranches(child, environment, visited));
};

export const isEnabledUnlikeSteps = (expression: Expression, environment: Environment) => {
  const isValue = (operand: Expression) =>
    (operand.kind === "Apply" &&
      operand.operator === "=" &&
      getAssignableIndex(operand.args[0], environment, false) !== undefined) ||
    (operand.kind === "Unchanged" &&
      getUnchangedVariables(operand.expression, environment) !== undefined) ||
    isGuard(operand, environment, false);
  const getCalled = (inner: Expression, locals: Map<string, Definition>) => {
    const name =
      inner.kind === "Identifier"
        ? inner.name
        : inner.kind === "Apply"
          ? inner.operator
          : undefined;
    if (name === undefined || isValue(inner)) return undefined;
    return isLocallyResolved(inner) ? locals.get(name) : getDefinition(name, environment);
  };
  const getCalledLocals = (inner: Expression, locals: Map<string, Definition>) =>
    isLocallyResolved(inner) ? locals : new Map<string, Definition>();
  const getParts = (inner: Expression): Expression[] => {
    switch (inner.kind) {
      case "And":
        return inner.operands.filter((operand) => !isValue(operand));
      case "Or":
        return inner.operands;
      case "Exists":
      case "Forall":
      case "Let":
      case "Label":
        return [inner.body];
      case "If":
        return [inner.consequent, inner.alternative];
      case "Case":
        return [...inner.arms.map((arm) => arm.body), ...(inner.other ? [inner.other] : [])];
      case "Selection":
        return [inner.expression];
      case "AngleAction":
      case "BoxAction":
        return [inner.action];
      default:
        return [];
    }
  };
  const getLocals = (inner: Expression, locals: Map<string, Definition>) =>
    inner.kind === "Let"
      ? new Map([
          ...locals,
          ...inner.definitions.map((definition) => [definition.name, definition] as const),
        ])
      : locals;
  const isBranching = (
    inner: Expression,
    locals: Map<string, Definition>,
    seen: Set<Definition>,
  ): boolean => {
    if (
      inner.kind === "Or" ||
      inner.kind === "Exists" ||
      inner.kind === "BoxAction" ||
      inner.kind === "FunctionApplication"
    ) {
      return true;
    }
    const called = getCalled(inner, locals);
    if (!called && inner.kind === "Apply" && isLocallyResolved(inner) && !isValue(inner)) {
      return true;
    }
    if (called && !seen.has(called)) {
      seen.add(called);
      if (isBranching(called.body, getCalledLocals(inner, locals), seen)) return true;
    }
    const innerLocals = getLocals(inner, locals);
    return getParts(inner).some((part) => isBranching(part, innerLocals, seen));
  };
  const assigned = new Set<number>();
  const addAssigned = (
    inner: Expression,
    locals: Map<string, Definition>,
    seen: Set<Definition>,
  ): void => {
    const isAssignment = inner.kind === "Apply" && isAssignmentOperator(inner.operator);
    const index = isAssignment ? getAssignableIndex(inner.args[0], environment, false) : undefined;
    if (index !== undefined) {
      assigned.add(index);
      return;
    }
    const isUnresolvedAssignment = isAssignment && isPossiblyAssignable(inner.args[0], false);
    if (isUnresolvedAssignment) {
      for (const variableIndex of environment.variableIndex.values()) assigned.add(variableIndex);
    }
    const called = getCalled(inner, locals);
    if (called && !seen.has(called)) {
      seen.add(called);
      addAssigned(called.body, getCalledLocals(inner, locals), seen);
    }
    const innerLocals = getLocals(inner, locals);
    for (const part of inner.kind === "And" ? inner.operands : getParts(inner)) {
      addAssigned(part, innerLocals, seen);
    }
  };
  addAssigned(expression, new Map(), new Set());
  const getAssignedUnchanged = (unchanged: Expression, isEnabled: boolean) =>
    getUnchangedVariables(unchanged, environment, isEnabled)?.filter((variable) =>
      assigned.has(variable.index),
    ) ?? [];
  // TLC's Tool#enabledUnchanged warns about the first changed variable in its own order, which can differ from the step's.
  const isWarningUnlike = (unchanged: Expression) => {
    const enabledOrder = getAssignedUnchanged(unchanged, true);
    return getAssignedUnchanged(unchanged, false).some(
      (variable, position) => variable.expression !== enabledOrder[position]?.expression,
    );
  };
  const visited = new Set<Definition>();
  const isUnlike = (inner: Expression, locals: Map<string, Definition>): boolean => {
    const unchanged =
      inner.kind === "Unchanged"
        ? inner.expression
        : inner.kind === "BoxAction"
          ? inner.subscript
          : undefined;
    // TLC's Tool#enabledUnchanged checks a tuple's elements in its own order, so ENABLED can fail on one the step never reaches.
    if (unchanged && getUnchangedVariables(unchanged, environment) === undefined) return true;
    if (unchanged && isWarningUnlike(unchanged)) return true;
    if (
      inner.kind === "And" &&
      inner.operands.some(
        (operand) => operand.kind === "Unchanged" && isWarningUnlike(operand.expression),
      )
    ) {
      return true;
    }
    if (
      inner.kind === "And" &&
      inner.operands
        .slice(1)
        .some((operand) => !isValue(operand) && isBranching(operand, locals, new Set()))
    ) {
      return true;
    }
    const called = getCalled(inner, locals);
    if (called && !visited.has(called)) {
      visited.add(called);
      if (isUnlike(called.body, getCalledLocals(inner, locals))) return true;
    }
    const innerLocals = getLocals(inner, locals);
    return getParts(inner).some((part) => isUnlike(part, innerLocals));
  };
  return isUnlike(expression, new Map());
};

const isStateOnlyExpression = (
  expression: Expression,
  environment: Environment,
  isInit: boolean,
) => {
  if (isInit || isActionLevel(expression, environment)) return false;
  const readLocals = getReadLocals(expression, NO_NAMES);
  return readLocals !== undefined && readLocals.length === 0;
};

const toConjunct = (
  expression: Expression,
  environment: Environment,
  isInit: boolean,
): Conjunct => {
  if (expression.kind === "EnabledVariable") {
    return toConjunct(expression.substitution, environment, isInit);
  }
  if (expression.kind === "Apply" && expression.operator === "=") {
    const index = getAssignableIndex(expression.args[0], environment, isInit);
    if (index !== undefined) {
      return {
        kind: "Assign",
        expression,
        index,
        value: expression.args[1],
        isAction: !isStateOnlyExpression(expression.args[1], environment, isInit),
      };
    }
  }
  if (!isInit && expression.kind === "Unchanged") {
    const variables = getUnchangedVariables(expression.expression, environment);
    const enabledVariables = getUnchangedVariables(expression.expression, environment, true);
    if (variables && enabledVariables) {
      return { kind: "Unchanged", expression, variables, enabledVariables };
    }
  }
  if (isGuard(expression, environment, isInit)) {
    return {
      kind: "Guard",
      expression,
      isAction: !isStateOnlyExpression(expression, environment, isInit),
    };
  }
  return { kind: "Branch", expression, runner: getRunner(expression, environment, isInit) };
};

const getHoistedGuards = (expression: QuantifierExpression, environment: Environment) => {
  if (expression.bounds.length < 2 || expression.body.kind !== "And") return undefined;
  const names = expression.bounds.flatMap((bound) =>
    bound.pattern.kind === "Name" ? [bound.pattern.name] : [],
  );
  if (names.length !== expression.bounds.length) return undefined;
  const innerNames = new Set(names.slice(0, -1));
  const operands = expression.body.operands;
  const index = operands.findIndex((operand) => {
    if (getReadVariables(operand, environment) === undefined) return true;
    if (hasBranches(operand, environment, new Set())) return true;
    const readLocals = getReadLocals(operand, NO_NAMES);
    return !readLocals || readLocals.some((name) => innerNames.has(name));
  });
  const count = index === -1 ? operands.length : index;
  if (count === 0) return undefined;
  return { names, guards: operands.slice(0, count), rest: operands.slice(count) };
};

const isSharedState = (current: State, partial: State, context: Context | undefined) =>
  current === partial || context !== undefined;

const compileConjunction = (
  operands: Expression[],
  environment: Environment,
  isInit: boolean,
): Runner => {
  const conjuncts = operands.map((operand) => toConjunct(operand, environment, isInit));
  // TLC's Tool#getNextStatesAllAssigned passes each element of an UNCHANGED tuple to processUnchanged, which warns, instead of evaluating it.
  const isUnchangedElements = operands.some((operand) => isUnchangedWrapper(operand, environment));
  const evaluators: (Evaluator | undefined)[] = [];
  const restEvaluators: (Evaluator | undefined)[] = [];
  const runFrom = (
    start: number,
    run: Run,
    scope: Scope | undefined,
    partial: State,
    action: string | undefined,
    onComplete: Continuation,
  ): void => {
    let current = partial;
    let context: Context | undefined;
    let stateOnlyContext: Context | undefined;
    const isShortcut = !isUnchangedElements && isAssignedShortcut(run);
    for (let index = start; index < conjuncts.length; index++) {
      if (index > 0 && isShortcut && isComplete(current)) {
        context ??= getContext(run, scope, current);
        for (let rest = index; rest < conjuncts.length; rest++) {
          const conjunct = conjuncts[rest];
          const state = run.current;
          const changed =
            state && conjunct.kind === "Unchanged"
              ? findChangedVariable(conjunct.variables, current, state)
              : undefined;
          if (changed) {
            warnChangedUnchanged(run.environment, changed.index, changed.expression);
            return;
          }
          const expression = conjunct.expression;
          const value = evaluateCached(restEvaluators, rest, expression, context);
          if (!holdsValue(run, expression, value, false)) {
            run.onUnsatisfied?.(current, expression);
            return;
          }
        }
        onComplete(current, action);
        return;
      }
      const conjunct = conjuncts[index];
      if (conjunct.kind === "Guard" || conjunct.kind === "Assign") {
        let evaluationContext: Context;
        if (conjunct.isAction) {
          context ??= getContext(run, scope, current);
          evaluationContext = context;
        } else {
          stateOnlyContext ??= {
            environment: run.environment,
            scope,
            state: run.current,
            next: undefined,
            isNaming: true,
          };
          evaluationContext = stateOnlyContext;
        }
        if (conjunct.kind === "Guard") {
          const value = evaluateCached(evaluators, index, conjunct.expression, evaluationContext);
          if (!holdsValue(run, conjunct.expression, value)) return;
          continue;
        }
        const value = evaluateCached(evaluators, index, conjunct.value, evaluationContext);
        const assigned = current[conjunct.index];
        if (assigned === undefined) {
          if (isSharedState(current, partial, context)) {
            current = assign(current, conjunct.index, value);
          } else {
            current[conjunct.index] = value;
          }
          context = undefined;
        } else if (!isEqualLikeTlc(assigned, value)) {
          return;
        }
        continue;
      }
      if (conjunct.kind === "Unchanged") {
        const state = run.current;
        if (!state) return;
        let unchanged = isSharedState(current, partial, context) ? undefined : current;
        for (const variable of run.isEnabled ? conjunct.enabledVariables : conjunct.variables) {
          const value =
            state[variable.index] ?? evaluate(variable.expression, getContext(run, scope, current));
          const assigned = (unchanged ?? current)[variable.index];
          if (assigned === undefined) {
            unchanged ??= current.slice();
            unchanged[variable.index] = value;
          } else if (!isEqualLikeTlc(value, assigned)) {
            warnChangedUnchanged(run.environment, variable.index, variable.expression);
            return;
          }
        }
        if (unchanged !== undefined) {
          current = unchanged;
          context = undefined;
        }
        continue;
      }
      const next = index + 1;
      conjunct.runner(run, scope, current, action, true, (nextPartial, nextAction) =>
        runFrom(next, run, scope, nextPartial, nextAction, onComplete),
      );
      return;
    }
    onComplete(current, action);
  };
  return (run, scope, partial, action, _isFixed, onComplete) =>
    runFrom(0, run, scope, partial, action, onComplete);
};

const compileGuard = (expression: Expression): Runner => {
  const enabledFailure = getEnabledFailure(expression);
  return (run, scope, partial, action, _isFixed, onComplete) => {
    if (run.isEnabled && enabledFailure !== undefined) throw createRunError(run, enabledFailure);
    if (holds(run, expression, getContext(run, scope, partial))) onComplete(partial, action);
  };
};

const compileMembership = (
  expression: Expression & { kind: "Apply" },
  getIndex: (run: Run, scope: Scope | undefined, partial: State) => number,
): Runner => {
  const set = expression.args[1];
  return (run, scope, partial, action, _isFixed, onComplete) => {
    const index = getIndex(run, scope, partial);
    const evaluated = evaluate(set, getContext(run, scope, partial));
    const value: Value =
      expression.operator === "\\subseteq"
        ? { kind: "Subset", base: evaluated, cost: undefined }
        : evaluated;
    const assigned = partial[index];
    if (assigned !== undefined) {
      if (isElementOf(assigned, value)) onComplete(partial, action);
      return;
    }
    if (!isTlcEnumerable(value))
      throw createRunError(run, getNotEnumerableMessage(run, expression));
    const generator = run.generator;
    const runtime = run.environment.runtime;
    const isInterval = typeof value === "object" && value.kind === "Interval";
    if (
      generator &&
      isInterval &&
      createRandomInterval(value, runtime.getRandom(), runtime.version).some((element) => {
        onComplete(assign(partial, index, element), action);
        return generator.kept > 0 || run.isStopped;
      })
    ) {
      return;
    }
    if (generator && !isInterval) {
      const elements = getStreamedElements(value);
      for (const element of getRandomSubset(
        elements.length,
        value,
        runtime.getRandom(),
        runtime.version,
      )) {
        onComplete(assign(partial, index, element), action);
        if (generator.kept > 0 || run.isStopped) return;
      }
      for (let position = 0; position < elements.length && !run.isStopped; position++) {
        onComplete(assign(partial, index, elements[position]), action);
      }
      return;
    }
    if (typeof value === "object" && value.kind === "Set") {
      markSortedSet(value);
      for (let position = 0; position < value.elements.length && !run.isStopped; position++) {
        onComplete(assign(partial, index, value.elements[position]), action);
      }
      return;
    }
    if (typeof value === "object" && value.kind === "Interval") {
      for (let element = value.low; element <= value.high && !run.isStopped; element++) {
        onComplete(assign(partial, index, element), action);
      }
      return;
    }
    someStreamedElement(value, (element) => {
      if (!run.isStopped) onComplete(assign(partial, index, element), action);
      return run.isStopped;
    });
  };
};

const getUnchangedWrapper = (
  expression: Expression,
  environment: Environment,
  isEnabled: boolean,
): Expression => {
  const wrappers =
    isEnabled && expression.kind === "Tuple"
      ? environment.enabledUnchangedWrappers
      : environment.unchangedWrappers;
  const cached = wrappers.get(expression);
  if (cached) return cached;
  const wrapper: Expression =
    expression.kind === "Tuple"
      ? {
          kind: "And",
          operands: (isEnabled
            ? toEnabledUnchangedOrder(expression.elements)
            : expression.elements
          ).map((element) => getUnchangedWrapper(element, environment, isEnabled)),
          location: expression.location,
        }
      : { kind: "Unchanged", expression, location: expression.location };
  wrappers.set(expression, wrapper);
  return wrapper;
};

const isUnchangedWrapper = (expression: Expression, environment: Environment): boolean =>
  expression.kind === "And"
    ? expression.operands.some((operand) => isUnchangedWrapper(operand, environment))
    : expression.kind === "Unchanged" &&
      environment.unchangedWrappers.get(expression.expression) === expression;

const compileDynamicAssignment = (
  expression: Expression & { kind: "Apply" },
  isInit: boolean,
): Runner => {
  const target = expression.args[0];
  const guard = compileGuard(expression);
  const getIndex = (run: Run, scope: Scope | undefined, partial: State) =>
    getRuntimeVariableIndex(target, scope, partial, run, !isInit) ?? -1;
  const membership = compileMembership(expression, getIndex);
  return (run, scope, partial, action, isFixed, onComplete) => {
    const index = getIndex(run, scope, partial);
    if (index !== -1 && expression.operator !== "=") {
      membership(run, scope, partial, action, isFixed, onComplete);
      return;
    }
    if (index === -1 || partial[index] !== undefined) {
      guard(run, scope, partial, action, isFixed, onComplete);
      return;
    }
    const value = evaluate(expression.args[1], getContext(run, scope, partial));
    onComplete(assign(partial, index, value), action);
  };
};

const compileFunctionAction = (
  expression: Expression & { kind: "FunctionApplication" },
  environment: Environment,
  isInit: boolean,
): Runner => {
  const describeMissing = getMissingArgumentDescriber(environment.runtime.version);
  return (run, scope, partial, action, isFixed, onComplete) => {
    const context = getContext(run, scope, partial);
    const value = evaluate(expression.function, isInit ? context : toKeepLazyContext(context));
    const lambda = getLazyFunction(value);
    if (lambda === undefined && !isFunctionValue(value)) {
      throw createRunError(run, getNonFunctionMessage(run, value, expression));
    }
    const argument =
      expression.args.length === 1
        ? evaluate(expression.args[0], context)
        : createTuple(expression.args.map((innerArgument) => evaluate(innerArgument, context)));
    if (lambda !== undefined) {
      getRunner(lambda.body, environment, isInit)(
        run,
        bindLazyArguments(lambda, expression, argument, isElementOf),
        partial,
        action,
        isFixed,
        onComplete,
      );
      return;
    }
    const result = applyFunction(value, argument, describeMissing);
    if (typeof result !== "boolean") {
      throw createRunError(run, getFunctionResultMessage(run, expression));
    }
    if (result) onComplete(partial, action);
  };
};

const compileEnabledUnchanged = (
  expression: Expression,
  environment: Environment,
  runner: Runner,
): Runner => {
  const definition =
    expression.kind === "Identifier" && !isLocallyResolved(expression)
      ? getZeroArityBody(expression.name, environment)
      : undefined;
  return (run, scope, partial, action, isFixed, onComplete) => {
    const index = getRuntimeVariableIndex(expression, scope, partial, run, false);
    if (index === undefined && definition) {
      getRunner(
        getUnchangedWrapper(definition.body, environment, run.isEnabled),
        environment,
        false,
      )(run, undefined, partial, action, isFixed, onComplete);
      return;
    }
    if (index === undefined) {
      runner(run, scope, partial, action, isFixed, onComplete);
      return;
    }
    const value = evaluate(expression, getContext(run, scope, partial));
    const assigned = partial[index];
    if (assigned === undefined) {
      onComplete(assign(partial, index, value), action);
      return;
    }
    if (!isEqualLikeTlc(assigned, value)) {
      warnChangedUnchanged(run.environment, index, expression);
      return;
    }
    onComplete(partial, action);
  };
};

const compileUnchanged = (expression: Expression, environment: Environment): Runner => {
  const unchanged = getUnchangedWrapper(expression, environment, false);
  const isVariables = getUnchangedVariables(expression, environment) !== undefined;
  if (isVariables || expression.kind === "Tuple") {
    const compileWrapper = (wrapper: Expression) =>
      isVariables
        ? compileConjunction([wrapper], environment, false)
        : getRunner(wrapper, environment, false);
    const runner = compileWrapper(unchanged);
    if (expression.kind !== "Tuple") return runner;
    const enabled = compileWrapper(getUnchangedWrapper(expression, environment, true));
    return (run, scope, partial, action, isFixed, onComplete) =>
      (run.isEnabled ? enabled : runner)(run, scope, partial, action, isFixed, onComplete);
  }
  const definition =
    expression.kind === "Identifier" && !isLocallyResolved(expression)
      ? getZeroArityBody(expression.name, environment)
      : undefined;
  const runner: Runner = (run, scope, partial, action, isFixed, onComplete) => {
    const index = getRuntimeVariableIndex(expression, scope, partial, run, false);
    if (index !== undefined) {
      const current = run.current;
      if (current === undefined) return;
      const value = current[index] ?? evaluate(expression, getContext(run, scope, partial));
      const assigned = partial[index];
      if (assigned === undefined) {
        onComplete(assign(partial, index, value), action);
        return;
      }
      if (!isEqualLikeTlc(value, assigned)) {
        warnChangedUnchanged(run.environment, index, expression);
        return;
      }
      onComplete(partial, action);
      return;
    }
    const binding =
      expression.kind === "Identifier" ? lookupScope(scope, expression.name) : undefined;
    if (binding?.kind === "Thunk" && !binding.isReleased) {
      getRunner(
        getUnchangedWrapper(binding.expression, environment, run.isEnabled),
        environment,
        false,
      )(run, binding.scope, partial, action, isFixed, onComplete);
      return;
    }
    const local = binding?.kind === "Operator" ? binding.operator : undefined;
    if (local?.kind === "Closure" && local.params.length === 0) {
      getRunner(getUnchangedWrapper(local.body, environment, run.isEnabled), environment, false)(
        run,
        local.scope,
        partial,
        action,
        isFixed,
        onComplete,
      );
      return;
    }
    // Deviation from TLC: Tool#processUnchanged takes the SubstInNode of an instance's definition for an expression and fails on an unassigned variable.
    if (!binding && definition && !hasStartupValue(definition, environment)) {
      getRunner(
        getUnchangedWrapper(definition.body, environment, run.isEnabled),
        environment,
        false,
      )(run, undefined, partial, action, isFixed, onComplete);
      return;
    }
    const context = getContext(run, scope, partial);
    if (expression.kind === "Apply" && expression.resolution?.isSubstitute) {
      const substitute = getSubstituteClosure(expression, scope);
      if (substitute) {
        getRunner(
          getUnchangedWrapper(substitute.body, environment, run.isEnabled),
          environment,
          false,
        )(
          run,
          bindOperatorArguments(substitute, expression.args, context),
          partial,
          action,
          isFixed,
          onComplete,
        );
        return;
      }
    }
    const isHeld = run.isEnabled
      ? holdsEnabledUnchanged(expression, context)
      : holdsUnchanged(run, unchanged, context);
    if (!(isHeld instanceof TlaUnassignedError)) {
      if (isHeld) onComplete(partial, action);
      return;
    }
    const application = bindUnchangedApplication(expression, context, isHeld);
    getRunner(
      getUnchangedWrapper(application.body, environment, run.isEnabled),
      environment,
      false,
    )(run, application.scope, partial, action, isFixed, onComplete);
  };
  return environment.enabledSubstitutions.has(expression)
    ? compileEnabledUnchanged(expression, environment, runner)
    : runner;
};

const compileCall = (
  expression: Expression & { kind: "Apply" },
  environment: Environment,
  isInit: boolean,
): Runner => {
  const name = expression.operator;
  const guard = compileGuard(expression);
  const global = isLocallyResolved(expression)
    ? undefined
    : resolveGlobalOperator(name, environment);
  if (global?.kind === "Builtin") return guard;
  if (global?.kind === "Closure" && getBodyLiteral(global.body, environment) !== undefined) {
    return guard;
  }
  if (global?.kind === "Closure") {
    const bindArguments = compileArgumentScope(global, expression.args, environment);
    const actionName = environment.instanceNames.get(name) ?? global.name;
    const called = getCalledBody(expression, global.body, environment);
    let bodyRunner: Runner | undefined;
    let calledRunner: Runner | undefined;
    return (run, scope, partial, action, isFixed, onComplete) => {
      const context = getContext(run, scope, partial);
      if (called !== undefined && scope !== undefined) {
        calledRunner ??= getRunner(called, environment, isInit);
        calledRunner(
          run,
          bindArguments(context, scope),
          partial,
          isFixed ? action : actionName,
          isFixed,
          onComplete,
        );
        return;
      }
      bodyRunner ??= getRunner(global.body, environment, isInit);
      bodyRunner(
        run,
        bindArguments(context),
        partial,
        isFixed ? action : actionName,
        isFixed,
        onComplete,
      );
    };
  }
  return (run, scope, partial, action, isFixed, onComplete) => {
    const context = getContext(run, scope, partial);
    const operator = resolveApplyOperator(expression, context);
    if (operator?.kind !== "Closure" || getBodyLiteral(operator.body, environment) !== undefined) {
      guard(run, scope, partial, action, isFixed, onComplete);
      return;
    }
    getRunner(operator.body, environment, isInit)(
      run,
      bindOperatorArguments(operator, expression.args, context),
      partial,
      isFixed ? action : name,
      isFixed,
      onComplete,
    );
  };
};

const compileIdentifier = (
  expression: Expression & { kind: "Identifier" },
  environment: Environment,
  isInit: boolean,
): Runner => {
  const guard = compileGuard(expression);
  const definition = isLocallyResolved(expression)
    ? undefined
    : getZeroArityBody(expression.name, environment);
  const actionName =
    definition && (environment.instanceNames.get(expression.name) ?? definition.name);
  const called = definition && getCalledBody(expression, definition.body, environment);
  const hasLiteralBody =
    definition !== undefined && getBodyLiteral(definition.body, environment) !== undefined;
  // TLC's lookup gives a name the configuration substitutes the substitute's OpDefNode, not its value.
  const isSubstituted =
    !isLocallyResolved(expression) && environment.substitutions.has(expression.name);
  const variableIndex =
    isInit && !isLocallyResolved(expression)
      ? environment.variableIndex.get(expression.name)
      : undefined;
  const isDefinitionReference = expression.resolution?.isDefinition === true;
  let bodyRunner: Runner | undefined;
  let calledRunner: Runner | undefined;
  return (run, scope, partial, action, isFixed, onComplete) => {
    const binding = lookupScope(scope, expression.name);
    // TLC's getNextStates takes a LET definition's literal body and an argument's LazyValue#getCachedValue as a value, where enabled enters both.
    const isCached =
      binding?.kind === "Thunk" &&
      !binding.isReleased &&
      !isDefinitionReference &&
      !run.isEnabled &&
      hasCachedValue(binding, getContext(run, scope, partial));
    if (
      binding?.kind === "Thunk" &&
      !binding.isReleased &&
      (run.isEnabled ||
        (!isCached && getBodyLiteral(binding.expression, environment) === undefined))
    ) {
      getRunner(binding.expression, environment, isInit)(
        run,
        binding.scope,
        partial,
        action,
        isFixed,
        onComplete,
      );
      return;
    }
    const operator = binding?.kind === "Operator" ? binding.operator : undefined;
    if (operator?.kind === "Closure" && operator.params.length === 0) {
      getRunner(operator.body, environment, isInit)(
        run,
        operator.scope,
        partial,
        action,
        isFixed,
        onComplete,
      );
      return;
    }
    if (binding?.kind === "Value" && binding.argument !== undefined) {
      throw createRunError(run, getRelationMessage(run, binding.argument));
    }
    const boundValue =
      binding?.kind === "Value"
        ? binding.value
        : binding?.kind === "Thunk"
          ? (getBodyLiteral(binding.expression, environment) ??
            (isCached ? binding.cache : undefined))
          : undefined;
    if (boundValue !== undefined && typeof boundValue !== "boolean") {
      throw createBoundValueError(run, expression, boundValue);
    }
    if (
      binding ||
      !definition ||
      (expression.location.range &&
        !isSubstituted &&
        (hasLiteralBody || hasStartupValue(definition, environment)))
    ) {
      if (!binding && variableIndex !== undefined && partial[variableIndex] === undefined) {
        throw createUnassignedConjunctError(run, expression, variableIndex);
      }
      guard(run, scope, partial, action, isFixed, onComplete);
      return;
    }
    if (called !== undefined && scope !== undefined) {
      calledRunner ??= getRunner(called, environment, isInit);
      calledRunner(run, scope, partial, isFixed ? action : actionName, isFixed, onComplete);
      return;
    }
    bodyRunner ??= getRunner(definition.body, environment, isInit);
    bodyRunner(run, undefined, partial, isFixed ? action : actionName, isFixed, onComplete);
  };
};

interface LabelGuard {
  variable: number;
  argument: string;
  labels: Set<string>;
  before: ((run: Run, scope: Scope | undefined, partial: State) => void) | undefined;
}

const toLabelGuard = (expression: Expression, environment: Environment) => {
  if (expression.kind !== "Apply" || expression.operator !== "=" || isLocallyResolved(expression)) {
    return undefined;
  }
  const target = expression.args[0];
  const label = expression.args[1];
  if (target.kind !== "FunctionApplication" || label.kind !== "String") return undefined;
  const argument = target.args.length === 1 ? target.args[0] : undefined;
  if (argument?.kind !== "Identifier" || !isLocallyResolved(argument)) return undefined;
  const variable = getStaticVariableIndex(target.function, environment, false);
  if (variable === undefined) return undefined;
  return { variable, argument: argument.name, labels: new Set([label.value]) };
};

const getConjuncts = (expression: Expression): Expression[] =>
  expression.kind === "And" ? expression.operands.flatMap(getConjuncts) : [expression];

const isLeadingGuard = (expression: Expression, environment: Environment) =>
  (expression.kind === "Identifier" ||
    (expression.kind === "Apply" &&
      (expression.operator === "=" || expression.operator === "#"))) &&
  isGuard(expression, environment, false);

const compileLeadingGuards = (guards: Expression[]) => {
  const evaluators: (Evaluator | undefined)[] = [];
  return (run: Run, scope: Scope | undefined, partial: State) => {
    const context = getContext(run, scope, partial);
    for (let index = 0; index < guards.length; index++) {
      const guard = guards[index];
      if (!holdsValue(run, guard, evaluateCached(evaluators, index, guard, context))) return;
    }
  };
};

const getLabelGuard = (
  expression: Expression,
  environment: Environment,
  visited: Set<Expression>,
): LabelGuard | undefined => {
  if (visited.has(expression)) return undefined;
  visited.add(expression);
  if (expression.kind === "And") {
    const conjuncts = getConjuncts(expression);
    const position = conjuncts.findIndex(
      (conjunct) => !isLeadingGuard(conjunct, environment) || toLabelGuard(conjunct, environment),
    );
    const guard = position === -1 ? undefined : toLabelGuard(conjuncts[position], environment);
    if (!guard) return undefined;
    return {
      ...guard,
      before: position === 0 ? undefined : compileLeadingGuards(conjuncts.slice(0, position)),
    };
  }
  if (expression.kind === "Or") {
    const guards = expression.operands.map((operand) =>
      getLabelGuard(operand, environment, visited),
    );
    const first = guards[0];
    const isShared = guards.every(
      (guard) =>
        guard !== undefined &&
        guard.before === undefined &&
        guard.variable === first?.variable &&
        guard.argument === first.argument,
    );
    if (!first || !isShared) return undefined;
    const labels = new Set(guards.flatMap((guard) => [...(guard?.labels ?? [])]));
    return { variable: first.variable, argument: first.argument, labels, before: undefined };
  }
  if (expression.kind !== "Apply" || isLocallyResolved(expression)) return undefined;
  const closure = resolveGlobalOperator(expression.operator, environment);
  if (closure?.kind !== "Closure" || closure.scope !== undefined) return undefined;
  const guard = getLabelGuard(closure.body, environment, visited);
  const position = closure.params.findIndex(
    (param) => param.arity === 0 && param.name === guard?.argument,
  );
  const argument = expression.args[position];
  if (!guard || argument?.kind !== "Identifier" || !isLocallyResolved(argument)) {
    return undefined;
  }
  const before = guard.before;
  const bindArguments = before && compileArgumentScope(closure, expression.args, environment);
  return {
    variable: guard.variable,
    argument: argument.name,
    labels: guard.labels,
    before:
      before &&
      bindArguments &&
      ((run, scope, partial) =>
        before(run, bindArguments(getContext(run, scope, partial)), partial)),
  };
};

const getLabel = (run: Run, scope: Scope | undefined, guard: LabelGuard) => {
  const binding = lookupScope(scope, guard.argument);
  const functionValue = run.current?.[guard.variable];
  if (
    binding?.kind !== "Value" ||
    typeof functionValue !== "object" ||
    functionValue.kind !== "Function"
  ) {
    return undefined;
  }
  const position = functionValue.domain.indexOf(binding.value);
  const label = position === -1 ? undefined : functionValue.range[position];
  return typeof label === "string" ? label : undefined;
};

const compileDisjunction = (
  operands: Expression[],
  environment: Environment,
  isInit: boolean,
): Runner => {
  const runners = operands.map((operand) => getRunner(operand, environment, isInit));
  const guards = isInit
    ? []
    : operands.map((operand) => getLabelGuard(operand, environment, new Set()));
  const dispatch = guards.find((guard) => guard !== undefined);
  const dispatched = guards.map((guard) =>
    guard?.variable === dispatch?.variable && guard?.argument === dispatch?.argument
      ? guard
      : undefined,
  );
  return (run, scope, partial, action, isFixed, onComplete) => {
    const label = dispatch && getLabel(run, scope, dispatch);
    for (let index = 0; index < runners.length && !run.isStopped; index++) {
      const guard = dispatched[index];
      if (label !== undefined && guard?.labels.has(label) === false) {
        guard.before?.(run, scope, partial);
        continue;
      }
      runners[index](run, scope, partial, action, isFixed, onComplete);
    }
  };
};

const compileRandomChoice =
  (choices: Runner[]): Runner =>
  (run, scope, partial, action, isFixed, onComplete) => {
    const generator = run.generator;
    if (!generator) throw new TlaInvariantError("A random choice needs the run's generator");
    const start = Math.floor(generator.random.nextDouble() * choices.length);
    const prime = nextPrime(generator.random);
    for (let attempt = 0; attempt < choices.length; attempt++) {
      choices[(start + attempt * prime) % choices.length](
        run,
        scope,
        partial,
        action,
        isFixed,
        onComplete,
      );
      if (generator.kept > 0 || run.isStopped) return;
    }
  };

const compileRandomExists = (
  expression: QuantifierExpression,
  environment: Environment,
): Runner => {
  const body = getRunner(expression.body, environment, false);
  return (run, scope, partial, action, isFixed, onComplete) => {
    const context = getContext(run, scope, partial);
    const version = environment.runtime.version;
    const orders = mapBoundSets(expression.bounds, (set) => evaluate(set, context)).map(
      (set, index) => {
        const elements = getQuantifierElements(set, expression.bounds[index].set, version);
        const random = environment.runtime.getRandom();
        return !Array.isArray(elements) && elements.kind === "Interval"
          ? createRandomInterval(elements, random, version)
          : getRandomSubset(getElementCount(elements), set, random, version);
      },
    );
    forEachBoundElement(expression.bounds, orders, scope, (boundScope) => {
      body(run, boundScope, partial, action, isFixed, onComplete);
      return (run.generator?.kept ?? 0) > 0 || run.isStopped;
    });
  };
};

// Deviation from TLC: Tool#getNextStates in -generate throws an UnsupportedOperationException at a CASE, which tla-ts takes as the model checker does.
const compileRandomAction = (expression: Expression, environment: Environment) => {
  if (expression.kind === "Exists") return compileRandomExists(expression, environment);
  if (expression.kind !== "Or") return undefined;
  const runners = expression.operands.map((operand) => getRunner(operand, environment, false));
  return expression.isBulleted
    ? compileRandomChoice(runners)
    : runners.reduce((left, right) => compileRandomChoice([left, right]));
};

const getForallIndex = (index: number, count: number) => (index === 0 ? 0 : count - index);

const compileAction = (
  expression: Expression,
  environment: Environment,
  isInit: boolean,
): Runner => {
  const getChildRunner = (node: Expression) => getRunner(node, environment, isInit);
  switch (expression.kind) {
    case "And":
      return compileConjunction(expression.operands, environment, isInit);
    case "Or":
      return compileDisjunction(expression.operands, environment, isInit);
    case "Exists": {
      const body = getChildRunner(expression.body);
      const bound = expression.bounds[0];
      if (expression.bounds.length === 1 && bound.pattern.kind === "Name") {
        const name = bound.pattern.name;
        return (run, scope, partial, action, isFixed, onComplete) => {
          const elements = getQuantifierElements(
            evaluate(bound.set, getContext(run, scope, partial)),
            bound.set,
            environment.runtime.version,
          );
          const count = getElementCount(elements);
          for (let index = 0; index < count && !run.isStopped; index++) {
            body(
              run,
              bindValue(scope, name, getElementAt(elements, index)),
              partial,
              action,
              isFixed,
              onComplete,
            );
          }
        };
      }
      const hoisted = isInit ? undefined : getHoistedGuards(expression, environment);
      if (hoisted) {
        const rest = compileConjunction(hoisted.rest, environment, isInit);
        return (run, scope, partial, action, isFixed, onComplete) => {
          const sets = getBoundElements(expression.bounds, getContext(run, scope, partial));
          if (sets.some((elements) => getElementCount(elements) === 0)) return;
          const visit = (index: number, boundScope: Scope | undefined): void => {
            if (index < 0) {
              rest(run, boundScope, partial, action, isFixed, onComplete);
              return;
            }
            const elements = sets[index];
            const count = getElementCount(elements);
            for (let position = 0; position < count; position++) {
              if (run.isStopped) return;
              const elementScope = bindValue(
                boundScope,
                hoisted.names[index],
                getElementAt(elements, position),
              );
              if (index === sets.length - 1) {
                const guardContext = getContext(run, elementScope, partial);
                if (!hoisted.guards.every((guard) => holds(run, guard, guardContext))) continue;
              }
              visit(index - 1, elementScope);
            }
          };
          visit(sets.length - 1, scope);
        };
      }
      return (run, scope, partial, action, isFixed, onComplete) => {
        forEachBinding(expression.bounds, getContext(run, scope, partial), (boundScope) => {
          body(run, boundScope, partial, action, isFixed, onComplete);
          return run.isStopped;
        });
      };
    }
    case "Forall": {
      const body = getChildRunner(expression.body);
      const isBodyGuard = isGuard(expression.body, environment, isInit);
      const holdsElement = (
        run: Run,
        boundScope: Scope | undefined,
        partial: State,
        action: string | undefined,
      ) => {
        if (isBodyGuard) return holds(run, expression.body, getContext(run, boundScope, partial));
        let isHeld = false;
        body(run, boundScope, partial, action, true, () => {
          isHeld = true;
        });
        return isHeld;
      };
      const readLocals =
        !isInit &&
        getReadVariables(expression, environment) !== undefined &&
        !hasBranches(expression.body, environment, new Set())
          ? getReadLocals(expression, NO_NAMES)
          : undefined;
      const bound = expression.bounds[0];
      const boundName =
        expression.bounds.length === 1 && bound.pattern.kind === "Name"
          ? bound.pattern.name
          : undefined;
      return (run, scope, partial, action, _isFixed, onComplete) => {
        const isBoundToValues = readLocals?.every(
          (name) => lookupScope(scope, name)?.kind === "Value",
        );
        if (isBoundToValues && boundName !== undefined) {
          const elements = getQuantifierElements(
            evaluate(bound.set, getContext(run, scope, partial)),
            bound.set,
            environment.runtime.version,
          );
          const count = getElementCount(elements);
          // Deviation from TLC: Tool#getNextStates recurses once per element of an action's \A, so TLC overflows its stack on \A i \in 1 .. 20000 : i > 0.
          for (let index = 0; index < count; index++) {
            const element = getElementAt(elements, getForallIndex(index, count));
            const boundScope = bindValue(scope, boundName, element);
            if (!holdsElement(run, boundScope, partial, action)) return;
          }
          onComplete(partial, action);
          return;
        }
        const bindings = getBoundScopes(
          expression.bounds,
          getBoundElements(expression.bounds, getContext(run, scope, partial)),
          scope,
        );
        const getBoundScope = (index: number) =>
          bindings.getScopeAt(getForallIndex(index, bindings.count));
        if (isBoundToValues) {
          for (let index = 0; index < bindings.count; index++) {
            if (!holdsElement(run, getBoundScope(index), partial, action)) return;
          }
          onComplete(partial, action);
          return;
        }
        const visit = (index: number, nextPartial: State, nextAction: string | undefined): void => {
          if (index === bindings.count) {
            onComplete(nextPartial, nextAction);
            return;
          }
          if (index > 0 && run.isInit && isComplete(nextPartial)) {
            for (let rest = index; rest < bindings.count; rest++) {
              const restContext = getContext(run, getBoundScope(rest), nextPartial);
              const value = evaluate(expression.body, restContext);
              if (!holdsValue(run, expression.body, value, false)) return;
            }
            onComplete(nextPartial, nextAction);
            return;
          }
          body(
            run,
            getBoundScope(index),
            nextPartial,
            nextAction,
            true,
            (afterPartial, afterAction) => visit(index + 1, afterPartial, afterAction),
          );
        };
        visit(0, partial, action);
      };
    }
    case "If": {
      const consequent = getChildRunner(expression.consequent);
      const alternative = getChildRunner(expression.alternative);
      return (run, scope, partial, action, isFixed, onComplete) => {
        const condition = evaluate(expression.condition, getContext(run, scope, partial));
        if (typeof condition !== "boolean") {
          throw createRunError(run, getIfConditionMessage(run, condition, expression));
        }
        const branch = condition ? consequent : alternative;
        branch(run, scope, partial, action, isFixed, onComplete);
      };
    }
    case "Case": {
      const arms = expression.arms.map((arm) => ({
        condition: arm.condition,
        source: arm.body,
        body: getChildRunner(arm.body),
      }));
      const other = expression.other ? getChildRunner(expression.other) : undefined;
      return (run, scope, partial, action, isFixed, onComplete) => {
        const context = getContext(run, scope, partial);
        const arm = arms.find((candidate) => {
          const value = evaluate(candidate.condition, context);
          if (typeof value === "boolean") return value;
          throw createRunError(run, getCaseGuardMessage(run, value, candidate.source));
        });
        const body = arm?.body ?? other;
        if (!body) {
          throw createRunError(run, getCaseOtherMessage(run, expression));
        }
        body(run, scope, partial, action, isFixed, onComplete);
      };
    }
    case "Let": {
      const body = getChildRunner(expression.body);
      const reevaluated = getReevaluatedDefinitions(expression.definitions, environment);
      const sites = getLetSites(expression.definitions);
      // TLC's Tool#enabled binds a LET's definitions to lazy values it caches, where Tool#getNextStates evaluates them at every use. Both bind an instance's substitutions with getVal(..., false), which caches nothing.
      const cached = environment.boundSubstitutions.lets.has(expression)
        ? reevaluated
        : {
            impure: getUncachedDefinitions(expression.definitions, environment),
            streamed: new Set<Definition>(),
          };
      return (run, scope, partial, action, isFixed, onComplete) =>
        body(
          run,
          bindDefinitions(
            expression.definitions,
            getContext(run, scope, partial),
            run.isEnabled ? cached : reevaluated,
            sites,
          ),
          partial,
          action,
          isFixed,
          onComplete,
        );
    }
    case "Unchanged":
      return isInit
        ? compileGuard(expression)
        : compileUnchanged(expression.expression, environment);
    case "AngleAction": {
      const body = getChildRunner(expression.action);
      const subscript = expression.subscript;
      const unchanged: Expression = {
        kind: "Unchanged",
        expression: subscript,
        location: subscript.location,
      };
      const indexes = getUnchangedVariables(subscript, environment)?.map(
        (variable) => variable.index,
      );
      return (run, scope, partial, action, isFixed, onComplete) =>
        body(run, scope, partial, action, isFixed, (nextPartial, nextAction) => {
          const context = getContext(run, scope, nextPartial);
          if (!run.isEnabled) {
            // TLC evaluates CHANGED items with TLCState.Empty in getNextStates, TLCState.Null in enabled.
            const isSame =
              (indexes && isUnchangedState(indexes, context.state, nextPartial)) ??
              isReceiverEqual(
                evaluate(subscript, toEmptyContext(context)),
                evaluate(subscript, toEmptyNextContext(context)),
              );
            if (!isSame) onComplete(nextPartial, nextAction);
            return;
          }
          const isHeld = holdsUnchanged(run, unchanged, context);
          if (isHeld instanceof TlaUnassignedError) {
            throw toUnspecifiedSubscriptError(isHeld, run.environment.runtime.version);
          }
          if (!isHeld) onComplete(nextPartial, nextAction);
        });
    }
    case "BoxAction": {
      const runner = compileDisjunction(
        [expression.action, getUnchangedWrapper(expression.subscript, environment, false)],
        environment,
        isInit,
      );
      if (expression.subscript.kind !== "Tuple") return runner;
      const enabled = compileDisjunction(
        [expression.action, getUnchangedWrapper(expression.subscript, environment, true)],
        environment,
        isInit,
      );
      return (run, scope, partial, action, isFixed, onComplete) =>
        (run.isEnabled ? enabled : runner)(run, scope, partial, action, isFixed, onComplete);
    }
    case "Label":
      return getChildRunner(expression.body);
    case "Selection":
      return getChildRunner(expression.expression);
    case "Identifier":
      return compileIdentifier(expression, environment, isInit);
    case "FunctionApplication":
      return compileFunctionAction(expression, environment, isInit);
    case "Apply": {
      if (isAssumeProve(expression)) {
        return (run) => {
          throw createRunError(run, getRelationMessage(run, expression));
        };
      }
      const args = expression.args;
      if (isAssignmentOperator(expression.operator)) {
        const index = getAssignableIndex(args[0], environment, isInit);
        if (index !== undefined) {
          if (expression.operator !== "=") return compileMembership(expression, () => index);
          return compileConjunction([expression], environment, isInit);
        }
        if (isPossiblyAssignable(args[0], isInit)) {
          return compileDynamicAssignment(expression, isInit);
        }
      }
      if (!isInit && expression.operator === "\\cdot" && args.length === 2) {
        return compileComposition(expression, environment);
      }
      if (expression.operator === "=>") {
        const right = getChildRunner(args[1]);
        return (run, scope, partial, action, isFixed, onComplete) => {
          const condition = evaluate(args[0], getContext(run, scope, partial));
          if (typeof condition !== "boolean") {
            throw createRunError(run, getImpliesConditionMessage(run, condition, expression));
          }
          if (!condition) {
            onComplete(partial, action);
            return;
          }
          right(run, scope, partial, action, isFixed, onComplete);
        };
      }
      return compileCall(expression, environment, isInit);
    }
    case "EnabledVariable":
      return getChildRunner(expression.substitution);
    default:
      return compileGuard(expression);
  }
};

const getEmptyState = (environment: Environment): State =>
  environment.variables.map((): Value | undefined => undefined);

const getComposedStates = (
  first: Runner,
  scope: Scope | undefined,
  state: State | undefined,
  partial: State,
  environment: Environment,
) => {
  const run: Run = {
    environment,
    isInit: false,
    isEnabled: false,
    current: state,
    isStopped: false,
    generator: undefined,
    successors: 0,
    initPredicates: undefined,
  };
  const states: State[] = [];
  environment.runtime.runWithEvalControl("Clear", () =>
    first(run, scope, partial, undefined, false, (next) => {
      states.push(next);
    }),
  );
  return states;
};

const compileComposition = (
  expression: Expression & { kind: "Apply" },
  environment: Environment,
): Runner => {
  const guard = compileGuard(expression);
  const first = getRunner(expression.args[0], environment, false);
  const second = getRunner(expression.args[1], environment, false);
  return (run, scope, partial, action, isFixed, onComplete) => {
    if (!isActionCompositionEnabled(environment.runtime)) {
      guard(run, scope, partial, action, isFixed, onComplete);
      return;
    }
    const state = run.current;
    const intermediates = getComposedStates(
      first,
      scope,
      state,
      partial.map((value, index) => (value === undefined ? undefined : state?.[index])),
      environment,
    );
    // Deviation from TLC: Worker finds no deadlock where only A takes a step, since it counts the intermediate states as generated.
    if (!run.isEnabled) run.onGenerated?.(intermediates.length);
    for (let index = 0; index < intermediates.length && !run.isStopped; index++) {
      const intermediate = intermediates[index];
      run.current = intermediate;
      second(run, scope, partial, action, isFixed, (next) => {
        // Deviation from TLC: Tool#getNextStates checks the action items after A \cdot B in both s -A-> t and t -B-> u, where tla-ts checks them in s -> u.
        run.current = state;
        onComplete(next, action);
        run.current = intermediate;
      });
    }
    run.current = state;
  };
};

export const holdsComposition = (first: Expression, second: Expression, context: Context) => {
  const environment = context.environment;
  const intermediates = getComposedStates(
    getRunner(first, environment, false),
    context.scope,
    context.state,
    getEmptyState(environment),
    environment,
  );
  // Deviation from TLC: Tool#eval casts the value of B to a BoolValue, and the ClassCastException crashes TLC.
  return intermediates.some((intermediate) =>
    expectBooleanBody(evaluate(second, { ...context, state: intermediate }), second),
  );
};

export const compileEnabled =
  (action: Expression): Evaluator =>
  (context) =>
    isEnabled(action, context);

export const isEnabled = (expression: Expression, context: Context): boolean => {
  const state = context.state;
  const environment = context.environment;
  const runtime = environment.runtime;
  const outerControl = runtime.evalControl;
  runtime.evalControl = "Enabled";
  try {
    if (environment.callStack || environment.coverage) {
      return replayEnabled(expression, context.scope, state, environment);
    }
    const run: Run = {
      environment,
      isInit: false,
      isEnabled: true,
      current: state,
      isStopped: false,
      generator: undefined,
      successors: 0,
      initPredicates: undefined,
    };
    getRunner(expression, environment, false)(
      run,
      context.scope,
      getEmptyState(environment),
      undefined,
      false,
      () => {
        run.isStopped = true;
      },
    );
    return run.isStopped;
  } finally {
    runtime.evalControl = outerControl;
  }
};

export const forEachInitialState = (
  expression: Expression,
  environment: Environment,
  onState: (state: Value[]) => boolean,
  scope?: Scope,
  initPredicates?: ReadonlyMap<Expression, Expression>,
  onIncomplete?: (state: State) => boolean,
) => {
  const run: Run = {
    environment,
    isInit: true,
    isEnabled: false,
    current: undefined,
    isStopped: false,
    generator: undefined,
    successors: 0,
    initPredicates,
  };
  getRunner(expression, environment, true)(
    run,
    scope,
    getEmptyState(environment),
    undefined,
    false,
    (partial) => {
      if (run.isStopped) return;
      if (!isComplete(partial)) {
        if (onIncomplete) {
          run.isStopped = onIncomplete([...partial]);
          return;
        }
        throw setExitCode(new TlaIllegalStateError([...partial]), EXIT_STATUS.error);
      }
      run.isStopped = onState(partial);
    },
  );
};

export const getInitialStates = (
  expression: Expression,
  environment: Environment,
  scope?: Scope,
): Value[][] => {
  const states: Value[][] = [];
  forEachInitialState(
    expression,
    environment,
    (state) => {
      states.push(state);
      return false;
    },
    scope,
  );
  return states;
};

export const createIncompleteSuccessorError = (
  partial: State,
  action: string | undefined,
  environment: Environment,
) => {
  const missing = getUnassignedVariables(partial, environment.variables);
  return new TlaIncompleteSuccessorError(
    `Successor state is not completely specified by action ${action ?? "Next"}. The following variables are not assigned: ${missing.join(", ")}`,
    partial,
    action,
    missing,
  );
};

export const forEachSuccessor = (
  expression: Expression,
  state: Value[],
  environment: Environment,
  onSuccessor: (successor: Successor) => boolean,
  scope?: Scope,
  generator?: SuccessorGenerator,
  onUnsatisfied?: Run["onUnsatisfied"],
  onIncomplete?: (state: State, action: string | undefined) => void,
  action?: string,
  onGenerated?: Run["onGenerated"],
) => {
  const run: Run = {
    environment,
    isInit: false,
    isEnabled: false,
    current: state,
    isStopped: false,
    generator,
    successors: 0,
    onUnsatisfied,
    onGenerated,
    initPredicates: undefined,
  };
  getRunner(expression, environment, false)(
    run,
    scope,
    getEmptyState(environment),
    action,
    false,
    (partial, innerAction) => {
      if (run.isStopped) return;
      if (!isComplete(partial)) {
        if (onIncomplete) {
          onIncomplete(partial, innerAction);
          return;
        }
        throw createIncompleteSuccessorError(partial, innerAction, environment);
      }
      run.successors++;
      run.isStopped = onSuccessor({ state: partial, action: innerAction });
    },
  );
  return run.successors;
};

// Tool#getState generates every successor of an action and fingerprints them in order up to the match, so it never reads an incomplete one past it.
export const findGeneratedMatch = (
  generated: (Successor | TlaIncompleteSuccessorError)[],
  isMatch: (successor: Successor) => boolean,
) => {
  for (const successor of generated) {
    if (successor instanceof TlaIncompleteSuccessorError) throw successor;
    if (isMatch(successor)) return successor;
  }
  return undefined;
};

export const findMatchingSuccessor = (
  expression: Expression,
  state: Value[],
  environment: Environment,
  isMatch: (successor: Successor) => boolean,
  scope?: Scope,
) => {
  const generated: (Successor | TlaIncompleteSuccessorError)[] = [];
  forEachSuccessor(
    expression,
    state,
    environment,
    (successor) => {
      generated.push(successor);
      return false;
    },
    scope,
    undefined,
    undefined,
    (partial, action) => {
      generated.push(createIncompleteSuccessorError([...partial], action, environment));
    },
  );
  return findGeneratedMatch(generated, isMatch);
};

export const findIncompleteSuccessor = (
  expression: Expression,
  state: Value[],
  environment: Environment,
  scope?: Scope,
) => {
  let incomplete: State | undefined;
  const run: Run = {
    environment,
    isInit: false,
    isEnabled: false,
    current: state,
    isStopped: false,
    generator: undefined,
    successors: 0,
    initPredicates: undefined,
  };
  // TLC's Tool#getState generates every successor of the action before it compares them.
  getRunner(expression, environment, false)(
    run,
    scope,
    getEmptyState(environment),
    undefined,
    false,
    (partial) => {
      if (!isComplete(partial)) incomplete ??= [...partial];
    },
  );
  return incomplete;
};

export const getSuccessors = (
  expression: Expression,
  state: Value[],
  environment: Environment,
  scope?: Scope,
): Successor[] => {
  const successors: Successor[] = [];
  forEachSuccessor(
    expression,
    state,
    environment,
    (successor) => {
      successors.push(successor);
      return false;
    },
    scope,
  );
  return successors;
};
