import { TlaIsabelleError } from "../../../errors";

export type Sort = readonly string[];

export type Typ =
  | {
      readonly kind: "Type";
      readonly name: string;
      readonly args: readonly Typ[];
      readonly maxidx: number;
    }
  | { readonly kind: "TFree"; readonly name: string; readonly sort: Sort }
  | { readonly kind: "TVar"; readonly name: string; readonly index: number; readonly sort: Sort };

// Every term lists every field in this order, unused ones undefined, so V8 sees one object layout.
interface TermFields {
  readonly name: string;
  readonly type: Typ;
  readonly index: number;
  readonly body: Term;
  readonly fun: Term;
  readonly arg: Term;
  readonly loose: number;
  readonly maxidx: number;
  readonly flags: number;
}

type TermOf<Kind extends string, Used extends keyof TermFields> = { readonly kind: Kind } & Pick<
  TermFields,
  Used
> & { readonly [Key in Exclude<keyof TermFields, Used>]: undefined };

export type Term =
  | TermOf<"Const", "name" | "type" | "loose" | "maxidx" | "flags">
  | TermOf<"Free", "name" | "type" | "loose" | "maxidx" | "flags">
  | TermOf<"Var", "name" | "index" | "type" | "loose" | "maxidx" | "flags">
  | TermOf<"Bound", "index" | "loose" | "maxidx" | "flags">
  | TermOf<"Abs", "name" | "type" | "body" | "loose" | "maxidx" | "flags">
  | TermOf<"App", "fun" | "arg" | "loose" | "maxidx" | "flags">;

export type Var = Extract<Term, { kind: "Var" }>;
type Abs = Extract<Term, { kind: "Abs" }>;
export type App = Extract<Term, { kind: "App" }>;

export const HAS_VAR = 1;
export const HAS_REDEX = 2;
export const HAS_ETA_REDEX = 4;

const EMPTY_TYPS: readonly Typ[] = [];
const EMPTY_TERMS: Term[] = [];

export const maxidxOfTyp = (type: Typ, maxidx = -1) => {
  const typeMaxidx = type.kind === "TFree" ? -1 : type.kind === "TVar" ? type.index : type.maxidx;
  return typeMaxidx > maxidx ? typeMaxidx : maxidx;
};

export const maxidxOfTerm = (term: Term, maxidx = -1): number =>
  term.maxidx > maxidx ? term.maxidx : maxidx;

const looseOf = (term: Term) => term.loose;

const freeBit = (name: string) =>
  8 <<
  ((name.length * 31 + (name.charCodeAt(0) | 0) * 7 + (name.charCodeAt(name.length - 1) | 0)) % 28);

export const flagsOf = (term: Term) => term.flags;

export const mayOccur = (pattern: Term, term: Term) => (pattern.flags & ~term.flags) === 0;

const makeBaseType = (name: string): Typ => ({ kind: "Type", name, args: [], maxidx: -1 });

const BASE_TYPES: Record<string, Typ> = {
  "PredicateLogic.c": makeBaseType("PredicateLogic.c"),
  prop: makeBaseType("prop"),
  dummy: makeBaseType("dummy"),
  "Pure.proof": makeBaseType("Pure.proof"),
  "Pure.prop": makeBaseType("Pure.prop"),
  "HOL.bool": makeBaseType("HOL.bool"),
  ind: makeBaseType("ind"),
};

const makeFunType = (domain: Typ, range: Typ): Typ => ({
  kind: "Type",
  name: "fun",
  args: [domain, range],
  maxidx: maxidxOfTyp(range, maxidxOfTyp(domain)),
});

const C_TYPE = BASE_TYPES["PredicateLogic.c"];
const PROP_TYPE = BASE_TYPES.prop;
const FUN_C_C = makeFunType(C_TYPE, C_TYPE);
const FUN_C_PROP = makeFunType(C_TYPE, PROP_TYPE);
const FUN_PROP_PROP = makeFunType(PROP_TYPE, PROP_TYPE);
const FUN_C_C_C = makeFunType(C_TYPE, FUN_C_C);
const FUN_C_C_PROP = makeFunType(C_TYPE, FUN_C_PROP);
const FUN_PROP_PROP_PROP = makeFunType(PROP_TYPE, FUN_PROP_PROP);
const FUN_C_C_C_C = makeFunType(C_TYPE, FUN_C_C_C);
const FUN_C_C_C_PROP = makeFunType(C_TYPE, FUN_C_C_PROP);
const FUN_CC_C = makeFunType(FUN_C_C, C_TYPE);
const FUN_CC_PROP = makeFunType(FUN_C_C, PROP_TYPE);
const FUN_CPROP_C = makeFunType(FUN_C_PROP, C_TYPE);
const FUN_CPROP_PROP = makeFunType(FUN_C_PROP, PROP_TYPE);
const FUN_C_CC_C = makeFunType(C_TYPE, FUN_CC_C);
const FUN_C_CC_PROP = makeFunType(C_TYPE, FUN_CC_PROP);
const FUN_C_CPROP_C = makeFunType(C_TYPE, FUN_CPROP_C);
const FUN_C_CPROP_PROP = makeFunType(C_TYPE, FUN_CPROP_PROP);

export const funT = (domain: Typ, range: Typ): Typ => {
  if (domain === C_TYPE) {
    if (range === C_TYPE) return FUN_C_C;
    if (range === PROP_TYPE) return FUN_C_PROP;
    if (range === FUN_C_C) return FUN_C_C_C;
    if (range === FUN_C_PROP) return FUN_C_C_PROP;
    if (range === FUN_C_C_C) return FUN_C_C_C_C;
    if (range === FUN_C_C_PROP) return FUN_C_C_C_PROP;
    if (range === FUN_CC_C) return FUN_C_CC_C;
    if (range === FUN_CC_PROP) return FUN_C_CC_PROP;
    if (range === FUN_CPROP_C) return FUN_C_CPROP_C;
    if (range === FUN_CPROP_PROP) return FUN_C_CPROP_PROP;
  } else if (domain === PROP_TYPE) {
    if (range === PROP_TYPE) return FUN_PROP_PROP;
    if (range === FUN_PROP_PROP) return FUN_PROP_PROP_PROP;
  } else if (domain === FUN_C_C) {
    if (range === C_TYPE) return FUN_CC_C;
    if (range === PROP_TYPE) return FUN_CC_PROP;
  } else if (domain === FUN_C_PROP) {
    if (range === PROP_TYPE) return FUN_CPROP_PROP;
    if (range === C_TYPE) return FUN_CPROP_C;
  }
  return makeFunType(domain, range);
};

export const mkType = (name: string, args: readonly Typ[] = []): Typ => {
  if (args.length === 0) {
    const known = BASE_TYPES[name];
    if (known !== undefined) return known;
    return { kind: "Type", name, args, maxidx: -1 };
  }
  if (name === "fun" && args.length === 2) return funT(args[0], args[1]);
  let maxidx = -1;
  for (let index = 0; index < args.length; index++) maxidx = maxidxOfTyp(args[index], maxidx);
  return { kind: "Type", name, args, maxidx };
};
export const mkTFree = (name: string, sort: Sort = []): Typ => ({ kind: "TFree", name, sort });
export const mkTVar = (name: string, index: number, sort: Sort = []): Typ => ({
  kind: "TVar",
  name,
  index,
  sort,
});

export const mkConst = (name: string, type: Typ): Term => ({
  kind: "Const",
  name,
  type,
  index: undefined,
  body: undefined,
  fun: undefined,
  arg: undefined,
  loose: 0,
  maxidx: maxidxOfTyp(type),
  flags: 0,
});
export const mkFree = (name: string, type: Typ): Term => ({
  kind: "Free",
  name,
  type,
  index: undefined,
  body: undefined,
  fun: undefined,
  arg: undefined,
  loose: 0,
  maxidx: maxidxOfTyp(type),
  flags: freeBit(name),
});
export const mkVar = (name: string, index: number, type: Typ): Var => {
  const typeMaxidx = maxidxOfTyp(type);
  return {
    kind: "Var",
    name,
    type,
    index,
    body: undefined,
    fun: undefined,
    arg: undefined,
    loose: 0,
    maxidx: index > typeMaxidx ? index : typeMaxidx,
    flags: HAS_VAR,
  };
};
const COMMON_BOUNDS: readonly Term[] = Array.from({ length: 32 }, (_unused, index) => ({
  kind: "Bound",
  name: undefined,
  type: undefined,
  index,
  body: undefined,
  fun: undefined,
  arg: undefined,
  loose: index + 1,
  maxidx: -1,
  flags: 0,
}));

export const mkBound = (index: number): Term =>
  index >= 0 && index < COMMON_BOUNDS.length
    ? COMMON_BOUNDS[index]
    : {
        kind: "Bound",
        name: undefined,
        type: undefined,
        index,
        body: undefined,
        fun: undefined,
        arg: undefined,
        loose: index + 1,
        maxidx: -1,
        flags: 0,
      };
export const mkAbs = (name: string, type: Typ, body: Term): Term => ({
  kind: "Abs",
  name,
  type,
  index: undefined,
  body,
  fun: undefined,
  arg: undefined,
  loose: body.loose > 0 ? body.loose - 1 : 0,
  maxidx: maxidxOfTyp(type, body.maxidx),
  flags:
    body.flags |
    (body.kind === "App" && body.arg.kind === "Bound" && body.arg.index === 0 ? HAS_ETA_REDEX : 0),
});
export const mkApp = (fun: Term, arg: Term): Term => ({
  kind: "App",
  name: undefined,
  type: undefined,
  index: undefined,
  body: undefined,
  fun,
  arg,
  loose: fun.loose > arg.loose ? fun.loose : arg.loose,
  maxidx: fun.maxidx > arg.maxidx ? fun.maxidx : arg.maxidx,
  flags: fun.flags | arg.flags | (fun.kind === "Abs" ? HAS_REDEX : 0),
});

export const dummyT = BASE_TYPES.dummy;
export const propT = BASE_TYPES.prop;

export const funTs = (domains: readonly Typ[], range: Typ) => {
  let result = range;
  for (let index = domains.length - 1; index >= 0; index--) result = funT(domains[index], result);
  return result;
};

export const binderTypes = (type: Typ): Typ[] => {
  const types: Typ[] = [];
  let current = type;
  while (current.kind === "Type" && current.name === "fun") {
    types.push(current.args[0]);
    current = current.args[1];
  }
  return types;
};

export const bodyType = (type: Typ): Typ =>
  type.kind === "Type" && type.name === "fun" ? bodyType(type.args[1]) : type;

const eqSort = (left: Sort, right: Sort) => {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

export const eqTyp = (left: Typ, right: Typ): boolean => {
  if (left === right) return true;
  if (left.kind === "Type") {
    if (right.kind !== "Type" || left.name !== right.name) return false;
    const leftArgs = left.args;
    const rightArgs = right.args;
    if (leftArgs.length !== rightArgs.length) return false;
    for (let index = 0; index < leftArgs.length; index++) {
      if (!eqTyp(leftArgs[index], rightArgs[index])) return false;
    }
    return true;
  }
  if (left.kind === "TFree")
    return right.kind === "TFree" && left.name === right.name && eqSort(left.sort, right.sort);
  return (
    right.kind === "TVar" &&
    left.name === right.name &&
    left.index === right.index &&
    eqSort(left.sort, right.sort)
  );
};

export const fastypeOf1 = (types: readonly Typ[], term: Term): Typ => {
  let current = term;
  let appDepth = 0;
  while (current.kind === "App") {
    appDepth++;
    current = current.fun;
  }
  let type: Typ;
  switch (current.kind) {
    case "Const":
    case "Free":
    case "Var":
      type = current.type;
      break;
    case "Bound": {
      const boundType = types[current.index];
      if (boundType === undefined) throw new TlaIsabelleError("TYPE", "fastype_of: Bound");
      type = boundType;
      break;
    }
    case "Abs":
      type = funT(current.type, fastypeOf1([current.type, ...types], current.body));
      break;
  }
  while (appDepth > 0) {
    if (type.kind !== "Type" || type.name !== "fun")
      throw new TlaIsabelleError("TYPE", "fastype_of: expected function type");
    type = type.args[1];
    appDepth--;
  }
  return type;
};

export const fastypeOf = (term: Term) => fastypeOf1(EMPTY_TYPS, term);

export const listComb = (head: Term, args: readonly Term[]) => {
  let result = head;
  for (let index = 0; index < args.length; index++) result = mkApp(result, args[index]);
  return result;
};

export const stripComb = (term: Term): [Term, Term[]] => {
  if (term.kind !== "App") return [term, EMPTY_TERMS];
  const args: Term[] = [];
  let current: Term = term;
  while (current.kind === "App") {
    args.push(current.arg);
    current = current.fun;
  }
  return [current, args.reverse()];
};

export const headOf = (term: Term): Term => {
  let current = term;
  while (current.kind === "App") current = current.fun;
  return current;
};

export const stripAbsBody = (term: Term): Term =>
  term.kind === "Abs" ? stripAbsBody(term.body) : term;

export const sizeOfTerm = (term: Term): number => {
  switch (term.kind) {
    case "Abs":
      return 1 + sizeOfTerm(term.body);
    case "App":
      return sizeOfTerm(term.fun) + sizeOfTerm(term.arg);
    default:
      return 1;
  }
};

const isAllConst = (term: Term) => term.kind === "Const" && term.name === "Pure.all";

export const stripAllBody = (term: Term): Term =>
  term.kind === "App" && isAllConst(term.fun) && term.arg.kind === "Abs"
    ? stripAllBody(term.arg.body)
    : term;

export const stripAllVars = (term: Term): { name: string; type: Typ }[] => {
  const vars: { name: string; type: Typ }[] = [];
  let current = term;
  while (current.kind === "App" && isAllConst(current.fun) && current.arg.kind === "Abs") {
    vars.push({ name: current.arg.name, type: current.arg.type });
    current = current.arg.body;
  }
  return vars;
};

export const updateApp = (term: App, fun: Term, arg: Term): Term =>
  fun === term.fun && arg === term.arg ? term : mkApp(fun, arg);

export const updateAbs = (term: Abs, body: Term, type: Typ = term.type): Term =>
  body === term.body && type === term.type ? term : mkAbs(term.name, type, body);

const incrBvAt = (increment: number, level: number, term: Term): Term => {
  if (looseOf(term) <= level) return term;
  switch (term.kind) {
    case "Bound":
      return mkBound(term.index + increment);
    case "Abs":
      return updateAbs(term, incrBvAt(increment, level + 1, term.body));
    case "App":
      return updateApp(
        term,
        incrBvAt(increment, level, term.fun),
        incrBvAt(increment, level, term.arg),
      );
    default:
      return term;
  }
};

const incrBv = (increment: number, level: number, term: Term) =>
  increment === 0 ? term : incrBvAt(increment, level, term);

export const incrBoundvars = (increment: number, term: Term) => incrBv(increment, 0, term);

const looseBvar = (term: Term, level: number) => looseOf(term) > level;

export const looseBvar1 = (term: Term, level: number): boolean => {
  if (looseOf(term) <= level) return false;
  switch (term.kind) {
    case "Bound":
      return term.index === level;
    case "App":
      return looseBvar1(term.fun, level) || looseBvar1(term.arg, level);
    case "Abs":
      return looseBvar1(term.body, level + 1);
    default:
      return false;
  }
};

export const isOpen = (term: Term) => looseBvar(term, 0);
export const isDependent = (term: Term) => looseBvar1(term, 0);

export const looseBnos = (term: Term): number[] => {
  const numbers: number[] = [];
  const add = (current: Term, level: number) => {
    switch (current.kind) {
      case "Bound":
        if (current.index >= level && !numbers.includes(current.index - level))
          numbers.unshift(current.index - level);
        return;
      case "Abs":
        add(current.body, level + 1);
        return;
      case "App":
        add(current.arg, level);
        add(current.fun, level);
        return;
      default:
        return;
    }
  };
  add(term, 0);
  return numbers;
};

const substBoundsAt = (args: readonly Term[], level: number, term: Term): Term => {
  if (looseOf(term) <= level) return term;
  switch (term.kind) {
    case "Bound":
      return term.index - level < args.length
        ? incrBoundvars(level, args[term.index - level])
        : mkBound(term.index - args.length);
    case "Abs":
      return updateAbs(term, substBoundsAt(args, level + 1, term.body));
    case "App":
      return updateApp(
        term,
        substBoundsAt(args, level, term.fun),
        substBoundsAt(args, level, term.arg),
      );
    default:
      return term;
  }
};

const substBoundAt = (arg: Term, level: number, term: Term): Term => {
  if (looseOf(term) <= level) return term;
  switch (term.kind) {
    case "Bound":
      return term.index === level ? incrBoundvars(level, arg) : mkBound(term.index - 1);
    case "Abs":
      return updateAbs(term, substBoundAt(arg, level + 1, term.body));
    case "App":
      return updateApp(
        term,
        substBoundAt(arg, level, term.fun),
        substBoundAt(arg, level, term.arg),
      );
    default:
      return term;
  }
};

export const substBounds = (args: readonly Term[], body: Term) =>
  args.length === 0
    ? body
    : args.length === 1
      ? substBoundAt(args[0], 0, body)
      : substBoundsAt(args, 0, body);

export const substBound = (arg: Term, body: Term) => substBoundAt(arg, 0, body);

export const betapply = (fun: Term, arg: Term) =>
  fun.kind === "Abs" ? substBound(arg, fun.body) : mkApp(fun, arg);

export const betapplys = (fun: Term, args: readonly Term[]) => {
  let result = fun;
  for (let index = 0; index < args.length; index++) result = betapply(result, args[index]);
  return result;
};

export const aconv = (left: Term, right: Term): boolean => {
  let l = left;
  let r = right;
  for (;;) {
    if (l === r) return true;
    if (l.kind !== r.kind) return false;
    switch (l.kind) {
      case "App": {
        const ra = r as typeof l;
        if (l.loose !== ra.loose || l.flags !== ra.flags || l.maxidx !== ra.maxidx) return false;
        if (!aconv(l.arg, ra.arg)) return false;
        l = l.fun;
        r = ra.fun;
        continue;
      }
      case "Abs": {
        const ra = r as typeof l;
        if (
          l.loose !== ra.loose ||
          l.flags !== ra.flags ||
          l.maxidx !== ra.maxidx ||
          !eqTyp(l.type, ra.type)
        ) {
          return false;
        }
        l = l.body;
        r = ra.body;
        continue;
      }
      case "Const":
      case "Free": {
        const ra = r as typeof l;
        return l.name === ra.name && eqTyp(l.type, ra.type);
      }
      case "Var": {
        const ra = r as typeof l;
        return l.index === ra.index && l.name === ra.name && eqTyp(l.type, ra.type);
      }
      case "Bound":
        return l.index === (r as typeof l).index;
    }
  }
};

export const eqTerm = (left: Term, right: Term): boolean => {
  if (left === right) return true;
  switch (left.kind) {
    case "App":
      return (
        right.kind === "App" &&
        left.loose === right.loose &&
        left.flags === right.flags &&
        left.maxidx === right.maxidx &&
        eqTerm(left.fun, right.fun) &&
        eqTerm(left.arg, right.arg)
      );
    case "Abs":
      return (
        right.kind === "Abs" &&
        left.name === right.name &&
        left.loose === right.loose &&
        left.flags === right.flags &&
        left.maxidx === right.maxidx &&
        eqTyp(left.type, right.type) &&
        eqTerm(left.body, right.body)
      );
    default:
      return aconv(left, right);
  }
};

const matchRands = (left: Term, right: Term): boolean => {
  let currentLeft = left;
  let currentRight = right;
  while (currentLeft.kind === "App" && currentRight.kind === "App") {
    if (!couldUnify(currentLeft.arg, currentRight.arg)) return false;
    currentLeft = currentLeft.fun;
    currentRight = currentRight.fun;
  }
  return true;
};

export const couldUnify = (left: Term, right: Term): boolean => {
  const leftHead = headOf(left);
  const rightHead = headOf(right);
  if (rightHead.kind === "Var" || leftHead.kind === "Var") return true;
  if (leftHead.kind === "Abs" || rightHead.kind === "Abs") return true;
  if (leftHead.kind === "Const" && rightHead.kind === "Const")
    return leftHead.name === rightHead.name && matchRands(left, right);
  if (leftHead.kind === "Free" && rightHead.kind === "Free")
    return leftHead.name === rightHead.name && matchRands(left, right);
  if (leftHead.kind === "Bound" && rightHead.kind === "Bound")
    return leftHead.index === rightHead.index && matchRands(left, right);
  return false;
};

const abstractAt = (pattern: Term, level: number, term: Term): Term => {
  if (!mayOccur(pattern, term)) return term;
  if (aconv(pattern, term)) return mkBound(level);
  switch (term.kind) {
    case "Abs":
      return updateAbs(term, abstractAt(pattern, level + 1, term.body));
    case "App":
      return updateApp(
        term,
        abstractAt(pattern, level, term.fun),
        abstractAt(pattern, level, term.arg),
      );
    default:
      return term;
  }
};

export const abstractOver = (pattern: Term, body: Term) => abstractAt(pattern, 0, body);

export const mapTypes = (mapType: (type: Typ) => Typ, term: Term): Term => {
  const visit = (current: Term): Term => {
    switch (current.kind) {
      case "Const": {
        const type = mapType(current.type);
        return type === current.type ? current : mkConst(current.name, type);
      }
      case "Free": {
        const type = mapType(current.type);
        return type === current.type ? current : mkFree(current.name, type);
      }
      case "Var": {
        const type = mapType(current.type);
        return type === current.type ? current : mkVar(current.name, current.index, type);
      }
      case "Bound":
        return current;
      case "Abs":
        return updateAbs(current, visit(current.body), mapType(current.type));
      case "App":
        return updateApp(current, visit(current.fun), visit(current.arg));
    }
  };
  return visit(term);
};

export const mapAtyps = (mapAtyp: (type: Typ) => Typ, type: Typ): Typ => {
  if (type.kind !== "Type") return mapAtyp(type);
  const args = type.args;
  let mapped: Typ[] | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const next = mapAtyps(mapAtyp, arg);
    if (mapped !== undefined) mapped[index] = next;
    else if (next !== arg) {
      mapped = args.slice();
      mapped[index] = next;
    }
  }
  return mapped === undefined ? type : mkType(type.name, mapped);
};

const foldAterms = <State>(
  visit: (term: Term, state: State) => State,
  term: Term,
  state: State,
): State => {
  switch (term.kind) {
    case "App":
      return foldAterms(visit, term.arg, foldAterms(visit, term.fun, state));
    case "Abs":
      return foldAterms(visit, term.body, state);
    default:
      return visit(term, state);
  }
};

export const foldVars = <State>(
  visit: (variable: Var, state: State) => State,
  term: Term,
  state: State,
): State => {
  if ((flagsOf(term) & HAS_VAR) === 0) return state;
  switch (term.kind) {
    case "App":
      return foldVars(visit, term.arg, foldVars(visit, term.fun, state));
    case "Abs":
      return foldVars(visit, term.body, state);
    case "Var":
      return visit(term, state);
    default:
      return state;
  }
};

export const foldAtyps = <State>(
  visit: (type: Typ, state: State) => State,
  type: Typ,
  state: State,
): State => {
  if (type.kind !== "Type") return visit(type, state);
  let result = state;
  const args = type.args;
  for (let index = 0; index < args.length; index++) result = foldAtyps(visit, args[index], result);
  return result;
};

export const foldTypes = <State>(
  visit: (type: Typ, state: State) => State,
  term: Term,
  state: State,
): State => {
  switch (term.kind) {
    case "Const":
    case "Free":
    case "Var":
      return visit(term.type, state);
    case "Bound":
      return state;
    case "Abs":
      return foldTypes(visit, term.body, visit(term.type, state));
    case "App":
      return foldTypes(visit, term.arg, foldTypes(visit, term.fun, state));
  }
};

export const existsSubterm = (predicate: (term: Term) => boolean, term: Term): boolean => {
  if (predicate(term)) return true;
  if (term.kind === "App")
    return existsSubterm(predicate, term.fun) || existsSubterm(predicate, term.arg);
  if (term.kind === "Abs") return existsSubterm(predicate, term.body);
  return false;
};

export const existsType = (predicate: (type: Typ) => boolean, term: Term): boolean => {
  switch (term.kind) {
    case "Const":
    case "Free":
    case "Var":
      return predicate(term.type);
    case "Bound":
      return false;
    case "Abs":
      return predicate(term.type) || existsType(predicate, term.body);
    case "App":
      return existsType(predicate, term.fun) || existsType(predicate, term.arg);
  }
};

const sameVar = (left: Var, right: Var) =>
  left.name === right.name && left.index === right.index && eqTyp(left.type, right.type);

export const addVars = (term: Term, vars: Var[]): Var[] =>
  foldVars(
    (current, result: Var[]) =>
      !result.some((other) => sameVar(other, current)) ? [current, ...result] : result,
    term,
    vars,
  );

export const addFreeNames = (term: Term, names: string[]): string[] =>
  foldAterms(
    (current, result: string[]) =>
      current.kind === "Free" && !result.includes(current.name)
        ? [current.name, ...result]
        : result,
    term,
    names,
  );

const matchBvs = (left: Term, right: Term, pairs: [string, string][]): [string, string][] => {
  if (left.kind === "Abs" && right.kind === "Abs") {
    const added: [string, string][] =
      left.name !== "" && right.name !== "" ? [[left.name, right.name], ...pairs] : pairs;
    return matchBvs(left.body, right.body, added);
  }
  if (left.kind === "App" && right.kind === "App")
    return matchBvs(left.fun, right.fun, matchBvs(left.arg, right.arg, pairs));
  return pairs;
};

export const matchBvars = (left: Term, right: Term, pairs: [string, string][]) =>
  matchBvs(stripAbsBody(left), stripAbsBody(right), pairs);

const mapAbsVars = (rename: (name: string) => string, term: Term): Term => {
  switch (term.kind) {
    case "Abs": {
      const name = rename(term.name);
      const body = mapAbsVars(rename, term.body);
      return name === term.name ? updateAbs(term, body) : mkAbs(name, term.type, body);
    }
    case "App":
      return updateApp(term, mapAbsVars(rename, term.fun), mapAbsVars(rename, term.arg));
    default:
      return term;
  }
};

export const renameAbs = (pattern: Term, object: Term, term: Term): Term | undefined => {
  const renaming = new Map<string, string>();
  for (const pair of matchBvs(pattern, object, [])) {
    if (!renaming.has(pair[0])) renaming.set(pair[0], pair[1]);
  }
  if ([...renaming].every((pair) => pair[0] === pair[1])) return undefined;
  const renamed = mapAbsVars((name) => renaming.get(name) ?? name, term);
  return renamed === term ? undefined : renamed;
};
