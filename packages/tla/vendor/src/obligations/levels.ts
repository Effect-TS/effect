import { TlaProofError, TlapmBugError } from "../errors";
import {
  adjoin,
  adjoinAll,
  getBoundedFresh,
  getBoundFresh,
  getFresh,
  getLocalDefn,
  getParamFresh,
  getScopeAt,
  isBuiltinApply,
  type Builtin,
  type Expr,
  type Hyp,
  type Level,
  type LevelInfo,
  type Scope,
} from "./expression";

const EMPTY_PARAMS = new Set<string>();
const EMPTY_WEIGHTS: boolean[] = [];

const makeStaticInfo = (level: number, arity: number): LevelInfo => ({
  level,
  weights: arity === 0 ? EMPTY_WEIGHTS : Array.from({ length: arity }, () => true),
  params: EMPTY_PARAMS,
});

const STATIC_INFOS: readonly (readonly LevelInfo[])[] = [
  [makeStaticInfo(0, 0), makeStaticInfo(0, 1), makeStaticInfo(0, 2), makeStaticInfo(0, 3)],
  [makeStaticInfo(1, 0), makeStaticInfo(1, 1), makeStaticInfo(1, 2), makeStaticInfo(1, 3)],
  [makeStaticInfo(2, 0), makeStaticInfo(2, 1), makeStaticInfo(2, 2), makeStaticInfo(2, 3)],
  [makeStaticInfo(3, 0), makeStaticInfo(3, 1), makeStaticInfo(3, 2), makeStaticInfo(3, 3)],
];

const getInfo = (level: number, arity = 0): LevelInfo => {
  if (level >= 0 && level <= 3 && arity >= 0 && arity <= 3) {
    return STATIC_INFOS[level][arity];
  }
  return {
    level,
    weights: arity === 0 ? EMPTY_WEIGHTS : Array.from({ length: arity }, () => true),
    params: EMPTY_PARAMS,
  };
};

const BUILTIN_LEVELS: Partial<Record<Builtin, [number, number]>> = {
  TRUE: [0, 0],
  FALSE: [0, 0],
  Implies: [0, 2],
  Equiv: [0, 2],
  Conj: [0, 2],
  Disj: [0, 2],
  Neg: [0, 1],
  Eq: [0, 2],
  Neq: [0, 2],
  STRING: [0, 0],
  BOOLEAN: [0, 0],
  SUBSET: [0, 1],
  UNION: [0, 1],
  DOMAIN: [0, 1],
  Subseteq: [0, 2],
  Mem: [0, 2],
  Notmem: [0, 2],
  Setminus: [0, 2],
  Cap: [0, 2],
  Cup: [0, 2],
  Actplus: [3, 2],
  BoxTrue: [3, 1],
  BoxFalse: [3, 1],
  Diamond: [3, 1],
  Prime: [2, 1],
  StrongPrime: [2, 1],
  ENABLED: [1, 1],
  UNCHANGED: [2, 1],
  Leadsto: [3, 2],
  Cdot: [2, 2],
  Nat: [0, 0],
  Int: [0, 0],
  Real: [0, 0],
  Infinity: [0, 0],
  Plus: [0, 2],
  Minus: [0, 2],
  Times: [0, 2],
  Ratio: [0, 2],
  Quotient: [0, 2],
  Remainder: [0, 2],
  Exp: [0, 2],
  Divides: [0, 2],
  Lteq: [0, 2],
  Lt: [0, 2],
  Gteq: [0, 2],
  Gt: [0, 2],
  Range: [0, 2],
  Uminus: [0, 1],
  Seq: [0, 1],
  Len: [0, 1],
  BSeq: [0, 2],
  Cat: [0, 2],
  Append: [0, 2],
  Head: [0, 1],
  Tail: [0, 1],
  SubSeq: [0, 3],
  SelectSeq: [0, 2],
  OneArg: [0, 2],
  Extend: [0, 2],
  Print: [0, 2],
  PrintT: [0, 1],
  Assert: [0, 2],
  JavaTime: [0, 0],
  TLCGet: [0, 1],
  TLCSet: [0, 2],
  Permutations: [0, 1],
  SortSeq: [0, 2],
  RandomElement: [0, 1],
  Any: [0, 0],
  ToString: [0, 1],
  Unprimable: [0, 1],
};

export const LEVEL_NUMBERS: Record<Level, number> = {
  Constant: 0,
  State: 1,
  Action: 2,
  Temporal: 3,
  Unknown: 0,
};

const getHypLevel = (scope: Scope): LevelInfo => {
  if (scope.hypLevel !== undefined) return scope.hypLevel;
  const hyp = scope.hyp;
  let info: LevelInfo;
  switch (hyp.kind) {
    case "Flex":
      info = getInfo(1);
      break;
    case "Fresh":
      info = getInfo(LEVEL_NUMBERS[hyp.level], hyp.shape);
      break;
    case "Defn": {
      const definition = hyp.definition;
      if (definition.kind !== "Operator" && definition.kind !== "Bpragma") {
        throw new TlapmBugError();
      }
      info = getLevelInfo(scope.rest, definition.body);
      break;
    }
    case "Fact":
      info = getInfo(getLevelOnly(scope.rest, hyp.expression, undefined));
      break;
  }
  scope.hypLevel = info;
  return info;
};

const getLevelOnly = (
  scope: Scope | undefined,
  expression: Expr,
  paramsOut: Set<string> | undefined,
): number => {
  switch (expression.kind) {
    case "Ix": {
      const hypScope = getScopeAt(scope, expression.index - 1);
      if (!hypScope) throw new TlapmBugError();
      if (paramsOut !== undefined && hypScope.hyp.kind === "Fresh") {
        paramsOut.add(hypScope.hyp.name);
      }
      const info = getHypLevel(hypScope);
      if (paramsOut !== undefined && info.params.size > 0) {
        for (const name of info.params) paramsOut.add(name);
      }
      return info.level;
    }
    case "Internal": {
      const entry = BUILTIN_LEVELS[expression.builtin];
      if (!entry) throw new TlapmBugError();
      return entry[0];
    }
    case "Opaque":
    case "String":
    case "Num":
      return 0;
    case "Lambda": {
      const info = getLevelInfo(scope, expression);
      if (paramsOut !== undefined && info.params.size > 0) {
        for (const name of info.params) paramsOut.add(name);
      }
      return info.level;
    }
    case "Apply": {
      const operator = expression.operator;
      const args = expression.args;
      if (isBuiltinApply(operator, "Prime") && operator.args.length === 1) {
        return getLevelOnly(scope, { ...expression, operator: operator.args[0] }, paramsOut);
      }
      if (operator.kind === "Opaque") {
        let level = 0;
        for (let index = 0; index < args.length; index++) {
          const argLevel = getLevelOnly(scope, args[index], paramsOut);
          if (argLevel > level) level = argLevel;
        }
        return level;
      }
      if (operator.kind === "Internal") {
        const builtin = operator.builtin;
        if (args.length === 1) {
          const argument = args[0];
          if (builtin === "Prime" || builtin === "StrongPrime") {
            if (getLevelOnly(scope, argument, undefined) > 1) throw new TlapmBugError();
            return 2;
          }
          if (builtin === "ENABLED") {
            // Deviation from tlapm: SANY gives ENABLED's argument weight zero, even through user-defined operators.
            if (getLevelOnly(scope, argument, undefined) > 2) throw new TlapmBugError();
            return 1;
          }
          if (builtin === "UNCHANGED") {
            if (getLevelOnly(scope, argument, paramsOut) > 1) throw new TlapmBugError();
            return 2;
          }
        }
        if (builtin === "Cdot") {
          for (let index = 0; index < args.length; index++) {
            getLevelOnly(scope, args[index], undefined);
          }
          return 2;
        }
        if (builtin === "Leadsto") {
          for (let index = 0; index < args.length; index++) {
            getLevelOnly(scope, args[index], undefined);
          }
          return 3;
        }
        const entry = BUILTIN_LEVELS[builtin];
        if (!entry) throw new TlapmBugError();
        if (entry[1] !== args.length) {
          throw new TlaProofError("Invalid number of arguments", {
            failure: "Expr.Levels: ARITY",
            locus: expression.location,
          });
        }
        let level = entry[0];
        for (let index = 0; index < args.length; index++) {
          const argLevel = getLevelOnly(scope, args[index], paramsOut);
          if (argLevel > level) level = argLevel;
        }
        return level;
      }
      const opInfo =
        operator.kind === "Ix"
          ? (() => {
              const hypScope = getScopeAt(scope, operator.index - 1);
              if (!hypScope) throw new TlapmBugError();
              if (paramsOut !== undefined && hypScope.hyp.kind === "Fresh") {
                paramsOut.add(hypScope.hyp.name);
              }
              return getHypLevel(hypScope);
            })()
          : getLevelInfo(scope, operator);
      const weights = opInfo.weights;
      if (weights.length !== args.length) {
        throw new TlaProofError("Invalid number of arguments", {
          failure: "Expr.Levels: ARITY",
          locus: expression.location,
        });
      }
      let level = opInfo.level;
      if (paramsOut !== undefined && opInfo.params.size > 0) {
        for (const name of opInfo.params) paramsOut.add(name);
      }
      for (let index = 0; index < args.length; index++) {
        const argLevel = getLevelOnly(scope, args[index], weights[index] ? paramsOut : undefined);
        if (weights[index] && argLevel > level) level = argLevel;
      }
      return level;
    }
    case "Sequent": {
      const context = getContextLevel(scope, expression.sequent.context);
      const activeLevel = getLevelOnly(context.scope, expression.sequent.active, undefined);
      return activeLevel > context.level ? activeLevel : context.level;
    }
    case "With":
    case "Dot":
    case "Parens":
      return getLevelOnly(scope, expression.expression, paramsOut);
    case "Let":
      return getLevelOnly(
        adjoinAll(scope, expression.definitions.map(getLocalDefn)),
        expression.body,
        paramsOut,
      );
    case "If": {
      const c = getLevelOnly(scope, expression.condition, paramsOut);
      const t = getLevelOnly(scope, expression.consequent, paramsOut);
      const e = getLevelOnly(scope, expression.alternative, paramsOut);
      return c > t ? (c > e ? c : e) : t > e ? t : e;
    }
    case "List": {
      let level = 0;
      const items = expression.items;
      for (let index = 0; index < items.length; index++) {
        const itemLevel = getLevelOnly(scope, items[index], paramsOut);
        if (itemLevel > level) level = itemLevel;
      }
      return level;
    }
    case "Quant":
    case "Fcn": {
      let innerScope = scope;
      let level = 0;
      const bounds = expression.bounds;
      for (let index = 0; index < bounds.length; index++) {
        const bound = bounds[index];
        if (bound.domain.kind === "Domain") {
          const d = getLevelOnly(scope, bound.domain.expression, paramsOut);
          if (d > level) level = d;
        }
        innerScope = adjoin(innerScope, getBoundFresh(bound));
      }
      const b = getLevelOnly(innerScope, expression.body, paramsOut);
      return b > level ? b : level;
    }
    case "SetOf": {
      let innerScope = scope;
      let level = 0;
      const bounds = expression.bounds;
      for (let index = 0; index < bounds.length; index++) {
        const bound = bounds[index];
        if (bound.domain.kind === "Domain") {
          const d = getLevelOnly(scope, bound.domain.expression, paramsOut);
          if (d > level) level = d;
        }
        innerScope = adjoin(innerScope, getBoundFresh(bound));
      }
      const e = getLevelOnly(innerScope, expression.element, paramsOut);
      return e > level ? e : level;
    }
    case "Tquant":
      getLevelOnly(
        adjoinAll(
          scope,
          expression.names.map((name) => ({ kind: "Flex", name })),
        ),
        expression.body,
        undefined,
      );
      return 3;
    case "Choose":
    case "SetSt": {
      const d = expression.domain ? getLevelOnly(scope, expression.domain, paramsOut) : 0;
      const hyp = expression.domain
        ? getBoundedFresh(expression.name, expression.domain)
        : getFresh(expression.name, "Constant");
      const b = getLevelOnly(adjoin(scope, hyp), expression.body, paramsOut);
      return b > d ? b : d;
    }
    case "SetEnum":
    case "Tuple": {
      let level = 0;
      const elements = expression.elements;
      for (let index = 0; index < elements.length; index++) {
        const el = getLevelOnly(scope, elements[index], paramsOut);
        if (el > level) level = el;
      }
      return level;
    }
    case "Product": {
      let level = 0;
      const factors = expression.factors;
      for (let index = 0; index < factors.length; index++) {
        const fl = getLevelOnly(scope, factors[index], paramsOut);
        if (fl > level) level = fl;
      }
      return level;
    }
    case "FcnApp": {
      let level = getLevelOnly(scope, expression.function, paramsOut);
      const args = expression.args;
      for (let index = 0; index < args.length; index++) {
        const al = getLevelOnly(scope, args[index], paramsOut);
        if (al > level) level = al;
      }
      return level;
    }
    case "Arrow": {
      const d = getLevelOnly(scope, expression.domain, paramsOut);
      const r = getLevelOnly(scope, expression.range, paramsOut);
      return d > r ? d : r;
    }
    case "Rect":
    case "Record": {
      let level = 0;
      const fields = expression.fields;
      for (let index = 0; index < fields.length; index++) {
        const fl = getLevelOnly(scope, fields[index].value, paramsOut);
        if (fl > level) level = fl;
      }
      return level;
    }
    case "Except": {
      let level = getLevelOnly(scope, expression.function, paramsOut);
      const specs = expression.specs;
      for (let specIndex = 0; specIndex < specs.length; specIndex++) {
        const spec = specs[specIndex];
        for (let pointIndex = 0; pointIndex < spec.trail.length; pointIndex++) {
          const point = spec.trail[pointIndex];
          if (point.kind === "Apply") {
            const pl = getLevelOnly(scope, point.expression, paramsOut);
            if (pl > level) level = pl;
          }
        }
        const vl = getLevelOnly(scope, spec.value, paramsOut);
        if (vl > level) level = vl;
      }
      return level;
    }
    case "Sub": {
      getLevelOnly(scope, expression.action, paramsOut);
      getLevelOnly(scope, expression.subscript, paramsOut);
      return 2;
    }
    case "Tsub":
    case "Fair":
      getLevelOnly(scope, expression.action, undefined);
      getLevelOnly(scope, expression.subscript, undefined);
      return 3;
    case "Case": {
      let level = 0;
      const arms = expression.arms;
      for (let index = 0; index < arms.length; index++) {
        const arm = arms[index];
        const cl = getLevelOnly(scope, arm.condition, paramsOut);
        if (cl > level) level = cl;
        const bl = getLevelOnly(scope, arm.body, paramsOut);
        if (bl > level) level = bl;
      }
      if (expression.other) {
        const ol = getLevelOnly(scope, expression.other, paramsOut);
        if (ol > level) level = ol;
      }
      return level;
    }
    case "Bang":
    case "At":
      throw new TlapmBugError();
  }
};

export const checkHypLevel = (scope: Scope): number => getHypLevel(scope).level;

export const getExprLevel = (scope: Scope | undefined, expression: Expr): number =>
  getLevelOnly(scope, expression, undefined);

export const getContextLevel = (scope: Scope | undefined, hyps: Hyp[]) => {
  let current = scope;
  let maxLevel = 0;
  for (let index = 0; index < hyps.length; index++) {
    current = adjoin(current, hyps[index]);
    const level = getHypLevel(current).level;
    if (level > maxLevel) maxLevel = level;
  }
  return { scope: current, level: maxLevel };
};

export const getLevelInfo = (scope: Scope | undefined, expression: Expr): LevelInfo => {
  if (expression.kind === "Lambda") {
    const params = expression.params;
    const bodyParams = new Set<string>();
    const level = getLevelOnly(
      adjoinAll(scope, params.map(getParamFresh)),
      expression.body,
      bodyParams,
    );
    if (bodyParams.size === 0) {
      return {
        level,
        weights: Array.from({ length: params.length }, () => false),
        params: EMPTY_PARAMS,
      };
    }
    const weights: boolean[] = [];
    for (let index = 0; index < params.length; index++) {
      const name = params[index].name;
      weights.push(bodyParams.has(name));
      bodyParams.delete(name);
    }
    return {
      level,
      weights,
      params: bodyParams.size === 0 ? EMPTY_PARAMS : bodyParams,
    };
  }
  if (expression.kind === "Ix") {
    const hypScope = getScopeAt(scope, expression.index - 1);
    if (!hypScope) throw new TlapmBugError();
    return getHypLevel(hypScope);
  }
  if (expression.kind === "Internal") {
    const entry = BUILTIN_LEVELS[expression.builtin];
    if (!entry) throw new TlapmBugError();
    return getInfo(entry[0], entry[1]);
  }
  return getInfo(getLevelOnly(scope, expression, undefined));
};
