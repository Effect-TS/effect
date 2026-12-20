import { TlaIsabelleError } from "../../../errors";
import {
  emptyIndexTable,
  lookupTable,
  updateTable,
  hasKey,
  isEmptyTable,
  type IndexKey,
  type Table,
} from "./table";
import { eqTyp, mkType, type Typ } from "./term";

export type TyEnv = Table<IndexKey, Typ>;

export const emptyTyEnv: TyEnv = emptyIndexTable();

export const devar = (tyenv: TyEnv, type: Typ): Typ => {
  let current = type;
  while (current.kind === "TVar") {
    const assigned = lookupTable(tyenv, current);
    if (assigned === undefined) return current;
    current = assigned;
  }
  return current;
};

const occurs = (name: IndexKey, tyenv: TyEnv, type: Typ): boolean => {
  if (type.kind === "TFree") return false;
  if (type.kind === "Type") {
    if (type.maxidx < 0) return false;
    const args = type.args;
    for (let index = 0; index < args.length; index += 1) {
      if (occurs(name, tyenv, args[index])) return true;
    }
    return false;
  }
  if (type.index === name.index && type.name === name.name) return true;
  const assigned = lookupTable(tyenv, type);
  return assigned !== undefined && occurs(name, tyenv, assigned);
};

const updateNew = (tyenv: TyEnv, name: IndexKey, type: Typ): TyEnv => {
  if (hasKey(tyenv, name)) throw new TlaIsabelleError("TYPE", "Type.unify: duplicate assignment");
  return updateTable(tyenv, { name: name.name, index: name.index }, type);
};

export const unifyTypes = (left: Typ, right: Typ, tyenv: TyEnv): TyEnv | undefined => {
  if (left === right) return tyenv;
  const leftType = devar(tyenv, left);
  const rightType = devar(tyenv, right);
  if (leftType === rightType) return tyenv;
  if (leftType.kind === "TVar" && rightType.kind === "TVar") {
    if (leftType.index === rightType.index && leftType.name === rightType.name) return tyenv;
    return updateNew(tyenv, rightType, leftType);
  }
  if (leftType.kind === "TVar")
    return occurs(leftType, tyenv, rightType) ? undefined : updateNew(tyenv, leftType, rightType);
  if (rightType.kind === "TVar")
    return occurs(rightType, tyenv, leftType) ? undefined : updateNew(tyenv, rightType, leftType);
  if (leftType.kind === "Type" && rightType.kind === "Type") {
    if (leftType.name !== rightType.name) return undefined;
    const leftArgs = leftType.args;
    const rightArgs = rightType.args;
    if (leftArgs.length !== rightArgs.length) return undefined;
    let current: TyEnv | undefined = tyenv;
    for (let index = 0; index < leftArgs.length; index += 1) {
      current = unifyTypes(leftArgs[index], rightArgs[index], current);
      if (current === undefined) return undefined;
    }
    return current;
  }
  return eqTyp(leftType, rightType) ? tyenv : undefined;
};

export const matchTypes = (pattern: Typ, object: Typ, tyenv: TyEnv): TyEnv | undefined => {
  if (
    pattern === object &&
    (pattern.kind === "TFree" || (pattern.kind === "Type" && pattern.maxidx < 0))
  )
    return tyenv;
  if (pattern.kind === "TVar") {
    const assigned = lookupTable(tyenv, pattern);
    if (assigned === undefined) return updateNew(tyenv, pattern, object);
    return eqTyp(assigned, object) ? tyenv : undefined;
  }
  if (pattern.kind === "Type") {
    if (object.kind !== "Type" || pattern.name !== object.name) return undefined;
    const patternArgs = pattern.args;
    const objectArgs = object.args;
    if (patternArgs.length !== objectArgs.length) return undefined;
    let current: TyEnv | undefined = tyenv;
    for (let index = 0; index < patternArgs.length; index += 1) {
      current = matchTypes(patternArgs[index], objectArgs[index], current);
      if (current === undefined) return undefined;
    }
    return current;
  }
  return object.kind === "TFree" && object.name === pattern.name ? tyenv : undefined;
};

export const normType = (tyenv: TyEnv, type: Typ): Typ => {
  if (isEmptyTable(tyenv) || type.kind === "TFree") return type;
  if (type.kind === "TVar") {
    const assigned = lookupTable(tyenv, type);
    return assigned === undefined ? type : normType(tyenv, assigned);
  }
  if (type.maxidx < 0) return type;
  const args = type.args;
  let nextArgs: Typ[] | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const nextArg = normType(tyenv, arg);
    if (nextArgs !== undefined) {
      nextArgs[index] = nextArg;
    } else if (nextArg !== arg) {
      nextArgs = args.slice();
      nextArgs[index] = nextArg;
    }
  }
  return nextArgs === undefined ? type : mkType(type.name, nextArgs);
};

export const substType = (tyenv: TyEnv, type: Typ): Typ => {
  if (isEmptyTable(tyenv) || type.kind === "TFree") return type;
  if (type.kind === "TVar") return lookupTable(tyenv, type) ?? type;
  if (type.maxidx < 0) return type;
  const args = type.args;
  let nextArgs: Typ[] | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const nextArg = substType(tyenv, arg);
    if (nextArgs !== undefined) {
      nextArgs[index] = nextArg;
    } else if (nextArg !== arg) {
      nextArgs = args.slice();
      nextArgs[index] = nextArg;
    }
  }
  return nextArgs === undefined ? type : mkType(type.name, nextArgs);
};

// Isabelle's Type.unified compares each argument with itself, so arguments never differ.
export const unifiedTypes = (tyenv: TyEnv, left: Typ, right: Typ): boolean => {
  if (isEmptyTable(tyenv)) return eqTyp(left, right);
  const leftType = devar(tyenv, left);
  const rightType = devar(tyenv, right);
  if (leftType.kind === "Type" && rightType.kind === "Type")
    return leftType.name === rightType.name && leftType.args.length === rightType.args.length;
  return eqTyp(leftType, rightType);
};
