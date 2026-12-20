import type { CheckOptions, OutputLine, TraceFailure, TraceStep } from "./check";
import { getTraceFailure } from "./check-failure";
import type { ModelConfig } from "./config";
import { TlaEvaluationError } from "./errors";
import { isImpureDefinition } from "./dependencies";
import { getDefinitionNameTable } from "./lazy-body";
import { isImpure, type Environment, type State } from "./evaluate";
import { fingerprintModelState, getStateHash, isSameState } from "./fingerprints";
import { isSkippedComparison, type LiveSource } from "./liveness-checker";
import type { Search } from "./search";
import { getActionLabel, type SpecAction } from "./spec-description";
import type { Successor } from "./successors";
import { isEvalException } from "./tlc/messages";
import {
  getFingerprintError,
  formatValue,
  getPrintedCopy,
  hasLazyPart,
  isEqualLikeTlc,
  type Value,
} from "./values";

export interface Behavior {
  trace: TraceStep[];
  traceOutput?: OutputLine[];
  trailingOutput?: OutputLine[];
  traceFailure?: TraceFailure;
}

interface TraceOptions {
  loopStart?: number;
  known?: number;
  incomplete?: State;
  isPrintedOnly?: boolean;
  isCurrentKept?: boolean;
  isRebuildFailureKept?: boolean;
  isSuccessorWritten?: boolean;
  isSearchPath?: boolean;
  specAction?: SpecAction;
}

interface RebuiltState {
  state: Value[];
  level: number;
}

export interface SearchPosition {
  index: number;
  isExpanding: boolean;
  candidate: Value[] | undefined;
  candidateLevel: number;
  livenessSource: LiveSource | undefined;
  rebuilt: RebuiltState | undefined;
}

export interface TracedStep {
  state: Record<string, Value>;
  action: SpecAction | undefined;
  alias?: Record<string, Value>;
}

interface TraceContext {
  config: ModelConfig;
  options: CheckOptions;
  environment: Environment;
  search: Search;
  current: SearchPosition;
  states: Value[][];
  fingerprintStates: Value[][];
  parents: number[];
  actions: (string | undefined)[];
  stepActions: (SpecAction | undefined)[];
  nextActions: readonly SpecAction[];
  tracedSteps: WeakMap<TraceStep, TracedStep>;
  isTraceRebuilt: boolean;
  isTraceEffectFree: boolean;
  hasExcludedState: () => boolean;
  hasPostconditions: boolean;
  captureOutput: <Result>(rebuild: () => Result) => { result: Result; lines: OutputLine[] };
  printOutput: (lines: OutputLine[]) => void;
  forEachInitialState: (onState: (state: Value[]) => void) => void;
  findRebuiltInitialState: (isMatch: (state: Value[]) => boolean) => Value[] | undefined;
  findRebuiltSuccessor: (
    state: Value[],
    isMatch: (successor: Successor) => boolean,
  ) => Successor | undefined;
  findSuccessorAction: (
    state: Value[],
    isMatch: (successor: Successor) => boolean,
  ) => SpecAction | undefined;
}

// Deviation from TLC: skipping the step's own successor, TLC reports a bug(5) or an NPE.
const isEqualOnRebuild = (value: Value, other: Value) => {
  try {
    return isEqualLikeTlc(value, other);
  } catch (error) {
    if (!isSkippedComparison(error)) throw error;
    return false;
  }
};

interface StepSearch {
  isHeld: boolean;
  stateObject?: object;
  printedState?: Value[];
}

interface PositionSearch extends Partial<StepSearch> {
  drawnFrom?: object;
  isMissKept?: boolean;
}

const INITIAL_RECOVERY_FAILURE = "Failed to recover the initial state from its fingerprint.";
export const NEXT_RECOVERY_FAILURE = "Failed to recover the next state from its fingerprint.";

export const createTraceBuilder = (context: TraceContext) => {
  const config = context.config;
  const options = context.options;
  const environment = context.environment;
  const runtime = environment.runtime;
  const search = context.search;
  const current = context.current;
  const states = context.states;
  const captureOutput = context.captureOutput;
  const is174 = runtime.version === "1.7.4";
  const isReducing = config.view !== undefined || config.symmetry !== undefined;
  const aliasDefinition =
    config.alias === undefined
      ? undefined
      : (environment.definitions.get(config.alias) ??
        environment.replacedDefinitions.get(config.alias));
  const isAliasEffectFree =
    aliasDefinition === undefined ||
    !isImpureDefinition(aliasDefinition, environment, "nonPrintEffect");
  const isTraceRuntimePure = () =>
    context.isTraceEffectFree &&
    runtime.printed === 0 &&
    // TLC's MP#printWarning prints the run's first warning again when getTrace reevaluates Init, since its -nowarning hint changes its text.
    !runtime.hasWarned &&
    environment.coverage === undefined &&
    !context.hasPostconditions &&
    !options.isContinued &&
    options.maxSetSize === undefined &&
    config.symmetry === undefined &&
    !is174 &&
    !search.isViewTraced;
  let uniqueActionByName: Map<string, SpecAction | undefined> | undefined;
  const resolvePureStepAction = (
    recorded: SpecAction | undefined,
    actionName: string | undefined,
  ): SpecAction | undefined => {
    if (recorded !== undefined) return recorded;
    const nextActions = context.nextActions;
    if (nextActions.length === 1) return nextActions[0];
    if (actionName === undefined || nextActions.length === 0) return undefined;
    if (uniqueActionByName === undefined) {
      uniqueActionByName = new Map();
      for (let i = 0; i < nextActions.length; i++) {
        const action = nextActions[i];
        const name = action.name;
        if (name !== undefined) {
          uniqueActionByName.set(name, uniqueActionByName.has(name) ? undefined : action);
        }
      }
    }
    return uniqueActionByName.get(actionName);
  };
  let isAliasDecoding = false;
  if (config.alias !== undefined) {
    for (const prepared of options.preparedModules ?? []) {
      if (prepared.layout === undefined) continue;
      if (getDefinitionNameTable(prepared.module.definitions).getIndex(config.alias) !== -1) {
        isAliasDecoding = true;
        break;
      }
    }
  }
  const getFingerprintState = search.getFingerprintState;
  const toRecord = search.toRecord;

  // Deviation from TLC: StatePrinter fingerprints each state it prints, so an ALIAS that binds a variable to a value such as 1 \ 0 that fails to fingerprint crashes TLC's trace.
  const getAliasState = (
    alias: string,
    state: State,
    successor: State,
    level: number,
    getBehavior: () => Value[][],
  ) => {
    const searchLevel = runtime.getLevel;
    const searchBehavior = runtime.getBehavior;
    const getAliasLevel = () => level;
    const getAliasBehavior = () => {
      runtime.getLevel = searchLevel;
      runtime.getBehavior = searchBehavior;
      try {
        return getBehavior();
      } finally {
        runtime.getLevel = getAliasLevel;
        runtime.getBehavior = getAliasBehavior;
      }
    };
    runtime.getLevel = getAliasLevel;
    runtime.getBehavior = getAliasBehavior;
    try {
      return captureOutput(() => search.evaluateAlias(alias, state, successor));
    } finally {
      runtime.getLevel = searchLevel;
      runtime.getBehavior = searchBehavior;
    }
  };
  // TLC's Tool#getState fingerprints each state it rebuilds, which sorts its records in place.
  const hasFingerprint = (state: Value[], stored: Value[]) => {
    const fingerprintState = getFingerprintState(state);
    return (
      getStateHash(fingerprintState) === getStateHash(stored) &&
      isSameState(fingerprintState, stored)
    );
  };
  const rebuildInitialState = (index: number, currentState: Value[] | undefined) =>
    runtime.runWithCurrentState(currentState, () => {
      let isFound = false;
      context.forEachInitialState((state) => {
        isFound ||= hasFingerprint(state, context.fingerprintStates[index]);
      });
      return isFound;
    });
  const rebuildFrom = <Result>(
    state: Value[],
    level: number,
    stateObject: object,
    rebuild: () => Result,
  ) => {
    current.rebuilt = { state, level };
    return runtime.runWithStateObject(stateObject, rebuild);
  };
  const runAtState = <Result>(state: Value[], level: number, evaluate: () => Result) => {
    const rebuilt = current.rebuilt;
    current.rebuilt = { state, level };
    try {
      return evaluate();
    } finally {
      current.rebuilt = rebuilt;
    }
  };
  const captureAtState = <Result>(state: Value[], level: number, evaluate: () => Result) =>
    runAtState(state, level, () => captureOutput(evaluate));
  // TLC fingerprints a state, which evaluates the VIEW, as StatePrinter prints it.
  const getViewOutput = (state: Value[], level: number) =>
    config.view === undefined
      ? []
      : captureAtState(state, level, () => getFingerprintState(state)).lines;
  // TLC's ModelChecker#printTraceAndStop reports the error StatePrinter throws as it fingerprints the step it prints.
  const getStateFingerprint = (state: Value[], level: number, isFormatted: boolean) =>
    captureAtState(state, level, () => {
      try {
        // TLC's StatePrinter formats a state before it fingerprints it, so a lazy set in the state Tool#getState rebuilds for the last step charges its coverage twice.
        if (isFormatted) for (const value of state) formatValue(value);
        fingerprintModelState(getFingerprintState(state));
        return undefined;
      } catch (error) {
        if (!(error instanceof TlaEvaluationError)) throw error;
        return error;
      }
    });
  // TLC's TLCStateMut#equals compares the values in TLC's order, and SetEnumValue#equals sorts both sets.
  const isEqualState = (state: Value[], successor: Value[]) =>
    search.getTlcOrder().every((position) => {
      const value = state[position];
      const error = getFingerprintError(value);
      // TLC converts a lazy value as it compares it, so a conversion that throws an EvalException fails the comparison with the fingerprint's error.
      if (error && isEvalException(error) && hasLazyPart(value)) throw error;
      return isEqualOnRebuild(value, successor[position]);
    });
  const runWhileExpanding = <Result>(index: number, run: () => Result) => {
    const expanding = { ...current };
    Object.assign(current, { index, isExpanding: true, candidate: undefined });
    try {
      return run();
    } finally {
      Object.assign(current, expanding);
    }
  };
  // Deviation from TLC: Tool#getState bounds a step's successors by -maxSetSize, so TLC can't print a trace past a state with more.
  const findStepAction = (
    index: number,
    previous: Value[],
    level: number,
    key: Value[],
    stepSearch: StepSearch,
  ) => {
    let state: Value[] | undefined;
    const isMatch = (successor: Successor) => {
      const isFound = stepSearch.isHeld
        ? isEqualState(key, successor.state)
        : hasFingerprint(successor.state, key) &&
          (stepSearch.printedState === undefined ||
            isEqualState(stepSearch.printedState, successor.state));
      if (isFound) state = successor.state;
      return isFound;
    };
    const action = runWhileExpanding(index, () =>
      rebuildFrom(previous, level, stepSearch.stateObject ?? {}, () =>
        context.findSuccessorAction(previous, isMatch),
      ),
    );
    return { action, state };
  };
  const toTrace = (
    steps: Successor[],
    path: number[],
    traceOptions: TraceOptions = {},
  ): Behavior => {
    const alias = config.alias;
    const known = traceOptions.known ?? 1;
    const loopStart = traceOptions.loopStart;
    const rebuilt = is174 && loopStart !== undefined ? loopStart + 1 : steps.length - known;
    const isRuntimePure = isTraceRuntimePure();
    const isRebuiltAgain = known > 0 && !is174 && !traceOptions.isPrintedOnly && steps.length > 1;
    const reseedRandom = () =>
      config.view === undefined ? runtime.reseedRandom() : runtime.getRandom();
    // Under -continue, TLC skips setErrState, which clears the current state, so RandomEnumerableValues reseeds from that state as ConcurrentTLCTrace#getTrace swaps generators before and after its loop.
    const isCurrentReseeded = traceOptions.isCurrentKept && rebuilt > 0 && !is174;
    const initialOutput =
      rebuilt > 0 && !(isRuntimePure && !isCurrentReseeded)
        ? [
            isCurrentReseeded ? captureOutput(reseedRandom).lines : [],
            runtime.runWithNewRandom(() =>
              [
                captureOutput(() =>
                  rebuildInitialState(
                    path[0],
                    traceOptions.isCurrentKept ? runtime.getCurrentState() : undefined,
                  ),
                ).lines,
                isCurrentReseeded && rebuilt === 1 ? captureOutput(reseedRandom).lines : [],
              ].flat(),
            ),
          ].flat()
        : [];
    const last = steps.length - 1;
    const isPrintFingerprinted =
      known > 0 && !is174 && (last > 0 || traceOptions.incomplete !== undefined);
    const findPositionAction = (position: number, stepSearch: PositionSearch = {}) => {
      const isHeld = stepSearch.isHeld ?? (known === 2 && position === last);
      const printedState = traceOptions.isSearchPath ? steps[position].state : undefined;
      return position === 0 || steps[position].action === "Stuttering"
        ? { result: { action: undefined, state: undefined, isMissed: false }, lines: [] }
        : captureOutput(() => {
            const findAction = (stateObject: object | undefined) =>
              findStepAction(
                path[position - 1],
                steps[position - 1].state,
                position,
                isHeld ? steps[position].state : context.fingerprintStates[path[position]],
                { isHeld, stateObject, printedState },
              );
            try {
              const found = findAction(stepSearch.drawnFrom ?? stepSearch.stateObject);
              const isMissed = found.action === undefined && stepSearch.drawnFrom !== undefined;
              // Deviation from TLC: when TLCTrace#printTrace and Worker#doPostCondition draw on and miss the step, printTrace leaks a NullPointerException or reports a bug(4) or bug(5), and doPostCondition skips the postcondition.
              const isRedrawn = isMissed && !stepSearch.isMissKept;
              const step = isRedrawn
                ? runtime.runWithNewRandom(() => findAction(undefined))
                : found;
              return { action: step.action, state: step.state, isMissed };
            } catch (error) {
              const isKept = traceOptions.isRebuildFailureKept && known === 2 && position === last;
              if (!isKept || !(error instanceof TlaEvaluationError)) throw error;
              return { error };
            }
          });
    };
    // TLC's TLCTrace#printTrace evaluates each ALIAS on a new state object, except on the search's own initial state for an error in the first step, and rebuilds the step after getTrace's prefix from the prefix's last object.
    const stateObjects = steps.map((step, position) =>
      known === 2 && last === 1 && position === 0 ? step.state : {},
    );
    const rebuiltObjects = steps.map(() => ({}));
    // TLC's TLCTrace#printTrace rebuilds the step to a known successor from the state object the search found it in, so it draws on from where the search stopped unless a rebuilt state drew since.
    const getTraceDrawnFrom = (position: number) =>
      known === 2 && position === last && !is174
        ? states[path[position - 1]]
        : position === rebuilt && alias !== undefined
          ? stateObjects[position - 1]
          : undefined;
    const isUnconstrainedAtRuntime = !search.isConstrained || !context.hasExcludedState();
    let lastStateFingerprintChecked = false;
    let lastStateFingerprintClean = false;
    const isLastStateFingerprintClean = () => {
      if (!lastStateFingerprintChecked) {
        lastStateFingerprintChecked = true;
        lastStateFingerprintClean = !steps[last].state.some(
          (value) => getFingerprintError(value) !== undefined,
        );
      }
      return lastStateFingerprintClean;
    };
    const canSkipActionSearch =
      isRuntimePure &&
      isUnconstrainedAtRuntime &&
      known > 0 &&
      traceOptions.incomplete === undefined;
    const findTraceAction = (position: number) => {
      if (canSkipActionSearch && position > 0 && steps[position].action !== "Stuttering") {
        if (position < last) {
          const resolved = resolvePureStepAction(
            context.stepActions[path[position]],
            steps[position].action,
          );
          if (resolved !== undefined) {
            return {
              result: {
                action: resolved,
                state: steps[position].state,
                isMissed: false,
                error: undefined as TlaEvaluationError | undefined,
              },
              lines: [] as OutputLine[],
            };
          }
        } else if (
          position === last &&
          known === 2 &&
          alias !== undefined &&
          traceOptions.isSuccessorWritten
        ) {
          const resolved = resolvePureStepAction(traceOptions.specAction, steps[last].action);
          if (resolved !== undefined && isLastStateFingerprintClean()) {
            return {
              result: {
                action: resolved,
                state: steps[last].state,
                isMissed: false,
                error: undefined as TlaEvaluationError | undefined,
              },
              lines: [] as OutputLine[],
            };
          }
        }
      }
      return findPositionAction(position, {
        drawnFrom: getTraceDrawnFrom(position),
        stateObject: rebuiltObjects[position - 1],
      });
    };
    const getAlias = (
      name: string,
      position: number,
      stateObject: object,
      rebuild: { isPathRebuilt?: boolean } = {},
    ) =>
      runAtState(steps[position].state, position + 1, () =>
        runtime.runWithStateObject(stateObject, () =>
          getAliasState(
            name,
            steps[position].state,
            steps[position + 1]?.state ??
              traceOptions.incomplete ??
              steps[loopStart ?? position].state,
            position + 1,
            // Deviation from TLC: printTrace gives ALIAS an empty Trace, or one without the lasso's prefix.
            () => {
              if (rebuild.isPathRebuilt) rebuildPath(path[position - 1], steps[position].state);
              return steps.slice(0, position + 1).map((inner) => inner.state);
            },
          ),
        ),
      );
    const loopPosition = loopStart ?? 0;
    const isLasso = known === 0 && !is174;
    const rebuiltFirst = isLasso ? loopPosition + 1 : rebuilt;
    const aliasLag = isLasso ? 1 : 0;
    const isAliasedInTurn = (known > 0 || isLasso) && alias !== undefined;
    // TLC's RandomEnumerableValues reseeds each generator TLCTrace#getTrace swaps for the state object TLC has current, unless it last drew for that object, and fingerprints the state, which evaluates the VIEW.
    const getReseedOutput = (position: number, stateObject: object) =>
      runtime.runWithStateObject(
        stateObject,
        () => captureAtState(steps[position].state, position + 1, reseedRandom).lines,
      );
    const prefix = runtime.runWithNewRandom(() => ({
      actions: steps.slice(0, rebuiltFirst).map((_step, position) => findTraceAction(position)),
      seedOutput:
        isPrintFingerprinted && rebuilt > 1
          ? getReseedOutput(rebuilt - 2, rebuiltObjects[rebuilt - 2])
          : [],
    }));
    const prefixActions = prefix.actions;
    // TLC's StatePrinter fingerprints the state it prints. With an ALIAS, that state binds each variable to the alias's field of its name, and StatePrinter skips it unless the fields name every variable.
    const getPrintedFingerprint = (
      position: number,
      aliased: Record<string, Value> | undefined,
    ) => {
      const state = steps[position].state;
      const printedState =
        aliased === undefined ? state : environment.variables.map((name) => aliased[name]);
      // TLC's StatePrinter formats each state before it fingerprints it, which sorts its records in place.
      if (aliased !== undefined) {
        for (const name of Object.keys(aliased)) aliased[name] = getPrintedCopy(aliased[name]);
      }
      if (!isPrintFingerprinted || (position === 0 && rebuilt > 0)) {
        return { error: undefined, lines: [] };
      }
      if (
        aliased !== undefined &&
        !environment.variables.every((name) => Object.hasOwn(aliased, name))
      ) {
        return { error: undefined, lines: [] };
      }
      // TLC's RecordValue#toState builds the alias's state at the initial level.
      const fingerprinted = getStateFingerprint(
        printedState,
        aliased === undefined ? position + 1 : 1,
        aliased === undefined && environment.coverage !== undefined && !options.isViewPrinted,
      );
      return {
        // Deviation from TLC: a VIEW that fails on the alias's values stops TLC's trace, where tla-ts prints the rest.
        error: isSameState(printedState, state) ? fingerprinted.result : undefined,
        lines: fingerprinted.lines,
      };
    };
    const prefixPrinted = prefixActions.map((_step, position) => {
      const aliased =
        isAliasedInTurn && position >= aliasLag
          ? getAlias(alias, position - aliasLag, stateObjects[position - aliasLag])
          : undefined;
      const fingerprinted = getPrintedFingerprint(position, aliased?.result);
      return {
        aliased,
        view: { rebuilt: [], printed: fingerprinted.lines, error: fingerprinted.error },
      };
    });
    const isKnownFingerprinted = isPrintFingerprinted && rebuilt > 0;
    // TLC's TLCTrace#printTrace fingerprints the search's own copy of the first state it knows, which TLCStateMut#fingerPrint sorted in place.
    const knownFingerprint =
      isKnownFingerprinted &&
      search.isFingerprintedFirst &&
      !(isRuntimePure && !options.isViewPrinted)
        ? getStateFingerprint(steps[rebuilt].state, rebuilt + 1, false)
        : undefined;
    const knownActions = steps.slice(rebuiltFirst).map((_step, offset) => {
      const position = rebuiltFirst + offset;
      const rebuiltOutput =
        isKnownFingerprinted && position === rebuilt && !isRuntimePure
          ? (knownFingerprint?.lines ?? getViewOutput(steps[position].state, position + 1))
          : [];
      const step = findTraceAction(position);
      if (step.result.error) return { ...step, aliased: undefined, view: undefined };
      // TLC's TLCTrace#printTrace prints the successor Tool#getState rebuilds, not the one the search found.
      if (known === 2 && position === last && step.result.state !== undefined) {
        steps[last] = { ...steps[last], state: step.result.state };
      }
      const getStepAlias = (name: string) =>
        getAlias(name, position - aliasLag, stateObjects[position - aliasLag]);
      // TLC stops printing the trace at a step it misses, so it never evaluates that step's ALIAS.
      const aliased = !isAliasedInTurn
        ? undefined
        : step.result.isMissed
          ? runtime.runWithNewRandom(() => getStepAlias(alias))
          : getStepAlias(alias);
      if (aliased && traceOptions.isCurrentKept && position === last && !step.result.isMissed) {
        runtime.keepStateObject(states[path[last - 1]], {
          stateObject: stateObjects[last],
          state: steps[last].state,
        });
      }
      const fingerprinted = getPrintedFingerprint(position, aliased?.result);
      return {
        ...step,
        aliased,
        view: { rebuilt: rebuiltOutput, printed: fingerprinted.lines, error: fingerprinted.error },
      };
    });
    const lastAliases =
      isAliasedInTurn && isLasso ? [getAlias(alias, last, stateObjects[last])] : [];
    const inTurnAliases = isAliasedInTurn
      ? [...prefixPrinted, ...knownActions]
          .flatMap((step) => (step.aliased ? [step.aliased] : []))
          .concat(lastAliases)
      : undefined;
    const stepActions = [...prefixActions, ...knownActions];
    const outputs = stepActions.map((step) => step.lines);
    const failed = stepActions[last].result.error;
    const viewOutputs = [...prefixPrinted, ...knownActions].flatMap((step) =>
      step.view ? [step.view] : [],
    );
    const printFailure =
      known === 2 && traceOptions.isRebuildFailureKept ? viewOutputs[last]?.error : undefined;
    const knownFailure = search.isFingerprintedFirst
      ? rebuilt === 0
        ? viewOutputs[0]?.error
        : knownFingerprint?.result
      : undefined;
    const traceFailure = knownFailure
      ? getTraceFailure(knownFailure, [])
      : failed
        ? getTraceFailure(failed, outputs[last])
        : printFailure &&
          getTraceFailure(printFailure, [
            ...outputs[last],
            ...(knownActions[knownActions.length - 1].aliased?.lines ?? []),
            ...viewOutputs[last].printed,
          ]);
    const printed = traceFailure ? steps.slice(0, knownFailure ? rebuilt : last) : steps;
    // Deviation from TLC: Worker#doPostCondition rebuilds the states it doesn't read from the trace file with no worker id, so Trace in their alias fails with an ArrayIndexOutOfBoundsException.
    const writtenEnd = known === 2 && !traceOptions.isSuccessorWritten ? last - 1 : last;
    const postconditionAliasObjects = printed.map(() => ({}));
    const getAliases = (isPostcondition = false, end = printed.length) =>
      alias === undefined
        ? []
        : printed.slice(0, end).map((_step, position) =>
            getAlias(alias, position, isPostcondition ? postconditionAliasObjects[position] : {}, {
              isPathRebuilt:
                isPostcondition && context.isTraceRebuilt && position > 0 && position < writtenEnd,
            }),
          );
    const aliases = inTurnAliases ?? getAliases();
    const getAliasOutput = (position: number) => aliases[position]?.lines ?? [];
    // TLC's TLCTrace#printTrace leaves the last state's ALIAS object current, or the object it rebuilt the last step from when it has no ALIAS or misses the last step.
    const isLastAliased = alias !== undefined && !stepActions[last].result.isMissed;
    // Deviation from TLC: it misses a random initial state here and skips the postcondition.
    const seedPosition = isLastAliased ? last : last - 1;
    const seedObject = isLastAliased
      ? stateObjects[last]
      : (getTraceDrawnFrom(last) ?? rebuiltObjects[last - 1]);
    const isMissKept = !context.hasPostconditions;
    const rebuildSeededInitialState = () =>
      captureOutput(() =>
        runtime.runWithStateObject(seedObject, () =>
          rebuildInitialState(path[0], steps[seedPosition].state),
        ),
      );
    // TLC's Worker#doPostCondition reads from the trace file only up to the predecessor of a successor it didn't write there, and rebuilds that predecessor's step outside TLCTrace#getTrace's generator.
    const isSuccessorUnwritten = known === 2 && !traceOptions.isSuccessorWritten;
    const prefixEnd = isSuccessorUnwritten ? last - 1 : last;
    // TLC's Worker#doPostCondition reads an initial predecessor from its fingerprint with the search's generator.
    const isInitialRead = isSuccessorUnwritten && last === 1;
    const postconditionObjects = steps.map(() => ({}));
    // TLC's ConcurrentTLCTrace#getTrace throws a NullPointerException at an initial state it misses, so Worker#doPostCondition rebuilds no step after it unless it read the state itself, and its ALIAS loop throws at the null state.
    const rebuildPrefix = () => {
      if (isInitialRead) {
        const viewOutput = getViewOutput(steps[0].state, 1);
        const initial = rebuildSeededInitialState();
        return {
          lines: [viewOutput, initial.lines],
          isInitialMissed: isMissKept && !initial.result,
        };
      }
      const reseedOutput = getReseedOutput(seedPosition, seedObject);
      return runtime.runWithNewRandom(() => {
        const initial = rebuildSeededInitialState();
        if (isMissKept && !initial.result) {
          return { lines: [reseedOutput, initial.lines], isInitialMissed: true };
        }
        return {
          lines: [
            reseedOutput,
            initial.lines,
            ...steps.slice(1, prefixEnd).map(
              (_step, position) =>
                findPositionAction(position + 1, {
                  stateObject: postconditionObjects[position],
                }).lines,
            ),
            // TLCTrace#getTrace reseeds from the state its loop leaves current, which is the one printTrace left when the trace has one step.
            prefixEnd > 1
              ? getReseedOutput(prefixEnd - 2, postconditionObjects[prefixEnd - 2])
              : getReseedOutput(seedPosition, seedObject),
          ],
          isInitialMissed: false,
        };
      });
    };
    const shouldRebuildAgain =
      isRebuiltAgain && !(isRuntimePure && isAliasEffectFree && runtime.printed === 0);
    const rebuiltPrefix = shouldRebuildAgain
      ? rebuildPrefix()
      : { lines: [], isInitialMissed: false };
    const isInitialMissed = rebuiltPrefix.isInitialMissed;
    const rebuiltCurrent =
      shouldRebuildAgain && isSuccessorUnwritten && last > 1 && !isInitialMissed
        ? findPositionAction(last - 1, { isHeld: true })
        : undefined;
    const rebuiltLast =
      shouldRebuildAgain && (isInitialRead || !isInitialMissed)
        ? findPositionAction(last, {
            drawnFrom: known === 2 ? states[path[last - 1]] : undefined,
            stateObject: postconditionObjects[last - 1],
            isHeld: true,
            isMissKept,
          })
        : undefined;
    const rebuiltOutput = [
      ...rebuiltPrefix.lines,
      rebuiltCurrent?.lines ?? [],
      rebuiltLast?.lines ?? [],
    ].flat();
    // TLC's Worker#doPostCondition adds a step it misses to its trace as null, so its ALIAS loop throws a NullPointerException at the state before it.
    const missedPosition =
      rebuiltCurrent !== undefined && rebuiltCurrent.result.action === undefined
        ? last - 1
        : rebuiltLast?.result.isMissed
          ? last
          : undefined;
    const postconditionAliasEnd =
      isMissKept && missedPosition !== undefined ? missedPosition - 1 : printed.length;
    // TLC's Worker#doPostCondition evaluates the alias of each state again after it rebuilds the trace.
    const postconditionAliases =
      shouldRebuildAgain && !traceFailure && !isInitialMissed
        ? getAliases(true, postconditionAliasEnd)
        : [];
    const prefixOutput = isLasso
      ? [
          initialOutput,
          ...outputs.slice(1, loopPosition + 1),
          ...aliases.slice(0, loopPosition).map((aliased) => aliased.lines),
          ...outputs
            .slice(loopPosition + 1)
            .flatMap((lines, offset) => [lines, getAliasOutput(loopPosition + offset)]),
          getAliasOutput(last),
        ].flat()
      : rebuilt > 0
        ? [initialOutput, ...outputs.slice(1, rebuilt), prefix.seedOutput].flat()
        : [];
    // TLC's setErrState clears the current state, and printTrace and Worker#doPostCondition make current each state they rebuild a step from or evaluate the ALIAS on.
    if (
      known > 0 &&
      !is174 &&
      !traceOptions.isCurrentKept &&
      path.length > 0 &&
      !traceFailure &&
      missedPosition === undefined
    ) {
      const aliasEnd = postconditionAliases.length - 1;
      runtime.keepStateObject(
        states[path[path.length - 1]],
        aliasEnd >= 0
          ? { stateObject: postconditionAliasObjects[aliasEnd], state: steps[aliasEnd].state }
          : isRebuiltAgain
            ? {
                stateObject: known === 2 ? states[path[last - 1]] : postconditionObjects[last - 1],
                state: steps[last - 1].state,
              }
            : last === 0
              ? undefined
              : { stateObject: seedObject, state: steps[seedPosition].state },
      );
    }
    return {
      trace: printed.map((step, position) => {
        const action = stepActions[position].result.action;
        const aliasOutput =
          known === 0 ? [] : [...getAliasOutput(position), ...viewOutputs[position].printed];
        const traceStep: TraceStep = {
          action: step.action,
          // Deviation from TLC: when the next-state relation no longer yields a step, as it reads TLCGet("stats"), TLCTrace#printTrace fails with a TLC bug(2) or bug(4).
          label: action && getActionLabel(action, { version: options.version }),
          state: alias === undefined ? toRecord(step.state) : aliases[position].result,
          output:
            position === 0
              ? prefixOutput
              : position < rebuilt
                ? []
                : [...viewOutputs[position].rebuilt, ...outputs[position]],
          ...(aliasOutput.length > 0 && { aliasOutput }),
        };
        if (alias !== undefined || action) {
          context.tracedSteps.set(traceStep, {
            state: toRecord(step.state),
            action,
            alias: postconditionAliases[position]?.result,
          });
        }
        return traceStep;
      }),
      traceOutput: [...rebuiltOutput, ...postconditionAliases.flatMap((aliased) => aliased.lines)],
      ...(traceFailure && { traceFailure }),
    };
  };
  const findSuccessorWithFingerprint = (
    state: Value[],
    source: number,
    level: number,
    target: number,
    lines: OutputLine[] = [],
  ) =>
    runWhileExpanding(source, () =>
      rebuildFrom(state, level, {}, () => {
        const found = captureOutput(() =>
          context.findRebuiltSuccessor(state, (candidate) =>
            hasFingerprint(candidate.state, context.fingerprintStates[target]),
          ),
        );
        lines.push(...found.lines);
        return found.result;
      }),
    );
  const getPathStates = (path: number[], lines: OutputLine[] = []) => {
    const registers = new Map(runtime.registers);
    const namedRegisters = new Map(runtime.namedRegisters);
    const properties = new Map(runtime.properties);
    const steps = runtime.runWithNewRandom(() => {
      const rebuiltInitial = captureOutput(() =>
        isReducing || isImpure(environment)
          ? runtime.runWithCurrentState(undefined, () =>
              context.findRebuiltInitialState((state) =>
                hasFingerprint(state, context.fingerprintStates[path[0]]),
              ),
            )
          : states[path[0]],
      );
      lines.push(...rebuiltInitial.lines);
      const initial = rebuiltInitial.result;
      if (!initial) return [];
      const innerSteps: Successor[] = [{ state: initial, action: undefined }];
      for (let position = 1; position < path.length; position++) {
        const previous = innerSteps[position - 1].state;
        if (path[position - 1] === path[position]) {
          innerSteps.push({ state: previous, action: "Stuttering" });
          continue;
        }
        const successor = findSuccessorWithFingerprint(
          previous,
          path[position - 1],
          position,
          path[position],
          lines,
        );
        if (!successor) break;
        innerSteps.push(successor);
      }
      return innerSteps;
    });
    runtime.registers = registers;
    runtime.namedRegisters = namedRegisters;
    runtime.properties = properties;
    return steps;
  };
  const getIndexPath = (index: number) => {
    const path: number[] = [];
    for (let position = index; position !== -1; position = context.parents[position]) {
      path.push(position);
    }
    return path.reverse();
  };
  // Deviation from TLC: getTrace leaves a rebuilt state current and misses a random initial one.
  const rebuildPath = (index: number, currentState = runtime.getCurrentState()) => {
    const path = getIndexPath(index);
    if (path.length === 0) return;
    // Deviation from TLC: it fingerprints the current state to seed getTrace's random, so a VIEW that reads Trace recurses until its stack overflows.
    const isSeeded = !search.isViewTraced;
    // TLC's ConcurrentTLCTrace#getTrace swaps in a new random and back, and each seeds itself from the current state, which fingerprints it.
    if (isSeeded) runtime.runWithCurrentState(currentState, runtime.getRandom);
    runtime.runWithNewRandom(() => {
      rebuildInitialState(path[0], currentState);
      for (let position = 1; position < path.length; position++) {
        const source = path[position - 1];
        findStepAction(
          source,
          states[source],
          position,
          context.fingerprintStates[path[position]],
          {
            isHeld: false,
          },
        );
      }
      const rebuiltCurrent = path.length > 1 ? states[path[path.length - 2]] : currentState;
      if (isSeeded) runtime.runWithCurrentState(rebuiltCurrent, runtime.getRandom);
    });
  };
  const getTrace = (index: number, lastSuccessor?: Successor, traceOptions: TraceOptions = {}) => {
    const path = getIndexPath(index);
    const skipPathRebuild =
      isTraceRuntimePure() &&
      (!search.isConstrained || !context.hasExcludedState()) &&
      traceOptions.incomplete === undefined;
    const rebuiltSteps =
      isReducing && path.length > 1 && !skipPathRebuild ? getPathStates(path) : [];
    // Deviation from TLC: it fails with a TLC bug(2) or bug(4) when a step it rebuilds draws differently or reads a TLCGet value the search changed, where tla-ts prints the states the search found, labeled only by an action that still yields them.
    const isRebuilt = rebuiltSteps.length === path.length;
    const isSearchPath = isReducing && !isRebuilt && !skipPathRebuild;
    const steps = isRebuilt
      ? rebuiltSteps
      : path.map((position) => ({
          state: states[position],
          action: context.actions[position],
        }));
    if (!lastSuccessor) return toTrace(steps, path, { ...traceOptions, isSearchPath });
    return toTrace([...steps, lastSuccessor], path, { ...traceOptions, isSearchPath, known: 2 });
  };
  const getStateTrace = (index: number, traceOptions: TraceOptions = {}): Behavior => {
    if (context.parents[index] !== -1) return getTrace(index, undefined, traceOptions);
    const state = states[index];
    if (traceOptions.incomplete !== undefined) {
      const traced = toTrace([{ state, action: undefined }], [index], traceOptions);
      return {
        trace: traced.trace,
        traceOutput: [],
        ...(traced.traceFailure && { traceFailure: traced.traceFailure }),
      };
    }
    // TLC's StatePrinter fingerprints the search's own initial state, which TLCStateMut#fingerPrint sorted in place.
    const printedFingerprint =
      search.isFingerprintedFirst && !is174 ? getStateFingerprint(state, 1, false) : undefined;
    const viewOutput = is174 ? [] : (printedFingerprint?.lines ?? getViewOutput(state, 1));
    const traceOutput =
      is174 || traceOptions.isPrintedOnly
        ? []
        : [
            ...getViewOutput(state, 1),
            ...captureOutput(() => rebuildInitialState(index, undefined)).lines,
          ];
    if (printedFingerprint?.result) {
      return {
        trace: [],
        traceOutput,
        traceFailure: getTraceFailure(printedFingerprint.result, []),
      };
    }
    const step = {
      action: undefined,
      label: undefined,
      state: toRecord(state),
      ...(viewOutput.length > 0 && { aliasOutput: viewOutput }),
    };
    const alias = config.alias;
    if (alias === undefined || (traceOptions.isPrintedOnly && !isAliasDecoding)) {
      // TLC's setErrState clears the current state, and printTrace makes none current for an initial state.
      if (!is174) runtime.keepStateObject(state, undefined);
      return { trace: [step], traceOutput };
    }
    const aliased = getAliasState(alias, state, state, 1, () => [state]);
    const traced = isAliasDecoding ? { ...step, state: aliased.result } : step;
    context.tracedSteps.set(traced, {
      state: step.state,
      action: undefined,
      alias: aliased.result,
    });
    return { trace: [traced], traceOutput: [...traceOutput, ...aliased.lines] };
  };
  const getIncompleteStep = (
    incomplete: State,
    level: number,
    step: Omit<TraceStep, "state">,
    action: SpecAction | undefined,
  ): TraceStep => {
    const state = search.toRecord(incomplete);
    const alias = config.alias;
    const aliased =
      alias === undefined
        ? undefined
        : getAliasState(alias, incomplete, incomplete, level, () => []);
    const traceStep = {
      ...step,
      state: aliased?.result ?? state,
      ...(aliased && aliased.lines.length > 0 && { aliasOutput: aliased.lines }),
    };
    context.tracedSteps.set(traceStep, { state, action });
    return traceStep;
  };
  const getPathSteps = (path: number[]) => {
    const lines: OutputLine[] = [];
    const steps = getPathStates(path, lines);
    if (steps.length < path.length) context.printOutput(lines);
    if (steps.length === 0) throw new TlaEvaluationError(INITIAL_RECOVERY_FAILURE);
    if (steps.length < path.length) throw new TlaEvaluationError(NEXT_RECOVERY_FAILURE);
    return steps;
  };
  return {
    toTrace,
    findStepAction,
    findSuccessorWithFingerprint,
    getTrace,
    getStateTrace,
    getIncompleteStep,
    getPathSteps,
    rebuildPath,
  };
};
