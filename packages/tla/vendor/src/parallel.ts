import type { Expression } from "./ast";
import { isAcceptedCompiledSpec } from "./compile";
import {
  checkSequentially,
  type Clock,
  PERIODIC_START,
  PROGRESS_INTERVAL,
  type CheckOptions,
  type CheckProgress,
  type CheckResult,
  type InitialStates,
  type SearchStatistics,
} from "./check";
import type { ModelConfig } from "./config";
import { TlaEvalSourceError, TlaEvaluationError } from "./errors";
import type { RuntimeInvariant } from "./environment";
import {
  createSharedFingerprints,
  getSharedFingerprintBuffers,
  growSharedFingerprints,
  insertSharedFingerprint,
  isSharedFingerprintsFull,
  writeStateFingerprint,
  type SharedFingerprintBuffers,
} from "./fingerprints";
import {
  type CliSettings,
  createCheckEnvironment,
  createSearch,
  findAssumptionViolation,
  getModelConfig,
  reportInitialStatesProgress,
  reportStartup,
} from "./search";
import { getSpecDescription } from "./spec-description";
import { forEachInitialState } from "./successors";
import { getFingerprintDistance, OUT_DEGREE_BUCKETS } from "./tlc/summary";
import type { EncodedStates, StateEncoder } from "./transfer";
import { createCanonicalizer, getUnorderedString, type Value } from "./values";
import { spawnWorkers } from "./worker";
import { getCheckerConfigStrings } from "./tlc/tlc-operators";

export const WORKER_INT_STRIDE = 32;
export const WORKER_COUNT_STRIDE = 16;

export interface StartMessage extends Pick<
  CheckOptions,
  | "source"
  | "isTool"
  | "traceSpec"
  | "isWarningEnabled"
  | "version"
  | "fingerprintPolynomial"
  | "maxSetSize"
  | "isLazyValueExpanded"
  | "seed"
> {
  type: "start";
  config: ModelConfig;
  runtimeInvariants: RuntimeInvariant[];
  modules: [string, string | undefined][];
  classes: [string, Uint8Array | undefined][];
  index: number;
  ports: (MessagePort | undefined)[];
  frontier: EncodedStates;
  fingerprints: SharedFingerprintBuffers;
  requests: Int32Array;
  remaining: Int32Array;
  counts: BigInt64Array;
  hasNatives: boolean;
}

interface LevelMessage {
  type: "level";
  generated: number;
  added: number;
  outDegrees: number[];
  fingerprints: BigInt64Array;
}

interface AbortMessage {
  type: "abort";
  string?: string;
}

export type WorkerMessage = { type: "ready" } | AbortMessage | { type: "paused" } | LevelMessage;

export type CoordinatorMessage =
  | { type: "level" }
  | { type: "resize"; fingerprints: SharedFingerprintBuffers };

interface LevelStatistics extends SearchStatistics {
  initialStates: InitialStates | undefined;
  outDegrees: number[];
}

interface Attempt {
  onPrint: (text: string) => void;
  onProgress: (progress: CheckProgress) => void;
}

/** Model checks a spec as TLC does. It runs one check at a time, so a callback must not start another check. */
export const check = (options: CheckOptions & CliSettings): Promise<CheckResult> =>
  // TLC times its periodic work in whole milliseconds of wall time, from System.currentTimeMillis().
  checkWithClock(options, Date);

export const checkWithClock = async (
  options: CheckOptions & CliSettings,
  clock: Clock,
): Promise<CheckResult> => {
  const startedAt = clock.now();
  const print = options.onPrint ?? console.log;
  let printedCount = 0;
  const getKey = (progress: CheckProgress) =>
    [
      progress.kind,
      "name" in progress ? progress.name : "",
      "count" in progress ? progress.count : "",
      "text" in progress ? progress.text : "",
    ].join(" ");
  const reported = new Map<string, number>();
  let reportedStatistics: SearchStatistics | undefined;
  const createAttempt = (hostKeys: readonly Value[]): Attempt => {
    let printCount = 0;
    const counts = new Map<string, number>();
    return {
      onPrint: (text) => {
        printCount++;
        if (printCount <= printedCount || hostKeys.length > 0) return;
        printedCount = printCount;
        print(text);
      },
      onProgress: (progress) => {
        if (hostKeys.length > 0) return;
        if (progress.kind === "progress") {
          const statistics = progress.statistics;
          if (
            reportedStatistics &&
            (statistics.generatedStates < reportedStatistics.generatedStates ||
              statistics.distinctStates < reportedStatistics.distinctStates)
          ) {
            return;
          }
          reportedStatistics = statistics;
        } else {
          const key = getKey(progress);
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          if (count <= (reported.get(key) ?? 0)) return;
          reported.set(key, count);
        }
        options.onProgress?.(progress);
      },
    };
  };
  const transfer = (options.workers ?? 1) < 2 ? undefined : await import("./transfer");
  const checkAttempt = (attemptOptions: CheckOptions & CliSettings, hostKeys: readonly Value[]) => {
    const config = getModelConfig(attemptOptions);
    const fallBack = (createdString?: string) => {
      if (createdString !== undefined) {
        attemptOptions.onProgress?.({ kind: "sequential-fallback", string: createdString });
      }
      return checkSequentially(
        { ...attemptOptions, config, ...createAttempt(hostKeys) },
        startedAt,
        clock,
        { isTypedTierSkipped: true },
      );
    };
    const isSequential =
      transfer === undefined ||
      typeof SharedArrayBuffer !== "function" ||
      attemptOptions.dump !== undefined ||
      attemptOptions.stateGraph !== undefined ||
      attemptOptions.coverage !== undefined ||
      attemptOptions.maxStoredValues !== undefined ||
      attemptOptions.isContinued === true ||
      attemptOptions.getWorkerProgram !== undefined ||
      config.view !== undefined ||
      config.periodic !== undefined ||
      config.postconditions.length > 0 ||
      config.possible.length > 0 ||
      (attemptOptions.moduleOperators?.length ?? 0) > 0;
    if (isSequential)
      return checkSequentially(
        { ...attemptOptions, config, ...createAttempt(hostKeys) },
        startedAt,
        clock,
      );
    return checkSequentially(
      { ...attemptOptions, config, ...createAttempt(hostKeys) },
      startedAt,
      clock,
      {
        checkInParallel: (search, description) =>
          search.spec.init === undefined ||
          search.spec.next === undefined ||
          search.properties.liveness.length > 0 ||
          description.isNextOverlapping ||
          search.isImpure()
            ? undefined
            : checkWithWorkers(
                config,
                attemptOptions,
                createAttempt(hostKeys),
                fallBack,
                transfer.createStateEncoder,
              ),
      },
    );
  };
  const checkLearning = async (
    attemptOptions: CheckOptions & CliSettings,
  ): Promise<CheckResult> => {
    const learnKeys = attemptOptions.learnKeys;
    if (learnKeys === undefined) return checkAttempt(attemptOptions, []);
    const hostKeys: Value[] = [];
    const answerHost = attemptOptions.answerHost;
    const natives = attemptOptions.natives;
    const isSanyAccepted =
      attemptOptions.isSanyAccepted ??
      (attemptOptions.preparedModules !== undefined &&
        (attemptOptions.moduleOperators === undefined ||
          attemptOptions.moduleOperators.length === 0) &&
        isAcceptedCompiledSpec(
          attemptOptions.preparedModules,
          attemptOptions.source,
          attemptOptions.config,
        ));
    const effectiveOptions =
      isSanyAccepted === attemptOptions.isSanyAccepted
        ? attemptOptions
        : { ...attemptOptions, isSanyAccepted };
    try {
      const result = await checkAttempt(
        answerHost === undefined || natives === undefined
          ? effectiveOptions
          : {
              ...effectiveOptions,
              natives: {
                ...natives,
                getOverrides: (name, callReplaced, definitionNames) =>
                  natives.getOverrides(name, callReplaced, definitionNames, {
                    answerHost,
                    keys: hostKeys,
                  }),
              },
            },
        hostKeys,
      );
      if (hostKeys.length === 0) return result;
    } catch (error) {
      if (error instanceof TlaEvalSourceError) {
        return checkLearning({ ...attemptOptions, ...(await learnKeys([...hostKeys, error.key])) });
      }
      if (hostKeys.length === 0) throw error;
    }
    return checkLearning({ ...attemptOptions, ...(await learnKeys(hostKeys)) });
  };
  const natives =
    options.natives === undefined && options.preparedModules !== undefined
      ? (await import("./js-tla-native")).natives
      : options.natives;
  const successorWorkers =
    options.successorWorkers === undefined && options.getWorkerProgram !== undefined
      ? (await import("./successor-workers")).successorWorkerLauncher
      : options.successorWorkers;
  return checkLearning({ ...options, natives, successorWorkers });
};

const checkWithWorkers = async (
  config: ModelConfig,
  options: CheckOptions & Pick<CliSettings, "natives">,
  attempt: Attempt,
  fallBack: (createdString?: string) => CheckResult | Promise<CheckResult>,
  createStateEncoder: () => StateEncoder,
): Promise<CheckResult> => {
  const workerCount = options.workers ?? 1;
  const report = attempt.onProgress;
  const modules = new Map<string, string | undefined>();
  const loadModule = (name: string) => {
    const source = options.loadModule?.(name);
    modules.set(name, source);
    return source;
  };
  const classes = new Map<string, Uint8Array | undefined>();
  const loadClass = (name: string) => {
    const bytes = options.loadClass?.(name);
    classes.set(name, bytes);
    return bytes;
  };
  const created = createCheckEnvironment(
    config,
    { ...options, loadModule, loadClass, moduleOperators: undefined, isStringOrderFrozen: true },
    attempt.onPrint,
  );
  const specification = created.specification;
  reportStartup(specification, config, report);
  const environment = specification.environment;
  const search = createSearch(config, environment, created, report, []);
  // Tool's constructor describes the specification before TLC creates the checker.
  getSpecDescription(
    config,
    environment,
    specification.instanceActions,
    getCheckerConfigStrings(environment.runtime.seed),
  );
  if (findAssumptionViolation(specification.assumptions, environment)) return fallBack();
  if (search.spec.init === undefined) return fallBack();

  let sharedFingerprints = createSharedFingerprints();
  const fingerprint = new Int32Array(2);
  const frontiers = Array.from({ length: workerCount }, createStateEncoder);
  const statistics: LevelStatistics = {
    generatedStates: 0,
    distinctStates: 0,
    queuedStates: 0,
    depth: 0,
    initialStates: undefined,
    outDegrees: Array.from({ length: OUT_DEGREE_BUCKETS }, () => 0),
  };
  const tlcFingerprints: BigInt64Array[] = [];
  const createSuccess = (): CheckResult => ({
    status: "success",
    violation: undefined,
    failure: undefined,
    ...statistics,
    fingerprintDistance: getFingerprintDistance(
      statistics.distinctStates,
      statistics.generatedStates,
      (visit) => {
        const fingerprints = new BigInt64Array(statistics.distinctStates);
        tlcFingerprints.reduce((offset, level) => {
          fingerprints.set(level, offset);
          return offset + level.length;
        }, 0);
        visit(fingerprints);
      },
    ),
  });
  const seedInitialStates = (init: Expression) => {
    const canonicalize = createCanonicalizer();
    const seeded: Value[][] = [];
    let isSeeded = true;
    forEachInitialState(
      init,
      environment,
      (state) => {
        reportInitialStatesProgress(statistics.generatedStates, report);
        statistics.generatedStates++;
        const isInModel = search.satisfiesConstraints(state);
        if (isInModel) {
          if (!search.isFingerprintedFirst) canonicalize(state);
          writeStateFingerprint(search.getFingerprintState(state), fingerprint);
          if (search.isFingerprintedFirst) canonicalize(state);
          if (isSharedFingerprintsFull(sharedFingerprints)) {
            sharedFingerprints = growSharedFingerprints(sharedFingerprints);
          }
          if (!insertSharedFingerprint(sharedFingerprints, fingerprint[0], fingerprint[1])) {
            return false;
          }
        }
        isSeeded =
          !search.findViolatedInvariant(state) &&
          !search.findFailedInitialPredicate(state) &&
          (!isInModel || frontiers[seeded.length % workerCount].encode(state));
        if (!isSeeded || !isInModel) return !isSeeded;
        seeded.push(state);
        statistics.distinctStates++;
        return false;
      },
      search.spec.scope,
      search.spec.initPredicates,
    );
    tlcFingerprints.push(
      BigInt64Array.from(seeded, (state) => environment.runtime.getFingerprint(state)),
    );
    return isSeeded;
  };
  report({ kind: "initial-states-started" });
  try {
    if (!seedInitialStates(search.spec.init)) return fallBack();
  } catch (error) {
    if (!(error instanceof TlaEvaluationError)) throw error;
    return fallBack();
  }
  const unorderedString = getUnorderedString();
  if (unorderedString !== undefined) return fallBack(unorderedString);
  statistics.depth = statistics.generatedStates === 0 ? 0 : 1;
  statistics.initialStates = {
    generated: statistics.generatedStates,
    distinct: statistics.distinctStates,
  };
  report({ kind: "initial-states-computed", initialStates: statistics.initialStates });
  if (statistics.distinctStates === 0) return createSuccess();
  statistics.queuedStates = statistics.distinctStates;

  const levels: LevelMessage[] = [];
  let pendingCount: number;
  let resolvePending: (abort?: AbortMessage) => void;
  let rejectPending: (error: unknown) => void;
  const onMessage = (message: WorkerMessage) => {
    if (message.type === "abort") return resolvePending(message);
    if (message.type === "level") levels.push(message);
    if (--pendingCount === 0) resolvePending();
  };
  const waitForReports = () =>
    new Promise<AbortMessage | undefined>((resolve, reject) => {
      pendingCount = workerCount - levels.length;
      resolvePending = resolve;
      rejectPending = reject;
    });
  const ready = waitForReports();
  const requests = new Int32Array(new SharedArrayBuffer(workerCount * WORKER_INT_STRIDE * 4));
  const remaining = new Int32Array(new SharedArrayBuffer(workerCount * WORKER_INT_STRIDE * 4));
  const counts = new BigInt64Array(new SharedArrayBuffer(workerCount * WORKER_COUNT_STRIDE * 8));
  const workers = await spawnWorkers(
    new URL("./parallel-worker.js", import.meta.url),
    frontiers.map(() => onMessage),
    () => onMessage({ type: "abort" }),
  );
  const reportProgress = () => {
    let generated = 0;
    let added = 0;
    let expanded = 0;
    for (let index = 0; index < counts.length; index += WORKER_COUNT_STRIDE) {
      let sequence = -1n;
      let workerGenerated = 0n;
      let workerAdded = 0n;
      let workerExpanded = 0n;
      while (sequence % 2n !== 0n || Atomics.load(counts, index) !== sequence) {
        sequence = Atomics.load(counts, index);
        workerGenerated = Atomics.load(counts, index + 1);
        workerAdded = Atomics.load(counts, index + 2);
        workerExpanded = Atomics.load(counts, index + 3);
      }
      generated += Number(workerGenerated);
      added += Number(workerAdded);
      expanded += Number(workerExpanded);
    }
    try {
      report({
        kind: "progress",
        statistics: {
          generatedStates: statistics.generatedStates + generated,
          distinctStates: statistics.distinctStates + added,
          // TLC reports progress while each worker expands a state that has left the queue.
          queuedStates: Math.max(statistics.queuedStates + added - expanded - workerCount, 0),
          depth: added > 0 ? statistics.depth + 1 : statistics.depth,
          coverage: undefined,
        },
      });
    } catch (error) {
      rejectPending(error);
      return;
    }
    progressTimer = setTimeout(reportProgress, PROGRESS_INTERVAL);
  };
  const startWorkers = () => {
    const pending = workers.map(() =>
      Array.from<MessagePort | undefined>({ length: workers.length }),
    );
    let index = 0;
    try {
      for (; index < workers.length; index++) {
        const ports = pending[index];
        for (let peer = index + 1; peer < workers.length; peer++) {
          const channel = new MessageChannel();
          ports[peer] = channel.port1;
          pending[peer][index] = channel.port2;
        }
        const frontier = frontiers[index].finish();
        const message: StartMessage = {
          type: "start",
          source: options.source,
          config,
          runtimeInvariants: specification.runtimeInvariants,
          modules: [...modules],
          classes: [...classes],
          index,
          ports,
          frontier,
          seed: options.seed,
          isTool: options.isTool,
          traceSpec: options.traceSpec,
          isWarningEnabled: options.isWarningEnabled,
          version: options.version,
          fingerprintPolynomial: options.fingerprintPolynomial,
          maxSetSize: options.maxSetSize,
          isLazyValueExpanded: options.isLazyValueExpanded,
          fingerprints: getSharedFingerprintBuffers(sharedFingerprints),
          requests,
          remaining,
          counts,
          hasNatives: options.natives !== undefined,
        };
        workers[index].postMessage(message, [
          ...ports.filter((port) => port !== undefined),
          frontier.words.buffer,
        ]);
      }
    } finally {
      for (; index < pending.length; index++) {
        for (const port of pending[index]) port?.close();
      }
    }
  };
  const send = (message: CoordinatorMessage) => {
    const replies = waitForReports();
    for (const worker of workers) worker.postMessage(message);
    return replies;
  };
  let progressTimer: ReturnType<typeof setTimeout> | undefined;
  let abort: AbortMessage | undefined;
  try {
    // HACK: TLC's first progress report can fall before any worker finishes its level.
    if (options.onProgress) progressTimer = setTimeout(reportProgress, PERIODIC_START);
    startWorkers();
    abort = await ready;
    while (!abort) {
      for (let index = 0; index < workerCount; index++) {
        Atomics.store(requests, index * WORKER_INT_STRIDE, 0);
        const countOffset = index * WORKER_COUNT_STRIDE;
        Atomics.store(counts, countOffset, 0n);
        Atomics.store(counts, countOffset + 1, 0n);
        Atomics.store(counts, countOffset + 2, 0n);
        Atomics.store(counts, countOffset + 3, 0n);
      }
      abort = await send({ type: "level" });
      while (!abort && levels.length < workerCount) {
        sharedFingerprints = growSharedFingerprints(sharedFingerprints);
        abort = await send({
          type: "resize",
          fingerprints: getSharedFingerprintBuffers(sharedFingerprints),
        });
      }
      if (abort) break;
      let added = 0;
      let generated = 0;
      for (const message of levels) {
        added += message.added;
        generated += message.generated;
        for (let degree = 0; degree < message.outDegrees.length; degree++)
          statistics.outDegrees[degree] += message.outDegrees[degree];
        tlcFingerprints.push(message.fingerprints);
      }
      levels.length = 0;
      statistics.generatedStates += generated;
      statistics.distinctStates += added;
      statistics.queuedStates = added;
      if (added === 0) break;
      statistics.depth++;
    }
  } finally {
    clearTimeout(progressTimer);
    for (const worker of workers) worker.terminate();
  }
  return abort ? fallBack(abort.string) : createSuccess();
};
