import { getCompiledProgram } from "../compile";
import { TlaMethodError, TlaProverError, TlaUnsupportedError } from "../errors";
import {
  getChildren,
  getHypExpression,
  getLocusPosition,
  getLocusPrefix,
  type Expr,
  type Hyp,
  type ObligationWarning,
  type Sequent,
  type Warn,
} from "../obligations/expression";
import { formatLocus, getObligations, type PrintedObligation } from "../obligations";
import { renderDoc } from "../obligations/format";
import { formatObligation, printSequent, type PrinterOptions } from "../obligations/printer";
import { isWorkerSupported } from "../worker";
import { decide, decideZenonDirect } from "./deciders";
import { createDecidePool, type DecidePool } from "./decide-pool";
import { encodeIsabelle, encodeIsabelleTheory } from "./isabelle/encode";
import { processObligation } from "./prep/action";
import { getFingerprint, getIsabelleFingerprint } from "./prep/fingerprint";
import {
  expandDefs,
  flatten,
  isTrivial,
  normalizeExpand,
  normalizeSequent,
} from "./prep/normalize";
import { FRONTENDS, findMethods, getBudget, type Method } from "./prep/methods";
import { encodePtl } from "./ptl/encode";
import { encodeSmt } from "./smt/encode";
import type { EncodingSession, SmtEncoding } from "./smt/rewrite";
import { encodeZenon } from "./zenon/encode";
import { TLAPM_LIBRARY } from "./tlapm-library";
import { isBackend, type Backend, type Decision, type Verdict } from "./verdict";

interface ObligationBase {
  id: number;
  location: string;
  text: string;
}

export interface ProvedObligation extends ObligationBase {
  status: "proved";
  prover: string;
}

export interface TrivialObligation extends ObligationBase {
  status: "trivial";
}

export interface UnprovedObligation extends ObligationBase {
  status: "failed" | "unsupported";
  reason: string;
}

export type ProofObligation = ProvedObligation | TrivialObligation | UnprovedObligation;

export type ProofStatus = ProofObligation["status"];

export interface ProveResult {
  obligations: ProofObligation[];
  missingProofCount: number;
  omittedProofCount: number;
}

export interface ProveOptions {
  /** Compose guarded actions through one invariant. Each action must
   * establish its postcondition and leave unlisted variables unchanged. */
  protocol?: {
    finished: string;
    ensures: string;
    decreases: string;
    actions: Readonly<Record<string, {
      requires: string;
      ensures: string;
      modifies: readonly string[];
      /** This input can occur but cannot be relied on to make progress. */
      optional?: boolean;
    }>>;
  };
  /** Name the pure ranking function and exit predicate for each single-loop action. */
  loops?: Readonly<Record<string, { decreases: string; ensures: string }>>;
  source: string;
  loadModule?: (name: string) => string | undefined;
  signal?: AbortSignal;
  onObligation?: (obligation: ProofObligation) => void;
  workers?: number;
}

export type ProofAttempt =
  | {
      kind: "decided";
      method: Method;
      verdict: Verdict;
      timeUsedMs: number;
      proof?: string;
      note?: string;
      errorOutput?: string;
    }
  | { kind: "error"; method: Method }
  | { kind: "refused" | "unencoded"; method: Method; reason: string }
  // Cooper's method, which tlapm warns it no longer has.
  | { kind: "unavailable"; method: Method; warning: string; shipped: string }
  | { kind: "skipped"; method: Method; reason: string }
  | { kind: "stored"; method: Method; isLegacy: boolean; isProved: boolean; reason?: string }
  | { kind: "reused"; method: Method; isProved: boolean; reason?: string; shipped?: string };

interface ProofResult {
  obligation: ProofObligation;
  attempts: ProofAttempt[];
}

interface ProofReport extends ProofResult {
  warnings: ObligationWarning[];
}

// tlapm checks a backend's time limit only once its --wait period has passed.
const BACKEND_WAIT_MS = 3000;

const FAILING_FRONTENDS: Method["prover"][] = [
  "expandenabled",
  "expandcdot",
  "lambdify",
  "enabledaxioms",
  "levelcomparison",
];

interface MethodFailure {
  reason: string;
  isDecided: boolean;
}

interface ProveRun {
  running: Map<number, Promise<void>>;
  session: EncodingSession;
  results: Map<string, Map<string, ProofAttempt>>;
  isFingerprinted: (obligation: PrintedObligation) => boolean;
  isProving: boolean;
  isInProcess: boolean;
  isProofOmitted: boolean;
  lastByFingerprint: Map<string, number>;
  decide: DecidePool["decide"];
  settings: ProverSettings;
  incompleteCaseHyps: WeakMap<Hyp, boolean>;
}

export const TLAPM_VERSION = "b91fb6c";

interface BackendInput {
  obligation: PrintedObligation;
  sequent: Sequent;
  getShipped: () => Sequent;
  method: Method;
  session: EncodingSession;
  name: string;
  settings: ProverSettings;
  isHeaderOmitted: boolean;
  write: (text: string) => void;
}

interface Encoder {
  encode: (input: BackendInput) => void;
  suffix: string;
  isCaseNumbered?: boolean;
  getProof?: (method: Method, input: string, decision: Decision) => string;
  getNote?: (decision: Decision) => string | undefined;
}

const shipFirstOrder = (sequent: Sequent, settings: BackendSettings) => {
  const processed = processObligation(sequent);
  return settings.isFlattened ? flatten(processed) : processed;
};

const getLocation = (obligation: PrintedObligation) =>
  obligation.locus
    ? `file ${JSON.stringify(obligation.locus.file)}, ${getLocusPosition(obligation.locus)}`
    : "<unknown location>";

const encodeSmtProblem = (input: BackendInput) => {
  const shipped = input.getShipped();
  const encoding = encodeSmt(
    shipped,
    input.session,
    {
      version: TLAPM_VERSION,
      id: input.obligation.id,
      location: getLocation(input.obligation),
      logic: input.settings.smtLogic,
    },
    input.settings.smtEncoding,
    input.isHeaderOmitted,
  );
  const header = input.isHeaderOmitted
    ? ""
    : `;; Proof obligation:\n${renderDoc(printSequent(shipped)).replace(/^/gm, ";;\t")}\n`;
  input.write(
    `${header}${
      input.method.rlimit === undefined ? "" : `(set-option :rlimit ${input.method.rlimit})\n`
    }${encoding}`,
  );
};

const getSmtNote = (decision: Decision) =>
  decision.output !== undefined && /^(sat|unknown)/.test(decision.output)
    ? `\n(* SMT failed with status = ${decision.output} *)\n`
    : undefined;

const ENCODERS: Record<Backend, Encoder> = {
  smt: { encode: encodeSmtProblem, suffix: ".smt", isCaseNumbered: true, getNote: getSmtNote },
  z3: { encode: encodeSmtProblem, suffix: ".smt2", isCaseNumbered: true, getNote: getSmtNote },
  zenon: {
    encode: (input) => input.write(encodeZenon(input.obligation.id, input.getShipped())),
    suffix: ".znn",
    getProof: (_method, input, decision) =>
      `\n(* BEGIN ZENON INPUT\n;; zenon -p0 -x tla -oisar -max-time 1d\n${input}\nEND ZENON  INPUT *)\n${decision.output ?? ""}`,
  },
  isabelle: {
    encode: (input) =>
      encodeIsabelle(
        input.obligation.id,
        input.getShipped(),
        input.method.tactic ?? "auto",
        input.name,
        {
          location: getLocation(input.obligation),
          fingerprint: getIsabelleFingerprint(input.obligation.sequent),
        },
        input.write,
      ),
    suffix: ".thy",
    getProof: (method) => `using assms by ${method.tactic ?? "auto"}\n`,
  },
  ls4: { encode: (input) => input.write(encodePtl(input.sequent)), suffix: ".ls4" },
};

const getTemporaryName = () =>
  `tlapm_${Math.floor(Math.random() * 0x1000000)
    .toString(16)
    .padStart(6, "0")}`;

const hasIncompleteCase = (expression: Expr): boolean =>
  (expression.kind === "Case" && expression.other === undefined) ||
  getChildren(expression).some(hasIncompleteCase);

const isIncompleteCaseHyp = (hyp: Hyp, incompleteCaseHyps: ProveRun["incompleteCaseHyps"]) => {
  const known = incompleteCaseHyps.get(hyp);
  if (known !== undefined) return known;
  const expression = getHypExpression(hyp);
  const isIncomplete = expression !== undefined && hasIncompleteCase(expression);
  incompleteCaseHyps.set(hyp, isIncomplete);
  return isIncomplete;
};

const getModuleName = (source: string) => /-{4,}\s*MODULE\s+(\w+)/.exec(source)?.[1] ?? "Main";

const makeProofObligation = <Extra extends object>(
  obligation: PrintedObligation,
  extra: Extra,
): ObligationBase & Extra => ({
  id: obligation.id,
  location: formatLocus(obligation.locus),
  get text() {
    return obligation.text;
  },
  ...extra,
});

const getUnprovedReport = (
  obligation: PrintedObligation,
  status: "failed" | "unsupported",
  reason: string,
  attempts: ProofAttempt[] = [],
): ProofResult => ({ obligation: makeProofObligation(obligation, { status, reason }), attempts });

export const isProvedAttempt = (attempt: ProofAttempt) =>
  attempt.kind === "decided"
    ? attempt.verdict === "unsat"
    : (attempt.kind === "stored" || attempt.kind === "reused") && attempt.isProved;

export const getFailureReason = (attempt: ProofAttempt) => {
  switch (attempt.kind) {
    case "decided":
      if (attempt.verdict === "unsat") return undefined;
      return attempt.timeUsedMs >= Math.max(attempt.method.timeLimitMs, BACKEND_WAIT_MS)
        ? "timeout"
        : "false";
    case "error":
      return "false";
    case "unavailable":
      return undefined;
    default:
      return attempt.reason;
  }
};

export const formatNormalized = (
  obligation: PrintedObligation,
  attempt: ProofAttempt,
  options: PrinterOptions,
) =>
  `${formatObligation(
    attempt.kind === "reused" || FRONTENDS.has(attempt.method.prover)
      ? normalizeSequent(expandDefs(obligation.sequent, attempt.kind !== "reused"))
      : normalizeExpand(obligation),
    options,
  )}\n`;

export const encodeProofTheory = (
  name: string,
  reports: ProofReport[],
  obligations: PrintedObligation[],
  settings: BackendSettings,
) =>
  encodeIsabelleTheory(
    name,
    reports.flatMap((report, index) =>
      report.attempts.flatMap((attempt) =>
        attempt.kind === "decided" && attempt.proof
          ? [
              {
                id: report.obligation.id,
                sequent: shipFirstOrder(normalizeExpand(obligations[index]), settings),
                proof: attempt.proof,
              },
            ]
          : [],
      ),
    ),
  );

export const encodeForBackend = (
  obligation: PrintedObligation,
  prover: Backend,
  session: EncodingSession,
) => {
  const methods = findMethods(obligation);
  const method = methods.provers.find((candidate) => candidate.prover === prover) ?? {
    prover,
    timeLimitMs: Infinity,
  };
  const chunks: string[] = [];
  const sequent = normalizeExpand(obligation, methods);
  ENCODERS[prover].encode({
    obligation,
    sequent,
    getShipped: () => shipFirstOrder(sequent, DEFAULT_SETTINGS),
    method,
    session,
    name: getTemporaryName(),
    settings: DEFAULT_SETTINGS,
    isHeaderOmitted: false,
    write: (text) => chunks.push(text),
  });
  return chunks.join("");
};

const getSession = async (run: ProveRun, index: number) => {
  const earlier: Promise<void>[] = [];
  for (const [position, done] of run.running) {
    if (position >= index) break;
    earlier.push(done);
  }
  // V8 resumes Promise.all([]) a microtask earlier, before the preceding proof report.
  if (index > 0 && earlier.length === 0) earlier.push(Promise.resolve());
  await Promise.all(earlier);
  return run.session;
};

const proveWithBackends = async (
  obligation: PrintedObligation,
  index: number,
  run: ProveRun,
  signal: AbortSignal | undefined,
  onWarning: Warn,
): Promise<ProofResult> => {
  if (obligation.kind.kind === "Error")
    return getUnprovedReport(obligation, "failed", obligation.kind.message);
  const found = findMethods(obligation, run.settings.defaultMethods);
  const methods = {
    ...found,
    provers: found.provers.map((method) => ({
      ...method,
      timeLimitMs: method.timeLimitMs * run.settings.stretch,
    })),
  };
  const fingerprint = getFingerprint(obligation, methods);
  const earlier = run.lastByFingerprint.get(fingerprint.key);
  run.lastByFingerprint.set(fingerprint.key, index);
  await (earlier === undefined ? undefined : run.running.get(earlier));
  const attempts: ProofAttempt[] = [];
  const failures: MethodFailure[] = [];
  const getProvedReport = (prover: string): ProofResult => ({
    obligation: makeProofObligation(obligation, { status: "proved" as const, prover }),
    attempts,
  });
  const getPrior = (method: Method) => {
    if (!run.isFingerprinted(obligation)) {
      run.results.delete(fingerprint.key);
      if (fingerprint.failureKey) run.results.delete(fingerprint.failureKey);
    }
    const prior =
      run.results.get(fingerprint.key)?.get(method.prover) ??
      (fingerprint.failureKey
        ? run.results.get(fingerprint.failureKey)?.get(method.prover)
        : undefined);
    if (
      prior?.kind === "stored" &&
      prior.isLegacy &&
      (fingerprint.legacyResults === "none" ||
        (fingerprint.legacyResults === "failures" && prior.isProved))
    )
      return undefined;
    return prior?.method.tactic === method.tactic ? prior : undefined;
  };
  const reuse = (prior: ProofAttempt, shipped = "shipped" in prior ? prior.shipped : undefined) =>
    attempts.push({
      kind: "reused",
      method: prior.method,
      isProved: isProvedAttempt(prior),
      reason: getFailureReason(prior),
      shipped,
    });
  const record = (attempt: ProofAttempt) => {
    attempts.push(attempt);
    const key =
      fingerprint.failureKey && !isProvedAttempt(attempt)
        ? fingerprint.failureKey
        : fingerprint.key;
    run.results.set(key, (run.results.get(key) ?? new Map()).set(attempt.method.prover, attempt));
  };
  const recordEncodingFailure = (method: Method, error: TlaProverError) => {
    record({ kind: "unencoded", method, reason: error.message });
    failures.push({ reason: `${method.prover} failed: ${error.message}`, isDecided: true });
  };
  const skip = (method: Method, reason: string) => {
    attempts.push({ kind: "skipped", method, reason });
    failures.push({ reason, isDecided: false });
  };
  const firstPrior = getPrior(methods.provers[0]);
  if (firstPrior && isProvedAttempt(firstPrior)) {
    reuse(firstPrior);
    return getProvedReport(firstPrior.method.prover);
  }
  const expanded = (() => {
    try {
      return normalizeExpand(obligation, methods, onWarning);
    } catch (error) {
      if (!(error instanceof TlaProverError)) throw error;
      return error;
    }
  })();
  if (expanded instanceof TlaProverError) {
    const prover = FAILING_FRONTENDS.find((name) => methods.frontends.has(name));
    if (prover === undefined) throw expanded;
    record({
      kind: "refused",
      method: { prover, timeLimitMs: Infinity },
      reason: expanded.message,
    });
    // tlapm's Prep.ship goes on with the obligation normalize_expand left, whose goal is FALSE.
    const falsified: Sequent = {
      ...normalizeSequent(expandDefs(obligation.sequent)),
      active: { kind: "Internal", builtin: "FALSE" },
    };
    if (obligation.kind.kind === "Support" && isTrivial(falsified))
      return {
        obligation: makeProofObligation(obligation, { status: "trivial" as const }),
        attempts,
      };
    for (const method of methods.provers) {
      const prior = method === methods.provers[0] ? firstPrior : getPrior(method);
      if (prior && isProvedAttempt(prior)) {
        reuse(prior);
        return getProvedReport(method.prover);
      }
      if (prior && getBudget(prior.method) >= getBudget(method))
        reuse(
          prior,
          methods.frontends.has("expandenabled") ? `${formatObligation(falsified)}\n` : undefined,
        );
    }
    return getUnprovedReport(
      obligation,
      "failed",
      `${prover} failed: ${expanded.message}`,
      attempts,
    );
  }
  const sequent = expanded;
  if (obligation.kind.kind === "Support" && isTrivial(sequent)) {
    run.results.set(fingerprint.key, run.results.get(fingerprint.key) ?? new Map());
    return {
      obligation: makeProofObligation(obligation, { status: "trivial" as const }),
      attempts,
    };
  }
  let numberedSession: Promise<EncodingSession> | undefined;
  let shipped: Sequent | undefined;
  const getShipped = () => {
    if (shipped === undefined) shipped = shipFirstOrder(sequent, run.settings);
    return shipped;
  };
  for (const method of methods.provers) {
    const prior = getPrior(method);
    if (prior && isProvedAttempt(prior)) {
      reuse(prior);
      return getProvedReport(method.prover);
    }
    if (prior && getBudget(prior.method) >= getBudget(method)) {
      reuse(prior);
      failures.push({
        reason: `${method.prover} failed on an obligation with the same fingerprint`,
        isDecided: true,
      });
      continue;
    }
    if (!run.isProving) continue;
    if (method.prover === "trivial")
      return getUnprovedReport(obligation, "failed", "the trivial method", attempts);
    if (method.prover === "fail") {
      failures.push({ reason: "the fail method", isDecided: true });
      continue;
    }
    if (method.prover === "cooper") {
      const warning = "Cooper's method is not available any more.\n";
      record({
        kind: "unavailable",
        method,
        warning,
        shipped: `${formatObligation(shipFirstOrder(sequent, run.settings))}\n`,
      });
      failures.push({ reason: warning.trim(), isDecided: true });
      continue;
    }
    if (!isBackend(method.prover)) {
      skip(method, `tla-ts has no ${method.prover} backend`);
      continue;
    }
    try {
      const encoder = ENCODERS[method.prover];
      const timeLimitMs = Math.max(method.timeLimitMs, BACKEND_WAIT_MS);
      let decision: Decision | undefined;
      let text: string | undefined;
      if (method.prover === "zenon" && run.isInProcess && run.settings.onInput === undefined) {
        const directShipped = getShipped();
        try {
          decision = await decideZenonDirect(directShipped, { timeLimitMs, signal });
        } catch (error) {
          if (!(error instanceof TlaProverError)) throw error;
          recordEncodingFailure(method, error);
          continue;
        }
        if (decision?.verdict === "unsat" && !run.isProofOmitted) {
          text = encodeZenon(obligation.id, directShipped);
        }
      }
      if (decision === undefined) {
        const isCaseNumbered =
          encoder.isCaseNumbered &&
          (sequent.context.some((hyp) => isIncompleteCaseHyp(hyp, run.incompleteCaseHyps)) ||
            hasIncompleteCase(sequent.active));
        const session = isCaseNumbered
          ? await (numberedSession ??= getSession(run, index))
          : { caseErrors: 0 };
        const name = getTemporaryName();
        const file = `${name}${encoder.suffix}`;
        const chunks: string[] = [];
        let encodingError: unknown;
        try {
          encoder.encode({
            obligation,
            sequent,
            getShipped,
            method,
            session,
            name,
            settings: run.settings,
            isHeaderOmitted:
              run.settings.onInput === undefined && run.settings.solveSmt === undefined,
            write: (text) => chunks.push(text),
          });
        } catch (error) {
          encodingError = error;
        }
        text = chunks.join("");
        run.settings.onInput?.(file, text);
        if (encodingError instanceof TlaProverError) {
          recordEncodingFailure(method, encodingError);
          continue;
        }
        if (encodingError !== undefined) throw encodingError;
        decision =
          method.prover === "smt" && run.settings.solveSmt
            ? await run.settings.solveSmt(file, text, timeLimitMs)
            : await run.decide(method.prover, text, { timeLimitMs, signal }, index);
      }
      const isProved = decision.verdict === "unsat";
      record({
        kind: "decided",
        method,
        verdict: decision.verdict,
        timeUsedMs: decision.timeUsedMs,
        ...(isProved
          ? { proof: text === undefined ? "" : (encoder.getProof?.(method, text, decision) ?? "") }
          : decision.timeUsedMs < timeLimitMs && { note: encoder.getNote?.(decision) }),
        ...(decision.errorOutput !== undefined && { errorOutput: decision.errorOutput }),
      });
      if (isProved) return getProvedReport(method.prover);
      failures.push({ reason: `${method.prover} answered ${decision.verdict}`, isDecided: true });
    } catch (error) {
      if (error instanceof TlaProverError) {
        record({ kind: "error", method });
        failures.push({ reason: `${method.prover} failed: ${error.message}`, isDecided: true });
        continue;
      }
      if (!(error instanceof TlaUnsupportedError)) throw error;
      skip(method, `${method.prover} can't encode ${error.message}`);
    }
  }
  return getUnprovedReport(
    obligation,
    failures.some((failure) => failure.isDecided) ? "failed" : "unsupported",
    failures.map((failure) => failure.reason).join(", "),
    attempts,
  );
};

const getErrorReport = (obligation: PrintedObligation, error: unknown, onWarning: Warn) => {
  if (error instanceof TlaMethodError) {
    onWarning({ text: `${getLocusPrefix(error.locus)}${error.message}`, channel: "toolbox" });
    return getUnprovedReport(obligation, "failed", error.message);
  }
  if (error instanceof TlaUnsupportedError)
    return getUnprovedReport(obligation, "unsupported", error.message);
  if (error instanceof TlaProverError)
    return getUnprovedReport(obligation, "failed", error.message);
  throw error;
};

export interface BackendSettings {
  defaultMethods?: Method[];
  stretch: number;
  isFlattened: boolean;
  smtLogic: string;
  smtEncoding: SmtEncoding;
}

interface ProverSettings extends BackendSettings {
  onInput?: (file: string, text: string) => void;
  solveSmt?: (file: string, text: string, timeLimitMs: number) => Promise<Decision>;
}

const DEFAULT_SETTINGS: ProverSettings = {
  stretch: 1,
  isFlattened: true,
  smtLogic: "UFNIA",
  smtEncoding: { isArithmetic: true, rewriteLevel: 0, isSetExtensional: true, isTyped: false },
};

interface ObligationsOptions extends Partial<ProverSettings> {
  workers?: number;
  signal?: AbortSignal;
  onReport?: (report: ProofReport, obligation: PrintedObligation) => void;
  results?: Map<string, Map<string, ProofAttempt>>;
  isFingerprinted?: (obligation: PrintedObligation) => boolean;
  isProving?: boolean;
  isProofOmitted?: boolean;
}

export const proveObligations = async (
  obligations: PrintedObligation[],
  options: ObligationsOptions,
) => {
  const reports: ProofReport[] = [];
  if (obligations.length === 0) return reports;
  options.signal?.throwIfAborted();
  const workerCount = options.workers ?? 1;
  const isParallel = workerCount > 1 && isWorkerSupported();
  const isProving = options.isProving ?? true;
  const pool = isParallel && isProving ? await createDecidePool(workerCount) : undefined;
  const onAbort = () => pool?.terminate(options.signal?.reason);
  if (pool) options.signal?.addEventListener("abort", onAbort);
  const run: ProveRun = {
    running: new Map(),
    session: { caseErrors: 0 },
    results: options.results ?? new Map(),
    isFingerprinted: options.isFingerprinted ?? (() => true),
    isProving,
    isInProcess: !isParallel,
    isProofOmitted: options.isProofOmitted ?? false,
    lastByFingerprint: new Map(),
    incompleteCaseHyps: new WeakMap(),
    decide:
      pool?.decide ?? (async (prover, text, decideOptions) => decide(prover, text, decideOptions)),
    settings: {
      defaultMethods: options.defaultMethods,
      stretch: options.stretch ?? DEFAULT_SETTINGS.stretch,
      isFlattened: options.isFlattened ?? DEFAULT_SETTINGS.isFlattened,
      smtLogic: options.smtLogic ?? DEFAULT_SETTINGS.smtLogic,
      smtEncoding: options.smtEncoding ?? DEFAULT_SETTINGS.smtEncoding,
      onInput: options.onInput,
      solveSmt: options.solveSmt,
    },
  };
  const limit = isParallel ? workerCount * 4 : 1;
  const tasks: Promise<ProofReport>[] = [];
  let lastYield = Date.now();
  const reportSettled = async () => {
    while (reports.length < tasks.length && !run.running.has(reports.length)) {
      options.signal?.throwIfAborted();
      const report = await tasks[reports.length];
      reports.push(report);
      options.onReport?.(report, obligations[reports.length - 1]);
      if (options.signal !== undefined && !isParallel && Date.now() - lastYield >= 16) {
        // HACK: backends on this thread run synchronously, so yield to let an abort land.
        await new Promise((resolve) => setTimeout(resolve));
        lastYield = Date.now();
      }
    }
  };
  try {
    for (const [index, obligation] of obligations.entries()) {
      options.signal?.throwIfAborted();
      const warnings: ObligationWarning[] = [];
      const onWarning: Warn = (warning) => warnings.push(warning);
      const report = proveWithBackends(obligation, index, run, options.signal, onWarning)
        .catch((error: unknown) => getErrorReport(obligation, error, onWarning))
        .then((result): ProofReport => ({ ...result, warnings }));
      const settle = () => {
        run.running.delete(index);
      };
      tasks.push(report);
      run.running.set(index, report.then(settle, settle));
      if (run.running.size >= limit) await Promise.race(run.running.values());
      await reportSettled();
    }
    await Promise.all(run.running.values());
    await reportSettled();
  } finally {
    if (pool) {
      options.signal?.removeEventListener("abort", onAbort);
      pool.terminate(new TlaProverError("prove stopped"));
    }
  }
  return reports;
};

/** Proves the theorems of a TLA+ module, or the invariants of the TypeScript program that compile() compiled into the spec it's given. */
export const prove = async (options: ProveOptions): Promise<ProveResult> => {
  const program = getCompiledProgram(options);
  if (program === undefined && (options.loops !== undefined || options.protocol !== undefined)) {
    throw new TlaProverError("TypeScript contracts require the result of compile()");
  }
  const source =
    program === undefined
      ? options.source
      : (await import("../typescript/proof")).compileProofSpec(program, options.loops, options.protocol).source;
  const results = getObligations(
    [{ file: `${getModuleName(source)}.tla`, source }],
    (moduleName) => {
      const loaded =
        (program === undefined ? options.loadModule?.(moduleName) : undefined) ??
        TLAPM_LIBRARY.get(moduleName);
      return loaded === undefined ? undefined : { file: `${moduleName}.tla`, source: loaded };
    },
  );
  const obligations = results.flatMap((result) => result.obligations);
  const counts = {
    missingProofCount: results.reduce((total, result) => total + result.summary.absent.length, 0),
    omittedProofCount: results.reduce((total, result) => total + result.summary.omitted.length, 0),
  };
  const reports = await proveObligations(obligations, {
    workers: options.workers,
    signal: options.signal,
    isProofOmitted: true,
    onReport: (report) => options.onObligation?.(report.obligation),
  });
  return { obligations: reports.map((report) => report.obligation), ...counts };
};
