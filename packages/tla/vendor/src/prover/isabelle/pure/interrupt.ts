import { TlaIsabelleError } from "../../../errors";

export interface Limits {
  readonly deadline: number;
  readonly signal?: AbortSignal;
  checks?: number;
}

export const checkInterrupt = (limits: Limits) => {
  if (limits.signal?.aborted === true) throw new TlaIsabelleError("Interrupt", "Interrupt");
  const deadline = limits.deadline;
  if (deadline === Infinity) return;
  const checks = limits.checks ?? 0;
  limits.checks = checks + 1;
  if ((checks & 255) === 0 && Date.now() > deadline) {
    throw new TlaIsabelleError("Interrupt", "Interrupt");
  }
};
