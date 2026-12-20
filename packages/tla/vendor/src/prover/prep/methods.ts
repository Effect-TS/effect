import { TlaMethodError, TlapmBugError, TlaProverError } from "../../errors";
import { getAssumptionLevel } from "../../obligations/enabled-axioms";
import {
  getCitedDefinition,
  type Expr,
  type Locus,
  type Sequent,
} from "../../obligations/expression";
import type { OldMethod, PragmaSetting } from "../../obligations/pragma";
import type { Backend } from "../verdict";

type Prover =
  | Backend
  | "yices"
  | "cvc4"
  | "cooper"
  | "fail"
  | "verit"
  | "zipper"
  | "spass"
  | "tptp"
  | "trivial"
  | "expandenabled"
  | "expandcdot"
  | "autouse"
  | "lambdify"
  | "enabledaxioms"
  | "levelcomparison";

export interface Method {
  prover: Prover;
  timeLimitMs: number;
  rlimit?: number;
  tactic?: string;
}

export const getBudget = (method: Method) => method.rlimit ?? method.timeLimitMs / 1000;

export const FRONTENDS = new Set<Prover>([
  "expandenabled",
  "expandcdot",
  "autouse",
  "lambdify",
  "enabledaxioms",
  "levelcomparison",
]);

const SMT_SECONDS = 5;
const ZENON_SECONDS = 10;
const ISABELLE_SECONDS = 30;
const LS4_SECONDS = 10;

const RLIMIT_BASE = 3_000_000;
const MAX_RLIMIT = 0xffff_ffff;

const DEFAULT_METHODS: Method[] = [
  { prover: "smt", timeLimitMs: SMT_SECONDS * 1000 },
  { prover: "zenon", timeLimitMs: ZENON_SECONDS * 1000 },
  { prover: "isabelle", timeLimitMs: ISABELLE_SECONDS * 1000, tactic: "auto" },
];

interface KnownProver {
  prover: Prover;
  seconds: number;
  budget: "time" | "smt" | "fixed";
}

const SMT_PROVER: KnownProver = { prover: "smt", seconds: SMT_SECONDS, budget: "smt" };
const Z3_PROVER: KnownProver = { prover: "z3", seconds: SMT_SECONDS, budget: "smt" };
const CVC4_PROVER: KnownProver = { prover: "cvc4", seconds: SMT_SECONDS, budget: "time" };
const PROVERS = new Map<string, KnownProver>([
  ["zenon", { prover: "zenon", seconds: ZENON_SECONDS, budget: "time" }],
  ["isabelle", { prover: "isabelle", seconds: ISABELLE_SECONDS, budget: "time" }],
  ["yices", { prover: "yices", seconds: 30, budget: "time" }],
  ["ls4", { prover: "ls4", seconds: LS4_SECONDS, budget: "time" }],
  ["z3", Z3_PROVER],
  ["smt", SMT_PROVER],
  ["cvc3", CVC4_PROVER],
  ["cooper", { prover: "cooper", seconds: Infinity, budget: "fixed" }],
  ["fail", { prover: "fail", seconds: Infinity, budget: "fixed" }],
  ["smt2lib", SMT_PROVER],
  ["smt2z3", Z3_PROVER],
  ["smt3", SMT_PROVER],
  ["z33", Z3_PROVER],
  ["cvc33", CVC4_PROVER],
  ["yices3", { prover: "yices", seconds: SMT_SECONDS, budget: "time" }],
  ["verit", { prover: "verit", seconds: SMT_SECONDS, budget: "time" }],
  ["zipper", { prover: "zipper", seconds: 30, budget: "time" }],
  ["spass", { prover: "spass", seconds: SMT_SECONDS, budget: "time" }],
  ["tptp", { prover: "tptp", seconds: SMT_SECONDS, budget: "time" }],
  ["trivial", { prover: "trivial", seconds: 0, budget: "fixed" }],
  ...[...FRONTENDS].map((name): [string, KnownProver] => [
    name,
    { prover: name, seconds: 0, budget: "fixed" },
  ]),
]);

interface ProverLimits {
  timeout?: number;
  rlimit?: number;
  tactic?: string;
}

const getProverMethod = (known: KnownProver, limits: ProverLimits): Method => {
  const seconds = known.budget === "fixed" ? known.seconds : (limits.timeout ?? known.seconds);
  const method: Method = {
    prover: known.prover,
    timeLimitMs: limits.rlimit !== undefined ? Infinity : seconds * 1000,
  };
  if (limits.rlimit !== undefined) method.rlimit = limits.rlimit;
  if (known.prover === "isabelle") method.tactic = limits.tactic ?? "auto";
  return method;
};

const BUDGET_FORMS =
  'a number of seconds (wall-clock timeout), or a deterministic Z3 rlimit budget of the form "rN" (e.g. "r5")';

const HEX_FLOAT =
  /^[\t-\r ]*[+-]?0x(?=\.?[\da-f])([\da-f]*)\.?([\da-f]*)(?:p([\t-\r ]*[+-]?\d+))?$/i;
const DECIMAL_FLOAT = /^[\t-\r ]*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const SPECIAL_FLOAT = /^[\t-\r ]*[+-]?(?:(inf(?:inity)?)|nan(?:\([^)]*\))?)$/i;

export const parseOcamlFloat = (text: string) => {
  const digits = text.replaceAll("_", "");
  const sign = digits.trimStart().startsWith("-") ? -1 : 1;
  const hex = HEX_FLOAT.exec(digits);
  if (hex) {
    const mantissa = Number(BigInt(`0x${hex[1]}${hex[2]}`));
    return mantissa === 0 ? 0 : sign * mantissa * 2 ** (Number(hex[3] ?? 0) - 4 * hex[2].length);
  }
  const special = SPECIAL_FLOAT.exec(digits);
  if (special) return special[1] === undefined ? NaN : sign * Infinity;
  return DECIMAL_FLOAT.test(digits) ? Number(digits) : undefined;
};

const OCAML_INT =
  /^([+-]?)(?:0x([\da-f][\da-f_]*)|0o([0-7][0-7_]*)|0b([01][01_]*)|(0u)?(\d[\d_]*))$/i;

export const parseOcamlInt = (text: string) => {
  const match = OCAML_INT.exec(text);
  if (!match) return undefined;
  const isNegative = match[1] === "-";
  const prefixed =
    match[2] === undefined
      ? match[3] === undefined
        ? match[4] === undefined
          ? match[6]
          : `0b${match[4]}`
        : `0o${match[3]}`
      : `0x${match[2]}`;
  const magnitude = BigInt(prefixed.replaceAll("_", ""));
  const isSigned = prefixed === match[6] && match[5] === undefined;
  if (magnitude > (isSigned ? 2n ** 62n - (isNegative ? 0n : 1n) : 2n ** 63n - 1n))
    return undefined;
  return Number(BigInt.asIntN(63, isNegative ? -magnitude : magnitude));
};

const getRlimit = (budget: string, locus: Locus | undefined) => {
  const count = parseOcamlFloat(budget.slice(1));
  if (!/^[rR]./s.test(budget) || count === undefined || !Number.isFinite(count) || count <= 0)
    throw new TlaMethodError(
      `Invalid SMT budget ${JSON.stringify(budget)}: expected ${BUDGET_FORMS}.`,
      locus,
    );
  return Math.max(1, Math.trunc(Math.min(count * RLIMIT_BASE, MAX_RLIMIT)));
};

const computeMethod = (settings: PragmaSetting[], args: Expr[], use: Locus | undefined): Method => {
  const limits: ProverLimits = {};
  let prover: string | undefined;
  let proverLocus: Locus | undefined;
  let argumentIndex = 0;
  for (let index = 0; index < settings.length; index++) {
    const setting = settings[index];
    const argument = setting.value.kind === "Default" ? args[argumentIndex++] : undefined;
    if (setting.hint !== "prover" && setting.hint !== "tactic" && setting.hint !== "timeout")
      throw new TlaMethodError(
        `Unknown keyword in proof method definition: ${setting.hint}`,
        setting.location,
      );
    if (setting.value.kind === "Default" && !argument)
      throw new TlaMethodError("Some arguments are missing", use);
    const value = argument ?? setting.value;
    if (setting.hint === "timeout") {
      if (value.kind === "String")
        limits.rlimit = getRlimit(value.value, argument ? argument.location : setting.location);
      else if (value.kind === "Float") limits.timeout = value.value;
      else if (value.kind === "Num") limits.timeout = Number(`${value.integer}.${value.fraction}`);
      else throw new TlaMethodError(`This argument should be ${BUDGET_FORMS}`, argument?.location);
      continue;
    }
    if (value.kind === "Float")
      throw new TlaMethodError("Argument should be a string or @", setting.location);
    if (value.kind !== "String")
      throw new TlaMethodError(
        `This argument should be a string (${setting.hint === "prover" ? "prover name" : "proof tactic"})`,
        argument?.location,
      );
    if (setting.hint === "tactic") {
      limits.tactic = value.value;
      continue;
    }
    prover = value.value;
    proverLocus = argument ? use : setting.location;
  }
  if (argumentIndex < args.length) throw new TlaMethodError("Too many arguments", use);
  if (prover === undefined) throw new TlaMethodError("Missing prover name", settings[0].location);
  const known = PROVERS.get(prover);
  if (!known) throw new TlaMethodError(`Unknown prover: ${prover}`, proverLocus);
  if (limits.rlimit !== undefined && known.budget !== "smt")
    throw new TlaMethodError(
      'A Z3 rlimit budget ("rN") is only supported by the SMT and Z3 backends.',
      use,
    );
  return getProverMethod(known, limits);
};

const getNamedMethod = (method: OldMethod) => {
  const known = PROVERS.get(method.name);
  if (!known) throw new TlaProverError(`Unknown prover: ${method.name}`);
  return getProverMethod(known, method);
};

const getCitedMethods = (sequent: Sequent) => {
  let methods: Method[] = [];
  let useLocation: Locus | undefined | null = null;
  for (let index = 0; index < sequent.context.length; index++) {
    const hyp = sequent.context[index];
    if (hyp.kind !== "Fact" || hyp.visibility !== "Visible") continue;
    const expression = hyp.expression;
    if (expression.kind === "With") {
      methods.push(getNamedMethod(expression.method));
      continue;
    }
    const cited = getCitedDefinition(sequent.context, index, expression);
    if (!cited) continue;
    const definition = cited.definition;
    if (definition.kind === "Bpragma") {
      if (hyp.useLocation !== useLocation) {
        methods = [];
        useLocation = hyp.useLocation;
      }
      const args = expression.kind === "Apply" ? expression.args : [];
      for (let group = 0; group < definition.methods.length; group++)
        methods.push(computeMethod(definition.methods[group], args, expression.location));
      continue;
    }
    if (
      cited.visibility !== "Visible" ||
      definition.kind !== "Operator" ||
      definition.body.kind !== "With"
    )
      continue;
    if (expression.kind === "Apply") throw new TlapmBugError();
    methods.push(getNamedMethod(definition.body.method));
  }
  return methods;
};

export interface MethodObligation {
  sequent: Sequent;
  isEnabledAxiomsSound?: boolean;
  method?: OldMethod;
}

export const findMethods = (obligation: MethodObligation, defaultMethods = DEFAULT_METHODS) => {
  const methods =
    obligation.method === undefined
      ? getCitedMethods(obligation.sequent)
      : [getNamedMethod(obligation.method)];
  const frontends = new Set<Prover>();
  const provers: Method[] = [];
  for (let index = 0; index < methods.length; index++) {
    const method = methods[index];
    if (FRONTENDS.has(method.prover)) frontends.add(method.prover);
    else provers.push(method);
  }
  // Deviation from tlapm: USE can itself require a proof under ENABLEDaxioms.
  const isEnabledAxiomsSound =
    obligation.isEnabledAxiomsSound ??
    (frontends.has("enabledaxioms") && getAssumptionLevel(obligation.sequent.context) > 1
      ? false
      : undefined);
  return {
    frontends,
    provers: provers.length > 0 ? provers : defaultMethods,
    isEnabledAxiomsSound,
  };
};

const DEFAULT_METHOD_NAMES = new Map([
  ["zenon", "zenon"],
  ["smt", "smt"],
  ["z3", "z3"],
  ["cvc4", "cvc33"],
  ["yices", "yices3"],
  ["verit", "verit"],
  ["zipper", "zipper"],
  ["spass", "spass"],
  ["tptp", "tptp"],
  ["ls4", "ls4"],
  ["fail", "fail"],
]);

export const parseDefaultMethods = (text: string) =>
  text.split(",").map((entry): Method => {
    const separator = entry.indexOf(":");
    const name = separator === -1 ? entry : entry.slice(0, separator);
    const seconds = separator === -1 ? undefined : Number.parseFloat(entry.slice(separator + 1));
    if (Number.isNaN(seconds))
      throw new TlaProverError("--method: bad timeout specification: not a number");
    if (name === "auto" || name === "blast" || name === "force")
      return getNamedMethod({ name: "isabelle", timeout: seconds, tactic: name });
    const known = DEFAULT_METHOD_NAMES.get(name);
    if (known === undefined)
      throw new TlaProverError(`--method: unknown method ${JSON.stringify(name)}`);
    return getNamedMethod({ name: known, timeout: seconds });
  });
