import { SmtParseError, TlaProverError } from "../errors";
import type { Sequent } from "../obligations/expression";
import type { Backend, DecideOptions, Decision } from "./verdict";

type SyncDecider = (text: string, options: DecideOptions) => Omit<Decision, "timeUsedMs">;
type ZenonModule = typeof import("./zenon/decide");

let smtDecider: SyncDecider | undefined;
let zenonModule: ZenonModule | undefined;
let isabelleDecider: SyncDecider | undefined;
let ptlDecider: SyncDecider | undefined;

const loadZenon = async (): Promise<ZenonModule> => {
  zenonModule ??= await import("./zenon/decide");
  return zenonModule;
};

const loadDecider = async (prover: Backend): Promise<SyncDecider> => {
  switch (prover) {
    case "smt":
    case "z3": {
      if (smtDecider === undefined) {
        const { decideSmt } = await import("./smt/solver/solver");
        smtDecider = (text, options) => {
          try {
            const verdict = decideSmt(text, options);
            return { verdict, output: `${verdict}\n` };
          } catch (error) {
            if (error instanceof SmtParseError) throw new TlaProverError(error.message, error);
            throw error;
          }
        };
      }
      return smtDecider;
    }
    case "zenon": {
      const mod = await loadZenon();
      return mod.decideZenon;
    }
    case "isabelle": {
      if (isabelleDecider === undefined) {
        const { decideIsabelle } = await import("./isabelle/decide");
        isabelleDecider = (text, options) => ({ verdict: decideIsabelle(text, options) });
      }
      return isabelleDecider;
    }
    case "ls4": {
      if (ptlDecider === undefined) {
        const { decidePtl } = await import("./ptl/decide");
        ptlDecider = (text, options) => ({ verdict: decidePtl(text, options) });
      }
      return ptlDecider;
    }
  }
};

export const decide = async (
  prover: Backend,
  text: string,
  options: DecideOptions,
): Promise<Decision> => {
  const fn = await loadDecider(prover);
  const start = performance.now();
  return { ...fn(text, options), timeUsedMs: performance.now() - start };
};

export const decideZenonDirect = async (
  sequent: Sequent,
  options: DecideOptions,
): Promise<Decision | undefined> => {
  const { decideZenonSequent } = await loadZenon();
  const start = performance.now();
  const result = decideZenonSequent(sequent, options);
  return result === undefined ? undefined : { ...result, timeUsedMs: performance.now() - start };
};
