export interface Limits {
  deadline: number;
  signal: AbortSignal | undefined;
  checks?: number;
  isTimedOut?: boolean;
}

export const getLimitFailure = (limits: Limits) => {
  if (limits.isTimedOut === true) return "time limit";
  const deadline = limits.deadline;
  if (deadline !== Infinity) {
    const checks = limits.checks ?? 0;
    limits.checks = checks + 1;
    if ((checks & 255) === 0 && Date.now() > deadline) {
      limits.isTimedOut = true;
      return "time limit";
    }
  }
  return limits.signal?.aborted === true ? "aborted" : undefined;
};
