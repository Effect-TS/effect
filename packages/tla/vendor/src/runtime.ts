import { getTlcFingerprint } from "./tlc/fingerprint";
import { createJavaRandom, type JavaRandom } from "./tlc/random";
import { createFunction, createRecord, type Value } from "./values";
import type { EvalControl, State } from "./evaluate";
import type { LiveSource } from "./liveness-checker";
import type { SpecAction } from "./spec-description";
import type { TlcVersion } from "./tlc/version";

export interface ExportChecks {
  /** The startup definitions that check an export, by name, with the index of the export. */
  tables: ReadonlyMap<string, number>;
  /** Receives the index of the export whose check starts, or -1 once none runs. */
  mark: (index: number) => void;
}

export interface StateObject {
  stateObject: object;
  state: Value[];
}

interface KeptStateObject {
  searchState: Value[];
  current: StateObject | undefined;
}

export interface CheckerRuntime {
  getLevel: (state: (Value | undefined)[]) => number;
  getBehavior: (state: Value[]) => Value[][];
  getSpecification: () => Value;
  counterExample: Value | undefined;
  counterExamples: WeakSet<Value & object>;
  deferred: ((next: Value[]) => void) | undefined;
  setLivenessSource: (source: LiveSource | undefined) => void;
  getCurrentState: () => Value[] | undefined;
  getFingerprint: (state: Value[]) => bigint;
  getRandom: () => JavaRandom;
  reseedRandom: () => void;
  runWithStateObject: <Result>(stateObject: object, evaluate: () => Result) => Result;
  keepStateObject: (searchState: Value[], current: StateObject | undefined) => void;
  runWithNewRandom: <Result>(evaluate: () => Result) => Result;
  runWithStartupRandom: <Result>(evaluate: () => Result) => Result;
  runWithCurrentState: <Result>(state: Value[] | undefined, evaluate: () => Result) => Result;
  runWithEvalControl: <Result>(control: EvalControl, evaluate: () => Result) => Result;
  getSimulationValue:
    | ((key: string, state: (Value | undefined)[] | undefined) => Value | undefined)
    | undefined;
  setEveryWorkerRegister: ((key: number | string, value: Value) => void) | undefined;
  sumPossibleCounts: (() => Map<string, number>) | undefined;
  evaluateAtStartup: <Result>(evaluate: () => Result, name: string) => Result;
  pause: (() => void) | undefined;
  readLine: (() => string | undefined) | undefined;
  printPrompt: (text: string, code?: number) => void;
  printed: number;
  warn: (code: number, text: string) => void;
  hasWarned: boolean;
  isWarningEnabled: boolean;
  usedStartupRandom: boolean;
  isTool: boolean;
  hasUserFile: boolean;
  version: TlcVersion;
  seed: bigint;
  workers: number;
  maxHeapObjects: number | undefined;
  isSeen: (state: Value[]) => boolean;
  markExplored: ((state: Value[]) => void) | undefined;
  getSuccessorAction: (state: Value[], next: Value[]) => SpecAction | undefined;
  toRecord: (state: State) => Record<string, Value>;
  generatedStates: number;
  distinctStates: number;
  initialStates: number;
  queueSize: number;
  diameter: number;
  registers: Map<number, Value>;
  namedRegisters: Map<string, Value>;
  properties: Map<string, string>;
  possibleCounts: Map<string, number>;
  idleWorker: Pick<CheckerRuntime, "registers" | "namedRegisters" | "possibleCounts"> | undefined;
  isStopped: boolean;
  isStarted: boolean;
  checkDeadlock: boolean;
  startedAt: number;
  evalControl: EvalControl;
}

export const createRuntime = (shouldCheckDeadlock: boolean, seed = 0n): CheckerRuntime => {
  const startupRandom = createJavaRandom(seed);
  let workerRandom = createJavaRandom(seed);
  let seededObject: object | undefined;
  let seedState: Value[] | undefined;
  let currentObject: object | undefined;
  let kept: KeptStateObject | undefined;
  let isStartup = false;
  let isWorkerStateSet = false;
  let workerState: Value[] | undefined;
  const setSeedState = (state: Value[]) => {
    // TLC's setErrState clears the current state and printing a trace makes another current, so the search draws for that state's object, or without reseeding, until it takes its next state.
    const keptObject =
      currentObject === undefined && kept?.searchState === state ? kept : undefined;
    if (keptObject && !keptObject.current) return;
    const keptCurrent = keptObject?.current;
    // TLC's TLCStateRandom reseeds when it draws for another state object, and each state TLC rebuilds is a new object.
    const stateObject = keptCurrent?.stateObject ?? currentObject ?? state;
    if (stateObject === seededObject) return;
    seededObject = stateObject;
    seedState = keptCurrent?.state ?? state;
  };
  const runtime: CheckerRuntime = {
    getLevel: () => 0,
    getBehavior: () => [],
    getSpecification: () => createRecord([]),
    counterExample: undefined,
    counterExamples: new WeakSet(),
    deferred: undefined,
    isSeen: () => false,
    markExplored: undefined,
    getSuccessorAction: () => undefined,
    toRecord: () => ({}),
    setLivenessSource: () => {},
    getCurrentState: () => undefined,
    getFingerprint: getTlcFingerprint,
    getSimulationValue: undefined,
    setEveryWorkerRegister: undefined,
    sumPossibleCounts: undefined,
    getRandom: () => {
      if (isStartup) {
        runtime.usedStartupRandom = true;
        return startupRandom;
      }
      const state = isWorkerStateSet ? workerState : runtime.getCurrentState();
      if (state === undefined && !isWorkerStateSet) {
        runtime.usedStartupRandom = true;
        return startupRandom;
      }
      if (state !== undefined) setSeedState(state);
      if (seedState !== undefined) {
        workerRandom.setSeed(runtime.getFingerprint(seedState) ^ BigInt.asUintN(64, seed));
        seedState = undefined;
      }
      return workerRandom;
    },
    reseedRandom: () => {
      const state = isWorkerStateSet ? workerState : runtime.getCurrentState();
      if (!isStartup && state !== undefined) setSeedState(state);
    },
    runWithStateObject: (stateObject, evaluate) => {
      const outer = currentObject;
      currentObject = stateObject;
      try {
        return evaluate();
      } finally {
        currentObject = outer;
      }
    },
    keepStateObject: (searchState, current) => {
      kept = { searchState, current };
    },
    runWithNewRandom: (evaluate) => {
      const random = workerRandom;
      const seeded = seededObject;
      const pending = seedState;
      workerRandom = createJavaRandom(seed);
      seededObject = undefined;
      seedState = undefined;
      try {
        return evaluate();
      } finally {
        workerRandom = random;
        seededObject = seeded;
        seedState = pending;
      }
    },
    runWithCurrentState: (state, evaluate) => {
      const wasWorkerStateSet = isWorkerStateSet;
      const previous = workerState;
      isWorkerStateSet = true;
      workerState = state;
      try {
        return evaluate();
      } finally {
        isWorkerStateSet = wasWorkerStateSet;
        workerState = previous;
      }
    },
    runWithEvalControl: (control, evaluate) => {
      const outer = runtime.evalControl;
      runtime.evalControl = control;
      try {
        return evaluate();
      } finally {
        runtime.evalControl = outer;
      }
    },
    runWithStartupRandom: (evaluate) => {
      const wasStartup = isStartup;
      isStartup = true;
      try {
        return evaluate();
      } finally {
        isStartup = wasStartup;
      }
    },
    evaluateAtStartup: (evaluate) => runtime.runWithStartupRandom(evaluate),
    pause: undefined,
    readLine: undefined,
    printPrompt: () => {},
    printed: 0,
    warn: () => {},
    hasWarned: false,
    isWarningEnabled: true,
    usedStartupRandom: false,
    isTool: false,
    hasUserFile: false,
    version: "master",
    seed,
    workers: 1,
    maxHeapObjects: undefined,
    generatedStates: 0,
    distinctStates: 0,
    initialStates: 0,
    queueSize: 0,
    diameter: 1,
    registers: new Map(),
    namedRegisters: new Map(),
    properties: new Map(),
    possibleCounts: new Map(),
    idleWorker: undefined,
    isStopped: false,
    isStarted: false,
    checkDeadlock: shouldCheckDeadlock,
    startedAt: Date.now(),
    evalControl: "Clear",
  };
  return runtime;
};

export const EMPTY_STATE: (Value | undefined)[] = [];

export const PERIODIC_STATE: (Value | undefined)[] = [];

export const NAMED_REGISTER_PREFIX = "s:";

const POSSIBLE_REGISTER = "s:_possible";

const getCountsFunction = (counts: Map<string, number>) =>
  createFunction([...counts].map((entry): [Value, Value] => [entry[0], entry[1]]));

export const getPossibleTotals = (runtime: CheckerRuntime) =>
  runtime.sumPossibleCounts?.() ?? runtime.possibleCounts;

export const getPossibleCounts = (runtime: CheckerRuntime) =>
  getCountsFunction(getPossibleTotals(runtime));

export const getNamedRegisters = (
  worker: Pick<CheckerRuntime, "namedRegisters" | "possibleCounts">,
): Map<string, Value> =>
  worker.possibleCounts.size === 0
    ? worker.namedRegisters
    : new Map([
        ...worker.namedRegisters,
        [POSSIBLE_REGISTER, getCountsFunction(worker.possibleCounts)],
      ]);
