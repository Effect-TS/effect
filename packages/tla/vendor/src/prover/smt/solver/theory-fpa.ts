import { SmtInvariantError } from "../../../errors";
import {
  type AstManager,
  FAMILY_FPA,
  OP_AND,
  OP_CONCAT,
  OP_FPA_BV2RM,
  OP_FPA_BVWRAP,
  OP_FPA_FP,
  OP_FPA_TO_FP,
  OP_FPA_TO_IEEE_BV,
  OP_FPA_TO_REAL,
  OP_FPA_TO_SBV,
  OP_FPA_TO_UBV,
  OP_IMPLIES,
  OP_ULEQ,
  SORT_BOOL,
} from "./ast";
import { TACTIC_ARITH_OPTIONS } from "./arith-rewriter";
import { mkBvApp } from "./bv-decl-plugin";
import { Bv2FpaConverter } from "./bv2fpa-converter";
import type { Context } from "./context";
import type { Enode } from "./enode";
import {
  getFpNumeral,
  getRmNumeral,
  mkFpNumeral,
  mkFpNumeralOfBits,
  mkRmNumeral,
} from "./fpa-decl-plugin";
import { WrappedFpa2BvConverter } from "./fpa2bv-converter";
import { Fpa2BvRewriter } from "./fpa2bv-rewriter";
import { ObjHashtable } from "./hashtable";
import type { BoolVar } from "./literal";
import { mkZero } from "./mpf";
import { ProtoModel } from "./proto-model";
import { Rewriter } from "./rewriter";
import { type DependentValue, Theory } from "./theory";

const CONVERTED_OPS = new Set([
  OP_FPA_TO_FP,
  OP_FPA_TO_UBV,
  OP_FPA_TO_SBV,
  OP_FPA_TO_REAL,
  OP_FPA_TO_IEEE_BV,
]);

export const mkFpaConversion = (manager: AstManager) => {
  const theoryRewriter = new Rewriter(manager, {
    isEliminatingAnd: false,
    arith: { ...TACTIC_ARITH_OPTIONS, isArithLhs: true },
    isRewritingPatterns: true,
  });
  const simp = new Rewriter(manager, {
    isEliminatingAnd: false,
    arith: TACTIC_ARITH_OPTIONS,
    isRewritingPatterns: false,
  });
  const converter = new WrappedFpa2BvConverter(manager, simp, theoryRewriter);
  return { theoryRewriter, converter, rewriter: new Fpa2BvRewriter(manager, converter) };
};

export const mkRmValue = (manager: AstManager, value: number) => {
  const rm = Number(manager.getBvNumeralValue(value));
  return mkRmNumeral(manager, rm <= 3 ? rm : 4);
};

export const mkFpValue = (manager: AstManager, sort: number, values: number[]) => {
  const sbits = BigInt(manager.getSbits(sort));
  const parts = values.map((value) => manager.getBvNumeralValue(value));
  const bits =
    parts.length === 1
      ? parts[0]
      : (parts[0] << (BigInt(manager.getEbits(sort)) + sbits - 1n)) |
        (parts[1] << (sbits - 1n)) |
        parts[2];
  return mkFpNumeralOfBits(manager, sort, bits);
};

export const mkFpZero = (manager: AstManager, sort: number) =>
  mkFpNumeral(manager, mkZero(manager.getEbits(sort), manager.getSbits(sort), false));

export const finalizeFpaModel = (
  manager: AstManager,
  converter: WrappedFpa2BvConverter,
  model: ProtoModel,
) =>
  manager.withoutTemporaries(() => {
    const target = new ProtoModel(manager);
    target.incRef();
    const bv2fp = new Bv2FpaConverter(manager, converter);
    const seen = new ObjHashtable((decl) => manager.getDeclHash(decl));
    bv2fp.convertMinMaxSpecials(model, target, seen);
    bv2fp.convertUf2BvUf(model, target, seen);
    for (const decl of seen) model.unregisterDecl(decl);
    for (const decl of target.getConstDecls())
      model.registerConst(decl, target.getSomeConstInterp(decl));
    for (const decl of target.getFuncDecls()) {
      const interp = target.funcInterps.get(decl);
      if (interp !== undefined) model.registerFunc(decl, interp.copy());
    }
    bv2fp.release();
    target.decRef();
  });

export class TheoryFpa extends Theory {
  readonly name = "fpa";
  private theoryRewriter: Rewriter;
  private converter: WrappedFpa2BvConverter;
  private rewriter: Fpa2BvRewriter;
  private conversions = new Map<number, number>();
  private trail: number[] = [];
  private trailLimits: number[] = [];
  private model: ProtoModel | undefined;

  constructor(context: Context) {
    super(context, FAMILY_FPA);
    const conversion = mkFpaConversion(context.manager);
    this.theoryRewriter = conversion.theoryRewriter;
    this.converter = conversion.converter;
    this.rewriter = conversion.rewriter;
  }

  private isFloat(expr: number) {
    const sort = this.manager.sorts[expr];
    return this.manager.isFpSort(sort) || this.manager.isRmSort(sort);
  }

  private convert(expr: number) {
    const existing = this.conversions.get(expr);
    if (existing !== undefined) return existing;
    const manager = this.manager;
    const result = this.rewriter.convert(this.theoryRewriter, expr);
    this.conversions.set(expr, result);
    manager.incRef(expr);
    this.trail.push(expr);
    return result;
  }

  private mkSideConditions() {
    const manager = this.manager;
    const converter = this.converter;
    const result = manager.withoutTemporaries(() => {
      const formulas = converter.extraAssertions.items.map((assertion) =>
        this.context.rewriter.rewrite(assertion),
      );
      converter.extraAssertions.reset();
      const conjunction = manager.mkApp(OP_AND, formulas, SORT_BOOL);
      manager.incRef(conjunction);
      const rewritten = this.theoryRewriter.rewrite(conjunction);
      manager.decRef(conjunction);
      for (const formula of formulas) manager.decRef(formula);
      return rewritten;
    });
    manager.releaseLater(result);
    return result;
  }

  private rewrite(expr: number) {
    const result = this.theoryRewriter.rewrite(expr);
    this.manager.releaseLater(result);
    return result;
  }

  private assertCnstr(expr: number) {
    const context = this.context;
    if (expr === this.manager.trueExpr) return;
    this.manager.withoutTemporaries(() => {
      context.internalize(expr, false);
      const literal = context.getLiteral(expr);
      context.markLiteralAsRelevant(literal);
      context.mkThAxiom([literal]);
    });
  }

  private attachNewThVar(node: Enode) {
    const thVar = this.varEnodes.length;
    this.varEnodes.push(node);
    this.context.attachThVar(node, this, thVar);
  }

  internalizeAtom(atom: number) {
    const context = this.context;
    const manager = this.manager;
    if (context.isBInternalized(atom)) return true;
    const boolVar = context.mkBoolVar(atom);
    context.setVarTheory(boolVar, this.id);
    for (let index = 0; index < manager.getNumArgs(atom); index++)
      context.internalize(manager.getArg(atom, index), false);
    const outer = manager.beginTemporaries();
    const bvAtom = this.rewriter.convert(this.theoryRewriter, atom);
    manager.releaseLater(bvAtom);
    const withSideConditions = this.rewrite(manager.mkAnd([bvAtom, this.mkSideConditions()]));
    this.assertCnstr(manager.mkEq(atom, withSideConditions));
    manager.endTemporaries(outer);
    return true;
  }

  internalizeTerm(term: number) {
    const context = this.context;
    const manager = this.manager;
    for (let index = 0; index < manager.getNumArgs(term); index++)
      context.internalize(manager.getArg(term, index), false);
    const node = context.getEnode(term) ?? context.mkEnode(term, false, false, true);
    if (this.isAttachedToVar(node)) return true;
    this.attachNewThVar(node);
    if (CONVERTED_OPS.has(manager.getOp(term))) {
      const outer = manager.beginTemporaries();
      this.assertCnstr(manager.mkEq(term, this.convert(term)));
      this.assertCnstr(this.mkSideConditions());
      manager.endTemporaries(outer);
    }
    if (!context.relevancy.isEnabled) this.relevantEh(term);
    return true;
  }

  applySortCnstr(node: Enode) {
    const manager = this.manager;
    if (this.isAttachedToVar(node)) return;
    this.attachNewThVar(node);
    const owner = node.owner;
    if (manager.isRmSort(manager.sorts[owner]) && manager.getOp(owner) !== OP_FPA_BV2RM) {
      const outer = manager.beginTemporaries();
      const limit = manager.mkBvNumeral(4n, 3);
      this.assertCnstr(mkBvApp(manager, OP_ULEQ, [this.converter.wrap(owner), limit]));
      manager.endTemporaries(outer);
    }
    if (!this.context.relevancy.isEnabled) this.relevantEh(owner);
  }

  newEqEh(first: number, second: number) {
    this.assertEquality(first, second, false);
  }

  newDiseqEh(first: number, second: number) {
    this.assertEquality(first, second, true);
  }

  private assertEquality(first: number, second: number, isNegated: boolean) {
    const manager = this.manager;
    const firstExpr = this.getExpr(first);
    const secondExpr = this.getExpr(second);
    if (manager.getOp(firstExpr) === OP_FPA_BVWRAP || manager.getOp(secondExpr) === OP_FPA_BVWRAP)
      return;
    const outer = manager.beginTemporaries();
    const firstConverted = this.convert(firstExpr);
    const secondConverted = this.convert(secondExpr);
    const isFloatPair = this.isFloat(firstExpr) && this.isFloat(secondExpr);
    const unrewritten = manager.withTemporary(() => {
      const eq = isFloatPair
        ? this.converter.mkEq(firstConverted, secondConverted)
        : manager.mkEq(firstConverted, secondConverted);
      return isNegated ? manager.mkNot(eq) : eq;
    });
    const condition = this.rewrite(unrewritten);
    manager.decRef(unrewritten);
    const exprEq = manager.mkEq(firstExpr, secondExpr);
    this.assertCnstr(manager.mkEq(isNegated ? manager.mkNot(exprEq) : exprEq, condition));
    this.assertCnstr(this.mkSideConditions());
    manager.endTemporaries(outer);
  }

  override assignEh(boolVar: BoolVar, isTrue: boolean) {
    const manager = this.manager;
    const expr = this.context.boolVar2Expr[boolVar];
    const outer = manager.beginTemporaries();
    const converted = manager.mkAnd([this.convert(expr), this.mkSideConditions()]);
    const constraint = isTrue
      ? manager.mkApp(OP_IMPLIES, [expr, converted], SORT_BOOL)
      : manager.mkApp(OP_IMPLIES, [converted, expr], SORT_BOOL);
    this.assertCnstr(this.rewrite(constraint));
    manager.endTemporaries(outer);
  }

  override relevantEh(expr: number) {
    const manager = this.manager;
    const op = manager.getOp(expr);
    if (!this.isFloat(expr)) {
      if (manager.getFamily(expr) === FAMILY_FPA && CONVERTED_OPS.has(op)) {
        const outer = manager.beginTemporaries();
        this.assertCnstr(manager.mkEq(expr, this.convert(expr)));
        this.assertCnstr(this.mkSideConditions());
        manager.endTemporaries(outer);
      }
      return;
    }
    if (op === OP_FPA_FP) return;
    const outer = manager.beginTemporaries();
    this.assertValueConstraints(expr);
    manager.endTemporaries(outer);
  }

  private assertValueConstraints(expr: number) {
    const manager = this.manager;
    const converter = this.converter;
    const wrapped = converter.wrap(expr);
    const rm = getRmNumeral(manager, expr);
    if (rm !== undefined) {
      this.assertCnstr(manager.mkEq(wrapped, manager.mkBvNumeral(BigInt(rm), 3)));
      return;
    }
    if (getFpNumeral(manager, expr) !== undefined) {
      const value = this.convert(expr);
      const concatenation = mkBvApp(manager, OP_CONCAT, converter.splitFp(value));
      this.assertCnstr(manager.mkEq(wrapped, concatenation));
      this.assertCnstr(this.mkSideConditions());
      this.assertCnstr(manager.mkEq(expr, value));
      return;
    }
    this.assertCnstr(manager.mkEq(converter.unwrap(wrapped, manager.sorts[expr]), expr));
    if (manager.getFamily(expr) === FAMILY_FPA) return;
    const converted = this.convert(expr);
    if (manager.getOp(converted) !== OP_FPA_FP) return;
    const [, exp, sig] = converter.splitFp(converted);
    this.assertCnstr(
      manager.mkEq(wrapped, mkBvApp(manager, OP_CONCAT, converter.splitFp(converted))),
    );
    this.assertCnstr(this.mkSideConditions());
    const ebits = manager.getBvSize(manager.sorts[exp]);
    const sbits = manager.getBvSize(manager.sorts[sig]);
    const topExp = manager.mkBvNumeral((1n << BigInt(ebits)) - 1n, ebits);
    const sigZero = manager.mkBvNumeral(0n, sbits);
    const expIsAllOnes = manager.mkEq(exp, topExp);
    const sigIsZero = manager.mkEq(sig, sigZero);
    const sigIsNonzero = manager.mkNot(sigIsZero);
    const isNan = manager.mkAnd([expIsAllOnes, sigIsNonzero]);
    const canonicalSgn = manager.mkBvNumeral(0n, 1);
    const canonicalSig = manager.mkBvNumeral(1n, sbits);
    const canonicalNan = mkBvApp(manager, OP_CONCAT, [canonicalSgn, topExp, canonicalSig]);
    this.assertCnstr(
      manager.mkApp(OP_IMPLIES, [isNan, manager.mkEq(wrapped, canonicalNan)], SORT_BOOL),
    );
  }

  override pushScopeEh() {
    super.pushScopeEh();
    this.trailLimits.push(this.trail.length);
  }

  override popScopeEh(numScopes: number) {
    const manager = this.manager;
    const newLevel = this.trailLimits.length - numScopes;
    const limit = this.trailLimits[newLevel];
    for (let index = this.trail.length - 1; index >= limit; index--) {
      const expr = this.trail[index];
      const converted = this.conversions.get(expr);
      this.conversions.delete(expr);
      if (converted !== undefined) manager.decRef(converted);
      manager.decRef(expr);
    }
    this.trail.length = limit;
    this.trailLimits.length = newLevel;
    this.rewriter.reset();
    super.popScopeEh(numScopes);
  }

  override mkValue(node: Enode): number | DependentValue | undefined {
    const context = this.context;
    const manager = this.manager;
    const owner = this.getIteValue(node.owner);
    const sort = manager.sorts[owner];
    if (getRmNumeral(manager, owner) !== undefined || getFpNumeral(manager, owner) !== undefined)
      return owner;
    const getEnodes = (exprs: number[]) =>
      exprs.map((expr) => {
        const argNode = context.getEnode(expr);
        if (argNode === undefined) throw new SmtInvariantError("the term was not internalized");
        return argNode;
      });
    const wrapped = this.converter.wrap(owner);
    const op = manager.getOp(owner);
    if (op === OP_FPA_FP)
      return {
        dependencies: getEnodes(this.converter.splitFp(owner)),
        mkValue: (values) => mkFpValue(manager, sort, values),
      };
    if (op === OP_FPA_BV2RM)
      return {
        dependencies: getEnodes([manager.getArg(owner, 0)]),
        mkValue: (values) => mkRmValue(manager, values[0]),
      };
    if (context.isEInternalized(wrapped))
      return {
        dependencies: getEnodes([wrapped]),
        mkValue: (values) =>
          manager.isRmSort(sort) ? mkRmValue(manager, values[0]) : mkFpValue(manager, sort, values),
      };
    return mkFpZero(manager, sort);
  }

  override initModel(model: ProtoModel) {
    this.model = model;
  }

  override finalizeModel() {
    const model = this.model;
    if (model === undefined) throw new SmtInvariantError("the model was not initialized");
    finalizeFpaModel(this.manager, this.converter, model);
  }
}
