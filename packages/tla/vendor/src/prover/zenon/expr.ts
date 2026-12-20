import { TlaZenonError } from "../../errors";
import { combine, createHasher, toInt63, type Int63 } from "./ocaml";

interface ExprData {
  id: number;
  symbolId: number;
  ocamlHash: number;
  structHash: number;
  freeVarsMask: number;
  freeVars: string[];
  size: number;
  taus: number;
  metas: Expr[];
  negation: NotExpr | undefined;
}

export const EQ_ID = 16;
export const IN_ID = 17;
export const FAPPLY_ID = 18;
export const STRING_ID = 19;

export interface VarExpr extends ExprData {
  kind: "var";
  symbol: string;
  args: [];
}

interface MetaExpr extends ExprData {
  kind: "meta";
  symbol: "";
  args: [Expr];
}

export interface AppExpr extends ExprData {
  kind: "app";
  symbol: string;
  args: Expr[];
}

export interface NotExpr extends ExprData {
  kind: "not";
  symbol: "";
  args: [Expr];
}

interface BinaryExpr extends ExprData {
  kind: "and" | "or" | "imply" | "equiv";
  symbol: "";
  args: [Expr, Expr];
}

interface ConstantExpr extends ExprData {
  kind: "true" | "false";
  symbol: "";
  args: [];
}

export interface BinderExpr extends ExprData {
  kind: "all" | "ex" | "tau" | "lam";
  symbol: string;
  args: [VarExpr, Expr];
}

export type Expr = VarExpr | MetaExpr | AppExpr | NotExpr | BinaryExpr | ConstantExpr | BinderExpr;

export type ExprKind = Expr["kind"];

export type RelationExpr = AppExpr & { args: [Expr, Expr] };

export type NegatedRelationExpr = NotExpr & { args: [RelationExpr] };

const VAR_PREFIX = "zenon_V";
export const UNIVERSE = "zenon_U";
export const GOAL_NAME = "zenon_G";

const SKELETONS = {
  true: toInt63(0xb063cd7),
  false: toInt63(0xd5ab9f0),
  meta: toInt63(0x33d092c),
  app: toInt63(0x33b9c25),
  not: toInt63(0x7c3e7d2),
  and: toInt63(0xccdc15b),
  or: toInt63(0x49b55b9),
  imply: toInt63(0x7ebfa6f),
  equiv: toInt63(0xb0f18f7),
  all: toInt63(0xfb437ff),
  ex: toInt63(0x0716b52),
  tau: toInt63(0x4ae7fad),
  lam: toInt63(0x24adcb3),
};

const ZERO = toInt63(0);
const OCAML_HASHER = createHasher();

const FNV_PRIME = 0x01000193;

const STRUCT_TAGS = {
  var: 1,
  true: 2,
  false: 3,
  meta: 4,
  not: 5,
  and: 6,
  or: 7,
  imply: 8,
  equiv: 9,
  all: 10,
  ex: 11,
  tau: 12,
  lam: 13,
};

const getStringBitMask = (value: string) => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), FNV_PRIME);
  }
  return (1 << (hash & 31)) | (1 << ((hash >>> 5) & 31));
};

const getFreeVarsMask = (names: string[]) => {
  let mask = 0;
  for (let index = 0; index < names.length; index++) {
    mask |= getStringBitMask(names[index]);
  }
  return mask;
};

const getOcamlSkeleton = (expression: Expr): Int63 => {
  switch (expression.kind) {
    case "true":
      return SKELETONS.true;
    case "false":
      return SKELETONS.false;
    case "var":
      return ZERO;
    case "meta":
      return combine(SKELETONS.meta, getOcamlSkeleton(expression.args[0]));
    case "not":
      return combine(SKELETONS.not, getOcamlSkeleton(expression.args[0]));
    case "app": {
      let skeleton = toInt63(OCAML_HASHER.hashString(expression.symbol));
      for (let index = 0; index < expression.args.length; index++) {
        skeleton = combine(getOcamlSkeleton(expression.args[index]), skeleton);
      }
      return combine(SKELETONS.app, skeleton);
    }
    case "and":
    case "or":
    case "imply":
    case "equiv":
      return combine(
        SKELETONS[expression.kind],
        combine(getOcamlSkeleton(expression.args[0]), getOcamlSkeleton(expression.args[1])),
      );
    default:
      return combine(
        SKELETONS[expression.kind],
        combine(
          toInt63(OCAML_HASHER.hashString(expression.symbol)),
          getOcamlSkeleton(expression.args[1]),
        ),
      );
  }
};

const getOcamlHash = (expression: Expr) => {
  if (expression.ocamlHash !== -1) return expression.ocamlHash;
  const skeleton = getOcamlSkeleton(expression);
  const hash = OCAML_HASHER.hashIntAndStrings(skeleton.high, skeleton.low, expression.freeVars);
  expression.ocamlHash = hash;
  return hash;
};

const makeConstant = (
  kind: "true" | "false",
  id: number,
  skeleton: Int63,
  structHash: number,
): ConstantExpr => ({
  id,
  symbolId: 0,
  kind,
  symbol: "",
  args: [],
  ocamlHash: OCAML_HASHER.hashIntAndStrings(skeleton.high, skeleton.low, []),
  structHash,
  freeVarsMask: 0,
  freeVars: [],
  size: 1,
  taus: 0,
  metas: [],
  negation: undefined,
});

export const TRUE = makeConstant("true", 0, SKELETONS.true, STRUCT_TAGS.true);
export const FALSE = makeConstant("false", 1, SKELETONS.false, STRUCT_TAGS.false);

const isBinary = (expression: Expr): expression is BinaryExpr =>
  expression.kind === "and" ||
  expression.kind === "or" ||
  expression.kind === "imply" ||
  expression.kind === "equiv";

const isBinder = (expression: Expr): expression is BinderExpr =>
  expression.kind === "all" ||
  expression.kind === "ex" ||
  expression.kind === "tau" ||
  expression.kind === "lam";

const containsName = (list: string[], name: string): boolean => {
  for (let index = 0; index < list.length; index++) {
    if (list[index] === name) return true;
  }
  return false;
};

const unionNamesWithMask = (
  left: string[],
  leftMask: number,
  right: string[],
  rightMask: number,
): string[] => {
  const leftLen = left.length;
  if (leftLen === 0 || left === right) return right;
  const rightLen = right.length;
  if (rightLen === 0) return left;
  if ((leftMask & rightMask) === 0) {
    const result: string[] = [];
    result.length = leftLen + rightLen;
    for (let index = 0; index < leftLen; index++) result[index] = left[leftLen - 1 - index];
    for (let index = 0; index < rightLen; index++) result[leftLen + index] = right[index];
    return result;
  }
  if (leftLen === 1) {
    const name = left[0];
    if ((leftMask & rightMask) !== leftMask || !containsName(right, name)) {
      const result: string[] = [];
      result.length = rightLen + 1;
      result[0] = name;
      for (let index = 0; index < rightLen; index++) result[index + 1] = right[index];
      return result;
    }
    return right;
  }
  let added: string[] | undefined;
  for (let index = 0; index < leftLen; index++) {
    const name = left[index];
    if (!containsName(right, name)) {
      if (added === undefined) added = [name];
      else added.push(name);
    }
  }
  if (added === undefined) return right;
  const addedLen = added.length;
  const result: string[] = [];
  result.length = addedLen + rightLen;
  for (let index = 0; index < addedLen; index++) result[index] = added[addedLen - 1 - index];
  for (let index = 0; index < rightLen; index++) result[addedLen + index] = right[index];
  return result;
};

const unionNames = (left: string[], right: string[]) => {
  const leftLen = left.length;
  if (leftLen === 0 || left === right) return right;
  const rightLen = right.length;
  if (rightLen === 0) return left;
  if (leftLen === 1) {
    const name = left[0];
    if (containsName(right, name)) return right;
    const result: string[] = [];
    result.length = rightLen + 1;
    result[0] = name;
    for (let index = 0; index < rightLen; index++) result[index + 1] = right[index];
    return result;
  }
  let added: string[] | undefined;
  for (let index = 0; index < leftLen; index++) {
    const name = left[index];
    if (!containsName(right, name)) {
      if (added === undefined) added = [name];
      else added.push(name);
    }
  }
  if (added === undefined) return right;
  const addedLen = added.length;
  const result: string[] = [];
  result.length = addedLen + rightLen;
  for (let index = 0; index < addedLen; index++) result[index] = added[addedLen - 1 - index];
  for (let index = 0; index < rightLen; index++) result[addedLen + index] = right[index];
  return result;
};

const removeName = (name: string, names: string[]) => {
  const index = names.indexOf(name);
  return index === -1 ? names : [...names.slice(0, index), ...names.slice(index + 1)];
};

export const difference = (left: Expr[], right: Expr[]) =>
  left.filter((inner) => !right.includes(inner));

const NO_STRINGS: string[] = [];
const NO_EXPRS: Expr[] = [];
const NO_ARGS: [] = [];
const EMPTY_INT32 = new Int32Array(0);
const BINARY_KEYS = { and: 1, or: 2, imply: 3, equiv: 4 };

const containsExpr = (list: Expr[], item: Expr): boolean => {
  for (let index = 0; index < list.length; index++) {
    if (list[index] === item) return true;
  }
  return false;
};

export const union = (left: Expr[], right: Expr[]) => {
  const leftLen = left.length;
  if (leftLen === 0 || left === right) return right;
  const rightLen = right.length;
  if (rightLen === 0) {
    if (leftLen === 1) return left;
    const reversed: Expr[] = [];
    reversed.length = leftLen;
    for (let index = 0; index < leftLen; index++) reversed[index] = left[leftLen - 1 - index];
    return reversed;
  }
  if (leftLen === 1) {
    const item = left[0];
    if (containsExpr(right, item)) return right;
    const result: Expr[] = [];
    result.length = rightLen + 1;
    result[0] = item;
    for (let index = 0; index < rightLen; index++) result[index + 1] = right[index];
    return result;
  }
  let added: Expr[] | undefined;
  for (let index = 0; index < leftLen; index++) {
    const item = left[index];
    if (!containsExpr(right, item)) {
      if (added === undefined) added = [item];
      else added.push(item);
    }
  }
  if (added === undefined) return right;
  const addedLen = added.length;
  const result: Expr[] = [];
  result.length = addedLen + rightLen;
  for (let index = 0; index < addedLen; index++) result[index] = added[addedLen - 1 - index];
  for (let index = 0; index < rightLen; index++) result[addedLen + index] = right[index];
  return result;
};

export const isDisjoint = (left: Expr[], right: Expr[]) =>
  !left.some((inner) => right.includes(inner));

const intersects = (env: Expr[], names: string[]) =>
  names.some((name) => env.some((variable) => variable.symbol === name));

const isSameBinding = (leftEnv: Expr[], left: Expr, rightEnv: Expr[], right: Expr) => {
  const leftIndex = leftEnv.indexOf(left);
  const rightIndex = rightEnv.indexOf(right);
  return leftIndex === -1 ? rightIndex === -1 && left === right : leftIndex === rightIndex;
};

const isEqualInEnv = (leftEnv: Expr[], rightEnv: Expr[], left: Expr, right: Expr): boolean => {
  const isLeftBound = intersects(leftEnv, left.freeVars);
  const isRightBound = intersects(rightEnv, right.freeVars);
  if (!isLeftBound && !isRightBound) return left === right;
  if (!isLeftBound || !isRightBound || left.kind !== right.kind) return false;
  switch (left.kind) {
    case "var":
      return isSameBinding(leftEnv, left, rightEnv, right);
    case "meta":
      return right.kind === "meta" && left.args[0] === right.args[0];
    case "app":
      return (
        right.kind === "app" &&
        left.symbol === right.symbol &&
        left.args.length === right.args.length &&
        left.args.every((inner, index) => isEqualInEnv(leftEnv, rightEnv, inner, right.args[index]))
      );
    case "not":
      return right.kind === "not" && isEqualInEnv(leftEnv, rightEnv, left.args[0], right.args[0]);
    case "and":
    case "or":
    case "imply":
    case "equiv":
      return (
        isBinary(right) &&
        isEqualInEnv(leftEnv, rightEnv, left.args[0], right.args[0]) &&
        isEqualInEnv(leftEnv, rightEnv, left.args[1], right.args[1])
      );
    case "true":
    case "false":
      return true;
    default:
      return (
        isBinder(right) &&
        left.args[1].freeVars.includes(left.args[0].symbol) ===
          right.args[1].freeVars.includes(right.args[0].symbol) &&
        isEqualInEnv(
          [left.args[0], ...leftEnv],
          [right.args[0], ...rightEnv],
          left.args[1],
          right.args[1],
        )
      );
  }
};

const isEqualBody = (leftVar: Expr, rightVar: Expr, left: Expr, right: Expr) => {
  const isLeftBound = left.freeVars.includes(leftVar.symbol);
  const isRightBound = right.freeVars.includes(rightVar.symbol);
  return (
    (!isLeftBound && !isRightBound && left === right) ||
    (isLeftBound && isRightBound && isEqualInEnv([leftVar], [rightVar], left, right))
  );
};

const isSameBinder = (left: BinderExpr, right: BinderExpr) =>
  left.kind === right.kind &&
  left.symbol === right.symbol &&
  (left.args[0] === right.args[0]
    ? left.args[1] === right.args[1]
    : isEqualBody(left.args[0], right.args[0], left.args[1], right.args[1]));

export const isApp = <Symbol extends string>(
  expression: Expr,
  symbol: Symbol,
  arity?: number,
): expression is AppExpr & { symbol: Symbol } =>
  expression.kind === "app" &&
  expression.symbol === symbol &&
  (arity === undefined || expression.args.length === arity);

export const getStringName = (expression: Expr) =>
  isApp(expression, "$string", 1) && expression.args[0].kind === "var"
    ? expression.args[0].symbol
    : undefined;

export const isMeta = (expression: Expr): expression is MetaExpr => expression.kind === "meta";

export const isRelation = (expression: Expr): expression is RelationExpr =>
  expression.kind === "app" && expression.args.length === 2;

export const isNegatedRelation = (expression: Expr): expression is NegatedRelationExpr =>
  expression.kind === "not" && isRelation(expression.args[0]);

export const compareExprs = (left: Expr, right: Expr): number => {
  const leftHash = getOcamlHash(left);
  const rightHash = getOcamlHash(right);
  if (leftHash !== rightHash) return leftHash < rightHash ? -1 : 1;
  if (left === right) return 0;
  if (left.kind !== right.kind) return left.kind < right.kind ? -1 : 1;
  if (left.symbol !== right.symbol) return left.symbol < right.symbol ? -1 : 1;
  if (left.args.length !== right.args.length) return left.args.length - right.args.length;
  for (let index = 0; index < left.args.length; index++) {
    const order = compareExprs(left.args[index], right.args[index]);
    if (order !== 0) return order;
  }
  return 0;
};

const NO_PAIRS: readonly [Expr, Expr][] = [];

const xpreunify = (
  accu: readonly [Expr, Expr][],
  left: Expr,
  right: Expr,
): readonly [Expr, Expr][] | undefined => {
  if (left === right) return accu;
  if (left.kind === "app" && right.kind === "app" && left.symbol === right.symbol) {
    let current: readonly [Expr, Expr][] | undefined = accu;
    for (let index = 0; index < left.args.length && current !== undefined; index++)
      current = xpreunify(current, left.args[index], right.args[index]);
    return current;
  }
  if (left.kind === "meta") return [[left.args[0], right], ...accu];
  if (right.kind === "meta") return [[right.args[0], left], ...accu];
  return undefined;
};

export const preunify = (left: Expr, right: Expr) => xpreunify(NO_PAIRS, left, right) ?? NO_PAIRS;

type Substitution = [Expr, Expr][];

const lookup = (map: Substitution, variable: Expr) => {
  for (let index = 0; index < map.length; index++) {
    if (map[index][0] === variable) return map[index][1];
  }
  return undefined;
};

const isIrrelevant = (names: string[], map: Substitution) => {
  if (names.length === 0 || map.length === 0) return true;
  if (map.length === 1) {
    const target = map[0][0].symbol;
    for (let index = 0; index < names.length; index++) {
      if (names[index] === target) return false;
    }
    return true;
  }
  for (let index = 0; index < names.length; index++) {
    const name = names[index];
    for (let pairIndex = 0; pairIndex < map.length; pairIndex++) {
      if (map[pairIndex][0].symbol === name) return false;
    }
  }
  return true;
};

const hasConflict = (variable: Expr, map: Substitution) => {
  const symbol = variable.symbol;
  for (let index = 0; index < map.length; index++) {
    if (map[index][1].freeVars.includes(symbol)) return true;
  }
  return false;
};

const formatVarName = (index: number) => {
  let remaining = index;
  let letters = "";
  while (remaining > 0) {
    const offset = (remaining - 1) % 26;
    letters += String.fromCharCode(97 + offset);
    remaining = (remaining - 1 - offset) / 26;
  }
  return VAR_PREFIX + letters;
};

export interface AppFrameStep {
  kind: "app";
  symbol: string;
  symbolId: number;
  args: readonly Expr[];
  position: number;
}

export type FrameStep = { kind: "not" } | AppFrameStep;

interface PendingPathLambda {
  kind: "pending";
  steps: readonly FrameStep[];
  holeIndex: number;
  exactHash2: number;
  structHash: number;
  freeVarsMask: number;
  materialized: BinderExpr | undefined;
}

export type PathLambdaHandle = BinderExpr | PendingPathLambda;

const EMPTY_STEPS: readonly FrameStep[] = [];

const cloneSteps = (steps: readonly FrameStep[], count = steps.length): readonly FrameStep[] => {
  if (count === 0) return EMPTY_STEPS;
  const copy: FrameStep[] = [];
  copy.length = count;
  for (let index = 0; index < count; index++) {
    const step = steps[index];
    copy[index] =
      step.kind === "not"
        ? step
        : {
            kind: "app",
            symbol: step.symbol,
            symbolId: step.symbolId,
            args: step.args,
            position: step.position,
          };
  }
  return copy;
};

const isSameSteps = (
  left: readonly FrameStep[],
  right: readonly FrameStep[],
  rightLength = right.length,
): boolean => {
  const length = left.length;
  if (length !== rightLength) return false;
  for (let index = length - 1; index >= 0; index--) {
    const leftStep = left[index];
    const rightStep = right[index];
    if (leftStep.kind !== rightStep.kind) return false;
    if (leftStep.kind === "app" && rightStep.kind === "app") {
      if (leftStep.symbolId !== rightStep.symbolId || leftStep.position !== rightStep.position) {
        return false;
      }
      const leftArgs = leftStep.args;
      const rightArgs = rightStep.args;
      const argLen = leftArgs.length;
      if (argLen !== rightArgs.length) return false;
      if (argLen === 2) {
        const other = 1 - leftStep.position;
        if (leftArgs[other] !== rightArgs[other]) return false;
      } else {
        for (let argIndex = 0; argIndex < argLen; argIndex++) {
          if (argIndex !== leftStep.position && leftArgs[argIndex] !== rightArgs[argIndex]) {
            return false;
          }
        }
      }
    }
  }
  return true;
};

const isPathMatchingExpr = (
  boundVar: VarExpr,
  expression: Expr,
  steps: readonly FrameStep[],
  depth: number,
  length = steps.length,
): boolean => {
  let current = expression;
  for (let index = depth; index < length; index++) {
    const step = steps[index];
    if (step.kind === "not") {
      if (current.kind !== "not") return false;
      current = current.args[0];
    } else {
      if (
        current.kind !== "app" ||
        current.symbolId !== step.symbolId ||
        current.args.length !== step.args.length
      ) {
        return false;
      }
      for (let argIndex = 0; argIndex < step.args.length; argIndex++) {
        if (argIndex !== step.position && current.args[argIndex] !== step.args[argIndex]) {
          return false;
        }
      }
      current = current.args[step.position];
    }
  }
  return current === boundVar;
};

export const createExpressions = () => {
  const binders = new Map<number, BinderExpr[]>();
  const emptyLamBinders = new Map<number, PathLambdaHandle[]>();
  let hasMaterializedEmptyLam = false;
  const pendingByExact = new Map<number, PendingPathLambda[]>();
  const vars = new Map<string, VarExpr>();
  let notTrue: NotExpr | undefined;
  let notFalse: NotExpr | undefined;
  const metaExprs = new Map<number, MetaExpr>();
  let binLogMask = 127;
  let binLogTriples = new Int32Array(128 * 4);
  let binLogVal: (BinaryExpr | undefined)[] = [];
  binLogVal.length = 128;
  let binLogCount = 0;
  const symbolIds = new Map<string, number>();
  const symbolById: string[] = [];
  symbolById[EQ_ID] = "=";
  symbolById[IN_ID] = "TLA.in";
  symbolById[FAPPLY_ID] = "TLA.fapply";
  symbolById[STRING_ID] = "$string";
  let appMask = 127;
  let appKeys = new Int32Array(128);
  let appValues: (AppExpr | undefined)[] = [];
  appValues.length = 128;
  let appCount = 0;
  let binMask = 255;
  let binTriples = new Int32Array(256 * 4);
  let binVal: (AppExpr | undefined)[] = [];
  binVal.length = 256;
  let binCount = 0;
  let nextId = FALSE.id + 1;
  let createdCount = 0;
  // Zenon's Ext_focal takes the first five fresh names at startup, so the first name Zenon gives out is zenon_Vf.
  let nameIndex = 5;

  const DOMAIN_ID = 20;
  const SUBSETEQ_ID = 21;
  const CUP_ID = 22;
  const CAP_ID = 23;
  const SETMINUS_ID = 24;
  symbolIds.set("=", EQ_ID);
  symbolIds.set("TLA.in", IN_ID);
  symbolIds.set("TLA.fapply", FAPPLY_ID);
  symbolIds.set("$string", STRING_ID);
  symbolIds.set("TLA.DOMAIN", DOMAIN_ID);
  symbolIds.set("TLA.subseteq", SUBSETEQ_ID);
  symbolIds.set("TLA.cup", CUP_ID);
  symbolIds.set("TLA.cap", CAP_ID);
  symbolIds.set("TLA.setminus", SETMINUS_ID);
  symbolById[DOMAIN_ID] = "TLA.DOMAIN";
  symbolById[SUBSETEQ_ID] = "TLA.subseteq";
  symbolById[CUP_ID] = "TLA.cup";
  symbolById[CAP_ID] = "TLA.cap";
  symbolById[SETMINUS_ID] = "TLA.setminus";

  const growApps = () => {
    const oldKeys = appKeys;
    const oldValues = appValues;
    const nextSize = oldKeys.length * 2;
    const mask = nextSize - 1;
    const nextKeys = new Int32Array(nextSize);
    const nextValues: (AppExpr | undefined)[] = [];
    nextValues.length = nextSize;
    for (let index = 0; index < oldValues.length; index++) {
      const value = oldValues[index];
      if (value === undefined) continue;
      const key = oldKeys[index];
      let slot = key & mask;
      while (nextValues[slot] !== undefined) slot = (slot + 1) & mask;
      nextKeys[slot] = key;
      nextValues[slot] = value;
    }
    appMask = mask;
    appKeys = nextKeys;
    appValues = nextValues;
  };

  const growBinApps = () => {
    const oldTriples = binTriples;
    const oldVal = binVal;
    const oldSize = oldVal.length;
    const nextSize = oldSize * 2;
    const mask = nextSize - 1;
    const nextTriples = new Int32Array(nextSize * 4);
    const nextVal: (AppExpr | undefined)[] = [];
    nextVal.length = nextSize;
    for (let index = 0; index < oldSize; index++) {
      const oldBase = index << 2;
      const sym = oldTriples[oldBase];
      if (sym === 0) continue;
      const a = oldTriples[oldBase + 1];
      const b = oldTriples[oldBase + 2];
      let slot = (Math.imul(Math.imul(sym, FNV_PRIME) ^ a, FNV_PRIME) ^ b) & mask;
      while (nextTriples[slot << 2] !== 0) slot = (slot + 1) & mask;
      const nextBase = slot << 2;
      nextTriples[nextBase] = sym;
      nextTriples[nextBase + 1] = a;
      nextTriples[nextBase + 2] = b;
      nextVal[slot] = oldVal[index];
    }
    binMask = mask;
    binTriples = nextTriples;
    binVal = nextVal;
  };

  const growBinLogs = () => {
    const oldTriples = binLogTriples;
    const oldVal = binLogVal;
    const oldSize = oldVal.length;
    const nextSize = oldSize * 2;
    const mask = nextSize - 1;
    const nextTriples = new Int32Array(nextSize * 4);
    const nextVal: (BinaryExpr | undefined)[] = [];
    nextVal.length = nextSize;
    for (let index = 0; index < oldSize; index++) {
      const oldBase = index << 2;
      const tag = oldTriples[oldBase];
      if (tag === 0) continue;
      const leftId = oldTriples[oldBase + 1];
      const rightId = oldTriples[oldBase + 2];
      let slot = (Math.imul(Math.imul(tag, FNV_PRIME) ^ leftId, FNV_PRIME) ^ rightId) & mask;
      while (nextTriples[slot << 2] !== 0) slot = (slot + 1) & mask;
      const nextBase = slot << 2;
      nextTriples[nextBase] = tag;
      nextTriples[nextBase + 1] = leftId;
      nextTriples[nextBase + 2] = rightId;
      nextVal[slot] = oldVal[index];
    }
    binLogMask = mask;
    binLogTriples = nextTriples;
    binLogVal = nextVal;
  };

  const getSymbolId = (symbol: string) => {
    if (symbol === "=") return EQ_ID;
    if (symbol === "TLA.in") return IN_ID;
    if (symbol === "TLA.fapply") return FAPPLY_ID;
    if (symbol === "$string") return STRING_ID;
    const known = symbolIds.get(symbol);
    if (known !== undefined) return known;
    const created = symbolIds.size + 16;
    symbolIds.set(symbol, created);
    symbolById[created] = symbol;
    return created;
  };

  const getBinderBucketKey = (structHash: number, freeVarsMask: number) =>
    Math.imul(structHash, FNV_PRIME) ^ freeVarsMask;

  const materializePending = (pending: PendingPathLambda): BinderExpr => {
    if (pending.materialized !== undefined) return pending.materialized;
    const hole = materializeVar(pending.holeIndex);
    let frame: Expr = hole;
    const steps = pending.steps;
    for (let index = steps.length - 1; index >= 0; index--) {
      const step = steps[index];
      if (step.kind === "not") {
        frame = {
          kind: "not",
          symbol: "",
          symbolId: 0,
          args: [frame],
          id: nextId++,
          ocamlHash: -1,
          structHash: Math.imul(STRUCT_TAGS.not, FNV_PRIME) ^ frame.structHash,
          freeVarsMask: frame.freeVarsMask,
          freeVars: frame.freeVars,
          size: frame.size + 1,
          taus: frame.taus,
          metas: frame.metas,
          negation: undefined,
        };
      } else {
        const args = step.args.slice();
        args[step.position] = frame;
        let structHash = step.symbolId;
        let freeVarsMask = 0;
        let freeVars = NO_STRINGS;
        let size = 1;
        let taus = 0;
        let metas = NO_EXPRS;
        for (let argIndex = 0; argIndex < args.length; argIndex++) {
          const arg = args[argIndex];
          structHash = Math.imul(structHash, FNV_PRIME) ^ arg.structHash;
          freeVarsMask |= arg.freeVarsMask;
          if (arg.freeVars.length > 0) freeVars = unionNames(freeVars, arg.freeVars);
          size += arg.size;
          if (arg.taus > taus) taus = arg.taus;
          if (arg.metas.length > 0) metas = union(arg.metas, metas);
        }
        frame = {
          kind: "app",
          symbol: step.symbol,
          symbolId: step.symbolId,
          args,
          id: nextId++,
          ocamlHash: -1,
          structHash,
          freeVarsMask,
          freeVars,
          size,
          taus,
          metas,
          negation: undefined,
        };
      }
    }
    const freeVars = removeName(hole.symbol, frame.freeVars);
    const materialized: BinderExpr = {
      kind: "lam",
      symbol: "",
      symbolId: emptyTypeId,
      args: [hole, frame],
      id: nextId++,
      ocamlHash: -1,
      structHash: pending.structHash,
      freeVarsMask: pending.freeVarsMask,
      freeVars,
      size: 1,
      taus: frame.taus,
      metas: frame.metas,
      negation: undefined,
    };
    pending.materialized = materialized;
    return materialized;
  };

  const materializeLambda = (handle: PathLambdaHandle): BinderExpr =>
    handle.kind === "pending" ? materializePending(handle) : handle;

  const mergeBinder = (candidate: BinderExpr) => {
    const bucketKey = getBinderBucketKey(candidate.structHash, candidate.freeVarsMask);
    if (candidate.kind === "lam" && candidate.symbol === "") {
      const trieMatch = lookupPathTrie(candidate.args[0], candidate.args[1]);
      if (trieMatch !== -1) {
        hasMaterializedEmptyLam = true;
        return materializeTrieNode(trieMatch);
      }
      const bucket = emptyLamBinders.get(bucketKey);
      if (bucket !== undefined) {
        for (let index = 0; index < bucket.length; index++) {
          const entry = bucket[index];
          if (entry.kind === "pending") {
            if (isPathMatchingExpr(candidate.args[0], candidate.args[1], entry.steps, 0)) {
              const materialized = materializePending(entry);
              bucket[index] = materialized;
              hasMaterializedEmptyLam = true;
              return materialized;
            }
          } else if (isSameBinder(entry, candidate)) {
            return entry;
          }
        }
        bucket.push(candidate);
      } else emptyLamBinders.set(bucketKey, [candidate]);
      hasMaterializedEmptyLam = true;
      createdCount++;
      return candidate;
    }
    const bucket = binders.get(bucketKey);
    if (bucket !== undefined) {
      for (let index = 0; index < bucket.length; index++) {
        if (isSameBinder(bucket[index], candidate)) return bucket[index];
      }
      bucket.push(candidate);
    } else binders.set(bucketKey, [candidate]);
    createdCount++;
    return candidate;
  };

  const evar = (name: string): VarExpr => {
    const known = vars.get(name);
    if (known !== undefined) return known;
    const result: VarExpr = {
      kind: "var",
      symbol: name,
      symbolId: getSymbolId(name),
      args: NO_ARGS,
      id: nextId++,
      ocamlHash: -1,
      structHash: STRUCT_TAGS.var,
      freeVarsMask: getStringBitMask(name),
      freeVars: [name],
      size: 1,
      taus: 0,
      metas: NO_EXPRS,
      negation: undefined,
    };
    vars.set(name, result);
    createdCount++;
    return result;
  };

  const emeta = (quantified: Expr): MetaExpr => {
    const known = metaExprs.get(quantified.id);
    if (known !== undefined) return known;
    const result: MetaExpr = {
      kind: "meta",
      symbol: "",
      symbolId: 0,
      args: [quantified],
      id: nextId++,
      ocamlHash: -1,
      structHash: Math.imul(STRUCT_TAGS.meta, FNV_PRIME) ^ quantified.structHash,
      freeVarsMask: 0,
      freeVars: NO_STRINGS,
      size: 1,
      taus: 0,
      metas: [quantified],
      negation: undefined,
    };
    metaExprs.set(quantified.id, result);
    createdCount++;
    return result;
  };

  const eapp1ById = (symbol: string, symbolId: number, first: Expr): AppExpr => {
    const key = Math.imul(symbolId, FNV_PRIME) ^ first.id;
    const mask = appMask;
    let slot = key & mask;
    for (;;) {
      const inner = appValues[slot];
      if (inner === undefined) break;
      if (
        appKeys[slot] === key &&
        inner.symbolId === symbolId &&
        inner.args.length === 1 &&
        inner.args[0] === first
      ) {
        return inner;
      }
      slot = (slot + 1) & mask;
    }
    const result: AppExpr = {
      kind: "app",
      symbol,
      symbolId,
      args: [first],
      id: nextId++,
      ocamlHash: -1,
      structHash: Math.imul(symbolId, FNV_PRIME) ^ first.structHash,
      freeVarsMask: first.freeVarsMask,
      freeVars: first.freeVars,
      size: 1 + first.size,
      taus: first.taus,
      metas: first.metas,
      negation: undefined,
    };
    appKeys[slot] = key;
    appValues[slot] = result;
    if (++appCount * 2 > mask) growApps();
    createdCount++;
    return result;
  };

  const eapp1 = (symbol: string, first: Expr): AppExpr =>
    eapp1ById(symbol, getSymbolId(symbol), first);

  const eapp2ById = (symbol: string, symbolId: number, first: Expr, second: Expr): AppExpr => {
    const firstId = first.id;
    const secondId = second.id;
    const mask = binMask;
    const triples = binTriples;
    let slot = (Math.imul(Math.imul(symbolId, FNV_PRIME) ^ firstId, FNV_PRIME) ^ secondId) & mask;
    let base = slot << 2;
    for (;;) {
      const storedSym = triples[base];
      if (storedSym === 0) break;
      if (
        storedSym === symbolId &&
        triples[base + 1] === firstId &&
        triples[base + 2] === secondId
      ) {
        return binVal[slot] as AppExpr;
      }
      slot = (slot + 1) & mask;
      base = slot << 2;
    }
    const freeVars =
      first.freeVars.length === 0 || first.freeVars === second.freeVars
        ? second.freeVars
        : second.freeVars.length === 0
          ? first.freeVars
          : unionNamesWithMask(
              first.freeVars,
              first.freeVarsMask,
              second.freeVars,
              second.freeVarsMask,
            );
    const metas =
      first.metas.length === 0
        ? second.metas
        : second.metas.length === 0
          ? first.metas
          : union(second.metas, first.metas);
    const result: AppExpr = {
      kind: "app",
      symbol,
      symbolId,
      args: [first, second],
      id: nextId++,
      ocamlHash: -1,
      structHash:
        Math.imul(Math.imul(symbolId, FNV_PRIME) ^ first.structHash, FNV_PRIME) ^ second.structHash,
      freeVarsMask: first.freeVarsMask | second.freeVarsMask,
      freeVars,
      size: 1 + first.size + second.size,
      taus: first.taus > second.taus ? first.taus : second.taus,
      metas,
      negation: undefined,
    };
    triples[base] = symbolId;
    triples[base + 1] = firstId;
    triples[base + 2] = secondId;
    binVal[slot] = result;
    if (++binCount * 2 > mask) growBinApps();
    createdCount++;
    return result;
  };

  const peekApp2ById = (symbolId: number, first: Expr, second: Expr): AppExpr | undefined => {
    const firstId = first.id;
    const secondId = second.id;
    const mask = binMask;
    const triples = binTriples;
    let slot = (Math.imul(Math.imul(symbolId, FNV_PRIME) ^ firstId, FNV_PRIME) ^ secondId) & mask;
    let base = slot << 2;
    for (;;) {
      const storedSym = triples[base];
      if (storedSym === 0) return undefined;
      if (
        storedSym === symbolId &&
        triples[base + 1] === firstId &&
        triples[base + 2] === secondId
      ) {
        return binVal[slot];
      }
      slot = (slot + 1) & mask;
      base = slot << 2;
    }
  };

  const eapp2 = (symbol: string, first: Expr, second: Expr): AppExpr =>
    eapp2ById(symbol, getSymbolId(symbol), first, second);

  const eapp = (symbol: string, args: Expr[]): AppExpr => {
    const length = args.length;
    if (length === 2) return eapp2ById(symbol, getSymbolId(symbol), args[0], args[1]);
    if (length === 1) return eapp1(symbol, args[0]);
    const symbolId = getSymbolId(symbol);
    let key = symbolId;
    for (let index = 0; index < length; index++) {
      key = Math.imul(key, FNV_PRIME) ^ args[index].id;
    }
    const mask = appMask;
    let slot = key & mask;
    for (;;) {
      const inner = appValues[slot];
      if (inner === undefined) break;
      if (appKeys[slot] === key && inner.symbolId === symbolId && inner.args.length === length) {
        if (length === 0) {
          return inner;
        }
        let isSame = true;
        for (let argIndex = 0; argIndex < length; argIndex++) {
          if (inner.args[argIndex] !== args[argIndex]) {
            isSame = false;
            break;
          }
        }
        if (isSame) return inner;
      }
      slot = (slot + 1) & mask;
    }
    let structHash = symbolId;
    let freeVarsMask = 0;
    let freeVars = NO_STRINGS;
    let size = 1;
    let taus = 0;
    let metas = NO_EXPRS;
    for (let index = 0; index < length; index++) {
      const arg = args[index];
      structHash = Math.imul(structHash, FNV_PRIME) ^ arg.structHash;
      freeVarsMask |= arg.freeVarsMask;
      if (arg.freeVars.length > 0) freeVars = unionNames(freeVars, arg.freeVars);
      size += arg.size;
      if (arg.taus > taus) taus = arg.taus;
      if (arg.metas.length > 0) metas = union(arg.metas, metas);
    }
    const result: AppExpr = {
      kind: "app",
      symbol,
      symbolId,
      args,
      id: nextId++,
      ocamlHash: -1,
      structHash,
      freeVarsMask,
      freeVars,
      size,
      taus,
      metas,
      negation: undefined,
    };
    appKeys[slot] = key;
    appValues[slot] = result;
    if (++appCount * 2 > mask) growApps();
    createdCount++;
    return result;
  };

  const peekNot = (operand: Expr): NotExpr | undefined =>
    operand.id > 1 ? operand.negation : operand.id === 0 ? notTrue : notFalse;

  const enot = (operand: Expr): NotExpr => {
    const known = operand.id > 1 ? operand.negation : operand.id === 0 ? notTrue : notFalse;
    if (known !== undefined) return known;
    const result: NotExpr = {
      kind: "not",
      symbol: "",
      symbolId: 0,
      args: [operand],
      id: nextId++,
      ocamlHash: -1,
      structHash: Math.imul(STRUCT_TAGS.not, FNV_PRIME) ^ operand.structHash,
      freeVarsMask: operand.freeVarsMask,
      freeVars: operand.freeVars,
      size: operand.size + 1,
      taus: operand.taus,
      metas: operand.metas,
      negation: undefined,
    };
    if (operand.id > 1) operand.negation = result;
    else if (operand.id === 0) notTrue = result;
    else notFalse = result;
    createdCount++;
    return result;
  };

  const binary = (kind: "and" | "or" | "imply" | "equiv", left: Expr, right: Expr): BinaryExpr => {
    const tag = BINARY_KEYS[kind];
    const leftId = left.id;
    const rightId = right.id;
    const mask = binLogMask;
    const triples = binLogTriples;
    let slot = (Math.imul(Math.imul(tag, FNV_PRIME) ^ leftId, FNV_PRIME) ^ rightId) & mask;
    let base = slot << 2;
    for (;;) {
      const storedTag = triples[base];
      if (storedTag === 0) break;
      if (storedTag === tag && triples[base + 1] === leftId && triples[base + 2] === rightId) {
        const found = binLogVal[slot];
        if (found !== undefined) return found;
      }
      slot = (slot + 1) & mask;
      base = slot << 2;
    }
    const freeVars =
      left.freeVars.length === 0 || left.freeVars === right.freeVars
        ? right.freeVars
        : right.freeVars.length === 0
          ? left.freeVars
          : unionNamesWithMask(
              left.freeVars,
              left.freeVarsMask,
              right.freeVars,
              right.freeVarsMask,
            );
    const metas =
      left.metas.length === 0
        ? right.metas
        : right.metas.length === 0
          ? left.metas
          : union(left.metas, right.metas);
    const result: BinaryExpr = {
      kind,
      symbol: "",
      symbolId: 0,
      args: [left, right],
      id: nextId++,
      ocamlHash: -1,
      structHash:
        Math.imul(Math.imul(STRUCT_TAGS[kind], FNV_PRIME) ^ left.structHash, FNV_PRIME) ^
        right.structHash,
      freeVarsMask: left.freeVarsMask | right.freeVarsMask,
      freeVars,
      size: left.size + right.size + 1,
      taus: left.taus > right.taus ? left.taus : right.taus,
      metas,
      negation: undefined,
    };
    triples[base] = tag;
    triples[base + 1] = leftId;
    triples[base + 2] = rightId;
    binLogVal[slot] = result;
    if (++binLogCount * 2 > mask) growBinLogs();
    createdCount++;
    return result;
  };

  const binder = (
    kind: "all" | "ex" | "tau" | "lam",
    variable: VarExpr,
    type: string,
    body: Expr,
  ) => {
    const freeVars = removeName(variable.symbol, body.freeVars);
    const freeVarsMask = freeVars === body.freeVars ? body.freeVarsMask : getFreeVarsMask(freeVars);
    const typeId = getSymbolId(type);
    const structHash =
      Math.imul(Math.imul(STRUCT_TAGS[kind], FNV_PRIME) ^ typeId, FNV_PRIME) ^ body.structHash;
    return mergeBinder({
      kind,
      symbol: type,
      symbolId: typeId,
      args: [variable, body],
      id: nextId++,
      ocamlHash: -1,
      structHash,
      freeVarsMask,
      freeVars,
      size: kind === "tau" || kind === "lam" ? 1 : body.size + 1,
      taus: kind === "tau" ? body.taus + 1 : body.taus,
      metas: body.metas,
      negation: undefined,
    });
  };

  const rebuild = (expression: AppExpr | NotExpr | BinaryExpr, args: Expr[]): Expr =>
    expression.kind === "app"
      ? args.length === 2
        ? eapp2ById(expression.symbol, expression.symbolId, args[0], args[1])
        : eapp(expression.symbol, args)
      : expression.kind === "not"
        ? enot(args[0])
        : binary(expression.kind, args[0], args[1]);

  const reserveVar = () => ++nameIndex;

  const materializeVar = (index: number) => evar(formatVarName(index));

  const newVar = () => evar(formatVarName(++nameIndex));

  const enterBinder = (expression: BinderExpr, map: Substitution): [VarExpr, Substitution] => {
    const variable = expression.args[0];
    const rest = map.filter((pair) => pair[0] !== variable);
    if (!hasConflict(variable, rest)) return [variable, rest];
    const fresh = newVar();
    return [fresh, [[variable, fresh], ...rest]];
  };

  const substituteOne = (variable: Expr, replacement: Expr, expression: Expr): Expr => {
    const targetMask = variable.freeVarsMask;
    const visit = (current: Expr): Expr => {
      if ((current.freeVarsMask & targetMask) === 0) return current;
      switch (current.kind) {
        case "var":
          return current === variable ? replacement : current;
        case "meta":
        case "true":
        case "false":
          return current;
        case "not": {
          const inner = visit(current.args[0]);
          return inner === current.args[0] ? current : enot(inner);
        }
        case "app": {
          const args = current.args;
          if (args.length === 2) {
            const first = visit(args[0]);
            const second = visit(args[1]);
            return first === args[0] && second === args[1]
              ? current
              : eapp2ById(current.symbol, current.symbolId, first, second);
          }
          if (args.length === 1) {
            const first = visit(args[0]);
            return first === args[0] ? current : eapp1ById(current.symbol, current.symbolId, first);
          }
          let nextArgs: Expr[] | undefined;
          for (let index = 0; index < args.length; index++) {
            const next = visit(args[index]);
            if (next !== args[index]) {
              if (nextArgs === undefined) nextArgs = args.slice();
              nextArgs[index] = next;
            }
          }
          return nextArgs === undefined ? current : eapp(current.symbol, nextArgs);
        }
        case "and":
        case "or":
        case "imply":
        case "equiv": {
          const left = visit(current.args[0]);
          const right = visit(current.args[1]);
          return left === current.args[0] && right === current.args[1]
            ? current
            : binary(current.kind, left, right);
        }
        default: {
          if (current.args[0] === variable) return current;
          if (!current.freeVars.includes(variable.symbol)) return current;
          if (!replacement.freeVars.includes(current.args[0].symbol)) {
            const body = visit(current.args[1]);
            return body === current.args[1]
              ? current
              : binder(current.kind, current.args[0], current.symbol, body);
          }
          const fresh = newVar();
          return binder(
            current.kind,
            fresh,
            current.symbol,
            substitute(
              [
                [current.args[0], fresh],
                [variable, replacement],
              ],
              current.args[1],
            ),
          );
        }
      }
    };
    return visit(expression);
  };

  const substitute = (map: Substitution, expression: Expr): Expr => {
    if (map.length === 0) return expression;
    if (map.length === 1) return substituteOne(map[0][0], map[0][1], expression);
    let mapMask = 0;
    for (let index = 0; index < map.length; index++) mapMask |= map[index][0].freeVarsMask;
    const visit = (currentMap: Substitution, currentMask: number, current: Expr): Expr => {
      if (
        (current.freeVarsMask & currentMask) === 0 ||
        isIrrelevant(current.freeVars, currentMap)
      ) {
        return current;
      }
      switch (current.kind) {
        case "var":
          return lookup(currentMap, current) ?? current;
        case "meta":
        case "true":
        case "false":
          return current;
        case "not": {
          const inner = visit(currentMap, currentMask, current.args[0]);
          return inner === current.args[0] ? current : enot(inner);
        }
        case "app": {
          const args = current.args;
          if (args.length === 2) {
            const first = visit(currentMap, currentMask, args[0]);
            const second = visit(currentMap, currentMask, args[1]);
            return first === args[0] && second === args[1]
              ? current
              : eapp2ById(current.symbol, current.symbolId, first, second);
          }
          if (args.length === 1) {
            const first = visit(currentMap, currentMask, args[0]);
            return first === args[0] ? current : eapp1ById(current.symbol, current.symbolId, first);
          }
          let nextArgs: Expr[] | undefined;
          for (let index = 0; index < args.length; index++) {
            const next = visit(currentMap, currentMask, args[index]);
            if (next !== args[index]) {
              if (nextArgs === undefined) nextArgs = args.slice();
              nextArgs[index] = next;
            }
          }
          return nextArgs === undefined ? current : eapp(current.symbol, nextArgs);
        }
        case "and":
        case "or":
        case "imply":
        case "equiv": {
          const left = visit(currentMap, currentMask, current.args[0]);
          const right = visit(currentMap, currentMask, current.args[1]);
          return left === current.args[0] && right === current.args[1]
            ? current
            : binary(current.kind, left, right);
        }
        default: {
          const entered = enterBinder(current, currentMap);
          let nextMask = 0;
          for (let index = 0; index < entered[1].length; index++) {
            nextMask |= entered[1][index][0].freeVarsMask;
          }
          return binder(
            current.kind,
            entered[0],
            current.symbol,
            visit(entered[1], nextMask, current.args[1]),
          );
        }
      }
    };
    return visit(map, mapMask, expression);
  };

  const substituteAll = (map: Substitution, expressions: Expr[]) => {
    const results: Expr[] = [];
    for (const inner of expressions) {
      const result = substituteSecondOrder(map, inner);
      if (result === undefined) return undefined;
      results.push(result);
    }
    return results;
  };

  const substituteSecondOrder = (map: Substitution, expression: Expr): Expr | undefined => {
    switch (expression.kind) {
      case "var":
        return lookup(map, expression) ?? expression;
      case "meta":
      case "true":
      case "false":
        return expression;
      case "app": {
        const actuals = substituteAll(map, expression.args);
        if (actuals === undefined) return undefined;
        const operator = lookup(map, evar(expression.symbol));
        if (operator === undefined) return eapp(expression.symbol, actuals);
        if (operator.kind === "lam" && actuals.length === 1)
          return substitute([[operator.args[0], actuals[0]]], operator.args[1]);
        if (operator.kind === "var") return eapp(operator.symbol, actuals);
        if (operator.kind === "app") return eapp(operator.symbol, [...operator.args, ...actuals]);
        return undefined;
      }
      case "all":
      case "ex":
      case "tau":
      case "lam": {
        const entered = enterBinder(expression, map);
        const body = substituteSecondOrder(entered[1], expression.args[1]);
        return body === undefined
          ? undefined
          : binder(expression.kind, entered[0], expression.symbol, body);
      }
      default: {
        const args = substituteAll(map, expression.args);
        return args === undefined ? undefined : rebuild(expression, args);
      }
    }
  };

  const emptyTypeId = getSymbolId("");
  const lamTypeHash = Math.imul(STRUCT_TAGS.lam, FNV_PRIME) ^ emptyTypeId;
  let identityLambda: PathLambdaHandle | undefined;
  let pathCount = 0;
  let pathParent = EMPTY_INT32;
  let pathKindSymPos = EMPTY_INT32;
  let pathHoleIndex = EMPTY_INT32;
  let pathNotChildren = EMPTY_INT32;
  const pathOtherArg: (Expr | undefined)[] = [];
  const pathMaterialized: (BinderExpr | undefined)[] = [];
  let trieEdgeMask = 0;
  let trieEdges = EMPTY_INT32;
  let trieEdgeCount = 0;

  const growPathArrays = () => {
    const nextSize = pathParent.length === 0 ? 64 : pathParent.length * 2;
    const nextParent = new Int32Array(nextSize);
    const nextKindSymPos = new Int32Array(nextSize);
    const nextHoleIndex = new Int32Array(nextSize);
    const nextNotChildren = new Int32Array(nextSize).fill(-1);
    if (pathParent.length > 0) {
      nextParent.set(pathParent);
      nextKindSymPos.set(pathKindSymPos);
      nextHoleIndex.set(pathHoleIndex);
      nextNotChildren.set(pathNotChildren);
    }
    pathParent = nextParent;
    pathKindSymPos = nextKindSymPos;
    pathHoleIndex = nextHoleIndex;
    pathNotChildren = nextNotChildren;
  };

  const findExistingEmptyLam = (
    steps: readonly FrameStep[],
    length: number,
  ): BinderExpr | undefined => {
    let bodyStructHash = STRUCT_TAGS.var;
    let freeVarsMask = 0;
    for (let index = length - 1; index >= 0; index--) {
      const step = steps[index];
      if (step.kind === "not") {
        bodyStructHash = Math.imul(STRUCT_TAGS.not, FNV_PRIME) ^ bodyStructHash;
      } else {
        let appStructHash = step.symbolId;
        const args = step.args;
        for (let argIndex = 0; argIndex < args.length; argIndex++) {
          if (argIndex === step.position) {
            appStructHash = Math.imul(appStructHash, FNV_PRIME) ^ bodyStructHash;
          } else {
            const arg = args[argIndex];
            appStructHash = Math.imul(appStructHash, FNV_PRIME) ^ arg.structHash;
            freeVarsMask |= arg.freeVarsMask;
          }
        }
        bodyStructHash = appStructHash;
      }
    }
    const structHash = Math.imul(lamTypeHash, FNV_PRIME) ^ bodyStructHash;
    const bucket = emptyLamBinders.get(getBinderBucketKey(structHash, freeVarsMask));
    if (bucket === undefined) return undefined;
    for (let index = 0; index < bucket.length; index++) {
      const existing = bucket[index];
      if (
        existing.kind === "lam" &&
        isPathMatchingExpr(existing.args[0], existing.args[1], steps, 0, length)
      ) {
        return existing;
      }
    }
    return undefined;
  };

  const allocTrieNode = (
    parentId: number,
    kindSymPos: number,
    otherArg: Expr | undefined,
    holeIndex: number,
    depth: number,
    steps: readonly FrameStep[],
  ): number => {
    const nodeId = pathCount++;
    if (nodeId >= pathParent.length) growPathArrays();
    pathParent[nodeId] = parentId;
    pathKindSymPos[nodeId] = kindSymPos;
    pathHoleIndex[nodeId] = holeIndex;
    pathOtherArg[nodeId] = otherArg;
    if (hasMaterializedEmptyLam) {
      const existing = findExistingEmptyLam(steps, depth);
      pathMaterialized[nodeId] = existing;
      if (existing === undefined) createdCount += depth + 2;
    } else {
      pathMaterialized[nodeId] = undefined;
      createdCount += depth + 2;
    }
    return nodeId;
  };

  const lookupTrieEdge = (parentId: number, symPos: number, otherId: number): number => {
    if (trieEdgeMask === 0) return -1;
    const parentPlus1 = parentId + 1;
    const mask = trieEdgeMask;
    const edges = trieEdges;
    let slot = (Math.imul(Math.imul(parentPlus1, FNV_PRIME) ^ symPos, FNV_PRIME) ^ otherId) & mask;
    let base = slot << 2;
    for (;;) {
      const storedParent = edges[base];
      if (storedParent === 0) return -1;
      if (
        storedParent === parentPlus1 &&
        edges[base + 1] === symPos &&
        edges[base + 2] === otherId
      ) {
        return edges[base + 3];
      }
      slot = (slot + 1) & mask;
      base = slot << 2;
    }
  };

  const lookupPathTrie = (variable: VarExpr, body: Expr): number => {
    if (pathCount === 0) return -1;
    const varName = variable.symbol;
    const varMask = variable.freeVarsMask;
    let nodeId = 0;
    let current = body;
    for (;;) {
      if (current === variable) return nodeId;
      if (current.kind === "not") {
        const next = pathNotChildren[nodeId];
        if (next === -1) return -1;
        nodeId = next;
        current = current.args[0];
        continue;
      }
      if (current.kind === "app") {
        const args = current.args;
        const argLen = args.length;
        if (argLen === 1) {
          const next = lookupTrieEdge(nodeId, current.symbolId << 1, -1);
          if (next === -1) return -1;
          nodeId = next;
          current = args[0];
          continue;
        }
        if (argLen === 2) {
          const first = args[0];
          const second = args[1];
          const hasFirst =
            (first.freeVarsMask & varMask) !== 0 && containsName(first.freeVars, varName);
          const hasSecond =
            (second.freeVarsMask & varMask) !== 0 && containsName(second.freeVars, varName);
          if (hasFirst === hasSecond) return -1;
          const pos = hasFirst ? 0 : 1;
          const next = lookupTrieEdge(nodeId, (current.symbolId << 1) | pos, args[1 - pos].id);
          if (next === -1) return -1;
          nodeId = next;
          current = args[pos];
          continue;
        }
      }
      return -1;
    }
  };

  const materializeTrieNode = (nodeId: number): BinderExpr => {
    const cached = pathMaterialized[nodeId];
    if (cached !== undefined) return cached;
    const hole = materializeVar(pathHoleIndex[nodeId]);
    let frame: Expr = hole;
    let current = nodeId;
    while (current > 0) {
      const kindSymPos = pathKindSymPos[current];
      if (kindSymPos === -1) {
        frame = {
          kind: "not",
          symbol: "",
          symbolId: 0,
          args: [frame],
          id: nextId++,
          ocamlHash: -1,
          structHash: Math.imul(STRUCT_TAGS.not, FNV_PRIME) ^ frame.structHash,
          freeVarsMask: frame.freeVarsMask,
          freeVars: frame.freeVars,
          size: frame.size + 1,
          taus: frame.taus,
          metas: frame.metas,
          negation: undefined,
        };
      } else {
        const symbolId = kindSymPos >>> 2;
        const symbol = symbolById[symbolId];
        const other = pathOtherArg[current];
        if (other !== undefined) {
          const pos = kindSymPos & 1;
          const first: Expr = pos === 0 ? frame : other;
          const second: Expr = pos === 0 ? other : frame;
          const freeVars: string[] =
            first.freeVars.length === 0 || first.freeVars === second.freeVars
              ? second.freeVars
              : second.freeVars.length === 0
                ? first.freeVars
                : unionNamesWithMask(
                    first.freeVars,
                    first.freeVarsMask,
                    second.freeVars,
                    second.freeVarsMask,
                  );
          const metas: Expr[] =
            first.metas.length === 0
              ? second.metas
              : second.metas.length === 0
                ? first.metas
                : union(first.metas, second.metas);
          frame = {
            kind: "app",
            symbol,
            symbolId,
            args: [first, second],
            id: nextId++,
            ocamlHash: -1,
            structHash:
              Math.imul(Math.imul(symbolId, FNV_PRIME) ^ first.structHash, FNV_PRIME) ^
              second.structHash,
            freeVarsMask: first.freeVarsMask | second.freeVarsMask,
            freeVars,
            size: 1 + first.size + second.size,
            taus: first.taus > second.taus ? first.taus : second.taus,
            metas,
            negation: undefined,
          };
        } else {
          frame = {
            kind: "app",
            symbol,
            symbolId,
            args: [frame],
            id: nextId++,
            ocamlHash: -1,
            structHash: Math.imul(symbolId, FNV_PRIME) ^ frame.structHash,
            freeVarsMask: frame.freeVarsMask,
            freeVars: frame.freeVars,
            size: 1 + frame.size,
            taus: frame.taus,
            metas: frame.metas,
            negation: undefined,
          };
        }
      }
      current = pathParent[current];
    }
    const freeVars = removeName(hole.symbol, frame.freeVars);
    const freeVarsMask =
      freeVars === frame.freeVars ? frame.freeVarsMask : getFreeVarsMask(freeVars);
    const materialized: BinderExpr = {
      kind: "lam",
      symbol: "",
      symbolId: emptyTypeId,
      args: [hole, frame],
      id: nextId++,
      ocamlHash: -1,
      structHash: Math.imul(lamTypeHash, FNV_PRIME) ^ frame.structHash,
      freeVarsMask,
      freeVars,
      size: 1,
      taus: frame.taus,
      metas: frame.metas,
      negation: undefined,
    };
    pathMaterialized[nodeId] = materialized;
    return materialized;
  };

  const growTrieEdges = () => {
    const oldEdges = trieEdges;
    const oldSize = trieEdgeMask + 1;
    const nextSize = oldSize * 2;
    const mask = nextSize - 1;
    const nextEdges = new Int32Array(nextSize * 4);
    for (let index = 0; index < oldSize; index++) {
      const oldBase = index << 2;
      const parentPlus1 = oldEdges[oldBase];
      if (parentPlus1 === 0) continue;
      const symPos = oldEdges[oldBase + 1];
      const otherId = oldEdges[oldBase + 2];
      let slot =
        (Math.imul(Math.imul(parentPlus1, FNV_PRIME) ^ symPos, FNV_PRIME) ^ otherId) & mask;
      while (nextEdges[slot << 2] !== 0) slot = (slot + 1) & mask;
      const nextBase = slot << 2;
      nextEdges[nextBase] = parentPlus1;
      nextEdges[nextBase + 1] = symPos;
      nextEdges[nextBase + 2] = otherId;
      nextEdges[nextBase + 3] = oldEdges[oldBase + 3];
    }
    trieEdgeMask = mask;
    trieEdges = nextEdges;
  };

  const getRootPathTrie = (holeIndex: number): number => {
    if (pathCount === 0) {
      allocTrieNode(-1, -2, undefined, holeIndex, 0, EMPTY_STEPS);
    }
    return 0;
  };

  const stepPathNot = (
    parentId: number,
    steps: readonly FrameStep[],
    depth: number,
    holeIndex: number,
  ): number => {
    if (parentId < 0) return -1;
    const existing = pathNotChildren[parentId];
    if (existing !== -1) return existing;
    const childId = allocTrieNode(parentId, -1, undefined, holeIndex, depth, steps);
    pathNotChildren[parentId] = childId;
    return childId;
  };

  const stepPathApp = (
    parentId: number,
    symbolId: number,
    args: readonly Expr[],
    position: number,
    steps: readonly FrameStep[],
    depth: number,
    holeIndex: number,
  ): number => {
    if (parentId < 0) return -1;
    const argLen = args.length;
    if (argLen !== 2 && argLen !== 1) return -1;
    if (trieEdgeMask === 0) {
      trieEdgeMask = 63;
      trieEdges = new Int32Array(64 * 4);
    }
    const parentPlus1 = parentId + 1;
    const symPos = (symbolId << 1) | position;
    const otherArg = argLen === 2 ? args[1 - position] : undefined;
    const otherId = otherArg !== undefined ? otherArg.id : -1;
    const mask = trieEdgeMask;
    const edges = trieEdges;
    let slot = (Math.imul(Math.imul(parentPlus1, FNV_PRIME) ^ symPos, FNV_PRIME) ^ otherId) & mask;
    let base = slot << 2;
    for (;;) {
      const storedParent = edges[base];
      if (storedParent === 0) break;
      if (
        storedParent === parentPlus1 &&
        edges[base + 1] === symPos &&
        edges[base + 2] === otherId
      ) {
        return edges[base + 3];
      }
      slot = (slot + 1) & mask;
      base = slot << 2;
    }
    const kindSymPos = (symbolId << 2) | (otherArg !== undefined ? 2 : 0) | position;
    const childId = allocTrieNode(parentId, kindSymPos, otherArg, holeIndex, depth, steps);
    edges[base] = parentPlus1;
    edges[base + 1] = symPos;
    edges[base + 2] = otherId;
    edges[base + 3] = childId;
    if (++trieEdgeCount * 2 > mask) growTrieEdges();
    return childId;
  };

  const registerPathLambda = (
    steps: readonly FrameStep[],
    holeIndex: number,
    length = steps.length,
  ): PathLambdaHandle => {
    if (length === 0 && identityLambda !== undefined) return identityLambda;
    let exactHash = length;
    let exactHash2 = length ^ 0x9e3779b9;
    for (let index = 0; index < length; index++) {
      const step = steps[index];
      if (step.kind === "not") {
        exactHash = Math.imul(exactHash, FNV_PRIME) ^ STRUCT_TAGS.not;
        exactHash2 = Math.imul(exactHash2 ^ STRUCT_TAGS.not, 0x85ebca6b);
      } else {
        const sid = step.symbolId;
        const pos = step.position;
        const args = step.args;
        const argLen = args.length;
        exactHash = Math.imul(exactHash, FNV_PRIME) ^ sid;
        exactHash = Math.imul(exactHash, FNV_PRIME) ^ pos;
        exactHash = Math.imul(exactHash, FNV_PRIME) ^ argLen;
        exactHash2 = Math.imul(exactHash2 ^ ((sid << 4) | pos), 0x85ebca6b) ^ argLen;
        if (argLen === 2) {
          const otherId = args[1 - pos].id;
          exactHash = Math.imul(exactHash, FNV_PRIME) ^ otherId;
          exactHash2 = Math.imul(exactHash2 ^ otherId, 0x27d4eb2d);
        } else {
          for (let argIndex = 0; argIndex < argLen; argIndex++) {
            if (argIndex !== pos) {
              const argId = args[argIndex].id;
              exactHash = Math.imul(exactHash, FNV_PRIME) ^ argId;
              exactHash2 = Math.imul(exactHash2 ^ argId, 0x27d4eb2d);
            }
          }
        }
      }
    }
    const exactBucket = pendingByExact.get(exactHash);
    if (exactBucket !== undefined) {
      for (let index = 0; index < exactBucket.length; index++) {
        const existing = exactBucket[index];
        if (existing.exactHash2 === exactHash2 && isSameSteps(existing.steps, steps, length)) {
          return existing.materialized ?? existing;
        }
      }
    }
    let bodyStructHash = STRUCT_TAGS.var;
    let freeVarsMask = 0;
    for (let index = length - 1; index >= 0; index--) {
      const step = steps[index];
      if (step.kind === "not") {
        bodyStructHash = Math.imul(STRUCT_TAGS.not, FNV_PRIME) ^ bodyStructHash;
      } else {
        let appStructHash = step.symbolId;
        const args = step.args;
        for (let argIndex = 0; argIndex < args.length; argIndex++) {
          if (argIndex === step.position) {
            appStructHash = Math.imul(appStructHash, FNV_PRIME) ^ bodyStructHash;
          } else {
            const arg = args[argIndex];
            appStructHash = Math.imul(appStructHash, FNV_PRIME) ^ arg.structHash;
            freeVarsMask |= arg.freeVarsMask;
          }
        }
        bodyStructHash = appStructHash;
      }
    }
    const structHash = Math.imul(lamTypeHash, FNV_PRIME) ^ bodyStructHash;
    const bucketKey = getBinderBucketKey(structHash, freeVarsMask);
    const bucket = emptyLamBinders.get(bucketKey);
    if (hasMaterializedEmptyLam && bucket !== undefined) {
      for (let index = 0; index < bucket.length; index++) {
        const existing = bucket[index];
        if (
          existing.kind === "lam" &&
          isPathMatchingExpr(existing.args[0], existing.args[1], steps, 0, length)
        ) {
          return existing;
        }
      }
    }
    const pending: PendingPathLambda = {
      kind: "pending",
      steps: cloneSteps(steps, length),
      holeIndex,
      exactHash2,
      structHash,
      freeVarsMask,
      materialized: undefined,
    };
    if (exactBucket === undefined) pendingByExact.set(exactHash, [pending]);
    else exactBucket.push(pending);
    if (bucket === undefined) emptyLamBinders.set(bucketKey, [pending]);
    else bucket.push(pending);
    if (length === 0) identityLambda = pending;
    createdCount += length + 2;
    return pending;
  };

  const materializePath = (
    steps: readonly FrameStep[],
    length: number,
    holeIndex: number,
  ): BinderExpr => materializeLambda(registerPathLambda(steps, holeIndex, length));

  const eeq = (left: Expr, right: Expr) => eapp2ById("=", EQ_ID, left, right);
  const eneq = (left: Expr, right: Expr) => enot(eapp2ById("=", EQ_ID, left, right));

  return {
    getSymbolId,
    evar,
    emeta,
    eapp,
    eapp1,
    eapp1ById,
    eapp2,
    eapp2ById,
    peekApp2ById,
    eeq,
    eneq,
    enot,
    peekNot,
    binary,
    binder,
    registerPathLambda,
    getRootPathTrie,
    materializeTrieNode,
    stepPathNot,
    stepPathApp,
    materializeLambda,
    materializePath,
    eand: (left: Expr, right: Expr) => binary("and", left, right),
    eor: (left: Expr, right: Expr) => binary("or", left, right),
    eimply: (left: Expr, right: Expr) => binary("imply", left, right),
    eequiv: (left: Expr, right: Expr) => binary("equiv", left, right),
    eall: (variable: VarExpr, type: string, body: Expr) => binder("all", variable, type, body),
    eex: (variable: VarExpr, type: string, body: Expr) => binder("ex", variable, type, body),
    etau: (variable: VarExpr, type: string, body: Expr) => binder("tau", variable, type, body),
    elam: (variable: VarExpr, type: string, body: Expr) => binder("lam", variable, type, body),
    newVar,
    reserveVar,
    materializeVar,
    substitute,
    substituteOne,
    substituteSecondOrder,
    apply: (lambda: Expr, argument: Expr) => {
      if (lambda.kind !== "lam") throw new TlaZenonError("Zenon: higher-order application");
      return substituteOne(lambda.args[0], argument, lambda.args[1]);
    },
    getCreatedCount: () => createdCount,
  };
};

export type Expressions = ReturnType<typeof createExpressions>;

export const getStringValue = (expression: Expr) =>
  isApp(expression, "$string", 1) ? expression.args[0] : undefined;
