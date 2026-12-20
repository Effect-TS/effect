import {
  isVirtualMachineError,
  TlaEvaluationError,
  TlaSetBoundError,
  TlaStackOverflowError,
} from "./errors";
import { isExpressionImpure, isImpureDefinition } from "./dependencies";
import {
  getValueSources,
  hasRepeatedEffects,
  isFingerprintedError,
  type CallStack,
  type Environment,
} from "./evaluate";
import {
  evaluateOnLasso,
  getInterpretedAtoms,
  isUnchangedStep,
  toLiveExpression,
  type LiveAtoms,
  type ScopedExpression,
  type TemporalProperty,
} from "./liveness";
import {
  createJunction,
  createUnary,
  getSolutions,
  type LiveAction,
  type LiveEnabled,
  type LiveExpression,
  type LiveState,
  type Solution,
  type Tableau,
} from "./tableau";
import { findCallActions, type SpecAction } from "./spec-description";
import { isEnabledUnlikeSteps, isMembershipStep } from "./successors";
import type { GraphState, LivenessWriter } from "./state-graph";
import { isEvalException } from "./tlc/messages";
import { findTraceLasso, type TraceLasso } from "./trace-liveness";
import { isEqualLikeTlc, isSameValue, setTrace, type Value } from "./values";

export interface LiveSuccessor<State = Value[]> {
  index: number;
  state: State;
  action?: SpecAction;
}

export interface LiveSource<State = Value[]> {
  index: number;
  state: State;
  level: number;
}

export interface Lasso {
  prefix: number[];
  cycle: number[];
  isCycleConstrained: boolean;
}

export interface LivenessChecker {
  branches: number;
  solutions: Solution[];
  addInitialState: (index: number, state: Value[], tracing?: Environment) => void;
  addState: (
    index: number,
    state: Value[],
    successors: LiveSuccessor[],
    tracing?: Environment,
    isExpanded?: boolean,
  ) => number[] | undefined;
  isTakingSteps: boolean;
  takeStep: (state: Value[], next: Value[], action: SpecAction) => void;
  storeState: (pending: number, index: number) => void;
  getStateCounts: () => number[];
  findViolation: () => Lasso | undefined;
  getViolatedProperties: (path: Value[][], cycleStart: number) => string[];
}

interface Expansion {
  state: Value[] | undefined;
  isTaken: boolean;
  hasFailedStep: boolean;
  enabled: Uint8Array;
  stepCounts: Map<SpecAction, number>;
  firstSteps: Map<SpecAction, number>;
  indexes: Map<Value[], number>;
}

interface EnabledTaker {
  position: number;
  atom: LiveAction;
}

interface TraceViolation extends TraceLasso {
  properties: string[];
  failures: TlaEvaluationError[];
}

export interface LivenessChecks {
  solutions: Solution[];
  findTraceViolation: (trace: Value[][], fingerprints: bigint[]) => TraceViolation | undefined;
}

export interface PeriodicGraph {
  branches: number;
  getStateCounts: () => number[];
  findViolation: () => Lasso | undefined;
}

interface LiveGraph<State> extends PeriodicGraph {
  addInitialState: (index: number, state: State) => void;
  addState: (
    index: number,
    state: State,
    successors: LiveSuccessor<State>[],
    isRerun?: boolean,
  ) => number[] | undefined;
  storeState: (pending: number, index: number) => void;
}

interface SearchGraph<State> {
  getFingerprint: (successor: LiveSuccessor<State>) => number;
  getLevel: (index: number) => number;
  forEachActionSuccessors: (
    source: LiveSource<State>,
    onSuccessors: (successors: LiveSuccessor<State>[]) => void,
    replay?: Environment,
  ) => void;
  getGraphState?: (index: number, state: State) => GraphState;
}

interface Tracing {
  atoms: LiveAtoms<Value[]>;
  replay: Environment | undefined;
}

interface LiveEvaluation<State> {
  holds: (position: number, state: State, next: State) => boolean;
  holdsStep?: (state: State, next: State, results: Int8Array) => void;
  isShared: boolean;
  isLevelRead: boolean;
  isSame: (left: State, right: State) => boolean;
  setSource: (source: LiveSource<State> | undefined) => void;
}

interface Pool<Data extends Int32Array | Uint8Array> {
  data: Data;
  length: number;
  create: (length: number) => Data;
}

type Check<State> = (
  state: State,
  row: Int8Array,
  offset: number,
  next: State | undefined,
) => boolean;

interface BehaviorChecks<State> {
  states: Check<State>[];
  actions: Check<State>[];
  nodes: (Check<State>[] | Int32Array)[];
}

interface LateWrites {
  node: number;
  writes: (() => void)[];
}

interface BehaviorGraph<State> {
  solution: Solution;
  checks: BehaviorChecks<State>;
  actionIds: Int32Array;
  nodeStates: number[];
  nodeTableaux: number[];
  edgeStarts: number[];
  edgeCounts: number[];
  selfEdges: number[];
  edgeTargets: Pool<Int32Array>;
  edgeActions: Pool<Int32Array>;
  fulfillments: Uint8Array;
  // TLC keeps state checks per (fingerprint, tableau node), as states a VIEW or SYMMETRY merges can disagree on them.
  nodeResults: Pool<Int32Array>;
  stateResults: Int32Array;
  initial: number[];
  firstNodes: Pool<Int32Array>;
  lastNodes: Pool<Int32Array>;
  nextSiblings: number[];
  nodeIds: NodeTable;
  isDone: boolean[];
  stateCount: number;
  errorNode: number | undefined;
  writer: LivenessWriter | undefined;
}

const containsAlways = (expression: LiveExpression): boolean => {
  switch (expression.kind) {
    case "Always":
      return true;
    case "Eventually":
    case "Not":
    case "Next":
      return containsAlways(expression.body);
    case "And":
    case "Or":
      return expression.operands.some(containsAlways);
    default:
      return false;
  }
};

const isEmptyModel = (model: Solution["models"][number]) =>
  model.eventuallyAlways.length === 0 &&
  model.infinitelyOftenStates.length === 0 &&
  model.infinitelyOftenActions.length === 0;

const isCycleConstrained = (solution: Solution) =>
  solution.promises.some((promise) => containsAlways(promise.body)) ||
  solution.models.some((model) => !isEmptyModel(model));

// TLC's SetOfStates#put0 skips a state that TLCStateMut#equals fails to compare with a TLCRuntimeException.
export const isSkippedComparison = (error: unknown) =>
  error instanceof TlaEvaluationError &&
  !(error instanceof TlaStackOverflowError) &&
  !(error instanceof TlaSetBoundError) &&
  !isVirtualMachineError(error) &&
  !isEvalException(error);

const isSameState = (left: Value[], right: Value[]) => {
  try {
    return left.every((value, position) => isSameValue(value, right[position]));
  } catch (error) {
    if (!isSkippedComparison(error)) throw error;
    return false;
  }
};

const removeRepeats = (path: number[]) =>
  path.filter((node, position) => position === 0 || path[position - 1] !== node);

const createPool = <Data extends Int32Array | Uint8Array>(
  create: (length: number) => Data,
): Pool<Data> => ({ data: create(1024), length: 0, create });

const reservePool = <Data extends Int32Array | Uint8Array>(pool: Pool<Data>, end: number) => {
  if (end > pool.data.length) {
    const data = pool.create(Math.max(2 * pool.data.length, end));
    data.set(pool.data);
    pool.data = data;
  }
  pool.length = Math.max(pool.length, end);
};

const writeToPool = <Data extends Int32Array | Uint8Array>(
  pool: Pool<Data>,
  offset: number,
  values: ArrayLike<number>,
) => {
  reservePool(pool, offset + values.length);
  for (let position = 0; position < values.length; position++) {
    pool.data[offset + position] = values[position];
  }
};

const getActionWords = (solution: Solution) => (solution.actionChecks.length + 31) >>> 5;

const getActionMask = (solution: Solution, positions: number[]) => {
  const mask = new Int32Array(getActionWords(solution));
  for (const position of positions) mask[position >>> 5] |= 1 << (position & 31);
  return mask;
};

const hasActions = (actions: Int32Array, offset: number, mask: Int32Array) => {
  for (let word = 0; word < mask.length; word++) {
    if ((actions[offset + word] & mask[word]) !== mask[word]) return false;
  }
  return true;
};

const NO_NODE = -1;

// A V8 Map holds at most 2^24 entries.
interface NodeTable {
  slots: Int32Array;
  size: number;
  shift: number;
}

const getNodeSlot = (table: NodeTable, state: number, tableauNode: number) => {
  const mask = table.slots.length / 3 - 1;
  const hash = Math.imul(Math.imul(state, 0x9e3779b1) ^ tableauNode, 0x85ebca6b) >>> table.shift;
  for (let index = hash; ; index = (index + 1) & mask) {
    const slot = index * 3;
    const stored = table.slots[slot];
    if (stored === 0 || (stored === state + 1 && table.slots[slot + 1] === tableauNode)) {
      return slot;
    }
  }
};

const createNodes = (length: number) => new Int32Array(length).fill(NO_NODE);

const UNWRITTEN = -1;

const isWritten = <State>(behavior: BehaviorGraph<State>, node: number) =>
  (behavior.edgeStarts[node] ?? UNWRITTEN) !== UNWRITTEN;

const getNodeSuccessors = <State>(behavior: BehaviorGraph<State>, node: number) => {
  const start = behavior.edgeStarts[node];
  return behavior.edgeTargets.data.subarray(start, start + behavior.edgeCounts[node]);
};

const getStateResult = <State>(behavior: BehaviorGraph<State>, node: number, position: number) =>
  (behavior.nodeResults.data[node * behavior.stateResults.length + (position >> 5)] &
    (1 << (position & 31))) !==
  0;

const setStateResults = <State>(behavior: BehaviorGraph<State>, node: number) =>
  behavior.nodeResults.data.set(behavior.stateResults, node * behavior.stateResults.length);

const pushNode = <State>(behavior: BehaviorGraph<State>, state: number, tableauNode: number) => {
  behavior.nodeStates.push(state);
  behavior.nodeTableaux.push(tableauNode);
  behavior.edgeStarts.push(UNWRITTEN);
  behavior.edgeCounts.push(0);
  behavior.selfEdges.push(NO_NODE);
  behavior.nextSiblings.push(NO_NODE);
  reservePool(behavior.nodeResults, behavior.nodeStates.length * behavior.stateResults.length);
  return behavior.nodeStates.length - 1;
};

const getStateNodes = <State>(behavior: BehaviorGraph<State>, state: number) => {
  const nodes: number[] = [];
  for (
    let node = behavior.firstNodes.data[state] ?? NO_NODE;
    node !== NO_NODE;
    node = behavior.nextSiblings[node]
  ) {
    nodes.push(node);
  }
  return nodes;
};

const SUCCESSOR_CAPACITY = 16;

// TLC's ModelChecker replays a failed step into a new SetOfStates. Its CallStackTool gives values their source, so a comparison that fails on a sourced value escapes SetOfStates#put0 as a FingerprintException.
export const createReplayedSuccessorSet = (callStack: CallStack, order: number[]) => {
  const states: Value[][] = [];
  const keys: number[] = [];
  let slots = new Int32Array(SUCCESSOR_CAPACITY);
  let count = 0;
  const isSameReplayed = (state: Value[], stored: Value[]) => {
    const outerSets = setTrace.sets;
    for (const index of order) {
      const receivers = [state[index]];
      setTrace.sets = receivers;
      try {
        if (!isEqualLikeTlc(state[index], stored[index])) return false;
      } catch (error) {
        const sources = getValueSources(callStack, receivers);
        if (sources.length > 0 && isFingerprintedError(error)) {
          callStack.expressions.length = 0;
          callStack.isFrozen = true;
          callStack.fingerprint = { sources, reason: error.message };
          throw error;
        }
        if (!isSkippedComparison(error)) throw error;
        return false;
      } finally {
        setTrace.sets = outerSets;
      }
    }
    return true;
  };
  const insert = (position: number) => {
    for (let slot = keys[position] % slots.length; ; slot = (slot + 1) % slots.length) {
      const entry = slots[slot];
      if (entry === 0) {
        slots[slot] = position + 1;
        count++;
        return;
      }
      if (isSameReplayed(states[position], states[entry - 1])) return;
    }
  };
  return (state: Value[], fingerprint: bigint) => {
    if (count >= slots.length >> 1) {
      const old = slots;
      slots = new Int32Array(2 * old.length + 1);
      count = 0;
      for (const entry of old) if (entry !== 0) insert(entry - 1);
    }
    states.push(state);
    keys.push(Number(BigInt.asIntN(32, fingerprint)) & 0x7fffffff);
    insert(states.length - 1);
  };
};

const SCC_MARKER = -42;

const UNVISITED = -1;

const MAXIMUM_LINK = 0x7fffffff;

const getLiveFormula = (
  properties: TemporalProperty[],
  temporals: ScopedExpression[],
  environment: Environment,
) => {
  const fairness = temporals.map((item) =>
    toLiveExpression(item.expression, item.scope, environment),
  );
  const negations = properties.map((property) =>
    createUnary("Not", toLiveExpression(property.expression, property.scope, environment)),
  );
  const violation = negations.length === 1 ? negations[0] : createJunction("Or", negations);
  return fairness.length === 0 ? violation : createJunction("And", [...fairness, violation]);
};

export type LiveAtom = LiveState | LiveEnabled | LiveAction;

const getAtomExpressions = (atom: LiveAtom): ScopedExpression[] => {
  switch (atom.kind) {
    case "State":
      return [atom];
    case "Enabled":
      return [{ expression: atom.step, scope: atom.scope }];
    case "Action":
      return [atom.expression, atom.subscript].flatMap((inner) =>
        inner ? [{ expression: inner, scope: atom.scope }] : [],
      );
  }
};

const collectAtoms = (expression: LiveExpression, atoms: Set<LiveAtom>) => {
  switch (expression.kind) {
    case "Boolean":
      return;
    case "State":
    case "Enabled":
    case "Action":
      atoms.add(expression);
      return;
    case "And":
    case "Or":
      for (const operand of expression.operands) collectAtoms(operand, atoms);
      return;
    default:
      collectAtoms(expression.body, atoms);
  }
};

export const getLiveAtoms = (solutions: Solution[]) => {
  const atoms = new Set<LiveAtom>();
  for (const solution of solutions) {
    for (const check of [
      ...solution.stateChecks,
      ...solution.actionChecks,
      ...(solution.tableau?.nodes.flatMap((node) => node.statePredicates) ?? []),
    ])
      collectAtoms(check, atoms);
  }
  return [...atoms];
};

export const getStepAtoms = (solutions: Solution[]) =>
  new Set<LiveAtom>(
    solutions.flatMap((solution) =>
      solution.actionChecks.flatMap((check) => {
        const atom = check.kind === "Not" ? check.body : check;
        return atom.kind === "Action" && !atom.enabled ? [atom] : [];
      }),
    ),
  );

export const getLiveExpressions = (solutions: Solution[]) =>
  getLiveAtoms(solutions).flatMap((atom) =>
    getAtomExpressions(atom).map((item) => item.expression),
  );

const getCheckedAtoms = (formula: LiveExpression) => {
  const formulaAtoms = new Set<LiveAtom>();
  collectAtoms(formula, formulaAtoms);
  return [...formulaAtoms].flatMap(getAtomExpressions);
};

const isSharingResults = (formula: LiveExpression, environment: Environment) => {
  if (environment.coverage) return false;
  const checked = getCheckedAtoms(formula);
  return checked.every((item) => item.scope === undefined)
    ? !isExpressionImpure(
        checked.map((item) => item.expression),
        environment,
        "repeated",
      )
    : !hasRepeatedEffects(environment);
};

const isReadingLevel = (formula: LiveExpression, environment: Environment) => {
  const checked = getCheckedAtoms(formula);
  return checked.every((item) => item.scope === undefined)
    ? isExpressionImpure(
        checked.map((item) => item.expression),
        environment,
        "leveled",
      )
    : [...environment.facts.ids.keys()].some((definition) =>
        isImpureDefinition(definition, environment, "leveled"),
      );
};

// TLC translates each property again, which evaluates its constant parts again.
const getViolatedProperties = (
  properties: TemporalProperty[],
  path: Value[][],
  cycleStart: number,
  environment: Environment,
  failures?: TlaEvaluationError[],
) => [
  ...new Set(
    properties
      .filter((property) => {
        try {
          return !evaluateOnLasso(
            toLiveExpression(property.expression, property.scope, environment),
            path,
            cycleStart,
            0,
            getInterpretedAtoms(environment),
          );
        } catch (error) {
          if (!failures || !(error instanceof TlaEvaluationError)) throw error;
          failures.push(error);
          return false;
        }
      })
      .map((property) => property.name),
  ),
];

export const createLivenessChecks = (
  properties: TemporalProperty[],
  temporals: ScopedExpression[],
  environment: Environment,
): LivenessChecks | undefined => {
  if (properties.length === 0) return undefined;
  const formula = getLiveFormula(properties, temporals, environment);
  const solutions = getSolutions(formula);
  const atoms = getInterpretedAtoms(environment);
  const isShared = isSharingResults(formula, environment);
  return {
    solutions,
    findTraceViolation: (trace, fingerprints) => {
      const lasso = findTraceLasso(trace, fingerprints, solutions, atoms, isShared);
      if (!lasso) return undefined;
      const failures: TlaEvaluationError[] = [];
      const violated = getViolatedProperties(
        properties,
        lasso.positions.map((position) => trace[position]),
        lasso.cyclePosition - 1,
        environment,
        failures,
      );
      return { ...lasso, properties: violated, failures };
    },
  };
};

export const getStepTakers = (
  liveAtoms: LiveAtom[],
  actions: SpecAction[] | undefined,
  environment: Environment,
): [SpecAction[][], Map<SpecAction, EnabledTaker[]>, (SpecAction | undefined)[]] => {
  const takers = liveAtoms.map((): SpecAction[] => []);
  const firstTakers = liveAtoms.map((): SpecAction | undefined => undefined);
  const enabledTakers = new Map<SpecAction, EnabledTaker[]>();
  for (const atom of liveAtoms) {
    const enabled = atom.kind === "Action" ? atom.enabled : undefined;
    const step = enabled?.step;
    if (
      !actions ||
      atom.kind !== "Action" ||
      !enabled ||
      step?.kind !== "AngleAction" ||
      step.action !== atom.expression ||
      step.subscript !== atom.subscript ||
      // TLC evaluates any other subscript in ENABLED and on each step, and reports its error there.
      atom.subscriptVariables === undefined
    ) {
      continue;
    }
    const called = findCallActions(atom.expression, atom.scope, actions, environment);
    const enabledPosition = liveAtoms.indexOf(enabled);
    if (
      enabledPosition === -1 ||
      called.some((action) => isEnabledUnlikeSteps(action.expression, environment))
    ) {
      continue;
    }
    takers[enabledPosition] = called;
    if (called.length > 0 && isMembershipStep(called[0].expression, environment)) {
      firstTakers[liveAtoms.indexOf(atom)] = called[0];
    }
    for (const action of called)
      enabledTakers.set(action, [
        ...(enabledTakers.get(action) ?? []),
        { position: enabledPosition, atom },
      ]);
  }
  return [takers, enabledTakers, firstTakers];
};

export const createLivenessChecker = (
  properties: TemporalProperty[],
  temporals: ScopedExpression[],
  environment: Environment,
  search: SearchGraph<Value[]>,
  createWriter?: (isTableau: boolean) => LivenessWriter,
  actions?: SpecAction[],
): LivenessChecker | undefined => {
  if (properties.length === 0) return undefined;
  const formula = getLiveFormula(properties, temporals, environment);
  const isShared = isSharingResults(formula, environment);
  const solutions = getSolutions(formula);
  const tracing: Tracing = { atoms: getInterpretedAtoms(environment), replay: undefined };
  const liveAtoms = getLiveAtoms(solutions);
  const [takers, enabledTakers, firstTakers] = getStepTakers(liveAtoms, actions, environment);
  const firstActions = new Set(firstTakers.filter((action) => action !== undefined));
  const expansion: Expansion = {
    state: undefined,
    isTaken: false,
    hasFailedStep: false,
    enabled: new Uint8Array(liveAtoms.length),
    stepCounts: new Map(),
    firstSteps: new Map(),
    indexes: new Map(),
  };
  const startExpansion = (state: Value[]) => {
    if (expansion.state === state) return;
    expansion.state = state;
    expansion.hasFailedStep = false;
    expansion.enabled.fill(0);
    expansion.stepCounts.clear();
  };
  const graph = createLiveGraph(
    solutions,
    {
      holds: (position, state, next) => {
        const atom = liveAtoms[position];
        if (expansion.isTaken && state === expansion.state && takers[position].length > 0) {
          return expansion.enabled[position] === 1;
        }
        const first = firstTakers[position];
        // TLC's LNAction.eval tests the step against the action's set again, which compares only equal values when the set held just this step.
        if (
          first &&
          atom.kind === "Action" &&
          expansion.isTaken &&
          state === expansion.state &&
          expansion.stepCounts.get(first) === 1 &&
          expansion.firstSteps.get(first) === expansion.indexes.get(next)
        ) {
          return !isUnchangedStep(atom, state, next, environment);
        }
        return atom.kind === "Action"
          ? tracing.atoms.holdsAction(atom, state, next)
          : tracing.atoms.holdsState(atom, state);
      },
      isShared,
      isLevelRead: isReadingLevel(formula, environment),
      isSame: isSameState,
      setSource: (source) => environment.runtime.setLivenessSource(source),
    },
    {
      getFingerprint: search.getFingerprint,
      getLevel: search.getLevel,
      forEachActionSuccessors: (source, onSuccessors) =>
        search.forEachActionSuccessors(source, onSuccessors, tracing.replay),
      getGraphState: search.getGraphState,
    },
    environment.runtime.version !== "1.7.4",
    createWriter,
  );
  const traceWith = <Result>(replay: Environment | undefined, run: () => Result) => {
    if (replay === undefined) return run();
    tracing.atoms = getInterpretedAtoms(replay);
    tracing.replay = replay;
    try {
      return run();
    } finally {
      tracing.atoms = getInterpretedAtoms(environment);
      tracing.replay = undefined;
    }
  };
  return {
    branches: graph.branches,
    solutions,
    addInitialState: (index, state, replay) =>
      traceWith(replay, () => graph.addInitialState(index, state)),
    addState: (index, state, successors, replay, isExpanded = false) => {
      startExpansion(state);
      expansion.isTaken =
        isExpanded &&
        replay === undefined &&
        !expansion.hasFailedStep &&
        successors.every((successor) => successor.action !== undefined);
      if (expansion.isTaken && firstActions.size > 0) {
        for (const successor of successors) {
          expansion.indexes.set(successor.state, successor.index);
          if (successor.action && firstActions.has(successor.action)) {
            expansion.firstSteps.set(successor.action, successor.index);
          }
        }
      }
      const result = traceWith(replay, () =>
        graph.addState(index, state, successors, replay !== undefined),
      );
      expansion.isTaken = false;
      expansion.firstSteps.clear();
      expansion.indexes.clear();
      return result;
    },
    isTakingSteps: takers.some((taken) => taken.length > 0),
    takeStep: (state, next, action) => {
      startExpansion(state);
      if (expansion.hasFailedStep) return;
      if (firstActions.has(action)) {
        expansion.stepCounts.set(action, (expansion.stepCounts.get(action) ?? 0) + 1);
      }
      try {
        for (const taker of enabledTakers.get(action) ?? []) {
          if (!isUnchangedStep(taker.atom, state, next, environment)) {
            expansion.enabled[taker.position] = 1;
          }
        }
      } catch (error) {
        // TLC compares a fair action's subscript in Worker#doNextCheckLiveness, after the expansion, so addState fails there.
        if (!(error instanceof TlaEvaluationError)) throw error;
        expansion.hasFailedStep = true;
      }
    },
    storeState: graph.storeState,
    getStateCounts: graph.getStateCounts,
    findViolation: graph.findViolation,
    getViolatedProperties: (path, cycleStart) =>
      getViolatedProperties(properties, path, cycleStart, environment),
  };
};

export const createLiveGraph = <State>(
  solutions: Solution[],
  evaluation: LiveEvaluation<State>,
  search: SearchGraph<State>,
  isAcceptingFound: boolean,
  createWriter?: (isTableau: boolean) => LivenessWriter,
): LiveGraph<State> => {
  const actionIds = new Map<string, number>();
  let capacityMultiplier = 1;
  const isShared = evaluation.isShared;
  const isLevelRead = evaluation.isLevelRead;
  const holds = evaluation.holds;
  const setSource = evaluation.setSource;
  const positions = new Map(getLiveAtoms(solutions).map((atom, position) => [atom, position]));
  const getPosition = (atom: LiveAtom) => positions.get(atom) ?? -1;
  const holdsStep = evaluation.holdsStep;
  const stepAtoms = getStepAtoms(solutions);
  const stepResults = new Int8Array(positions.size);
  let isStepEvaluated = false;
  const holdsStepAtom =
    holdsStep &&
    ((position: number, state: State, next: State) => {
      if (!isStepEvaluated) {
        stepResults.fill(-1);
        holdsStep(state, next, stepResults);
        isStepEvaluated = true;
      }
      const result = stepResults[position];
      return result === -1 ? holds(position, state, next) : result === 1;
    });
  const stateAtoms = new Map<LiveState | LiveEnabled, number>();
  const atomPositions: number[] = [];
  const getAtomId = (atom: LiveState | LiveEnabled) => {
    const id = stateAtoms.get(atom) ?? stateAtoms.size;
    stateAtoms.set(atom, id);
    atomPositions[id] = getPosition(atom);
    return id;
  };
  const getLiterals = (expression: LiveExpression): number[] | undefined => {
    if (expression.kind === "State" || expression.kind === "Enabled") {
      return [getAtomId(expression) * 2 + 1];
    }
    if (expression.kind === "Not") {
      const body = expression.body;
      return body.kind === "State" || body.kind === "Enabled" ? [getAtomId(body) * 2] : undefined;
    }
    if (expression.kind !== "And") return undefined;
    const operands = expression.operands.map(getLiterals);
    return operands.every((operand) => operand !== undefined) ? operands.flat() : undefined;
  };
  const createRows = (count: number) => new Int8Array(count * stateAtoms.size).fill(-1);
  const createEdgeRows = (count: number) => new Int8Array(count * actionIds.size).fill(-1);
  const runCheck = (
    check: Check<State>,
    state: State,
    row: Int8Array,
    offset: number,
    next?: State,
  ) => (isShared ? check(state, row, offset, next) : check(state, createRows(1), 0, next));
  const compileCheck = (expression: LiveExpression): Check<State> => {
    switch (expression.kind) {
      case "Boolean": {
        const value = expression.value;
        return () => value;
      }
      case "State":
      case "Enabled": {
        const id = getAtomId(expression);
        const position = getPosition(expression);
        return (state, row, offset) => {
          if (row[offset + id] === -1) {
            row[offset + id] = holds(position, state, state) ? 1 : 0;
          }
          return row[offset + id] === 1;
        };
      }
      case "Action": {
        const position = getPosition(expression);
        const holdsAction = holdsStepAtom && stepAtoms.has(expression) ? holdsStepAtom : holds;
        return (state, _row, _offset, next) =>
          next !== undefined && holdsAction(position, state, next);
      }
      case "Not": {
        const body = compileCheck(expression.body);
        return (state, row, offset, next) => !body(state, row, offset, next);
      }
      case "And": {
        const operands = expression.operands.map(compileCheck);
        return (state, row, offset, next) => {
          for (let position = 0; position < operands.length; position++) {
            if (!operands[position](state, row, offset, next)) return false;
          }
          return true;
        };
      }
      case "Or": {
        const operands = expression.operands.map(compileCheck);
        return (state, row, offset, next) => {
          for (let position = 0; position < operands.length; position++) {
            if (operands[position](state, row, offset, next)) return true;
          }
          return false;
        };
      }
      case "Next": {
        const body = compileCheck(expression.body);
        return (state, _row, _offset, next) => body(next ?? state, createRows(1), 0, undefined);
      }
      case "Always":
      case "Eventually":
        return () => {
          throw new TlaEvaluationError("TLC cannot evaluate a temporal formula in a single step");
        };
    }
  };
  const behaviors = solutions.map((solution): BehaviorGraph<State> => ({
    solution,
    checks: {
      states: solution.stateChecks.map(compileCheck),
      actions: solution.actionChecks.map(compileCheck),
      nodes:
        solution.tableau?.nodes.map((node) => {
          const literals = isShared
            ? getLiterals({ kind: "And", operands: node.statePredicates })
            : undefined;
          return literals ? Int32Array.from(literals) : node.statePredicates.map(compileCheck);
        }) ?? [],
    },
    actionIds: Int32Array.from(solution.actionKeys, (key) => {
      const actionId = actionIds.get(key) ?? actionIds.size;
      actionIds.set(key, actionId);
      return actionId;
    }),
    nodeStates: [],
    nodeTableaux: [],
    edgeStarts: [],
    edgeCounts: [],
    selfEdges: [],
    edgeTargets: createPool((length) => new Int32Array(length)),
    edgeActions: createPool((length) => new Int32Array(length)),
    fulfillments: Uint8Array.from(
      (solution.tableau?.nodes ?? []).flatMap((node) =>
        solution.promises.map((promise) => (solution.isFulfilling(node.particle, promise) ? 1 : 0)),
      ),
    ),
    nodeResults: createPool((length) => new Int32Array(length)),
    stateResults: new Int32Array((solution.stateChecks.length + 31) >> 5),
    initial: [],
    firstNodes: createPool(createNodes),
    lastNodes: createPool(createNodes),
    nextSiblings: [],
    nodeIds: { slots: new Int32Array(3 << 10), size: 0, shift: 22 },
    isDone: [],
    stateCount: 0,
    errorNode: undefined,
    writer: createWriter?.(solution.tableau !== undefined),
  }));
  const writeInitialState = (
    behavior: BehaviorGraph<State>,
    index: number,
    state: State,
    tableauNode: number,
  ) => {
    const getGraphState = search.getGraphState;
    if (behavior.writer && getGraphState) {
      behavior.writer.writeInitialState(getGraphState(index, state), tableauNode);
    }
  };
  // TLC prints the result of the last action check first.
  const writeSuccessor = (
    behavior: BehaviorGraph<State>,
    index: number,
    state: State,
    tableauNode: number,
    successor: LiveSuccessor<State>,
    successorNode: number,
    actionResults: Uint8Array,
    resultOffset: number,
    isSeen: boolean,
    isDotted: boolean,
  ) => {
    const getGraphState = search.getGraphState;
    if (!behavior.writer || !getGraphState) return;
    const actionCount = behavior.checks.actions.length;
    const actionChecks = Array.from({ length: actionCount }, (_check, position) =>
      actionResults[resultOffset + actionCount - 1 - position] === 1 ? "t" : "f",
    ).join("");
    behavior.writer.writeSuccessor(
      getGraphState(index, state),
      tableauNode,
      getGraphState(successor.index, successor.state),
      successorNode,
      actionCount === 0 ? "" : `[${actionChecks}]`,
      isSeen,
      isDotted,
    );
  };
  // TLC writes each edge as it finds it, so an expansion holds its writes until its parent writes the edge to it.
  const lateWrites: LateWrites[] = [];
  const writeEdges = (
    behavior: BehaviorGraph<State>,
    index: number,
    state: State,
    node: number,
    targets: number[],
    steps: number[],
    successors: LiveSuccessor<State>[],
    actionResults: Uint8Array,
    mark: number,
    isLate: boolean,
  ) => {
    const children = new Map(lateWrites.splice(mark).map((late) => [late.node, late.writes]));
    const actionCount = behavior.checks.actions.length;
    const writes = targets.flatMap((target, edge) => {
      const step = steps[edge];
      const write = () =>
        writeSuccessor(
          behavior,
          index,
          state,
          behavior.nodeTableaux[node],
          successors[step],
          behavior.nodeTableaux[target],
          actionResults,
          step * actionCount,
          isLate,
          isLate,
        );
      return [...(isLate && step === 0 ? [] : [write]), ...(children.get(target) ?? [])];
    });
    if (isLate) lateWrites.push({ node, writes });
    else for (const write of writes) write();
  };
  const checkState = (
    behavior: BehaviorGraph<State>,
    source: LiveSource<State>,
    row: Int8Array,
    offset: number,
    results: Int32Array,
    resultOffset: number,
  ) => {
    setSource(source);
    try {
      const checks = behavior.checks.states;
      results.fill(0, resultOffset, resultOffset + behavior.stateResults.length);
      for (let position = 0; position < checks.length; position++) {
        if (runCheck(checks[position], source.state, row, offset)) {
          results[resultOffset + (position >> 5)] |= 1 << (position & 31);
        }
      }
    } finally {
      setSource(undefined);
    }
  };
  const checkAction = (
    behavior: BehaviorGraph<State>,
    source: LiveSource<State>,
    row: Int8Array,
    offset: number,
    successor: State,
    edges: Int8Array,
    edgeOffset: number,
    results: Uint8Array,
    resultOffset: number,
  ) => {
    const state = source.state;
    setSource(source);
    try {
      const actions = behavior.checks.actions;
      isStepEvaluated = false;
      for (let position = 0; position < actions.length; position++) {
        if (!isShared) {
          results[resultOffset + position] = runCheck(
            actions[position],
            state,
            row,
            offset,
            successor,
          )
            ? 1
            : 0;
          continue;
        }
        const edge = edgeOffset + behavior.actionIds[position];
        if (edges[edge] === -1)
          edges[edge] = actions[position](state, row, offset, successor) ? 1 : 0;
        results[resultOffset + position] = edges[edge];
      }
    } finally {
      setSource(undefined);
    }
  };
  const holdsNode = (
    behavior: BehaviorGraph<State>,
    node: number,
    state: State,
    row: Int8Array,
    offset: number,
  ) => {
    const checks = behavior.checks.nodes[node];
    if (!(checks instanceof Int32Array)) {
      for (let position = 0; position < checks.length; position++) {
        if (!runCheck(checks[position], state, row, offset)) return false;
      }
      return true;
    }
    for (let position = 0; position < checks.length; position++) {
      const literal: number = checks[position];
      const cell = offset + (literal >> 1);
      if (row[cell] === -1) row[cell] = holds(atomPositions[literal >> 1], state, state) ? 1 : 0;
      if (row[cell] !== (literal & 1)) return false;
    }
    return true;
  };
  const isConsistent = (
    behavior: BehaviorGraph<State>,
    node: number,
    source: LiveSource<State> | undefined,
    state: State,
    row: Int8Array,
    offset: number,
  ) => {
    setSource(source);
    try {
      return holdsNode(behavior, node, state, row, offset);
    } finally {
      setSource(undefined);
    }
  };

  const isAccepting = (tableau: Tableau, node: number) => {
    if (!isAcceptingFound) return false;
    const tableauNode = tableau.nodes[node];
    return (
      tableauNode.particle.length === 0 &&
      tableauNode.successors.length === 1 &&
      tableauNode.successors[0] === node
    );
  };

  const getNodeId = (behavior: BehaviorGraph<State>, state: number, tableauNode: number) => {
    if (!behavior.solution.tableau) return state;
    const slots = behavior.nodeIds.slots;
    const slot = getNodeSlot(behavior.nodeIds, state, tableauNode);
    return slots[slot] === 0 ? undefined : slots[slot + 2];
  };
  const linkNode = (
    behavior: BehaviorGraph<State>,
    state: number,
    tableauNode: number,
    node: number,
  ) => {
    const table = behavior.nodeIds;
    if (++table.size * 2 > table.slots.length / 3) {
      const old = table.slots;
      table.slots = new Int32Array(old.length * 2);
      table.shift--;
      for (let position = 0; position < old.length; position += 3) {
        if (old[position] !== 0) {
          const target = getNodeSlot(table, old[position] - 1, old[position + 1]);
          table.slots[target] = old[position];
          table.slots[target + 1] = old[position + 1];
          table.slots[target + 2] = old[position + 2];
        }
      }
    }
    const slot = getNodeSlot(table, state, tableauNode);
    table.slots[slot] = state + 1;
    table.slots[slot + 1] = tableauNode;
    table.slots[slot + 2] = node;
    if (state < 0) return node;
    const last = behavior.lastNodes.data[state] ?? NO_NODE;
    if (last === NO_NODE) writeToPool(behavior.firstNodes, state, [node]);
    else behavior.nextSiblings[last] = node;
    writeToPool(behavior.lastNodes, state, [node]);
    return node;
  };
  const hasState = (behavior: BehaviorGraph<State>, state: number) =>
    state < 0
      ? behavior.checks.nodes.some(
          (_checks, tableauNode) => getNodeId(behavior, state, tableauNode) !== undefined,
        )
      : behavior.isDone[state] === true || (behavior.firstNodes.data[state] ?? NO_NODE) !== NO_NODE;
  const recordNode = (behavior: BehaviorGraph<State>, state: number, tableauNode: number) => {
    if (!hasState(behavior, state)) behavior.stateCount++;
    return linkNode(behavior, state, tableauNode, pushNode(behavior, state, tableauNode));
  };
  const writeNode = (
    behavior: BehaviorGraph<State>,
    node: number,
    targets: number[],
    actionResults: Uint8Array,
    actions: number[],
    selfPosition?: number,
  ) => {
    const start = behavior.edgeTargets.length;
    const actionCount = behavior.solution.actionChecks.length;
    const words = getActionWords(behavior.solution);
    writeToPool(behavior.edgeTargets, start, targets);
    reservePool(behavior.edgeActions, (start + actions.length) * words);
    const edgeActions = behavior.edgeActions.data;
    for (let edge = 0; edge < actions.length; edge++) {
      const results = actions[edge] * actionCount;
      for (let action = 0; action < actionCount; action++) {
        if (actionResults[results + action] === 1) {
          edgeActions[(start + edge) * words + (action >>> 5)] |= 1 << (action & 31);
        }
      }
    }
    behavior.edgeStarts[node] = start;
    behavior.edgeCounts[node] = targets.length;
    const self = selfPosition ?? targets.indexOf(node);
    behavior.selfEdges[node] = self === -1 ? NO_NODE : start + self;
  };

  let plainSeenStamps = new Int32Array(0);
  let plainSeenStamp = 0;

  // TLC iterates in the slot order of a SetOfStates, a hash set whose capacity grows with use.
  let successorSlots = new Int32Array(0);
  const insertSuccessor = (
    successors: LiveSuccessor<State>[],
    self: LiveSuccessor<State>,
    position: number,
  ) => {
    const slots = successorSlots;
    const candidate = position === successors.length ? self : successors[position];
    for (
      let slot = (search.getFingerprint(candidate) & 0x7fffffff) % slots.length;
      ;
      slot = (slot + 1) % slots.length
    ) {
      const entry = slots[slot];
      if (entry === 0) {
        slots[slot] = position + 1;
        return true;
      }
      const stored = entry - 1 === successors.length ? self : successors[entry - 1];
      if (stored.index === candidate.index && evaluation.isSame(stored.state, candidate.state))
        return false;
    }
  };
  const getSuccessorSet = (index: number, state: State, successors: LiveSuccessor<State>[]) => {
    const self = { index, state };
    const capacity = SUCCESSOR_CAPACITY * capacityMultiplier;
    successorSlots =
      successorSlots.length === capacity ? successorSlots.fill(0) : new Int32Array(capacity);
    let count = 0;
    for (let position = 0; position <= successors.length; position++) {
      if (count >= successorSlots.length >> 1) {
        const old = successorSlots;
        successorSlots = new Int32Array(2 * old.length + 1);
        for (let slot = 0; slot < old.length; slot++) {
          if (old[slot] !== 0) insertSuccessor(successors, self, old[slot] - 1);
        }
      }
      if (insertSuccessor(successors, self, position)) count++;
    }
    // eslint-disable-next-line unicorn/no-new-array
    const set = new Array<LiveSuccessor<State>>(count);
    let size = 0;
    for (let slot = 0; slot < successorSlots.length; slot++) {
      const entry = successorSlots[slot];
      if (entry !== 0) set[size++] = entry - 1 === successors.length ? self : successors[entry - 1];
    }
    return set;
  };

  const expandLate = (
    behavior: BehaviorGraph<State>,
    tableau: Tableau,
    source: LiveSource<State>,
    node: number,
    row: Int8Array,
    offset: number,
  ) => {
    const state = source.state;
    const index = source.index;
    const mark = lateWrites.length;
    checkState(
      behavior,
      source,
      row,
      offset,
      behavior.nodeResults.data,
      node * behavior.stateResults.length,
    );
    const tableauNode = tableau.nodes[behavior.nodeTableaux[node]];
    const actionCount = behavior.checks.actions.length;
    const actions: number[] = [];
    const successors: number[] = [];
    let seenSuccessors: Set<number> | undefined;
    let selfPosition = -1;
    const hasSuccessor = (target: number) =>
      seenSuccessors !== undefined ? seenSuccessors.has(target) : successors.includes(target);
    const pushSuccessor = (target: number, action: number) => {
      if (target === node && selfPosition === -1) selfPosition = successors.length;
      successors.push(target);
      actions.push(action);
      if (seenSuccessors !== undefined) seenSuccessors.add(target);
      else if (successors.length === 16) seenSuccessors = new Set(successors);
    };
    const selfResults = new Uint8Array(actionCount);
    if (tableauNode.successors.length > 0) {
      checkAction(behavior, source, row, offset, state, createEdgeRows(1), 0, selfResults, 0);
    }
    for (const next of tableauNode.successors) {
      if (!isConsistent(behavior, next, source, state, row, offset)) continue;
      if (
        isAccepting(tableau, next) &&
        behavior.errorNode === undefined &&
        behavior.solution.models.some(isEmptyModel)
      ) {
        behavior.errorNode = node;
        if (behavior.writer) {
          writeEdges(
            behavior,
            index,
            state,
            node,
            successors,
            actions,
            [],
            selfResults,
            mark,
            true,
          );
        }
        return;
      }
      const existing = getNodeId(behavior, index, next);
      if (existing !== undefined && hasSuccessor(existing)) continue;
      const target = existing ?? recordNode(behavior, index, next);
      pushSuccessor(target, 0);
      if (existing === undefined) expandLate(behavior, tableau, source, target, row, offset);
    }
    const actionBatches = [selfResults];
    const stepBatches: LiveSuccessor<State>[][] = [];
    let stepCount = 1;
    search.forEachActionSuccessors(source, (nextStates) => {
      const edges = createEdgeRows(nextStates.length);
      const results = new Uint8Array(nextStates.length * actionCount);
      actionBatches.push(results);
      stepBatches.push(nextStates);
      for (let position = 0; position < nextStates.length; position++) {
        const successor = nextStates[position];
        const successorRow = createRows(1);
        checkAction(
          behavior,
          source,
          row,
          offset,
          successor.state,
          edges,
          position * actionIds.size,
          results,
          position * actionCount,
        );
        const isDone = behavior.isDone[successor.index] === true;
        for (const next of tableauNode.successors) {
          if (!isConsistent(behavior, next, source, successor.state, successorRow, 0)) continue;
          const existing = getNodeId(behavior, successor.index, next);
          if (existing !== undefined && hasSuccessor(existing)) continue;
          const target = existing ?? recordNode(behavior, successor.index, next);
          pushSuccessor(target, stepCount + position);
          if (existing === undefined && isDone) {
            expandLate(
              behavior,
              tableau,
              { index: successor.index, state: successor.state, level: source.level + 1 },
              target,
              successorRow,
              0,
            );
          }
        }
      }
      stepCount += nextStates.length;
    });
    if (successors.length > 0) {
      const actionResults = new Uint8Array(stepCount * actionCount);
      for (let batch = 0, resultOffset = 0; batch < actionBatches.length; batch++) {
        actionResults.set(actionBatches[batch], resultOffset);
        resultOffset += actionBatches[batch].length;
      }
      if (behavior.writer) {
        writeEdges(
          behavior,
          index,
          state,
          node,
          successors,
          actions,
          [{ index, state }, ...stepBatches.flat()],
          actionResults,
          mark,
          true,
        );
      }
      writeNode(behavior, node, successors, actionResults, actions, selfPosition);
    }
  };

  const addTableauState = (
    behavior: BehaviorGraph<State>,
    tableau: Tableau,
    set: LiveSuccessor<State>[],
    rows: Int8Array,
    actionResults: Uint8Array,
    source: LiveSource<State>,
  ) => {
    const index = source.index;
    const state = source.state;
    const atomCount = stateAtoms.size;
    const consistency = new Uint8Array(tableau.nodes.length * set.length);
    setSource(source);
    try {
      for (let node = 0; node < tableau.nodes.length; node++) {
        for (let position = 0; position < set.length; position++) {
          if (holdsNode(behavior, node, set[position].state, rows, position * atomCount)) {
            consistency[node * set.length + position] = 1;
          }
        }
      }
    } finally {
      setSource(undefined);
    }
    if (!hasState(behavior, index)) behavior.stateCount++;
    behavior.isDone[index] = true;
    // TLC expands the nodes recorded before the loop, not the ones the loop records.
    for (const node of getStateNodes(behavior, index)) {
      setStateResults(behavior, node);
      const mark = lateWrites.length;
      const successors: number[] = [];
      const actions: number[] = [];
      let seenSuccessors: Set<number> | undefined;
      let selfPosition = -1;
      for (let position = 0; position < set.length; position++) {
        const successor = set[position];

        const isDone = behavior.isDone[successor.index] === true;
        for (const next of tableau.nodes[behavior.nodeTableaux[node]].successors) {
          if (consistency[next * set.length + position] === 0) continue;
          const existing = getNodeId(behavior, successor.index, next);
          if (
            existing !== undefined &&
            (seenSuccessors !== undefined
              ? seenSuccessors.has(existing)
              : successors.includes(existing))
          )
            continue;
          const target = existing ?? recordNode(behavior, successor.index, next);
          if (target === node && selfPosition === -1) selfPosition = successors.length;
          successors.push(target);
          actions.push(position);
          if (seenSuccessors !== undefined) seenSuccessors.add(target);
          else if (successors.length === 16) seenSuccessors = new Set(successors);
          if (existing === undefined && isDone) {
            expandLate(
              behavior,
              tableau,
              {
                index: successor.index,
                state: successor.state,
                level: successor.state === state ? source.level : source.level + 1,
              },
              target,
              rows,
              position * atomCount,
            );
          }
        }
      }
      if (behavior.writer) {
        writeEdges(
          behavior,
          index,
          state,
          node,
          successors,
          actions,
          set,
          actionResults,
          mark,
          false,
        );
      }
      writeNode(behavior, node, successors, actionResults, actions, selfPosition);
    }
    return behavior.errorNode === undefined
      ? undefined
      : getStatePath(behavior, behavior.errorNode);
  };

  const addPlainState = (
    behavior: BehaviorGraph<State>,
    set: LiveSuccessor<State>[],
    actionResults: Uint8Array,
    index: number,
  ) => {
    while (behavior.nodeStates.length <= index) pushNode(behavior, behavior.nodeStates.length, -1);
    setStateResults(behavior, index);
    const successors: number[] = [];
    const actions: number[] = [];
    let selfPosition = -1;
    if (++plainSeenStamp === 0x7fffffff) {
      plainSeenStamps.fill(0);
      plainSeenStamp = 1;
    }
    const stamp = plainSeenStamp;
    for (let position = 0; position < set.length; position++) {
      const target = set[position].index;
      if (target >= plainSeenStamps.length) {
        let size = Math.max(1024, plainSeenStamps.length * 2);
        while (size <= target) size *= 2;
        const grown = new Int32Array(size);
        grown.set(plainSeenStamps);
        plainSeenStamps = grown;
      }
      if (isWritten(behavior, target) && plainSeenStamps[target] === stamp) continue;
      plainSeenStamps[target] = stamp;
      if (target === index && selfPosition === -1) selfPosition = successors.length;
      successors.push(target);
      actions.push(position);
    }
    if (!isWritten(behavior, index)) behavior.stateCount++;
    writeNode(behavior, index, successors, actionResults, actions, selfPosition);
  };

  const getPath = (behavior: BehaviorGraph<State>, target: number) => {
    if (behavior.initial.includes(target)) return [target];
    const parents = new Map<number, number>();
    const queue: number[] = [];
    for (const node of behavior.initial) {
      if (!isWritten(behavior, node)) continue;
      queue.push(node);
      parents.set(node, -1);
    }
    for (let position = 0; position < queue.length; position++) {
      const current = queue[position];
      for (const next of getNodeSuccessors(behavior, current)) {
        if (next === current && behavior.solution.tableau) continue;
        if (next === target) {
          const path = [target];
          for (let node = current; node !== -1; node = parents.get(node) ?? -1) path.push(node);
          return path;
        }
        if (!isWritten(behavior, next) || parents.has(next)) continue;
        parents.set(next, current);
        queue.push(next);
      }
    }
    throw new TlaEvaluationError(`Couldn't re-create liveness trace (path) starting at: ${target}`);
  };

  const getStatePath = (behavior: BehaviorGraph<State>, target: number) =>
    removeRepeats(
      getPath(behavior, target)
        .reverse()
        .map((node) => behavior.nodeStates[node]),
    );

  const findLassoInModel = (
    behavior: BehaviorGraph<State>,
    model: Solution["models"][number],
  ): Lasso | undefined => {
    const solution = behavior.solution;
    const words = getActionWords(solution);
    const edgeActions = behavior.edgeActions.data;
    const targets = behavior.edgeTargets.data;
    const allowed = getActionMask(solution, model.eventuallyAlways);
    const getAction = (node: number, edge: number, position: number) =>
      ((edgeActions[(behavior.edgeStarts[node] + edge) * words + (position >>> 5)] >>>
        (position & 31)) &
        1) ===
      1;
    const isAllowed = (node: number, edge: number) =>
      hasActions(edgeActions, (behavior.edgeStarts[node] + edge) * words, allowed);
    const nodeCount = behavior.nodeStates.length;
    const links = new Int32Array(nodeCount).fill(UNVISITED);
    const roots = new Int32Array(nodeCount).fill(NO_NODE);
    const taken = new Int32Array(words);
    const isQueued = new Uint8Array(nodeCount);
    const queue = new Int32Array(nodeCount);
    let queueSize = 0;
    const enqueue = (node: number) => {
      if (isQueued[node] === 1) return;
      isQueued[node] = 1;
      queue[queueSize++] = node;
    };
    for (const node of behavior.initial) {
      if (isWritten(behavior, node)) enqueue(node);
    }
    let stack = new Float64Array(1024);
    let top = 0;
    const push = (value: number) => {
      if (top === stack.length) {
        const grown = new Float64Array(top * 2);
        grown.set(stack);
        stack = grown;
      }
      stack[top++] = value;
    };
    const components: number[] = [];
    const component: number[] = [];

    const isStuttering = (node: number) => {
      const edge = behavior.selfEdges[node];
      return edge !== NO_NODE && hasActions(edgeActions, edge * words, allowed);
    };
    const isFulfilled = (node: number, promise: number) =>
      behavior.fulfillments[behavior.nodeTableaux[node] * solution.promises.length + promise] === 1;

    const checkComponent = (root: number) => {
      const innerTop = components.pop() ?? root;
      if (innerTop === root && !isStuttering(innerTop)) {
        links[innerTop] = MAXIMUM_LINK;
        return undefined;
      }
      let size = 0;
      for (let member = innerTop; ; member = components.pop() ?? root) {
        component[size++] = member;
        roots[member] = root;
        links[member] = MAXIMUM_LINK;
        if (member === root) break;
      }
      const states = model.infinitelyOftenStates;
      for (let position = 0; position < states.length; position++) {
        let member = 0;
        while (member < size && !getStateResult(behavior, component[member], states[position])) {
          member++;
        }
        if (member === size) return undefined;
      }
      for (let word = 0; word < words; word++) taken[word] = 0;
      for (let member = 0; member < size; member++) {
        const start = behavior.edgeStarts[component[member]];
        const end = start + behavior.edgeCounts[component[member]];
        for (let edge = start; edge < end; edge++) {
          if (roots[targets[edge]] !== root || !hasActions(edgeActions, edge * words, allowed)) {
            continue;
          }
          for (let word = 0; word < words; word++) taken[word] |= edgeActions[edge * words + word];
        }
      }
      const actions = model.infinitelyOftenActions;
      for (let position = 0; position < actions.length; position++) {
        if (((taken[actions[position] >>> 5] >>> (actions[position] & 31)) & 1) === 0) {
          return undefined;
        }
      }
      for (let promise = 0; promise < solution.promises.length; promise++) {
        let member = 0;
        while (member < size && !isFulfilled(component[member], promise)) member++;
        if (member === size) return undefined;
      }
      const members = new Set(component.slice(0, size));
      const membersByState = new Map<number, number[]>();
      for (const member of members) {
        const siblings = membersByState.get(behavior.nodeStates[member]);
        if (siblings) siblings.push(member);
        else membersByState.set(behavior.nodeStates[member], [member]);
      }
      return getLasso(root, members, membersByState);
    };

    const getLasso = (
      root: number,
      members: Set<number>,
      membersByState: Map<number, number[]>,
    ) => {
      const prefix = getStatePath(behavior, root);
      const cycleStack: number[] = [];
      const seen = new Set<number>([root]);
      const stateDone = model.infinitelyOftenStates.map(() => false);
      const actionDone = model.infinitelyOftenActions.map(() => false);
      const promiseDone = solution.promises.map(() => false);
      let remainingCount = stateDone.length + actionDone.length + promiseDone.length;
      let currentNode = root;
      const moveTo = (next: number) => {
        cycleStack.push(currentNode);
        currentNode = next;
      };
      while (remainingCount > 0) {
        const countAtStart = remainingCount;
        while (true) {
          for (const [slot, position] of model.infinitelyOftenStates.entries()) {
            if (!stateDone[slot] && getStateResult(behavior, currentNode, position)) {
              stateDone[slot] = true;
              remainingCount--;
            }
          }
          for (const [position, _promise] of solution.promises.entries()) {
            if (!promiseDone[position] && isFulfilled(currentNode, position)) {
              promiseDone[position] = true;
              remainingCount--;
            }
          }
          if (remainingCount <= 0) break;
          let lastNext = -1;
          let unvisitedNext = -1;
          const countBeforeActions = remainingCount;
          const isTaken = getNodeSuccessors(behavior, currentNode).some((next, edge) => {
            if (membersByState.has(behavior.nodeStates[next])) {
              if (!members.has(next) || !isAllowed(currentNode, edge)) return false;
              lastNext = next;
              for (const [slot, position] of model.infinitelyOftenActions.entries()) {
                if (!actionDone[slot] && getAction(currentNode, edge, position)) {
                  actionDone[slot] = true;
                  remainingCount--;
                }
              }
            }
            if (remainingCount < countBeforeActions) {
              moveTo(next);
              seen.clear();
              return true;
            }
            if (members.has(next) && !seen.has(next)) unvisitedNext = next;
            return false;
          });
          if (isTaken) break;
          if (remainingCount < countAtStart) {
            moveTo(lastNext);
            seen.clear();
            break;
          }
          while (unvisitedNext === -1) {
            const previous = cycleStack.pop();
            if (previous === undefined) {
              throw new TlaEvaluationError(
                "TLC failed to build the counterexample of a liveness property",
              );
            }
            currentNode = previous;
            unvisitedNext =
              getNodeSuccessors(behavior, previous).find(
                (next) => members.has(next) && !seen.has(next),
              ) ?? -1;
          }
          moveTo(unvisitedNext);
          seen.add(unvisitedNext);
        }
      }
      const postfix = getClosingPath(root, currentNode, membersByState);
      for (let position = cycleStack.length - 1; position >= 0; position--) {
        const state = behavior.nodeStates[cycleStack[position]];
        if (postfix[postfix.length - 1] !== state) postfix.push(state);
      }
      const cycleState = prefix[prefix.length - 1];
      if (postfix[postfix.length - 1] === cycleState) postfix.pop();
      return {
        prefix: prefix.slice(0, -1),
        cycle: [cycleState, ...postfix.reverse()],
        isCycleConstrained: isCycleConstrained(solution),
      };
    };

    const getClosingPath = (root: number, end: number, membersByState: Map<number, number[]>) => {
      if (end === root) return [];
      const start = behavior.nodeStates[end];
      const parents = new Map<number, number>();
      const seen = new Set<number>([start]);
      const innerQueue: [number, number][] = [];
      for (let state = start, parent = -1, position = 0; ; position++) {
        for (const node of membersByState.get(state) ?? []) {
          for (const [edge, next] of getNodeSuccessors(behavior, node).entries()) {
            if (next === node || !isAllowed(node, edge)) continue;
            if (next === root) {
              const path: number[] = [];
              for (let item = state, itemParent = parent; item !== start;) {
                path.push(item);
                item = itemParent;
                itemParent = parents.get(item) ?? -1;
              }
              path.push(start);
              return path;
            }
            const nextState = behavior.nodeStates[next];
            if (!membersByState.has(nextState) || seen.has(nextState)) continue;
            seen.add(nextState);
            innerQueue.push([nextState, state]);
          }
        }
        parents.set(state, parent);
        const item = innerQueue[position];
        if (item === undefined) {
          throw new TlaEvaluationError(
            "TLC failed to build the counterexample of a liveness property",
          );
        }
        state = item[0];
        parent = item[1];
      }
    };

    const edgeStarts = behavior.edgeStarts;
    const edgeCounts = behavior.edgeCounts;
    for (let position = 0; position < queueSize; position++) {
      if (links[queue[position]] !== UNVISITED) continue;
      top = 0;
      push(queue[position]);
      push(UNVISITED);
      push(0);
      let nextLink = 0;
      while (top >= 3) {
        const lowLink = stack[--top];
        const location = stack[--top];
        const node = stack[--top];
        if (location === SCC_MARKER) {
          if (links[node] === lowLink) {
            const lasso = checkComponent(node);
            if (lasso) return lasso;
          }
          if (top === 0) push(lowLink);
          else stack[top - 1] = Math.min(stack[top - 1], lowLink);
          continue;
        }
        if (links[node] !== UNVISITED) {
          push(Math.min(lowLink, links[node]));
          continue;
        }
        links[node] = nextLink;
        push(lowLink);
        push(node);
        push(SCC_MARKER);
        components.push(node);
        let nextLowLink = nextLink++;
        const start = edgeStarts[node];
        const end = start + edgeCounts[node];
        for (let edge = start; edge < end; edge++) {
          const next = targets[edge];
          if (!isWritten(behavior, next)) continue;
          if (!hasActions(edgeActions, edge * words, allowed)) {
            if (links[next] === UNVISITED) enqueue(next);
            continue;
          }
          if (links[next] === UNVISITED) {
            push(next);
            push(UNVISITED);
          } else {
            nextLowLink = Math.min(nextLowLink, links[next]);
          }
        }
        push(nextLowLink);
      }
    }
    return undefined;
  };

  return {
    branches: behaviors.length,
    addInitialState: (index, state) => {
      const row = createRows(1);
      for (const behavior of behaviors) {
        const tableau = behavior.solution.tableau;
        if (!tableau) {
          behavior.initial.push(index);
          writeInitialState(behavior, index, state, -1);
          continue;
        }
        for (let node = 0; node < tableau.initialCount; node++) {
          if (!isConsistent(behavior, node, undefined, state, row, 0)) continue;
          behavior.initial.push(
            getNodeId(behavior, index, node) ?? recordNode(behavior, index, node),
          );
          writeInitialState(behavior, index, state, node);
        }
      }
    },
    addState: (index, state, successors, isRerun) => {
      const source = { index, state, level: search.getLevel(index) };
      setSource(source);
      let set: LiveSuccessor<State>[];
      try {
        set = getSuccessorSet(index, state, successors);
      } finally {
        setSource(undefined);
      }
      let ownPosition = set.length;
      // TLC's Worker keeps a step that Next takes back to the state at one level more than the state.
      for (let position = 0; position < set.length; position++) {
        const successor = set[position];
        if (
          successor.index === index &&
          (successor.state === state || (!isLevelRead && evaluation.isSame(successor.state, state)))
        ) {
          ownPosition = position;
          break;
        }
      }
      const rows = createRows(ownPosition === set.length ? set.length + 1 : set.length);
      const offset = ownPosition * stateAtoms.size;
      const edges = createEdgeRows(set.length);
      for (const behavior of behaviors) {
        const actionCount = behavior.checks.actions.length;
        const actionResults = new Uint8Array(set.length * actionCount);
        for (let position = 0; position < set.length; position++) {
          const successor = set[position];
          checkAction(
            behavior,
            source,
            rows,
            offset,
            successor.state,
            edges,
            position * actionIds.size,
            actionResults,
            position * actionCount,
          );
        }
        checkState(behavior, source, rows, offset, behavior.stateResults, 0);
        const tableau = behavior.solution.tableau;
        // TLC's rerun for a call stack fails an assertion, without a call stack, on a branch that has every edge of the state.
        if (
          isRerun &&
          (tableau
            ? getStateNodes(behavior, index).some((node) => behavior.edgeCounts[node] > 0)
            : set.every((successor) => isWritten(behavior, successor.index)))
        ) {
          throw new TlaEvaluationError("The behavior graph holds every edge of the state already.");
        }
        if (!tableau) {
          if (behavior.writer) {
            for (const successor of set) {
              const isSeen = isWritten(behavior, successor.index);
              writeSuccessor(
                behavior,
                index,
                state,
                -1,
                successor,
                -1,
                actionResults,
                0,
                isSeen,
                false,
              );
            }
          }
          addPlainState(behavior, set, actionResults, index);
          continue;
        }
        const accepted = addTableauState(behavior, tableau, set, rows, actionResults, source);
        if (accepted) return accepted;
      }
      // TLC's Worker#doNextCheckLiveness grows the next SetOfStates only once LiveCheck#addNextState returns, so its rerun for a call stack sees the same order.
      if (successorSlots.length > SUCCESSOR_CAPACITY * capacityMultiplier) capacityMultiplier++;
      return undefined;
    },
    storeState: (pending, index) => {
      for (const behavior of behaviors) {
        const tableau = behavior.solution.tableau;
        if (!tableau) continue;
        const nodes: number[] = [];
        for (let tableauNode = 0; tableauNode < tableau.nodes.length; tableauNode++) {
          const node = getNodeId(behavior, pending, tableauNode);
          if (node !== undefined) nodes.push(node);
        }
        for (const node of nodes.sort((left, right) => left - right)) {
          behavior.nodeStates[node] = index;
          linkNode(behavior, index, behavior.nodeTableaux[node], node);
        }
      }
    },
    getStateCounts: () => behaviors.map((behavior) => behavior.stateCount),
    findViolation: () => {
      for (const behavior of behaviors) {
        for (const model of behavior.solution.models) {
          const lasso = findLassoInModel(behavior, model);
          if (lasso) return lasso;
        }
      }
      return undefined;
    },
  };
};
