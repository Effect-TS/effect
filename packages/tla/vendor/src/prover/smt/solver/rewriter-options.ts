import { KERNEL_ARITH_OPTIONS, TACTIC_ARITH_OPTIONS } from "./arith-rewriter";
import type { AstManager } from "./ast";
import type { BvRewriterOptions } from "./bv-rewriter";
import type { ArithRewriterOptions } from "./poly-rewriter";
import { type TacticParams, getBool, getUint, UINT_MAX } from "./tactic-params";

export interface RewriterOptions {
  readonly isEliminatingAnd: boolean;
  readonly arith: ArithRewriterOptions;
  readonly isRewritingPatterns: boolean;
  readonly isPullingCheapIte?: boolean;
  readonly isPushingIteBv?: boolean;
  readonly isBlastingDistinct?: boolean;
  readonly blastDistinctThreshold?: number;
  readonly bv?: BvRewriterOptions;
  readonly isFlatAndOr?: boolean;
  readonly isEliminatingIte?: boolean;
  readonly localCtxLimit?: number;
  readonly isCoalescingChars?: boolean;
  readonly isSortingStore?: boolean;
  readonly isExpandingSelectStores?: boolean;
  readonly isExpandingSelectItes?: boolean;
}

export const KERNEL_REWRITER_OPTIONS: RewriterOptions = {
  isEliminatingAnd: false,
  arith: KERNEL_ARITH_OPTIONS,
  isRewritingPatterns: true,
};

export const TACTIC_REWRITER_OPTIONS: RewriterOptions = {
  isEliminatingAnd: false,
  arith: TACTIC_ARITH_OPTIONS,
  isRewritingPatterns: false,
};

export const getRewriterOptions = (manager: AstManager, params: TacticParams): RewriterOptions => ({
  ...TACTIC_REWRITER_OPTIONS,
  isEliminatingAnd: getBool(params, "elim_and", false),
  isFlatAndOr: getBool(params, "flat_and_or", true),
  isSortingStore: getBool(params, "sort_store", false),
  isPullingCheapIte: getBool(params, "pull_cheap_ite", false),
  isPushingIteBv: getBool(params, "push_ite_bv", false),
  isBlastingDistinct: getBool(params, "blast_distinct", false),
  blastDistinctThreshold: getUint(params, "blast_distinct_threshold", UINT_MAX),
  localCtxLimit: getBool(params, "local_ctx", false)
    ? getUint(params, "local_ctx_limit", UINT_MAX)
    : undefined,
  arith: {
    isSom: getBool(params, "flat", true) && getBool(params, "som", false),
    isSortSums: getBool(params, "sort_sums", false),
    isArithLhs: getBool(params, "arith_lhs", false),
    isArithIneqLhs: getBool(params, "arith_ineq_lhs", false),
    isGcdRounding: getBool(params, "gcd_rounding", false),
    isAnumSimp: getBool(params, "algebraic_number_evaluator", true),
    isExpandPower: getBool(params, "expand_power", false),
    isExpandTan: getBool(params, "expand_tan", false),
    isHoistIte: getBool(params, "hoist_ite", false),
    isHoistMul:
      !(getBool(params, "flat", true) && getBool(params, "som", false)) &&
      getBool(params, "hoist_mul", false),
    isFlat: getBool(params, "flat", true),
    isElimRem: getBool(params, "elim_rem", false),
    maxDegree: getUint(params, "max_degree", 64),
  },
  bv: {
    isHiDiv0: getBool(params, "hi_div0", manager.isHiDiv0),
    isMul2concat: getBool(params, "mul2concat", false),
    isSplitConcatEq: getBool(params, "split_concat_eq", false),
  },
});
