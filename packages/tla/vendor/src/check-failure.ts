import type { Expression } from "./ast";
import type { OutputLine, TraceFailure } from "./check";
import { runUncounted, type Coverage } from "./coverage";
import {
  getErrorExitCode,
  isStackOverflow,
  TlaEvaluationError,
  TlaModuleError,
  TlaOutOfMemoryError,
  UNEXPECTED_EVAL_EXCEPTION,
  TlaSetBoundError,
} from "./errors";
import {
  createTracingEnvironment,
  getValueSources,
  type CallStack,
  type Environment,
  type TracingEnvironment,
  type FingerprintFailure,
} from "./evaluate";
import { EXIT_STATUS, getExitCode, getMessageExitStatus } from "./exit-codes";
import { getCodedMessage, getFailureMessage, isEvalException } from "./tlc/messages";
import { fingerprintValue, getFingerprintFailure, type Value } from "./values";

export const getTraceFailure = (error: TlaEvaluationError, output: OutputLine[]): TraceFailure => ({
  ...getFailureMessage(
    isEvalException(error)
      ? new TlaEvaluationError(`${UNEXPECTED_EVAL_EXCEPTION}${error.message}`)
      : error,
    true,
  ),
  output,
});

interface ReplayFailure {
  callStack: Expression[];
  fingerprint: FingerprintFailure | undefined;
  replayError?: TlaEvaluationError;
}

export interface FailureOptions {
  /** What TLC was doing: "behavior-graph" is a failed next state whose call stack comes from adding the state to the behavior graph, "liveness" a failed liveness check. */
  phase?: "initial" | "next" | "behavior-graph" | "liveness";
  initialState?: Value[];
  outDegrees?: number[];
  callStack?: Expression[];
  liveCallStack?: Expression[];
  isReplaySkipped?: boolean;
  fingerprint?: FingerprintFailure;
  replayError?: TlaEvaluationError;
  traceFailure?: TraceFailure;
}

const getInitialExitCode = (error: TlaEvaluationError) => {
  const coded = getCodedMessage(error.message);
  return (
    getExitCode(error) ??
    (coded && !isEvalException(error) ? getMessageExitStatus(coded.code) : EXIT_STATUS.error)
  );
};

const getReplayExitCode = (error: TlaEvaluationError): number => {
  const inner = error.cause;
  if (inner instanceof TlaEvaluationError) return getReplayExitCode(inner);
  return error instanceof TlaModuleError ? error.exitCode : EXIT_STATUS.specEvaluationFailure;
};

const getCodeExitCode = (error: TlaEvaluationError) =>
  getExitCode(error) ?? (error instanceof TlaModuleError ? error.exitCode : EXIT_STATUS.error);

export const getFailureExitCode = (
  error: TlaEvaluationError,
  failureOptions: FailureOptions,
  is174: boolean,
) => {
  const isReplayed =
    failureOptions.callStack !== undefined || failureOptions.isReplaySkipped === true;
  switch (failureOptions.phase) {
    case "initial":
      if (isReplayed) return EXIT_STATUS.specEvaluationFailure;
      return is174 ? EXIT_STATUS.success : getInitialExitCode(error);
    case "behavior-graph":
      return getCodeExitCode(error);
    case "liveness":
      if (failureOptions.fingerprint) return EXIT_STATUS.specEvaluationFailure;
      if (failureOptions.callStack) return getReplayExitCode(failureOptions.replayError ?? error);
      return error instanceof TlaModuleError ? error.exitCode : getErrorExitCode(error);
    default:
      if (!isReplayed && failureOptions.phase === "next" && !is174) return getCodeExitCode(error);
      if (!isReplayed) return getErrorExitCode(error);
      return failureOptions.fingerprint
        ? EXIT_STATUS.specEvaluationFailure
        : getReplayExitCode(failureOptions.replayError ?? error);
  }
};

export const getReplayFailure = (
  environment: Environment,
  replay: (tracing: TracingEnvironment) => void,
): ReplayFailure | undefined => {
  const tracing = createTracingEnvironment(environment);
  const callStack = tracing.callStack;
  try {
    replay(tracing);
    return undefined;
  } catch (error) {
    if (isStackOverflow(error)) return { callStack: [], fingerprint: undefined };
    if (error instanceof TlaOutOfMemoryError) {
      return { callStack: callStack.expressions, fingerprint: callStack.fingerprint };
    }
    if (!(error instanceof TlaEvaluationError)) return undefined;
    return {
      callStack: callStack.expressions,
      fingerprint: callStack.fingerprint,
      replayError: error,
    };
  }
};

const freezeFingerprintFailure = (
  error: TlaEvaluationError,
  receivers: Value[],
  callStack: CallStack,
) => {
  const sources = getValueSources(callStack, receivers);
  if (sources.length > 0 || error instanceof TlaSetBoundError) {
    // TLC's ModelChecker prints the frames an evaluation froze while it fingerprinted the state, in place of the fingerprint trace.
    if (!callStack.isFrozen) callStack.expressions.length = 0;
    callStack.isFrozen = true;
    if (sources.length > 0) callStack.fingerprint = { sources, reason: error.message };
  }
  return error;
};

export const traceFingerprintFailure = <Input>(
  error: TlaEvaluationError,
  fingerprint: (input: Input) => unknown,
  input: Input,
  callStack: CallStack,
  coverage: Coverage | undefined,
) => {
  const depth = callStack.expressions.length;
  const failure = runUncounted(coverage, () => getFingerprintFailure(fingerprint, input));
  callStack.expressions.length = depth;
  return freezeFingerprintFailure(error, failure?.receivers ?? [], callStack);
};

export const fingerprintReplayed = (
  fingerprintState: Value[],
  order: readonly number[],
  callStack: CallStack,
) => {
  for (const index of order) {
    const failure = getFingerprintFailure(fingerprintValue, fingerprintState[index]);
    if (failure) throw freezeFingerprintFailure(failure.error, failure.receivers, callStack);
  }
};
