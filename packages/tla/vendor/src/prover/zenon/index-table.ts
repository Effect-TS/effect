import {
  isNegatedRelation,
  isRelation,
  type Expr,
  type Expressions,
  type NegatedRelationExpr,
  type NotExpr,
  type RelationExpr,
} from "./expr";
import type { Proof } from "./proof";
import type { Definition } from "./parse";

interface Suspect {
  proof: Proof;
  cursor: number;
  lemmaIds: Int32Array;
}

const pushIndexed = <Value>(table: (Value[] | undefined)[], key: number, value: Value) => {
  const values = table[key];
  if (values === undefined) table[key] = [value];
  else values.push(value);
};

const removeIndexedStatus = <Value>(
  table: (Value[] | undefined)[],
  key: number,
  value: Value,
): number => {
  const values = table[key];
  if (values === undefined || values.length === 0) return 0;
  if (values.length === 1) {
    values.length = 0;
    return 2;
  }
  if (values[values.length - 1] === value) {
    values.pop();
    return 2;
  }
  return 1;
};

const pushSlot = (slots: Int32Array, pool: Expr[][], key: number, value: Expr) => {
  const slot = slots[key];
  if (slot === -1) {
    slots[key] = pool.length;
    pool.push([value]);
  } else {
    pool[slot].push(value);
  }
};

const popSlot = (slots: Int32Array, pool: Expr[][], key: number) => {
  if (key < slots.length) {
    const slot = slots[key];
    if (slot !== -1) {
      const values = pool[slot];
      if (values.length > 0) values.pop();
    }
  }
};

const getLatestFirstSlot = (slots: Int32Array, pool: Expr[][], key: number) => {
  if (key >= slots.length) return [];
  const slot = slots[key];
  if (slot === -1) return [];
  const values = pool[slot];
  const count = values.length;
  if (count === 0) return [];
  // eslint-disable-next-line unicorn/no-new-array
  const reversed = new Array<Expr>(count);
  for (let index = 0; index < count; index++) reversed[index] = values[count - 1 - index];
  return reversed;
};

const removeIndexed = <Value>(table: (Value[] | undefined)[], key: number, value: Value) => {
  const values = table[key];
  if (values === undefined || values.length === 0) return false;
  if (values.length === 1) values.length = 0;
  else if (values[values.length - 1] === value) values.pop();
  return true;
};

const pushValue = <Key, Value>(table: Map<Key, Value[]>, key: Key, value: Value) => {
  const values = table.get(key);
  if (values === undefined) table.set(key, [value]);
  else values.push(value);
};

type Head = string | Expr;

export const getHead = (expression: Expr): Head | undefined => {
  switch (expression.kind) {
    case "app":
    case "var":
      return expression.symbol;
    case "meta":
    case "tau":
      return expression;
    case "true":
      return "$true";
    case "false":
      return "$false";
    case "all":
      return "A.";
    case "ex":
      return "E.";
    default:
      return undefined;
  }
};

// Removing from a one-element list drops the key whatever the element, as Zenon does.
// Returns 0 if missing/empty, 1 if found without popping, 2 if an element was removed.
const removeElement = <Key, Value>(table: Map<Key, Value[]>, key: Key, value: Value): number => {
  const values = table.get(key);
  if (values === undefined || values.length === 0) return 0;
  if (values.length === 1) {
    values.length = 0;
    return 2;
  }
  if (values[values.length - 1] === value) {
    values.pop();
    return 2;
  }
  return 1;
};

const RELATION_KEY_STRIDE = 134217728;
const EMPTY_INT32 = new Int32Array(0);
const EMPTY_UINT8 = new Uint8Array(0);

const growNegOneArray = (array: Int32Array, minId: number, initialSize: number) => {
  let nextSize = array.length === 0 ? initialSize : array.length * 2;
  while (nextSize <= minId) nextSize *= 2;
  const grown = new Int32Array(nextSize).fill(-1);
  if (array.length > 0) grown.set(array);
  return grown;
};

export const createIndex = (exprs: Expressions) => {
  const trueHeadId = exprs.getSymbolId("$true");
  const falseHeadId = exprs.getSymbolId("$false");
  const allHeadId = exprs.getSymbolId("A.");
  const exHeadId = exprs.getSymbolId("E.");
  const tauHeadId = exprs.getSymbolId("t.");
  const metaHeadId = exprs.getSymbolId("");
  const eqSymbolId = exprs.getSymbolId("=");
  const stringSymbolId = exprs.getSymbolId("$string");

  const getExprHeadSymbolId = (expression: Expr): number => {
    switch (expression.kind) {
      case "app":
      case "var":
        return expression.symbolId;
      case "tau":
        return tauHeadId;
      case "meta":
        return metaHeadId;
      case "true":
        return trueHeadId;
      case "false":
        return falseHeadId;
      case "all":
        return allHeadId;
      case "ex":
        return exHeadId;
      default:
        return -1;
    }
  };

  const getHeadId = (head: Head) =>
    typeof head === "string" ? exprs.getSymbolId(head) * 2 : head.id * 2 + 1;

  const getExprHeadId = (expression: Expr): number => {
    switch (expression.kind) {
      case "app":
      case "var":
        return expression.symbolId * 2;
      case "meta":
      case "tau":
        return expression.id * 2 + 1;
      case "true":
        return trueHeadId * 2;
      case "false":
        return falseHeadId * 2;
      case "all":
        return allHeadId * 2;
      case "ex":
        return exHeadId * 2;
      default:
        return -1;
    }
  };

  const getRelationKey = (relationId: number, headId: number) =>
    relationId * RELATION_KEY_STRIDE + headId;

  let formulaCounts = new Int32Array(128);
  let formulaTopGoalness = new Int32Array(128);
  let formulaLemmaIds = EMPTY_INT32;
  let eqLeftSlot = EMPTY_INT32;
  let eqRightSlot = EMPTY_INT32;
  let neqLeftSlot = EMPTY_INT32;
  let neqRightSlot = EMPTY_INT32;
  const ensureFormulaCapacity = (id: number) => {
    if (id < formulaCounts.length) return;
    let nextSize = formulaCounts.length * 2;
    while (nextSize <= id) nextSize *= 2;
    const nextCounts = new Int32Array(nextSize);
    nextCounts.set(formulaCounts);
    formulaCounts = nextCounts;
    const nextTop = new Int32Array(nextSize);
    nextTop.set(formulaTopGoalness);
    formulaTopGoalness = nextTop;
  };
  const formulaGoalnessStacks = new Map<number, number[]>();
  const positive: (Expr[] | undefined)[] = [];
  const negative: (NotExpr[] | undefined)[] = [];
  const eqTransLeftSym: (RelationExpr[] | undefined)[] = [];
  const eqTransRightSym: (RelationExpr[] | undefined)[] = [];
  const eqNegTransLeftSym: (NegatedRelationExpr[] | undefined)[] = [];
  const eqNegTransRightSym: (NegatedRelationExpr[] | undefined)[] = [];
  const allNegTransLeftSym: (NegatedRelationExpr[] | undefined)[] = [];
  const allNegTransRightSym: (NegatedRelationExpr[] | undefined)[] = [];
  const transLeft = new Map<number, RelationExpr[]>();
  const transRight = new Map<number, RelationExpr[]>();
  const negTransLeft = new Map<number, NegatedRelationExpr[]>();
  const negTransRight = new Map<number, NegatedRelationExpr[]>();
  const allNegTransLeft = new Map<number, NegatedRelationExpr[]>();
  const allNegTransRight = new Map<number, NegatedRelationExpr[]>();
  let transCount = 0;
  let negTransCount = 0;
  const eqLeftPool: Expr[][] = [];
  const eqRightPool: Expr[][] = [];
  const neqLeftPool: Expr[][] = [];
  const neqRightPool: Expr[][] = [];
  const stringEqualities: [Expr, Expr][] = [];
  const reversedStringEqualities: [Expr, Expr][] = [];
  const definitions: (Definition | undefined)[] = [];
  let hasDefinitions = false;
  let lemmaPresent = EMPTY_UINT8;
  const lemmaProofs: Suspect[][] = [];
  let lemmaCount = 0;
  const newLemmaIds: number[] = [];
  const suspects: Suspect[] = [];
  let formulaCount = 0;
  let topFormulaCount = 0;

  const isMember = (formula: Expr) => {
    const id = formula.id;
    return id < formulaCounts.length && formulaCounts[id] > 0;
  };

  const getGoalness = (formula: Expr) => {
    const id = formula.id;
    return id < formulaCounts.length && formulaCounts[id] > 0 ? formulaTopGoalness[id] : 0;
  };

  const getLatestWithGoalnessFromList = <Formula extends Expr>(
    values: Formula[] | undefined,
  ): [Formula, number][] => {
    if (values === undefined || values.length === 0) return [];
    const count = values.length;
    const counts = formulaCounts;
    const top = formulaTopGoalness;
    const capacity = counts.length;
    // eslint-disable-next-line unicorn/no-new-array
    const result = new Array<[Formula, number]>(count);
    for (let index = 0; index < count; index++) {
      const formula = values[count - 1 - index];
      const id = formula.id;
      result[index] = [formula, id < capacity && counts[id] > 0 ? top[id] : 0];
    }
    return result;
  };

  const add = (formula: Expr, goalness: number) => {
    const id = formula.id;
    ensureFormulaCapacity(id);
    const count = formulaCounts[id];
    if (count === 0) {
      formulaCounts[id] = 1;
      formulaTopGoalness[id] = goalness;
    } else {
      const stack = formulaGoalnessStacks.get(id);
      if (stack === undefined) formulaGoalnessStacks.set(id, [formulaTopGoalness[id]]);
      else stack.push(formulaTopGoalness[id]);
      formulaCounts[id] = count + 1;
      formulaTopGoalness[id] = goalness;
    }
    if (formula.kind === "app") {
      if (formula.symbolId === eqSymbolId && formula.args.length === 2) {
        const left = formula.args[0];
        const right = formula.args[1];
        if (left.id >= eqLeftSlot.length) eqLeftSlot = growNegOneArray(eqLeftSlot, left.id, 128);
        if (right.id >= eqRightSlot.length)
          eqRightSlot = growNegOneArray(eqRightSlot, right.id, 128);
        pushSlot(eqLeftSlot, eqLeftPool, left.id, right);
        pushSlot(eqRightSlot, eqRightPool, right.id, left);
        if (
          right.kind === "app" &&
          right.symbolId === stringSymbolId &&
          right.args.length === 1 &&
          right.args[0].kind === "var"
        ) {
          stringEqualities.push([left, right]);
        } else if (
          left.kind === "app" &&
          left.symbolId === stringSymbolId &&
          left.args.length === 1 &&
          left.args[0].kind === "var"
        ) {
          reversedStringEqualities.push([right, left]);
        }
      }
      pushIndexed(positive, formula.symbolId, formula);
    } else if (formula.kind === "not") {
      const inner = formula.args[0];
      if (inner.kind === "app" && inner.symbolId === eqSymbolId && inner.args.length === 2) {
        const left = inner.args[0];
        const right = inner.args[1];
        if (left.id >= neqLeftSlot.length) neqLeftSlot = growNegOneArray(neqLeftSlot, left.id, 128);
        if (right.id >= neqRightSlot.length)
          neqRightSlot = growNegOneArray(neqRightSlot, right.id, 128);
        pushSlot(neqLeftSlot, neqLeftPool, left.id, right);
        pushSlot(neqRightSlot, neqRightPool, right.id, left);
      }
      const headId = getExprHeadSymbolId(inner);
      if (headId !== -1) pushIndexed(negative, headId, formula);
    } else {
      const headId = getExprHeadSymbolId(formula);
      if (headId !== -1) pushIndexed(positive, headId, formula);
    }
    formulaCount++;
    if (formulaCount > topFormulaCount) topFormulaCount = formulaCount;
    if (lemmaCount > 0) {
      const lemmaId = id < formulaLemmaIds.length ? formulaLemmaIds[id] : -1;
      if (lemmaId !== -1) {
        lemmaPresent[lemmaId] = 1;
        if (lemmaProofs[lemmaId].length > 0) newLemmaIds.push(lemmaId);
      }
    }
  };

  const removeTrans = (formula: Expr) => {
    if (transCount === 0 || !isRelation(formula)) return;
    const symbolId = formula.symbolId;
    const isEq = symbolId === eqSymbolId;
    const leftHead = getExprHeadId(formula.args[0]);
    if (leftHead !== -1) {
      const status =
        isEq && (leftHead & 1) === 0
          ? removeIndexedStatus(eqTransLeftSym, leftHead >>> 1, formula)
          : removeElement(transLeft, getRelationKey(symbolId, leftHead), formula);
      if (status === 2) transCount--;
    }
    const rightHead = getExprHeadId(formula.args[1]);
    if (rightHead !== -1) {
      const status =
        isEq && (rightHead & 1) === 0
          ? removeIndexedStatus(eqTransRightSym, rightHead >>> 1, formula)
          : removeElement(transRight, getRelationKey(symbolId, rightHead), formula);
      if (status === 2) transCount--;
    }
  };

  const removeNegTrans = (formula: Expr) => {
    if (negTransCount === 0 || !isNegatedRelation(formula)) return;
    const relation = formula.args[0];
    const symbolId = relation.symbolId;
    const isEq = symbolId === eqSymbolId;
    const leftHead = getExprHeadId(relation.args[0]);
    if (leftHead !== -1) {
      const isSym = (leftHead & 1) === 0;
      const leftStatus =
        isEq && isSym
          ? removeIndexedStatus(eqNegTransLeftSym, leftHead >>> 1, formula)
          : removeElement(negTransLeft, getRelationKey(symbolId, leftHead), formula);
      if (leftStatus !== 0) {
        if (leftStatus === 2) negTransCount--;
        if (isSym) removeIndexedStatus(allNegTransLeftSym, leftHead >>> 1, formula);
        else removeElement(allNegTransLeft, leftHead, formula);
      }
    }
    const rightHead = getExprHeadId(relation.args[1]);
    if (rightHead !== -1) {
      const isSym = (rightHead & 1) === 0;
      const rightStatus =
        isEq && isSym
          ? removeIndexedStatus(eqNegTransRightSym, rightHead >>> 1, formula)
          : removeElement(negTransRight, getRelationKey(symbolId, rightHead), formula);
      if (rightStatus !== 0) {
        if (rightStatus === 2) negTransCount--;
        if (isSym) removeIndexedStatus(allNegTransRightSym, rightHead >>> 1, formula);
        else removeElement(allNegTransRight, rightHead, formula);
      }
    }
  };

  const remove = (formula: Expr) => {
    formulaCount--;
    if (formula.kind === "app") {
      if (formula.args.length === 2) {
        if (transCount > 0) removeTrans(formula);
        if (formula.symbolId === eqSymbolId) {
          const left = formula.args[0];
          const right = formula.args[1];
          popSlot(eqLeftSlot, eqLeftPool, left.id);
          popSlot(eqRightSlot, eqRightPool, right.id);
          if (
            right.kind === "app" &&
            right.symbolId === stringSymbolId &&
            right.args.length === 1 &&
            right.args[0].kind === "var"
          ) {
            stringEqualities.pop();
          } else if (
            left.kind === "app" &&
            left.symbolId === stringSymbolId &&
            left.args.length === 1 &&
            left.args[0].kind === "var"
          ) {
            reversedStringEqualities.pop();
          }
        }
      }
      removeIndexed(positive, formula.symbolId, formula);
    } else if (formula.kind === "not") {
      const inner = formula.args[0];
      if (inner.kind === "app" && inner.args.length === 2) {
        if (negTransCount > 0) removeNegTrans(formula);
        if (inner.symbolId === eqSymbolId) {
          popSlot(neqLeftSlot, neqLeftPool, inner.args[0].id);
          popSlot(neqRightSlot, neqRightPool, inner.args[1].id);
        }
      }
      const headId = getExprHeadSymbolId(inner);
      if (headId !== -1) removeIndexed(negative, headId, formula);
    } else {
      const headId = getExprHeadSymbolId(formula);
      if (headId !== -1) removeIndexed(positive, headId, formula);
    }
    const id = formula.id;
    const count = id < formulaCounts.length ? formulaCounts[id] : 0;
    if (count > 0) {
      const nextCount = count - 1;
      formulaCounts[id] = nextCount;
      if (nextCount > 0) {
        const stack = formulaGoalnessStacks.get(id);
        if (stack !== undefined) {
          formulaTopGoalness[id] = stack.pop() ?? 0;
          if (stack.length === 0) formulaGoalnessStacks.delete(id);
        }
      }
    }
    if (lemmaCount > 0) {
      const lemmaId = id < formulaLemmaIds.length ? formulaLemmaIds[id] : -1;
      if (lemmaId !== -1) lemmaPresent[lemmaId] = 0;
    }
  };

  const addTrans = (formula: RelationExpr) => {
    const symbolId = formula.symbolId;
    const isEq = symbolId === eqSymbolId;
    const leftHead = getExprHeadId(formula.args[0]);
    if (leftHead === -1) return false;
    if (isEq && (leftHead & 1) === 0) pushIndexed(eqTransLeftSym, leftHead >>> 1, formula);
    else pushValue(transLeft, getRelationKey(symbolId, leftHead), formula);
    transCount++;
    const rightHead = getExprHeadId(formula.args[1]);
    if (rightHead === -1) return false;
    if (isEq && (rightHead & 1) === 0) pushIndexed(eqTransRightSym, rightHead >>> 1, formula);
    else pushValue(transRight, getRelationKey(symbolId, rightHead), formula);
    transCount++;
    return true;
  };

  const addNegTrans = (formula: NegatedRelationExpr) => {
    const relation = formula.args[0];
    const symbolId = relation.symbolId;
    const isEq = symbolId === eqSymbolId;
    const leftHead = getExprHeadId(relation.args[0]);
    if (leftHead !== -1) {
      if ((leftHead & 1) === 0) {
        const sym = leftHead >>> 1;
        if (isEq) pushIndexed(eqNegTransLeftSym, sym, formula);
        else pushValue(negTransLeft, getRelationKey(symbolId, leftHead), formula);
        pushIndexed(allNegTransLeftSym, sym, formula);
      } else {
        pushValue(negTransLeft, getRelationKey(symbolId, leftHead), formula);
        pushValue(allNegTransLeft, leftHead, formula);
      }
      negTransCount++;
    }
    const rightHead = getExprHeadId(relation.args[1]);
    if (rightHead !== -1) {
      if ((rightHead & 1) === 0) {
        const sym = rightHead >>> 1;
        if (isEq) pushIndexed(eqNegTransRightSym, sym, formula);
        else pushValue(negTransRight, getRelationKey(symbolId, rightHead), formula);
        pushIndexed(allNegTransRightSym, sym, formula);
      } else {
        pushValue(negTransRight, getRelationKey(symbolId, rightHead), formula);
        pushValue(allNegTransRight, rightHead, formula);
      }
      negTransCount++;
    }
  };

  const addLemma = (proof: Proof) => {
    const conclusions = proof.conclusions;
    const count = conclusions.length;
    const lemmaIds = new Int32Array(count);
    for (let position = 0; position < count; position++) {
      const id = conclusions[position].id;
      ensureFormulaCapacity(id);
      if (id >= formulaLemmaIds.length) {
        formulaLemmaIds = growNegOneArray(formulaLemmaIds, id, 128);
      }
      let lemmaId = formulaLemmaIds[id];
      if (lemmaId === -1) {
        lemmaId = lemmaCount++;
        formulaLemmaIds[id] = lemmaId;
        if (lemmaId >= lemmaPresent.length) {
          const grown = new Uint8Array(lemmaPresent.length === 0 ? 64 : lemmaPresent.length * 2);
          if (lemmaPresent.length > 0) grown.set(lemmaPresent);
          lemmaPresent = grown;
        }
        lemmaPresent[lemmaId] = formulaCounts[id] > 0 ? 1 : 0;
        lemmaProofs.push([]);
      }
      lemmaIds[position] = lemmaId;
    }
    suspects.push({ proof, cursor: 0, lemmaIds });
  };

  const searchLemma = (): Proof | undefined => {
    const present = lemmaPresent;
    for (let position = newLemmaIds.length - 1; position >= 0; position--) {
      const lemmaId = newLemmaIds[position];
      if (present[lemmaId] !== 0) {
        const proofs = lemmaProofs[lemmaId];
        const length = proofs.length;
        if (length > 0) {
          for (let index = 0; index < length; index++) suspects.push(proofs[index]);
          proofs.length = 0;
        }
      }
    }
    newLemmaIds.length = 0;
    while (suspects.length > 0) {
      const suspect = suspects[suspects.length - 1];
      const ids = suspect.lemmaIds;
      const count = ids.length;
      const cursor = suspect.cursor;
      let missing = -1;
      for (let index = cursor; index < count; index++) {
        if (present[ids[index]] === 0) {
          missing = index;
          break;
        }
      }
      if (missing === -1) {
        for (let index = 0; index < cursor; index++) {
          if (present[ids[index]] === 0) {
            missing = index;
            break;
          }
        }
      }
      if (missing === -1) return suspect.proof;
      suspects.pop();
      lemmaProofs[ids[missing]].push(suspect);
      suspect.cursor = missing + 1;
    }
    return undefined;
  };

  const getTransLeftById = (relationId: number, headId: number) =>
    relationId === eqSymbolId && (headId & 1) === 0
      ? eqTransLeftSym[headId >>> 1]
      : transLeft.get(getRelationKey(relationId, headId));

  const getTransRightById = (relationId: number, headId: number) =>
    relationId === eqSymbolId && (headId & 1) === 0
      ? eqTransRightSym[headId >>> 1]
      : transRight.get(getRelationKey(relationId, headId));

  const getNegTransLeftById = (relationId: number, headId: number) =>
    relationId === eqSymbolId && (headId & 1) === 0
      ? eqNegTransLeftSym[headId >>> 1]
      : negTransLeft.get(getRelationKey(relationId, headId));

  const getNegTransRightById = (relationId: number, headId: number) =>
    relationId === eqSymbolId && (headId & 1) === 0
      ? eqNegTransRightSym[headId >>> 1]
      : negTransRight.get(getRelationKey(relationId, headId));

  const getAllNegTransLeftById = (headId: number) =>
    (headId & 1) === 0 ? allNegTransLeftSym[headId >>> 1] : allNegTransLeft.get(headId);

  const getAllNegTransRightById = (headId: number) =>
    (headId & 1) === 0 ? allNegTransRightSym[headId >>> 1] : allNegTransRight.get(headId);

  return {
    add,
    remove,
    isMember,
    getGoalness,
    findPositive: (symbol: string) =>
      getLatestWithGoalnessFromList(positive[exprs.getSymbolId(symbol)]),
    findNegative: (symbol: string) =>
      getLatestWithGoalnessFromList(negative[exprs.getSymbolId(symbol)]),
    getPositive: (symbol: string) => positive[exprs.getSymbolId(symbol)],
    getNegative: (symbol: string) => negative[exprs.getSymbolId(symbol)],
    getPositiveById: (symbolId: number) => positive[symbolId],
    getNegativeById: (symbolId: number) => negative[symbolId],
    getHeadIdOfExpr: getExprHeadId,
    findEqualRight: (term: Expr) => getLatestFirstSlot(eqLeftSlot, eqLeftPool, term.id),
    findEqualLeft: (term: Expr) => getLatestFirstSlot(eqRightSlot, eqRightPool, term.id),
    getEqualRightRaw: (term: Expr) => {
      const id = term.id;
      if (id >= eqLeftSlot.length) return undefined;
      const slot = eqLeftSlot[id];
      return slot === -1 ? undefined : eqLeftPool[slot];
    },
    getEqualLeftRaw: (term: Expr) => {
      const id = term.id;
      if (id >= eqRightSlot.length) return undefined;
      const slot = eqRightSlot[id];
      return slot === -1 ? undefined : eqRightPool[slot];
    },
    findDisequalities: (term: Expr) => [
      ...getLatestFirstSlot(neqLeftSlot, neqLeftPool, term.id).map((other) =>
        exprs.enot(exprs.eeq(term, other)),
      ),
      ...getLatestFirstSlot(neqRightSlot, neqRightPool, term.id).map((other) =>
        exprs.enot(exprs.eeq(other, term)),
      ),
    ],
    getStringEqualities: () => stringEqualities,
    getReversedStringEqualities: () => reversedStringEqualities,
    addTrans,
    addNegTrans,
    findTransLeft: (relation: string, head: Head) =>
      getLatestWithGoalnessFromList(getTransLeftById(exprs.getSymbolId(relation), getHeadId(head))),
    findTransRight: (relation: string, head: Head) =>
      getLatestWithGoalnessFromList(
        getTransRightById(exprs.getSymbolId(relation), getHeadId(head)),
      ),
    findNegTransLeft: (relation: string, head: Head) =>
      getLatestWithGoalnessFromList(
        getNegTransLeftById(exprs.getSymbolId(relation), getHeadId(head)),
      ),
    findNegTransRight: (relation: string, head: Head) =>
      getLatestWithGoalnessFromList(
        getNegTransRightById(exprs.getSymbolId(relation), getHeadId(head)),
      ),
    findAllNegTransLeft: (head: Head) =>
      getLatestWithGoalnessFromList(getAllNegTransLeftById(getHeadId(head))),
    findAllNegTransRight: (head: Head) =>
      getLatestWithGoalnessFromList(getAllNegTransRightById(getHeadId(head))),
    getTransLeftRaw: (relation: string, head: Head) =>
      getTransLeftById(exprs.getSymbolId(relation), getHeadId(head)),
    getTransRightRaw: (relation: string, head: Head) =>
      getTransRightById(exprs.getSymbolId(relation), getHeadId(head)),
    getNegTransLeftRaw: (relation: string, head: Head) =>
      getNegTransLeftById(exprs.getSymbolId(relation), getHeadId(head)),
    getNegTransRightRaw: (relation: string, head: Head) =>
      getNegTransRightById(exprs.getSymbolId(relation), getHeadId(head)),
    getAllNegTransLeftRaw: (head: Head) => getAllNegTransLeftById(getHeadId(head)),
    getAllNegTransRightRaw: (head: Head) => getAllNegTransRightById(getHeadId(head)),
    getTransLeftById,
    getTransRightById,
    getNegTransLeftById,
    getNegTransRightById,
    getAllNegTransLeftById,
    getAllNegTransRightById,
    addLemma,
    searchLemma,
    hasPendingLemma: () => newLemmaIds.length > 0 || suspects.length > 0,
    addDefinition: (definition: Definition) => {
      definitions[exprs.getSymbolId(definition.symbol)] = definition;
      hasDefinitions = true;
    },
    getDefinition: (symbol: string) =>
      hasDefinitions ? definitions[exprs.getSymbolId(symbol)] : undefined,
    getDefinitionById: (symbolId: number) => (hasDefinitions ? definitions[symbolId] : undefined),
    getTopFormulaCount: () => topFormulaCount,
  };
};

export type Index = ReturnType<typeof createIndex>;
