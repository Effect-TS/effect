import type { Expression } from "./ast";
import type { CheckOptions } from "./check";
import type { CoverageOutput } from "./coverage";
import {
  getErrorExitCode,
  getUnexpectedException,
  isStackOverflow,
  isTraceStateFailure,
  isVirtualMachineError,
  TlaEvaluationError,
  TlaHeadedError,
  TlaOutOfMemoryError,
  TlaStackOverflowError,
  TlaTooManyStatesError,
  UNEXPECTED_STACK_OVERFLOW,
} from "./errors";
import {
  createTracingEnvironment,
  getUnassignedVariables,
  isComplete,
  type State,
} from "./evaluate";
import { EXIT_STATUS, getMessageExitStatus, withLivenessExitCode } from "./exit-codes";
import { createLivenessChecker } from "./liveness-checker";
import {
  addActionCoverage,
  collectInitialStates,
  getIncompleteSuccessorMessage,
  prepareSearch,
  reportAssumptionViolation,
  reportPostconditionViolation,
  type TraceSpecOutput,
} from "./search";
import { createLivenessDump, createStateWriter } from "./state-graph";
import { findMatchingSuccessor, forEachSuccessor, type Successor } from "./successors";
import {
  formatNestedMessage,
  formatTlcDate,
  getFailureMessage,
  isEvalException,
  MESSAGE_CODE,
  TOO_MANY_INIT_MESSAGE,
  withUnexpectedException,
} from "./tlc/messages";
import { getTlcFingerprint } from "./tlc/fingerprint";
import { createJavaRandom } from "./tlc/random";
import { getReplayedSuccessors, isLiteralAction, walkSuccessors } from "./tlc/replay";
import { getOptimisticProbability, getActualProbability } from "./tlc/summary";
import { formatTraceSpecState } from "./tlc/trace-spec";
import {
  formatErrorState,
  formatFingerprintedState,
  formatInitialState,
  formatState,
  getSetBound,
  isSameValue,
  type Value,
} from "./values";
import { getCheckerConfigStrings } from "./tlc/tlc-operators";

interface DepthFirstOptions extends CheckOptions {
  maxDepth: number;
  /** TLC's -difftrace, which prints each state of an invariant's behavior as its changes from the last. */
  isDiffTrace?: boolean;
  shownNames?: ReadonlyMap<string, string>;
  onOutput: (output: DepthFirstOutput) => void;
}

export type DepthFirstOutput =
  | { kind: "message"; code: number; isError: boolean; message: string; toolMessage: string }
  | { kind: "behavior"; states: string[]; isInvariant: boolean }
  | { kind: "nested-expressions"; callStack: Expression[] }
  | CoverageOutput
  | TraceSpecOutput
  | { kind: "success"; optimistic: number; actual: number };

interface StateEntry {
  state: Value[];
  fingerprint: bigint;
  level: number;
}

interface CheckerState {
  isDone: boolean;
  errorCode: number;
  continuedCode: number;
  isKeepingCallStack: boolean;
  errorEntry: StateEntry | undefined;
  /** DFIDWorker's stopCode: 0 while it searches, 1 once every initial state is done, 2 after an error. */
  stopCode: "searching" | "done" | "error";
  isMoreLevel: boolean;
}

const DONE = 1;
const LEVELED = 2;

const NO_ERROR = 0;

const LONG_MAX = (1n << 63n) - 1n;

const INITIAL_BUCKETS = 1n << 16n;
const MAX_LOAD = 20n;

const getFingerprintDistance = (fingerprints: bigint[], buckets: bigint) => {
  // Deviation from TLC: MemFPIntSet#checkFPs sign-extends each fingerprint's low word over its high word, so it measures two fingerprints with negative low words by their low words alone, and divides by zero when they share one.
  const values = fingerprints.map((fingerprint) => BigInt.asIntN(64, fingerprint));
  const sorted = values.toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const gaps = sorted
    .slice(1)
    .map((value, index) => value - sorted[index])
    .filter((gap) => gap <= LONG_MAX);
  const ranges = new Map<bigint, { min: bigint; max: bigint }>();
  for (let index = 0; index < fingerprints.length; index++) {
    const fingerprint = fingerprints[index];

    const bucket = fingerprint & (buckets - 1n);
    const range = ranges.get(bucket);
    const value = values[index];
    if (!range) {
      ranges.set(bucket, { min: value, max: value });
      continue;
    }
    range.min = value < range.min ? value : range.min;
    range.max = value > range.max ? value : range.max;
  }
  const wraps = [...ranges.values()]
    .map((range) => range.max - range.min)
    .filter((difference) => difference > LONG_MAX)
    // Deviation from TLC: MemFPIntSet#checkFPs takes Math.abs(Long.MIN_VALUE) for two fingerprints in a bucket that differ by 2^63, and prints a negative probability.
    .map((difference) => (1n << 64n) - difference);
  return [...gaps, ...wraps].reduce((min, gap) => (gap < min ? gap : min), LONG_MAX);
};

const getUnexpectedMessage = (cause: string, error: TlaEvaluationError) => {
  const exception = isEvalException(error)
    ? "tlc2.tool.EvalException"
    : "java.lang.RuntimeException";
  return cause === ""
    ? getUnexpectedException(exception)
    : `TLC threw an unexpected exception.\nThis was probably caused by an error in the spec or model.\nThe error occurred when TLC was ${cause}.\nThe exception was a ${exception}\n: `;
};

// Deviation from TLC: DFIDWorker picks the next initial state and successor with an unseeded generator, so tla-ts picks the first one.
export const checkDepthFirst = (options: DepthFirstOptions): number => {
  const output = options.onOutput;
  const isTool = options.isTool ?? false;
  const isContinued = options.isContinued ?? false;
  const getShownName = (name: string) => options.shownNames?.get(name) ?? name;
  const prepared = prepareSearch(options, getCheckerConfigStrings(options.seed ?? 0n));
  const config = prepared.config;
  const environment = prepared.environment;
  const runtime = environment.runtime;
  const search = prepared.search;
  const description = prepared.getDescription();
  const message = (code: number, text: string, toolText = text, isError = true) =>
    output({ kind: "message", code, isError, message: text, toolMessage: toolText });
  const temporalProperties = search.properties.liveness;
  if (temporalProperties.length > 0) {
    options.onProgress?.({
      kind: "liveness-initializing",
      isSymmetric: config.symmetry !== undefined,
      isConstrained: search.isConstrained,
    });
    const branches = withLivenessExitCode(() =>
      withUnexpectedException(() =>
        createLivenessChecker(
          temporalProperties,
          search.spec.temporals,
          environment,
          { getFingerprint: () => 0, getLevel: () => 0, forEachActionSuccessors: () => {} },
          // TLC opens the liveness dump, which it never closes, before it refuses to check liveness.
          options.dump?.dot
            ? createLivenessDump(options.dump, options.writeFile, options.version).createWriter
            : undefined,
        ),
      ),
    )?.branches;
    if (branches) options.onProgress?.({ kind: "liveness-prepared", branches });
  }
  if ((options.workers ?? 1) !== 1) {
    message(
      MESSAGE_CODE.general,
      "Depth-First Iterative Deepening mode does not support multiple workers (https://github.com/tlaplus/tlaplus/issues/548).  Please run TLC with a single worker.",
    );
    return EXIT_STATUS.error;
  }
  if (temporalProperties.length > 0) {
    message(
      MESSAGE_CODE.general,
      "Depth-First Iterative Deepening mode does not support checking liveness properties (https://github.com/tlaplus/tlaplus/issues/548).  Please check liveness properties in Breadth-First-Search mode.",
    );
    return EXIT_STATUS.error;
  }
  const stateWriter =
    options.dump && createStateWriter(options.dump, options.writeFile, options.version);
  // Deviation from TLC: it returns without closing the writer after a failed assumption or initial state, which loses what it buffered.
  const closeDump = (status: number) => {
    stateWriter?.close();
    return status;
  };
  runtime.generatedStates = -1;
  runtime.distinctStates = -1;
  runtime.initialStates = -1;
  runtime.queueSize = -1;
  runtime.diameter = -1;
  runtime.isStarted = true;
  const assumptionStatus = reportAssumptionViolation(
    prepared.specification.assumptions,
    environment,
    message,
  );
  if (assumptionStatus !== undefined) return closeDump(assumptionStatus);

  const nextActions = description.actions;
  const coverage = environment.coverage;
  const covered = coverage && addActionCoverage(coverage, environment, description);
  // Deviation from TLC: TLCExt#pickSuccessor casts the DFID checker to ModelChecker and fails, so tla-ts asks as model checking does.
  runtime.getSuccessorAction = (state, next) =>
    nextActions.find(
      (action) =>
        findMatchingSuccessor(
          action.expression,
          state,
          environment,
          (successor) => successor.state.every((value, index) => isSameValue(value, next[index])),
          action.scope,
        ) !== undefined,
    );
  const statuses = new Map<bigint, number>();
  const fingerprintSet = { level: 1, leveled: 0, buckets: INITIAL_BUCKETS };
  const setStatus = (fingerprint: bigint, status: number) => {
    const old = statuses.get(fingerprint);
    if (old !== undefined) {
      statuses.set(fingerprint, old | status);
      return old;
    }
    if (BigInt(statuses.size) >= fingerprintSet.buckets * MAX_LOAD) fingerprintSet.buckets *= 2n;
    statuses.set(fingerprint, (fingerprintSet.level << 2) | fingerprintSet.leveled | status);
    return 0;
  };
  const getStatus = (fingerprint: bigint) => statuses.get(fingerprint) ?? 0;
  const isCompleted = (status: number) =>
    (status & LEVELED) === fingerprintSet.leveled || (status & DONE) === DONE;
  const isLeafStatus = (status: number) => status === 0 || status >>> 2 === fingerprintSet.level;

  let generatedCount = 0;
  const checker: CheckerState = {
    isDone: false,
    errorCode: NO_ERROR,
    continuedCode: NO_ERROR,
    isKeepingCallStack: false,
    errorEntry: undefined,
    stopCode: "searching",
    isMoreLevel: false,
  };
  const setErrorState = (entry: StateEntry, isKeepingCallStack: boolean, code: number) => {
    if (!isContinued && checker.isDone) return false;
    checker.errorEntry = entry;
    checker.errorCode = code;
    checker.isDone = true;
    checker.isKeepingCallStack = isKeepingCallStack;
    checker.stopCode = "error";
    return true;
  };
  const toRecord = search.toRecord;
  const printSummary = () => {
    const report = nextActions.length > 0 ? prepared.getCoverage() : undefined;
    if (report) output({ kind: "coverage", coverage: report });
    const counts = `${generatedCount} states generated, ${statuses.size} distinct states found`;
    if (isTool) {
      message(
        MESSAGE_CODE.depthFirstProgress,
        `Progress: ${counts}.`,
        `Progress(-1) at ${formatTlcDate(new Date())}: ${counts}, -1 states left on queue.`,
        false,
      );
    }
    message(MESSAGE_CODE.depthFirstStats, `${counts}.`, undefined, false);
  };
  const reportSuccess = () =>
    output({
      kind: "success",
      optimistic: getOptimisticProbability(statuses.size, generatedCount),
      actual:
        statuses.size === 0 && generatedCount === 0
          ? 0
          : getActualProbability(
              getFingerprintDistance([...statuses.keys()], fingerprintSet.buckets),
            ),
    });
  let evaluatedState: Value[] | undefined;
  let evaluatedLevel = 0;
  let checkedSuccessor: Value[] | undefined;
  const getStateLevel = (state: (Value | undefined)[]) =>
    state === evaluatedState
      ? evaluatedLevel
      : state === checkedSuccessor
        ? evaluatedLevel + 1
        : undefined;
  let currentState: Value[] | undefined;
  runtime.getLevel = (state) => getStateLevel(state) ?? 0;
  runtime.getCurrentState = () => currentState;

  const initialEntries: StateEntry[] = [];
  let errorState: Value[] | undefined;
  const computeInitialStates = (): number => {
    const generated = collectInitialStates(search.spec, environment, covered?.inits);
    generatedCount = generated.length;
    for (const state of generated) {
      if (!isComplete(state)) {
        message(
          MESSAGE_CODE.initialStateIncomplete,
          `State is not completely specified by the initial predicate:\n${formatInitialState(toRecord(state))}`,
        );
        return MESSAGE_CODE.initialStateIncomplete;
      }
      errorState = state;
      evaluatedState = state;
      evaluatedLevel = 1;
      const isInModel = search.satisfiesConstraints(state);
      if (isInModel) search.trackStatePossible(state);
      const fingerprint = isInModel ? runtime.getFingerprint(state) : 0n;
      const status = isInModel ? setStatus(fingerprint, 0) : 0;
      if (status !== 0) continue;
      if (isInModel) {
        initialEntries.push({ state, fingerprint, level: 1 });
        stateWriter?.writeInitialState(search.getGraphState(state, fingerprint, 1));
      }
      const alias = () =>
        config.alias === undefined
          ? search.toRecord(state)
          : search.evaluateAlias(config.alias, state, state);
      const reportInvariant = (name: string) =>
        message(
          MESSAGE_CODE.invariantViolatedInitial,
          `Invariant ${getShownName(name)} is violated by the initial state:\n${formatInitialState(alias())}`,
        );
      if (isContinued) {
        search.forEachViolatedInvariant(state, (invariant) => {
          reportInvariant(invariant.name);
          checker.continuedCode = MESSAGE_CODE.invariantViolatedInitial;
        });
      }
      const violated = isContinued ? undefined : search.findViolatedInvariant(state);
      if (violated) {
        reportInvariant(violated.name);
        return MESSAGE_CODE.invariantViolatedInitial;
      }
      const predicate = search.findFailedInitialPredicate(state);
      if (predicate) {
        message(
          MESSAGE_CODE.propertyViolatedInitial,
          `Property ${getShownName(predicate.name)} is violated by the initial state:\n${formatInitialState(alias())}`,
        );
        return MESSAGE_CODE.propertyViolatedInitial;
      }
    }
    return NO_ERROR;
  };

  let actionSuccessors: Value[][] = [];
  let incompleteSuccessor: State | undefined;
  let actionSuccessorCount = 0;
  const addActionSuccessor = (successor: Value[]) => {
    actionSuccessorCount++;
    if (incompleteSuccessor) return false;
    if (actionSuccessors.length === getSetBound()) throw new TlaTooManyStatesError();
    actionSuccessors.push(successor);
    return false;
  };
  const visitActionSuccessor = (successor: Successor) => addActionSuccessor(successor.state);
  const addIncompleteSuccessor = (partial: State) => {
    actionSuccessorCount++;
    incompleteSuccessor ??= [...partial];
    return true;
  };
  // TLC's Tool#getNextStates generates every successor of the action before DFIDWorker finds an incomplete one.
  const getActionSuccessors = (index: number, state: Value[]) => {
    const action = nextActions[index];
    const coveredAction = covered?.actions[index];
    actionSuccessors = [];
    incompleteSuccessor = undefined;
    actionSuccessorCount = 0;
    if (coverage && coveredAction) {
      walkSuccessors(
        coveredAction,
        coveredAction.node,
        state,
        environment,
        addActionSuccessor,
        addIncompleteSuccessor,
      );
      coverage.primary[coveredAction.node] += actionSuccessorCount;
    } else {
      forEachSuccessor(
        action.expression,
        state,
        environment,
        visitActionSuccessor,
        action.scope,
        undefined,
        undefined,
        addIncompleteSuccessor,
      );
    }
    return {
      successors: actionSuccessors,
      incomplete: incompleteSuccessor,
      count: actionSuccessorCount,
    };
  };

  const findCheckFailure = (state: Value[], successor: Value[], isNew: boolean) => {
    try {
      const invariant = isNew ? search.findViolatedInvariant(successor, "unchecked") : undefined;
      if (invariant) {
        return {
          code: MESSAGE_CODE.invariantViolatedBehavior,
          text: `Invariant ${getShownName(invariant.name)} is violated.`,
          isViolated: true,
        };
      }
      const property = search.findViolatedActionProperty(state, successor);
      return (
        property && {
          code: MESSAGE_CODE.actionPropertyViolatedBehavior,
          text: `Action property ${getShownName(property.name)} is violated.`,
          isViolated: true,
        }
      );
    } catch (error) {
      if (!(error instanceof TlaHeadedError)) throw error;
      return {
        code: getFailureMessage(error, true).code,
        text: error.message.slice(0, error.message.indexOf("\n")),
        isViolated: false,
      };
    }
  };
  const stack: StateEntry[] = [];
  const successorStack: StateEntry[][] = [];
  // Deviation from TLC: DFIDModelChecker sets no current state, so TLCExt#getTrace throws a NullPointerException past an initial state.
  runtime.getBehavior = (state) => [
    ...stack.slice(0, (getStateLevel(state) ?? 1) - 1).map((entry) => entry.state),
    state,
  ];
  const printTrace = (
    code: number,
    text: string,
    toolText: string,
    depth: number,
    successor: (Value | undefined)[] | undefined,
  ) => {
    message(code, text, toolText);
    message(MESSAGE_CODE.behaviorUpToThisPoint, "The behavior up to this point is:");
    const states = [
      ...stack.slice(0, depth + 1).map((entry) => entry.state),
      ...(successor ? [successor] : []),
    ];
    const records = states.map(toRecord);
    const isInvariant =
      options.version !== "1.7.4" && code === MESSAGE_CODE.invariantViolatedBehavior;
    const printed: string[] = [];
    try {
      for (let index = 0; index < records.length; index++) {
        const record = records[index];
        printed.push(
          isInvariant
            ? formatFingerprintedState(
                record,
                options.isDiffTrace ? records[index - 1] : undefined,
                Object.values(record),
                index + 1,
              )
            : formatState(record, undefined, index + 1),
        );
      }
    } catch (error) {
      // TLC's DFIDWorker drops an exception it raises printing a trace, since its error state is already set.
      if (!isTraceStateFailure(error)) throw error;
    }
    output({ kind: "behavior", states: printed, isInvariant });
    const traceSpec = isInvariant
      ? prepared.getTraceSpec?.(records.map(formatTraceSpecState), undefined)
      : undefined;
    if (traceSpec !== undefined) output({ kind: "trace-spec", text: traceSpec });
  };
  const expandState = (depth: number, isLeaf: boolean, successors: StateEntry[]) => {
    const entry = stack[depth];
    const state = entry.state;
    evaluatedState = state;
    evaluatedLevel = entry.level;
    const source = stateWriter && search.getGraphState(state, entry.fingerprint, depth + 1);
    let isDeadlocked = true;
    let isAllDone = true;
    let isNoLeaf = true;
    let processedSuccessor: (Value | undefined)[] | undefined;
    const report = (code: number, text: string, isKeepingCallStack: boolean) => {
      if (setErrorState(entry, isKeepingCallStack, code)) {
        printTrace(code, text, text, depth, processedSuccessor);
      }
      return isNoLeaf;
    };
    currentState = state;
    try {
      for (let index = 0; index < nextActions.length; index++) {
        const action = nextActions[index];
        const next = getActionSuccessors(index, state);
        const incomplete = next.incomplete;
        generatedCount += next.count;
        isDeadlocked &&= next.count === 0;
        for (const successor of next.successors) {
          processedSuccessor = successor;
          checkedSuccessor = successor;
          const isStateInModel = search.satisfiesConstraints(successor, state);
          if (isStateInModel) search.trackStatePossible(successor);
          const isInModel = isStateInModel && search.satisfiesActionConstraints(state, successor);
          if (isInModel) search.trackActionPossible(state, successor);
          const fingerprint = isInModel ? runtime.getFingerprint(successor) : 0n;
          const status = isInModel ? setStatus(fingerprint, 0) : 0;
          if (isInModel) {
            isAllDone &&= (status & DONE) === DONE;
            isNoLeaf &&= !isLeafStatus(status);
            if (source) {
              stateWriter?.writeUnlabeledSuccessor(
                source,
                search.getGraphState(successor, fingerprint, depth + 2),
                status !== 0,
              );
            }
            if (!isCompleted(status)) {
              if (successors.length === getSetBound()) throw new TlaTooManyStatesError();
              successors.push({ state: successor, fingerprint, level: depth + 2 });
            }
          }
          const failure = findCheckFailure(state, successor, status === 0);
          if (failure?.isViolated && isContinued) {
            printTrace(failure.code, failure.text, failure.text, depth, successor);
            checker.continuedCode = failure.code;
            continue;
          }
          if (failure) return report(failure.code, failure.text, !failure.isViolated);
        }
        if (incomplete) {
          processedSuccessor = incomplete;
          return report(
            MESSAGE_CODE.incompleteSuccessor,
            getIncompleteSuccessorMessage(
              getUnassignedVariables(incomplete, environment.variables),
              action.name,
              nextActions.length,
              options.version,
            ),
            false,
          );
        }
        processedSuccessor = undefined;
      }
      if (isDeadlocked && config.checkDeadlock) {
        return report(MESSAGE_CODE.deadlockReached, "Deadlock reached.", false);
      }
      if (isAllDone || (isLeaf && isNoLeaf)) setStatus(entry.fingerprint, DONE);
      return isNoLeaf;
    } catch (error) {
      const failure = isStackOverflow(error) ? new TlaStackOverflowError() : error;
      if (!(failure instanceof TlaEvaluationError)) throw error;
      const isOverflow = failure instanceof TlaStackOverflowError;
      if (
        setErrorState(
          entry,
          !isOverflow,
          isOverflow ? MESSAGE_CODE.stackOverflow : MESSAGE_CODE.general,
        )
      ) {
        const unexpected = getUnexpectedMessage("computing the set of next states", failure);
        printTrace(
          isOverflow ? MESSAGE_CODE.stackOverflow : MESSAGE_CODE.general,
          isOverflow ? failure.message : `${unexpected}${failure.message}`,
          isOverflow
            ? failure.message
            : `${unexpected}${formatNestedMessage(failure.message, true)}`,
          depth,
          processedSuccessor,
        );
      }
      throw failure;
    }
  };
  const hasNext = (successors: StateEntry[], level: number) => {
    while (successors.length > 0) {
      const status = getStatus(successors[0].fingerprint);
      if (!isCompleted(status) && level < status >>> 2) return true;
      successors[0] = successors[successors.length - 1];
      successors.pop();
    }
    return false;
  };
  const searchLevel = (toLevel: number) => {
    const initials = [...initialEntries];
    checker.stopCode = "searching";
    checker.isMoreLevel = false;
    let stackLevel = 0;
    try {
      while (checker.stopCode === "searching") {
        while (initials.length > 0 && isCompleted(getStatus(initials[0].fingerprint))) {
          initials[0] = initials[initials.length - 1];
          initials.pop();
        }
        if (initials.length === 0) {
          checker.stopCode = "done";
          return;
        }
        stack[0] = initials[0];
        successorStack[0] = [];
        // Deviation from TLC: DFIDWorker#run expands the next initial state at the last one's curLevel, so its trace repeats the initial state or stops at it before the state that breaks an invariant.
        stackLevel = 0;
        const isInitialLeaf = toLevel < 2;
        const isInitialNoLeaf = expandState(0, isInitialLeaf, successorStack[0]);
        checker.isMoreLevel ||= !isInitialNoLeaf;
        stackLevel = 1;
        while (!isInitialLeaf) {
          if (!hasNext(successorStack[stackLevel - 1], stackLevel)) {
            const entry = stack[stackLevel - 1];
            statuses.set(
              entry.fingerprint,
              (getStatus(entry.fingerprint) & ~LEVELED) | fingerprintSet.leveled,
            );
            if (stackLevel === 1) break;
            stackLevel--;
            continue;
          }
          stack[stackLevel] = successorStack[stackLevel - 1][0];
          successorStack[stackLevel] = [];
          const isLeaf = stackLevel >= toLevel - 1;
          const isNoLeaf = expandState(stackLevel, isLeaf, successorStack[stackLevel]);
          checker.isMoreLevel ||= !isNoLeaf;
          stackLevel++;
          if (isLeaf) break;
        }
      }
    } catch (error) {
      if (!(error instanceof TlaEvaluationError)) throw error;
      checker.stopCode = "error";
      if (!setErrorState(stack[stackLevel], true, MESSAGE_CODE.general)) return;
      if (error instanceof TlaStackOverflowError) {
        // Deviation from TLC: MP#ECGeneralMsg follows the StackOverflowError's name with its Java stack trace, which tla-ts leaves out.
        message(MESSAGE_CODE.general, UNEXPECTED_STACK_OVERFLOW);
        return;
      }
      const unexpected = getUnexpectedMessage("", error);
      message(
        MESSAGE_CODE.general,
        `${unexpected}${error.message}`,
        `${unexpected}${formatNestedMessage(error.message, true)}`,
      );
    }
  };
  const replayExpansion = (entry: StateEntry) => {
    const tracing = createTracingEnvironment(environment);
    const level = entry.level;
    evaluatedState = entry.state;
    evaluatedLevel = level;
    const source = stateWriter && search.getGraphState(entry.state, entry.fingerprint, level);
    let isViolated = false;
    try {
      const isPassed = (covered?.actions ?? nextActions).every((action) => {
        if (isLiteralAction(action)) return true;
        const successors = getReplayedSuccessors(action, entry.state, tracing);
        generatedCount += successors.length;
        return successors.every((successor) =>
          search.checkReplayedSuccessor(
            entry.state,
            successor,
            tracing,
            () => {
              const fingerprint = runtime.getFingerprint(successor);
              const isNew = setStatus(fingerprint, 0) === 0;
              if (source) {
                stateWriter?.writeUnlabeledSuccessor(
                  source,
                  search.getGraphState(successor, fingerprint, level + 1),
                  !isNew,
                );
              }
              return isNew;
            },
            () => {
              isViolated = true;
              return false;
            },
          ),
        );
      });
      // TLC's printTrace throws a ClassCastException on the main thread, which its invariant and action-property catches swallow without -continue, so a violation ends the replay with no nested expressions.
      if (isPassed || (isViolated && !isContinued)) return;
    } catch (error) {
      if (isStackOverflow(error)) {
        output({ kind: "nested-expressions", callStack: [] });
        return;
      }
      if (!(error instanceof TlaEvaluationError)) throw error;
    }
    output({ kind: "nested-expressions", callStack: tracing.callStack?.expressions ?? [] });
  };

  const finish = (code: number) => {
    printSummary();
    const status = [code, checker.errorCode, checker.continuedCode].find(
      (candidate) => candidate !== NO_ERROR,
    );
    return closeDump(status === undefined ? EXIT_STATUS.success : getMessageExitStatus(status));
  };
  const tryInitialStates = () => {
    try {
      return { code: computeInitialStates(), error: undefined };
    } catch (error) {
      if (error instanceof TlaOutOfMemoryError) {
        message(MESSAGE_CODE.outOfMemoryTooManyInit, TOO_MANY_INIT_MESSAGE);
        return { code: MESSAGE_CODE.outOfMemoryTooManyInit, error: undefined };
      }
      const failure = isStackOverflow(error) ? new TlaStackOverflowError() : error;
      if (!(failure instanceof TlaEvaluationError)) throw error;
      return { code: NO_ERROR, error: failure };
    }
  };
  const initialFailure = tryInitialStates();
  if (initialFailure.error) {
    const failure = initialFailure.error;
    const inner = failure instanceof TlaHeadedError ? failure.inner : failure;
    const initialState = errorState;
    const prefix = initialState ? "" : getUnexpectedMessage("computing initial states", inner);
    const suffix = initialState
      ? `\nWhile working on the initial state:\n${formatErrorState(toRecord(initialState))}`
      : "";
    message(
      initialState ? MESSAGE_CODE.initialState : MESSAGE_CODE.general,
      `${prefix}${inner.message}${suffix}`,
      // Deviation from TLC: MP#replaceString stops at a StackOverflowError's null message, so DFIDModelChecker prints %1% and %2%, where ModelChecker prints this text.
      `${prefix}${initialState && inner instanceof TlaStackOverflowError ? inner.message : formatNestedMessage(inner.message, true)}${suffix}`,
    );
    generatedCount = 0;
    initialEntries.length = 0;
    const isReplayFailed = tryInitialStates().error !== undefined;
    if (isReplayFailed) {
      message(
        MESSAGE_CODE.nestedExpression,
        `The error occurred when TLC was evaluating the nested\nexpressions at the following positions:\ntlc2.tool.impl.FastTool@${(Number(BigInt.asUintN(28, getTlcFingerprint([typeof options.source === "string" ? options.source : options.source.name]))) | 0x1000_0000).toString(16)}`,
      );
    }
    printSummary();
    // Deviation from TLC: DFIDModelChecker#modelCheck keeps NO_ERROR when its replay of the initial states doesn't fail again, so it exits with 0 after an error.
    return closeDump(isReplayFailed ? EXIT_STATUS.specEvaluationFailure : getErrorExitCode(inner));
  }
  if (initialFailure.code !== NO_ERROR) {
    return closeDump(getMessageExitStatus(initialFailure.code));
  }
  message(
    MESSAGE_CODE.depthFirstInitGenerated,
    `Finished computing initial states: ${generatedCount} states generated, with ${initialEntries.length} of them distinct.`,
    undefined,
    false,
  );
  if (nextActions.length === 0) {
    reportSuccess();
    return finish(NO_ERROR);
  }
  // TLC replays an error on its main thread, whose generator for random values goes on from the initial states.
  const mainRandom = runtime.getRandom();
  let isTerminated = false;
  let isSucceeded = false;
  let levelCode: number = MESSAGE_CODE.general;
  for (let level = 2; level <= options.maxDepth; level++) {
    if (isTerminated) {
      const errorEntry = checker.errorEntry;
      if (!errorEntry && checker.continuedCode === NO_ERROR) {
        levelCode = NO_ERROR;
        isSucceeded = true;
      }
      if (errorEntry && checker.isKeepingCallStack) {
        runtime.getRandom = () => mainRandom;
        // Deviation from TLC: DFIDModelChecker#printTrace throws a ClassCastException on the main thread after setErrState records a failure the replay finds, so TLC exits with the status of a failure it never reports, or 255 under -continue.
        replayExpansion(errorEntry);
      }
      break;
    }
    message(
      MESSAGE_CODE.depthFirstLevel,
      `Starting level ${level}: ${generatedCount} states generated, ${statuses.size} distinct states found.`,
      undefined,
      false,
    );
    fingerprintSet.level++;
    fingerprintSet.leveled = LEVELED - fingerprintSet.leveled;
    // TLC starts a new DFIDWorker thread for each level, whose generator for random values starts over from the seed.
    const random = createJavaRandom(runtime.seed);
    runtime.getRandom = () => random;
    searchLevel(level);
    checker.isDone = false;
    levelCode = checker.isKeepingCallStack ? NO_ERROR : checker.errorCode;
    if (levelCode !== NO_ERROR) return finish(levelCode);
    isTerminated = checker.stopCode === "error" || !checker.isMoreLevel;
  }
  // Deviation from TLC: DFIDModelChecker checks no postconditions, and _Track throws a NullPointerException at a DFIDWorker it hasn't created, so TLC reports no POSTCONDITION or _POSSIBLE under -dfid.
  if (!checker.errorEntry) {
    try {
      const postcondition = reportPostconditionViolation(
        search,
        options.onPrint ?? console.log,
        message,
      );
      if (postcondition) return finish(postcondition.code);
    } catch (error) {
      if (isVirtualMachineError(error)) printSummary();
      throw error;
    }
  }
  if (isSucceeded) reportSuccess();
  return finish(levelCode);
};
