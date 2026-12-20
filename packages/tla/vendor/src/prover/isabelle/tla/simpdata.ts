import { TlaIsabelleError } from "../../../errors";
import { genAll, reflexiveThm } from "../pure/drule";
import { emptyNet, insertTermNet, type Net } from "../pure/net";
import {
  congKey,
  emptyCongs,
  rulesFromEntries,
  type Procedure,
  type SimpContext,
  type Simpset,
  type Solver,
} from "../pure/raw-simplifier";
import { asmSimpTac, simplify } from "../pure/simplifier";
import { updateTable } from "../pure/table";
import {
  assumeTac,
  eqAssumeTac,
  ematchTac,
  eresolveTac,
  matchTac,
  resolveTac,
} from "../pure/tactic";
import {
  first,
  firstGoal,
  orElse,
  repeatDeterm,
  thenAllNew,
  thenGoal,
  type GoalTactic,
} from "../pure/tactical";
import { aconv, eqTerm, headOf, type Term } from "../pure/term";
import { catchThm, conclOf, rs, type Thm } from "../pure/thm";
import { trade } from "../pure/variable";
import { getFact, type LogicFacts } from "./classical-setup";

export interface SimpLogicData extends LogicFacts {
  readonly simps: readonly Thm[];
  readonly congs: readonly {
    readonly isConst: boolean;
    readonly name: string;
    readonly rule: Thm;
  }[];
  readonly weakCongs: readonly { readonly isConst: boolean; readonly name: string }[];
  readonly simprocs: readonly { readonly name: string; readonly lhss: readonly Term[] }[];
}

const isConstApp = (name: string, arity: number, term: Term): boolean =>
  arity === 0
    ? term.kind === "Const" && term.name === name
    : term.kind === "App" && isConstApp(name, arity - 1, term.fun);

const getPredicateFact = (logic: LogicFacts, name: string) =>
  getFact(logic, `PredicateLogic.${name}`);

const getRewriting = (logic: LogicFacts) => {
  const eqReflection = getPredicateFact(logic, "eq_reflection");
  const eqTrueI = getPredicateFact(logic, "eqTrueI");
  const neqToEqFalse = rs(getPredicateFact(logic, "neq_conv_eq_False"), eqReflection);
  const mkEq = (thm: Thm): Thm => {
    const conclusion = conclOf(thm);
    const concl = conclusion.kind === "App" ? conclusion : undefined;
    if (isConstApp("Pure.eq", 2, conclusion)) return thm;
    if (concl !== undefined && isConstApp("PredicateLogic.eq", 2, concl.arg))
      return rs(thm, eqReflection);
    if (
      concl !== undefined &&
      concl.arg.kind === "App" &&
      isConstApp("PredicateLogic.not", 0, concl.arg.fun) &&
      isConstApp("PredicateLogic.eq", 2, concl.arg.arg)
    )
      return rs(thm, neqToEqFalse);
    return rs(rs(thm, eqTrueI), eqReflection);
  };
  const pairs = new Map<string, { rules: Thm[]; isSimplified: boolean }>([
    [
      "PredicateLogic.not",
      { rules: [getPredicateFact(logic, "boolifyFalseI")], isSimplified: true },
    ],
    [
      "PredicateLogic.iff",
      { rules: [getPredicateFact(logic, "iffThenBoolifyEqual")], isSimplified: true },
    ],
    ["PredicateLogic.imp", { rules: [getPredicateFact(logic, "mp")], isSimplified: false }],
    [
      "PredicateLogic.conj",
      {
        rules: [getPredicateFact(logic, "conjD1"), getPredicateFact(logic, "conjD2")],
        isSimplified: false,
      },
    ],
    ["PredicateLogic.All", { rules: [getPredicateFact(logic, "spec")], isSimplified: false }],
    ["PredicateLogic.TRUE", { rules: [], isSimplified: false }],
    ["PredicateLogic.FALSE", { rules: [], isSimplified: false }],
    [
      "PredicateLogic.cond",
      {
        rules: [
          rs(getPredicateFact(logic, "if_bool_equiv_conj"), getPredicateFact(logic, "iffD1")),
        ],
        isSimplified: false,
      },
    ],
  ]);
  const atoms = (context: SimpContext, thm: Thm): Thm[] => {
    const concl = conclOf(thm);
    if (!(concl.kind === "App" && isConstApp("PredicateLogic.Trueprop", 1, concl))) return [thm];
    const head = headOf(concl.arg);
    const pair = head.kind === "Const" ? pairs.get(head.name) : undefined;
    if (pair === undefined) return [thm];
    const derive = (fixed: Thm) => pair.rules.map((rule) => rs(fixed, rule));
    const split = catchThm(() =>
      (thm.maxidx === -1 ? derive(thm) : trade(derive, thm)).flatMap((result) =>
        atoms(context, result),
      ),
    );
    if (split === undefined) return [thm];
    return pair.isSimplified ? split.map((result) => simplify(context, result)) : split;
  };
  return {
    mk: (thm: Thm, context: SimpContext) =>
      atoms(context, genAll(thm)).flatMap((atom) => {
        const eq = catchThm(() => mkEq(atom));
        return eq === undefined ? [] : [eq];
      }),
    mkEqTrue: (thm: Thm) => catchThm(() => rs(rs(thm, eqTrueI), eqReflection)),
  };
};

const getSolvers = (logic: LogicFacts): { unsafe: Solver; safe: Solver } => {
  const solutions = [
    reflexiveThm,
    getPredicateFact(logic, "trueI"),
    getPredicateFact(logic, "refl"),
    getPredicateFact(logic, "iff_refl"),
    getPredicateFact(logic, "notFalseI"),
  ];
  const contradictions = [
    getPredicateFact(logic, "falseE"),
    getPredicateFact(logic, "not_refl_False"),
  ];
  const conjI = getPredicateFact(logic, "conjI");
  const simpImpliesI = getPredicateFact(logic, "simp_impliesI");
  const introSimpImplies =
    (context: SimpContext): GoalTactic =>
    (index) =>
      repeatDeterm(matchTac(context.limits, [simpImpliesI])(index));
  return {
    unsafe: {
      name: "PredicateLogic unsafe",
      tactic: (context) => {
        const limits = context.limits;
        const solveTac: GoalTactic = (index) =>
          orElse(
            first([
              resolveTac(limits, [...solutions, ...context.simpset.prems])(index),
              assumeTac(limits)(index),
              eresolveTac(limits, contradictions)(index),
            ]),
            thenAllNew(matchTac(limits, [conjI]), solveTac)(index),
          );
        return thenGoal(introSimpImplies(context), solveTac);
      },
    },
    safe: {
      name: "PredicateLogic safe",
      tactic: (context) =>
        thenGoal(
          introSimpImplies(context),
          firstGoal([
            matchTac(context.limits, [...solutions, ...context.simpset.prems]),
            eqAssumeTac,
            ematchTac(context.limits, contradictions),
          ]),
        ),
    },
  };
};

const getNeqProc = (logic: LogicFacts) => {
  const eqReflection = getPredicateFact(logic, "eq_reflection");
  const neqToEqFalse = rs(
    rs(getPredicateFact(logic, "not_sym"), getPredicateFact(logic, "neq_conv_eq_False")),
    eqReflection,
  );
  const symEqLeft = rs(getPredicateFact(logic, "symEqLeft"), eqReflection);
  const isNeq = (eq: Term, lhs: Term, rhs: Term, thm: Thm) => {
    const prop = thm.prop;
    if (prop.kind !== "App" || prop.arg.kind !== "App") return false;
    const body = prop.arg;
    const bodyFun = body.fun;
    if (bodyFun.kind === "Const") {
      if (bodyFun.name !== "PredicateLogic.not") return false;
      const negated = body.arg;
      return (
        negated.kind === "App" &&
        negated.fun.kind === "App" &&
        eqTerm(negated.fun.fun, eq) &&
        aconv(negated.arg, lhs) &&
        aconv(negated.fun.arg, rhs)
      );
    }
    if (bodyFun.kind !== "App") return false;
    const bodyArg = body.arg;
    if (bodyArg.kind !== "Const" || bodyArg.name !== "PredicateLogic.FALSE") return false;
    const bodyFunFun = bodyFun.fun;
    if (bodyFunFun.kind !== "Const" || bodyFunFun.name !== "PredicateLogic.eq") return false;
    const equation = bodyFun.arg;
    return (
      equation.kind === "App" &&
      equation.fun.kind === "App" &&
      equation.fun.fun.kind === "Const" &&
      equation.fun.fun.name === "PredicateLogic.eq" &&
      aconv(equation.arg, lhs) &&
      aconv(equation.fun.arg, rhs)
    );
  };
  return (context: SimpContext, term: Term): Thm | undefined => {
    const prems = context.simpset.prems;
    if (prems.length === 0) return undefined;
    if (term.kind !== "App" || term.fun.kind !== "App") return undefined;
    const eq = term.fun.fun;
    const lhs = term.fun.arg;
    const rhs = term.arg;
    let prem: Thm | undefined;
    for (let index = 0; index < prems.length; index += 1) {
      if (isNeq(eq, lhs, rhs, prems[index])) {
        prem = prems[index];
        break;
      }
    }
    if (prem === undefined) return undefined;
    return catchThm(() => rs(prem, symEqLeft)) ?? rs(prem, neqToEqFalse);
  };
};

export const getSimpset = (logic: SimpLogicData): Simpset => {
  const neq = getNeqProc(logic);
  const solvers = getSolvers(logic);
  const procs = new Map([["PredicateLogic.neq", neq]]);
  return {
    rules: rulesFromEntries(logic.simps),
    prems: [],
    depth: 0,
    congs: logic.congs.reduce(
      (table, cong) => updateTable(table, congKey(cong), cong.rule),
      emptyCongs,
    ),
    weakCongs: logic.weakCongs,
    simprocs: logic.simprocs.reduce<Net<Procedure>>((net, simproc) => {
      const proc = procs.get(simproc.name);
      if (proc === undefined)
        throw new TlaIsabelleError("ERROR", `Undefined simproc: ${simproc.name}`);
      return simproc.lhss.reduce(
        (result, lhs) => insertTermNet(lhs, { name: simproc.name, lhs, proc }, result),
        net,
      );
    }, emptyNet),
    mkRews: getRewriting(logic),
    subgoalTac: asmSimpTac,
    loopTacs: [],
    unsafeSolvers: [solvers.unsafe],
    safeSolvers: [solvers.safe],
  };
};
