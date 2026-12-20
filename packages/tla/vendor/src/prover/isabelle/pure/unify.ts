import { checkInterrupt, type Limits } from "./interrupt";
import { TlaIsabelleError } from "../../../errors";
import {
  envBinderTypes,
  envBodyType,
  fastype,
  genvar,
  genvars,
  headNorm,
  lookup,
  normTerm,
  update,
  vupdate,
  type Envir,
} from "./envir";
import { combound, rlistAbs, type Binder } from "./logic";
import { unifyPattern, unifyTypesEnvir } from "./pattern";
import {
  consSeq,
  emptySeq,
  itRightSeq,
  deferSeq,
  mapSeq,
  mapsSeq,
  singleSeq,
  type Seq,
} from "./seq";
import { indexnameOrd, lookupTable, type IndexKey } from "./table";
import {
  aconv,
  eqTyp,
  funTs,
  flagsOf,
  HAS_VAR,
  headOf,
  incrBoundvars,
  listComb,
  looseBnos,
  mkAbs,
  mkApp,
  mkBound,
  stripAbsBody,
  stripComb,
  type Term,
  type Typ,
  type Var,
} from "./term";

const SEARCH_BOUND = 60;

interface Dpair {
  readonly binders: readonly Binder[];
  readonly left: Term;
  readonly right: Term;
}

export type Tpair = readonly [Term, Term];

const CLASH = Symbol("clash");
type Clash = typeof CLASH;

const binderTypes = (binders: readonly Binder[]) => {
  if (binders.length === 0) return [];
  const types: Typ[] = [];
  for (let index = 0; index < binders.length; index++) types.push(binders[index].type);
  return types;
};

const fastypeIn = (envir: Envir, binders: readonly Binder[], term: Term) =>
  fastype(envir, binderTypes(binders), term);

const etaNorm = (envir: Envir, binders: readonly Binder[], term: Term): Term => {
  const etif = (type: Typ, current: Term): Term => {
    if (type.kind === "Type" && type.name === "fun")
      return mkAbs(
        "",
        type.args[0],
        etif(type.args[1], mkApp(incrBoundvars(1, current), mkBound(0))),
      );
    if (type.kind === "TVar") {
      const assigned = lookupTable(envir.tyenv, type);
      return assigned === undefined ? current : etif(assigned, current);
    }
    return current;
  };
  const etaNm = (scope: readonly Binder[], current: Term): Term =>
    current.kind === "Abs"
      ? mkAbs(
          current.name,
          current.type,
          etaNm([{ name: current.name, type: current.type }, ...scope], current.body),
        )
      : etif(fastypeIn(envir, scope, current), current);
  return etaNm(binders, term);
};

const sameIndexname = (left: IndexKey, right: IndexKey) =>
  left.name === right.name && left.index === right.index;

const occursTerms = (seen: Var[], envir: Envir, variable: Var, terms: readonly Term[]): boolean => {
  const occur = (term: Term): boolean => {
    if ((flagsOf(term) & HAS_VAR) === 0) return false;
    switch (term.kind) {
      case "Const":
      case "Bound":
      case "Free":
        return false;
      case "Var": {
        if (seen.some((other) => sameIndexname(other, term))) return false;
        if (sameIndexname(variable, term)) return true;
        seen.push(term);
        const assigned = lookup(envir, term);
        return assigned !== undefined && occur(assigned);
      }
      case "Abs":
        return occur(term.body);
      case "App":
        return occur(term.arg) || occur(term.fun);
    }
  };
  return terms.some(occur);
};

const headOfIn = (envir: Envir, term: Term): Term => {
  if (term.kind === "App") return headOfIn(envir, term.fun);
  if (term.kind === "Var") {
    const assigned = lookup(envir, term);
    return assigned === undefined ? term : headOfIn(envir, assigned);
  }
  return term;
};

type Occurrence = "none" | "nonrigid" | "rigid";

const rigidOccursTerm = (seen: Var[], envir: Envir, variable: Var, term: Term): Occurrence => {
  const nonrigid = (current: Term): Occurrence =>
    occursTerms(seen, envir, variable, [current]) ? "nonrigid" : "none";
  const occomb = (current: Term): Occurrence => {
    if (current.kind !== "App") return occur(current);
    const argument = occur(current.arg);
    if (argument === "rigid") return "rigid";
    const rest = occomb(current.fun);
    return rest === "none" ? argument : rest;
  };
  const occur = (current: Term): Occurrence => {
    if ((flagsOf(current) & HAS_VAR) === 0) return "none";
    switch (current.kind) {
      case "Const":
      case "Bound":
      case "Free":
        return "none";
      case "Var": {
        if (seen.some((other) => sameIndexname(other, current))) return "none";
        if (sameIndexname(variable, current)) return "rigid";
        seen.push(current);
        const assigned = lookup(envir, current);
        return assigned === undefined ? "none" : occur(assigned);
      }
      case "Abs":
        return occur(current.body);
      case "App": {
        const head = headOfIn(envir, current.fun);
        if (head.kind === "Var") return sameIndexname(variable, head) ? "rigid" : nonrigid(current);
        if (head.kind === "Abs") return nonrigid(current);
        return occomb(current);
      }
    }
  };
  return occur(term);
};

const getEtaVar = (bindersLength: number, level: number, term: Term): Var | undefined => {
  let remaining = bindersLength;
  let currentLevel = level;
  let current = term;
  while (remaining > 0) {
    if (
      current.kind === "App" &&
      current.arg.kind === "Bound" &&
      current.arg.index === currentLevel
    ) {
      remaining--;
      currentLevel++;
      current = current.fun;
    } else {
      return undefined;
    }
  }
  return current.kind === "Var" ? current : undefined;
};

const assignment = (
  binders: readonly Binder[],
  left: Term,
  right: Term,
  envir: Envir,
): Envir | undefined | Clash => {
  const variable = getEtaVar(binders.length, 0, left);
  if (variable === undefined) return undefined;
  const occurrence = rigidOccursTerm([], envir, variable, right);
  if (occurrence === "nonrigid") return undefined;
  if (occurrence === "rigid") return CLASH;
  const unified = unifyTypesEnvir(
    envBodyType(envir, variable.type),
    fastypeIn(envir, binders, right),
    envir,
  );
  if (unified === undefined) return CLASH;
  return update(variable, rlistAbs(binders, right), unified);
};

const newDpair = (
  binders: readonly Binder[],
  left: Term,
  right: Term,
  envir: Envir,
): [Dpair, Envir] | undefined => {
  let currentLeft = left;
  let currentRight = right;
  let currentEnvir = envir;
  let added: Binder[] | undefined;
  while (currentLeft.kind === "Abs" && currentRight.kind === "Abs") {
    const unified = unifyTypesEnvir(currentLeft.type, currentRight.type, currentEnvir);
    if (unified === undefined) return undefined;
    const name = currentLeft.name === "" ? currentRight.name : currentLeft.name;
    if (added === undefined) added = [{ name, type: currentLeft.type }];
    else added.push({ name, type: currentLeft.type });
    currentLeft = currentLeft.body;
    currentRight = currentRight.body;
    currentEnvir = unified;
  }
  if (currentLeft.kind === "Abs" || currentRight.kind === "Abs") {
    throw new TlaIsabelleError("TERM", "new_dpair");
  }
  const currentBinders = added === undefined ? binders : [...added.reverse(), ...binders];
  return [{ binders: currentBinders, left: currentLeft, right: currentRight }, currentEnvir];
};

const headNormDpair = (envir: Envir, dpair: Dpair) =>
  newDpair(
    dpair.binders,
    etaNorm(envir, dpair.binders, headNorm(envir, dpair.left)),
    etaNorm(envir, dpair.binders, headNorm(envir, dpair.right)),
    envir,
  );

interface Simplified {
  envir: Envir;
  readonly flexflex: Dpair[];
  readonly flexrigid: Dpair[];
}

const simRands = (
  binders: readonly Binder[],
  left: Term,
  right: Term,
  state: Simplified,
): boolean => {
  if (left.kind === "App" && right.kind === "App") {
    if (!simRands(binders, left.fun, right.fun, state)) return false;
    return simpl0({ binders, left: left.arg, right: right.arg }, state);
  }
  if (left.kind === "App" || right.kind === "App") {
    throw new TlaIsabelleError("TERM", "SIMPL: operands mismatch");
  }
  return true;
};

const simpl0 = (start: Dpair, state: Simplified): boolean => {
  const normalized = headNormDpair(state.envir, start);
  if (normalized === undefined) return false;
  const dpair = normalized[0];
  const envir = normalized[1];
  const leftHead = headOf(dpair.left);
  const rightHead = headOf(dpair.right);
  if (leftHead.kind === "Var" && rightHead.kind === "Var") {
    const unified = unifyTypesEnvir(
      envBodyType(envir, leftHead.type),
      envBodyType(envir, rightHead.type),
      envir,
    );
    if (unified === undefined) return false;
    state.envir = unified;
    state.flexflex.push(dpair);
    return true;
  }
  if (leftHead.kind === "Var") {
    const assigned = assignment(dpair.binders, dpair.left, dpair.right, envir);
    if (assigned === CLASH) return false;
    if (assigned === undefined) {
      state.envir = envir;
      state.flexrigid.push(dpair);
    } else {
      state.envir = assigned;
    }
    return true;
  }
  if (rightHead.kind === "Var") {
    const assigned = assignment(dpair.binders, dpair.right, dpair.left, envir);
    if (assigned === CLASH) return false;
    if (assigned === undefined) {
      state.envir = envir;
      state.flexrigid.push({ binders: dpair.binders, left: dpair.right, right: dpair.left });
    } else {
      state.envir = assigned;
    }
    return true;
  }
  if (
    (leftHead.kind === "Const" && rightHead.kind === "Const") ||
    (leftHead.kind === "Free" && rightHead.kind === "Free")
  ) {
    if (leftHead.name !== rightHead.name) return false;
    const unified = unifyTypesEnvir(leftHead.type, rightHead.type, envir);
    if (unified === undefined) return false;
    state.envir = unified;
    return simRands(dpair.binders, dpair.left, dpair.right, state);
  }
  if (leftHead.kind === "Bound" && rightHead.kind === "Bound") {
    if (leftHead.index !== rightHead.index) return false;
    state.envir = envir;
    return simRands(dpair.binders, dpair.left, dpair.right, state);
  }
  return false;
};

const isChanged = (envir: Envir, term: Term): boolean => {
  let current = term;
  while (current.kind === "App") current = current.fun;
  return current.kind === "Var" && lookup(envir, current) !== undefined;
};

const simpl = (envir: Envir, dpairs: readonly Dpair[]): Simplified | undefined => {
  let currentEnvir = envir;
  let currentDpairs = dpairs;
  for (;;) {
    const state: Simplified = { envir: currentEnvir, flexflex: [], flexrigid: [] };
    for (let index = currentDpairs.length - 1; index >= 0; index--) {
      if (!simpl0(currentDpairs[index], state)) return undefined;
    }
    if (state.flexflex.length > 1) state.flexflex.reverse();
    if (state.flexrigid.length > 1) state.flexrigid.reverse();
    const flexrigid = state.flexrigid;
    const flexflex = state.flexflex;
    let hasChanged = false;
    for (let index = 0; index < flexrigid.length; index++) {
      const dpair = flexrigid[index];
      if (isChanged(state.envir, dpair.left) || isChanged(state.envir, dpair.right)) {
        hasChanged = true;
        break;
      }
    }
    if (!hasChanged) {
      for (let index = 0; index < flexflex.length; index++) {
        const dpair = flexflex[index];
        if (isChanged(state.envir, dpair.left) || isChanged(state.envir, dpair.right)) {
          hasChanged = true;
          break;
        }
      }
    }
    if (!hasChanged) return state;
    currentEnvir = state.envir;
    currentDpairs = [...flexrigid, ...flexflex];
  }
};

const makeArgs = (
  name: string,
  binder: readonly Typ[],
  envir: Envir,
  types: readonly Typ[],
): [Envir, Term[]] => {
  if (types.length === 0) return [envir, []];
  const [updated, vars] = genvars(
    name,
    envir,
    types.map((type) => funTs(binder, type)),
  );
  return [updated, vars.map((variable) => combound(variable, 0, binder.length))];
};

const typesAbs = (types: readonly Typ[], body: Term) =>
  types.reduceRight((result, type) => mkAbs("", type, result), body);

const stripType = (envir: Envir, type: Typ): [Typ[], Typ] => [
  envBinderTypes(envir, type),
  envBodyType(envir, type),
];

interface Copy {
  readonly term: Term;
  readonly envir: Envir;
  readonly dpairs: readonly Dpair[];
}

interface CopiedArgs {
  args: Term[];
  envir: Envir;
  dpairs: readonly Dpair[];
}

const matchcopy = (name: string) => {
  const copy = (
    binders: readonly Binder[],
    targs: readonly Term[],
    target: Term,
    envir: Envir,
    dpairs: readonly Dpair[],
  ): Seq<Copy> => {
    const copycons = (uarg: Term, prefix: CopiedArgs) =>
      mapSeq(
        (result: Copy): CopiedArgs => ({
          args: [result.term, ...prefix.args],
          envir: result.envir,
          dpairs: result.dpairs,
        }),
        copy(
          binders,
          targs,
          etaNorm(prefix.envir, binders, headNorm(prefix.envir, uarg)),
          prefix.envir,
          prefix.dpairs,
        ),
      );
    const copyargs = (uargs: readonly Term[], offset: number): Seq<CopiedArgs> =>
      offset === uargs.length
        ? consSeq({ args: [], envir, dpairs }, emptySeq)
        : mapsSeq((prefix) => copycons(uargs[offset], prefix), copyargs(uargs, offset + 1));
    const [uhead, uargs] = stripComb(target);
    const base = envBodyType(envir, fastypeIn(envir, binders, uhead));
    const types = targs.map((targ) => fastypeIn(envir, binders, targ));
    const projenv = (
      head: Term,
      argTypes: Typ[],
      bodyType: Typ,
      targ: Term,
      tail: Seq<Copy>,
    ): Seq<Copy> => {
      const unified = unifyTypesEnvir(base, bodyType, envir);
      if (unified === undefined) return tail;
      return deferSeq(() => {
        const [withArgs, args] = makeArgs(name, types, unified, argTypes);
        const plugin = (arg: Term) => listComb(headOf(arg), targs);
        const dpair = { binders, left: listComb(targ, args.map(plugin)), right: target };
        const simplified = simpl(withArgs, [dpair, ...dpairs]);
        if (simplified === undefined) return tail;
        return [
          {
            term: listComb(head, args),
            envir: simplified.envir,
            dpairs: [...simplified.flexrigid, ...simplified.flexflex],
          },
          tail,
        ];
      });
    };
    const joinargs = (result: CopiedArgs): Copy => ({
      term: listComb(uhead, result.args),
      envir: result.envir,
      dpairs: result.dpairs,
    });
    const matchfun = (projections: readonly [Term, Typ, Term][], offset: number): Seq<Copy> => {
      if (offset < projections.length) {
        const [bvar, type, targ] = projections[offset];
        const [argTypes, bodyType] = stripType(envir, type);
        return projenv(bvar, argTypes, bodyType, targ, matchfun(projections, offset + 1));
      }
      return uhead.kind === "Const" || uhead.kind === "Free"
        ? mapSeq(joinargs, copyargs(uargs, 0))
        : emptySeq;
    };
    if (uhead.kind === "Abs")
      return mapSeq(
        (result: Copy) => ({ ...result, term: mkAbs(uhead.name, uhead.type, result.term) }),
        copy(
          [{ name: uhead.name, type: uhead.type }, ...binders],
          [...targs.map((targ) => incrBoundvars(1, targ)), mkBound(0)],
          uhead.body,
          envir,
          dpairs,
        ),
      );
    if (uhead.kind === "Var") {
      const [updated, head] = genvar(uhead.name, envir, funTs(types, base));
      return singleSeq({
        term: combound(head, 0, types.length),
        envir: updated,
        dpairs: [{ binders, left: listComb(head, targs), right: target }, ...dpairs],
      });
    }
    const projections = types.map((type, index): [Term, Typ, Term] => [
      mkBound(types.length - 1 - index),
      type,
      targs[index],
    ]);
    return matchfun(projections.reverse(), 0);
  };
  return copy;
};

const match = (
  envir: Envir,
  dpair: Dpair,
  dpairs: readonly Dpair[],
): Seq<[Envir, readonly Dpair[]]> => {
  const [head, targs] = stripComb(dpair.left);
  if (head.kind !== "Var") throw new TlaIsabelleError("TERM", "MATCH");
  const types = envBinderTypes(envir, head.type);
  return mapSeq(
    (result: Copy): [Envir, readonly Dpair[]] => {
      const assigned = lookup(result.envir, head);
      return assigned === undefined
        ? [update(head, typesAbs(types, result.term), result.envir), result.dpairs]
        : [
            result.envir,
            [
              { binders: [], left: assigned, right: typesAbs(types, result.term) },
              ...result.dpairs,
            ],
          ];
    },
    matchcopy(head.name)(dpair.binders, targs, dpair.right, envir, dpairs),
  );
};

const ffAssign = (
  envir: Envir,
  binders: readonly Binder[],
  left: Term,
  right: Term,
): Envir | undefined | Clash => {
  const variable = getEtaVar(binders.length, 0, left);
  if (variable === undefined) return undefined;
  if (occursTerms([], envir, variable, [right])) return undefined;
  const unified = unifyTypesEnvir(
    envBodyType(envir, variable.type),
    fastypeIn(envir, binders, right),
    envir,
  );
  if (unified === undefined) return CLASH;
  return vupdate(variable, rlistAbs(binders, right), unified);
};

interface Flarg {
  readonly index: number;
  readonly term: Term;
  readonly type: Typ;
}

const rigidBound = (level: number, banned: readonly number[], term: Term): boolean => {
  const [head, args] = stripComb(term);
  if (head.kind === "Bound")
    return (
      banned.includes(head.index - level) || args.some((arg) => rigidBound(level, banned, arg))
    );
  if (head.kind === "Var") return false;
  if (head.kind === "Abs")
    return (
      rigidBound(level + 1, banned, head.body) || args.some((arg) => rigidBound(level, banned, arg))
    );
  return args.some((arg) => rigidBound(level, banned, arg));
};

const changeBnos = (banned: readonly number[], term: Term): Term | undefined => {
  const change = (level: number, current: Term): Term | undefined => {
    if (current.kind === "Bound") {
      if (current.index < level) return current;
      const adjusted = current.index - level;
      let countBelow = 0;
      for (let index = 0; index < banned.length; index++) {
        const value = banned[index];
        if (value === adjusted) return undefined;
        if (value < adjusted) countBelow++;
      }
      return mkBound(current.index - countBelow);
    }
    if (current.kind === "Abs") {
      const nextBody = change(level + 1, current.body);
      if (nextBody === undefined) return undefined;
      return nextBody === current.body ? current : mkAbs(current.name, current.type, nextBody);
    }
    if (current.kind === "App") {
      const nextFun = change(level, current.fun);
      if (nextFun === undefined) return undefined;
      const nextArg = change(level, current.arg);
      if (nextArg === undefined) return undefined;
      return nextFun === current.fun && nextArg === current.arg ? current : mkApp(nextFun, nextArg);
    }
    return current;
  };
  return change(0, term);
};

const sortArgs = (args: readonly Flarg[]): Flarg[] => {
  const sorted: Flarg[] = [];
  for (let index = args.length - 1; index >= 0; index--) {
    const item = args[index];
    let position = 0;
    if (item.term.kind === "Bound") {
      const itemIndex = item.term.index;
      while (position < sorted.length) {
        const existing = sorted[position].term;
        if (existing.kind !== "Bound" || itemIndex >= existing.index) break;
        position++;
      }
    }
    sorted.splice(position, 0, item);
  }
  return sorted;
};

const isDecreasing = (count: number, args: readonly Flarg[]): boolean => {
  if (args.length !== count) return false;
  for (let index = 0; index < count; index++) {
    if (args[index].index !== count - 1 - index) return false;
  }
  return true;
};

const cleanTerm = (
  banned: readonly number[],
  envir: Envir,
  term: Term,
): [Envir, Term] | undefined => {
  const [head, terms] = stripComb(term);
  if (head.kind !== "Var") throw new TlaIsabelleError("TERM", "clean_term");
  const [types, bodyType] = stripType(envir, head.type);
  if (terms.length !== types.length) return undefined;
  const changed: Flarg[] = [];
  for (let position = 0; position < terms.length; position++) {
    const argTerm = terms[position];
    if (rigidBound(0, banned, argTerm)) continue;
    const nextTerm = changeBnos(banned, argTerm);
    if (nextTerm === undefined) return undefined;
    changed.push({
      index: terms.length - 1 - position,
      term: nextTerm,
      type: types[position],
    });
  }
  const args = sortArgs(changed);
  if (isDecreasing(types.length, args))
    return [
      envir,
      listComb(
        head,
        args.map((arg) => arg.term),
      ),
    ];
  const [withVar, fresh] = genvar(
    head.name,
    envir,
    funTs(
      args.map((arg) => arg.type),
      bodyType,
    ),
  );
  const body = listComb(
    fresh,
    args.map((arg) => mkBound(arg.index)),
  );
  const updated = vupdate(head, typesAbs(types, body), withVar);
  return [
    updated,
    normTerm(
      updated,
      listComb(
        fresh,
        args.map((arg) => arg.term),
      ),
    ),
  ];
};

const addTpair = (
  binders: readonly Binder[],
  left: Term,
  right: Term,
  tpairs: readonly Tpair[],
): Tpair[] => {
  if (aconv(left, right)) return [...tpairs];
  const leftAbs = rlistAbs(binders, left);
  const rightAbs = rlistAbs(binders, right);
  return tpairs.some((pair) => aconv(leftAbs, pair[0]) && aconv(rightAbs, pair[1]))
    ? [...tpairs]
    : [[leftAbs, rightAbs], ...tpairs];
};

const cleanFfpair = (
  dpair: Dpair,
  envir: Envir,
  tpairs: readonly Tpair[],
): [Envir, Tpair[]] | Clash => {
  const leftLoose = looseBnos(dpair.left);
  const rightLoose = looseBnos(dpair.right);
  const banned: number[] = [];
  const kept: Binder[] = [];
  for (let index = dpair.binders.length - 1; index >= 0; index -= 1) {
    if (leftLoose.includes(index) && rightLoose.includes(index)) kept.unshift(dpair.binders[index]);
    else banned.unshift(index);
  }
  const cleanedLeft = cleanTerm(banned, envir, dpair.left);
  if (cleanedLeft === undefined) {
    return [envir, addTpair(dpair.binders, dpair.left, dpair.right, tpairs)];
  }
  const cleanedRight = cleanTerm(banned, cleanedLeft[0], dpair.right);
  if (cleanedRight === undefined) {
    return [envir, addTpair(dpair.binders, dpair.left, dpair.right, tpairs)];
  }
  const rightEnvir = cleanedRight[0];
  const right = cleanedRight[1];
  const left = cleanedLeft[1];
  const firstAssigned = ffAssign(rightEnvir, kept, left, right);
  if (firstAssigned === CLASH) return CLASH;
  const assigned = firstAssigned ?? ffAssign(rightEnvir, kept, right, left);
  if (assigned === CLASH) return CLASH;
  return assigned === undefined
    ? [rightEnvir, addTpair(kept, left, right, tpairs)]
    : [assigned, [...tpairs]];
};

const addFfpair = (
  dpair: Dpair,
  envir: Envir,
  tpairs: readonly Tpair[],
): [Envir, Tpair[]] | Clash => {
  const left = normTerm(envir, dpair.left);
  const right = normTerm(envir, dpair.right);
  const leftHead = headOf(left);
  const rightHead = headOf(right);
  if (leftHead.kind !== "Var" || rightHead.kind !== "Var")
    throw new TlaIsabelleError("TERM", "add_ffpair: Vars expected");
  if (sameIndexname(leftHead, rightHead)) {
    if (!eqTyp(leftHead.type, rightHead.type))
      throw new TlaIsabelleError("TERM", "add_ffpair: Var name confusion");
    return [envir, addTpair(dpair.binders, left, right, tpairs)];
  }
  return indexnameOrd(leftHead, rightHead) < 0
    ? cleanFfpair({ binders: dpair.binders, left: right, right: left }, envir, tpairs)
    : cleanFfpair({ binders: dpair.binders, left, right }, envir, tpairs);
};

export interface Unifier {
  readonly envir: Envir;
  readonly tpairs: readonly Tpair[];
}

const hounifiers = (
  limits: Limits | undefined,
  binders: readonly Binder[],
  envir: Envir,
  pairs: readonly Tpair[],
): Seq<Unifier> => {
  const addUnify = (
    depth: number,
    envirIn: Envir,
    dpairs: readonly Dpair[],
    rest: Seq<Unifier>,
  ): Seq<Unifier> =>
    deferSeq(() => {
      if (limits !== undefined) checkInterrupt(limits);
      const simplified = simpl(envirIn, dpairs);
      if (simplified === undefined) return rest;
      if (simplified.flexrigid.length === 0) {
        let currentEnvir = simplified.envir;
        let currentTpairs: Tpair[] = [];
        for (let index = simplified.flexflex.length - 1; index >= 0; index--) {
          const next = addFfpair(simplified.flexflex[index], currentEnvir, currentTpairs);
          if (next === CLASH) return rest;
          currentEnvir = next[0];
          currentTpairs = next[1];
        }
        return [{ envir: currentEnvir, tpairs: currentTpairs }, rest];
      }
      if (depth > SEARCH_BOUND) return rest;
      return itRightSeq(
        (item: [Envir, readonly Dpair[]], tail: Seq<Unifier>) =>
          addUnify(depth + 1, item[0], item[1], tail),
        match(simplified.envir, simplified.flexrigid[0], [
          ...simplified.flexrigid.slice(1),
          ...simplified.flexflex,
        ]),
        rest,
      );
    });
  return addUnify(
    1,
    envir,
    pairs.map((pair) => ({ binders, left: pair[0], right: pair[1] })),
    emptySeq,
  );
};

export const unifiers = (
  limits: Limits | undefined,
  envir: Envir,
  pairs: readonly Tpair[],
): Seq<Unifier> => {
  let current = envir;
  for (const pair of pairs) {
    const result = unifyPattern(pair[0], pair[1], current);
    if (result.kind === "clash") return emptySeq;
    if (result.kind === "not a pattern") return hounifiers(limits, [], envir, pairs);
    current = result.envir;
  }
  return singleSeq({ envir: current, tpairs: [] });
};

const varHeadOf = (envir: Envir, term: Term): Var => {
  const head = headOf(stripAbsBody(normTerm(envir, term)));
  if (head.kind !== "Var") throw new TlaIsabelleError("ERROR", "CANTUNIFY");
  return head;
};

const typeAbs = (envir: Envir, type: Typ, term: Term) =>
  typesAbs(envBinderTypes(envir, type), term);

const smashFlexflex1 = (pair: Tpair, envir: Envir): Envir => {
  const left = varHeadOf(envir, pair[0]);
  const right = varHeadOf(envir, pair[1]);
  const [withVar, fresh] = genvar(left.name, envir, envBodyType(envir, left.type));
  const updated = vupdate(right, typeAbs(withVar, right.type, fresh), withVar);
  return sameIndexname(left, right) && eqTyp(left.type, right.type)
    ? updated
    : vupdate(left, typeAbs(withVar, left.type, fresh), updated);
};

export const smashUnifiers = (
  limits: Limits | undefined,
  pairs: readonly Tpair[],
  envir: Envir,
): Seq<Envir> =>
  mapSeq(
    (unifier: Unifier) =>
      unifier.tpairs.reduceRight((state, pair) => smashFlexflex1(pair, state), unifier.envir),
    unifiers(limits, envir, pairs),
  );
