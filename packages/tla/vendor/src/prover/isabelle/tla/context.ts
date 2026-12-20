import { TlaIsabelleError } from "../../../errors";
import type { ProofContext } from "../isar/method";
import type { Limits } from "../pure/interrupt";
import { blastDepthTac, blastTac } from "../provers/blast/blast";
import type { BlastContext } from "../provers/blast/state";
import type { ClassicalContext } from "../provers/classical";
import { blastHypSubstTac } from "../provers/hypsubst";
import { withBspecWrapper } from "./classical-setup";
import type { TlaLogic } from "./logic";

export const getProofContext = (logic: TlaLogic, limits: Limits): ProofContext => {
  const toBlastContext = (context: ClassicalContext): BlastContext => ({
    limits: context.limits,
    claset: context.claset,
    consts: logic.consts,
    elimTemplates: new WeakMap(),
    introTemplates: new WeakMap(),
    data: {
      trueprop: "PredicateLogic.Trueprop",
      equalityName: "PredicateLogic.eq",
      notName: "PredicateLogic.not",
      notE: logic.notE,
      ccontr: logic.ccontr,
      hypSubstTac: (blastLimits) => blastHypSubstTac({ limits: blastLimits, data: logic.hypsubst }),
      classical: logic.classicalRule,
      atomize: logic.atomizeRules,
    },
  });
  const getTaggedFact = (name: string) => {
    const fullName = logic.factNames.get(name) ?? name;
    return logic.facts
      .get(fullName)
      ?.map((rule, index) => ({ rule, tags: logic.factTags.get(fullName)?.get(index) ?? [] }));
  };
  return {
    limits,
    simpset: logic.simpset,
    classical: {
      limits,
      claset: withBspecWrapper(logic.claset, logic.bspec, limits),
      data: logic.classicalData,
    },
    intuitionistic: { limits, safeRules: logic.contextRules[0], rules: logic.contextRules[1] },
    atomizeRules: logic.atomizeRules,
    defnRules: logic.defnRules,
    rulifyRules: logic.rulifyRules,
    blastDepthTac: (context, limit) => blastDepthTac(toBlastContext(context), limit),
    blastTac: (context) => blastTac(toBlastContext(context)),
    contextRules: logic.contextRules,
    induct: {
      casesType: logic.casesRules.type,
      casesPred: logic.casesRules.pred,
      casesDefault: logic.casesDefault,
      trivialRule: logic.trivialRule,
      getTaggedFact,
      isTagged: (thm) => logic.taggedThms.has(thm),
    },
  };
};

export const getLogicFact = (logic: TlaLogic, name: string) => {
  const facts = logic.facts.get(logic.factNames.get(name) ?? name);
  if (facts === undefined) throw new TlaIsabelleError("ERROR", `Undefined fact: ${name}`);
  return facts;
};
