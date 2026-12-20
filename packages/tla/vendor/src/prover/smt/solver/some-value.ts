import { mkArrayApp } from "./array-decl-plugin";
import { type AstManager, SORT_BOOL, isArithSort, OP_CONST_ARRAY, OP_SEQ_TO_RE } from "./ast";
import { getNonRecConstructor } from "./datatype-decl-plugin";
import { mkRmNumeral, mkFpNumeral } from "./fpa-decl-plugin";
import { MPF_ROUND_TOWARD_ZERO, mkNan } from "./mpf";
import { Rational } from "./rational";
import { mkEmptySeq, mkSeqApp } from "./seq-decl-plugin";

export const getManagerSomeValue = (manager: AstManager, sort: number): number => {
  if (sort === SORT_BOOL) return manager.falseExpr;
  if (manager.isRmSort(sort)) return mkRmNumeral(manager, MPF_ROUND_TOWARD_ZERO);
  if (manager.isFpSort(sort))
    return mkFpNumeral(manager, mkNan(manager.getEbits(sort), manager.getSbits(sort)));
  if (isArithSort(sort)) return manager.mkNumeralOfSort(Rational.zero, sort);
  if (manager.isBvSort(sort)) return manager.mkBvNumeral(0n, manager.getBvSize(sort));
  if (manager.isArraySort(sort))
    return mkArrayApp(
      manager,
      OP_CONST_ARRAY,
      [getManagerSomeValue(manager, manager.getArrayRange(sort))],
      [sort],
    );
  if (manager.isSeqSort(sort)) return mkEmptySeq(manager, sort);
  if (manager.isReSort(sort))
    return mkSeqApp(manager, OP_SEQ_TO_RE, [mkEmptySeq(manager, manager.getReSeqSort(sort))]);
  if (manager.isCharSort(sort)) return manager.mkChar(65);
  if (!manager.isDatatypeSort(sort)) return manager.mkModelValue(0, sort);
  const constructor = getNonRecConstructor(manager, sort);
  return manager.mkApp(
    constructor,
    manager.funcDecls[constructor].domain.map((argSort) => getManagerSomeValue(manager, argSort)),
    sort,
  );
};
