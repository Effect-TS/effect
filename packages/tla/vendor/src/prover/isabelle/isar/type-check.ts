import { TlaIsabelleError } from "../../../errors";
import { bumpString } from "../pure/name";
import {
  betapplys,
  foldAtyps,
  funT,
  mkAbs,
  mkApp,
  mkBound,
  mkConst,
  mkFree,
  mkTFree,
  mkTVar,
  mkType,
  mkVar,
  existsSubterm,
  mapTypes,
  stripComb,
  type Term,
  type Typ,
} from "../pure/term";
import type { ConstInfo } from "../tla/logic";
import type { Ast } from "./inner-syntax";

const PARAM_NAME = "?'a";

interface NameScope {
  readonly consts: ReadonlyMap<string, ConstInfo>;
  readonly constNames: ReadonlyMap<string, string>;
}

interface PropToCheck {
  readonly ast: Ast;
  readonly fixed: ReadonlySet<string>;
  readonly type?: Typ;
}

export interface CheckOptions {
  readonly fixedTypes: ReadonlyMap<string, Typ>;
  readonly varTypes?: (name: string, index: number) => Typ | undefined;
  readonly isPattern?: boolean;
}

interface Inference {
  readonly substitution: Map<number, Typ>;
  readonly freeTypes: Map<string, Typ>;
  readonly varTypes: Map<string, Typ>;
  readonly getVarType: (name: string, index: number) => Typ | undefined;
  nextParam: number;
  nextDummy: number;
}

const createParam = (inference: Inference) => {
  const param = mkTVar(PARAM_NAME, inference.nextParam);
  inference.nextParam += 1;
  return param;
};

const isParam = (type: Typ) => type.kind === "TVar" && type.name === PARAM_NAME;

const resolve = (inference: Inference, type: Typ): Typ => {
  if (type.kind === "TVar" && isParam(type)) {
    const bound = inference.substitution.get(type.index);
    return bound === undefined ? type : resolve(inference, bound);
  }
  return type;
};

const normalize = (inference: Inference, type: Typ): Typ => {
  const resolved = resolve(inference, type);
  if (resolved.kind !== "Type" || resolved.maxidx < 0) return resolved;
  const args = resolved.args;
  let nextArgs: Typ[] | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const nextArg = normalize(inference, arg);
    if (nextArgs !== undefined) {
      nextArgs[index] = nextArg;
    } else if (nextArg !== arg) {
      nextArgs = args.slice();
      nextArgs[index] = nextArg;
    }
  }
  return nextArgs === undefined ? resolved : mkType(resolved.name, nextArgs);
};

const occurs = (inference: Inference, index: number, type: Typ): boolean => {
  const resolved = resolve(inference, type);
  if (resolved.kind === "TVar" && isParam(resolved)) return resolved.index === index;
  if (resolved.kind !== "Type" || resolved.maxidx < 0) return false;
  const args = resolved.args;
  for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
    if (occurs(inference, index, args[argIndex])) return true;
  }
  return false;
};

const unify = (inference: Inference, left: Typ, right: Typ) => {
  const resolvedLeft = resolve(inference, left);
  const resolvedRight = resolve(inference, right);
  if (resolvedLeft.kind === "TVar" && isParam(resolvedLeft)) {
    if (
      resolvedRight.kind === "TVar" &&
      isParam(resolvedRight) &&
      resolvedRight.index === resolvedLeft.index
    )
      return;
    if (occurs(inference, resolvedLeft.index, resolvedRight))
      throw new TlaIsabelleError("ERROR", "Type unification failed: occurs check");
    inference.substitution.set(resolvedLeft.index, resolvedRight);
    return;
  }
  if (resolvedRight.kind === "TVar" && isParam(resolvedRight)) {
    unify(inference, resolvedRight, resolvedLeft);
    return;
  }
  if (
    resolvedLeft.kind === "Type" &&
    resolvedRight.kind === "Type" &&
    resolvedLeft.name === resolvedRight.name
  ) {
    for (const [index, arg] of resolvedLeft.args.entries())
      unify(inference, arg, resolvedRight.args[index]);
    return;
  }
  if (
    resolvedLeft.kind === "TFree" &&
    resolvedRight.kind === "TFree" &&
    resolvedLeft.name === resolvedRight.name
  )
    return;
  throw new TlaIsabelleError("ERROR", "Type unification failed");
};

const getSchemeKey = (atom: Exclude<Typ, { kind: "Type" }>) =>
  atom.kind === "TFree" ? atom.name : `${atom.name}.${atom.index}`;

const instantiateScheme = (inference: Inference, type: Typ) => {
  const params = new Map<string, Typ>();
  const instantiate = (current: Typ): Typ => {
    if (current.kind === "Type") return mkType(current.name, current.args.map(instantiate));
    const key = getSchemeKey(current);
    const known = params.get(key);
    if (known !== undefined) return known;
    const param = createParam(inference);
    params.set(key, param);
    return param;
  };
  return instantiate(type);
};

const instantiateTVars = (inference: Inference, type: Typ, params = new Map<string, Typ>()) => {
  const instantiate = (current: Typ): Typ => {
    if (current.kind === "Type") return mkType(current.name, current.args.map(instantiate));
    if (current.kind === "TFree") return current;
    const key = `${current.name}.${current.index}`;
    const param = params.get(key) ?? createParam(inference);
    params.set(key, param);
    return param;
  };
  return instantiate(type);
};

const getConstType = (scope: NameScope, name: string) => {
  const info = scope.consts.get(name);
  if (info === undefined) throw new TlaIsabelleError("ERROR", `Undeclared constant: ${name}`);
  return info.type;
};

const elaborate = (
  scope: NameScope,
  inference: Inference,
  fixed: ReadonlySet<string>,
  bound: readonly { name: string; type: Typ }[],
  ast: Ast,
): [Term, Typ] => {
  switch (ast.kind) {
    case "name": {
      const index = bound.findIndex((binder) => binder.name === ast.name);
      if (index >= 0) return [mkBound(index), bound[index].type];
      const constant = fixed.has(ast.name) ? undefined : scope.constNames.get(ast.name);
      if (constant !== undefined) {
        const type = instantiateScheme(inference, getConstType(scope, constant));
        return [mkConst(constant, type), type];
      }
      const known = inference.freeTypes.get(ast.name);
      const type = known ?? createParam(inference);
      if (known === undefined) inference.freeTypes.set(ast.name, type);
      return [mkFree(ast.name, type), type];
    }
    case "const": {
      const type = instantiateScheme(inference, getConstType(scope, ast.name));
      return [mkConst(ast.name, type), type];
    }
    case "var": {
      const key = `${ast.name}.${ast.index}`;
      const known = inference.varTypes.get(key);
      const innerBound =
        known === undefined ? inference.getVarType(ast.name, ast.index) : undefined;
      const type =
        known ??
        (innerBound === undefined
          ? createParam(inference)
          : instantiateTVars(inference, innerBound));
      inference.varTypes.set(key, type);
      return [mkVar(ast.name, ast.index, type), type];
    }
    case "dummy": {
      const type = createParam(inference);
      inference.nextDummy += 1;
      return [mkVar("_dummy_", inference.nextDummy, type), type];
    }
    case "app": {
      const [fun, funType] = elaborate(scope, inference, fixed, bound, ast.fun);
      const [arg, argType] = elaborate(scope, inference, fixed, bound, ast.arg);
      const result = createParam(inference);
      unify(inference, funType, funT(argType, result));
      return [mkApp(fun, arg), result];
    }
    case "abs": {
      const type = ast.type ?? createParam(inference);
      const [body, bodyType] = elaborate(
        scope,
        inference,
        fixed,
        [{ name: ast.name, type }, ...bound],
        ast.body,
      );
      return [mkAbs(ast.name, type, body), funT(type, bodyType)];
    }
    case "constrain": {
      const [term, type] = elaborate(scope, inference, fixed, bound, ast.term);
      unify(inference, type, ast.type);
      return [term, type];
    }
  }
};

const matchScheme = (pattern: Typ, object: Typ, instantiation: Map<string, Typ>) => {
  if (pattern.kind === "Type") {
    if (object.kind === "Type")
      for (const [index, arg] of pattern.args.entries())
        matchScheme(arg, object.args[index], instantiation);
    return;
  }
  instantiation.set(getSchemeKey(pattern), object);
};

const instantiateMatched = (type: Typ, instantiation: ReadonlyMap<string, Typ>): Typ =>
  type.kind === "Type"
    ? mkType(
        type.name,
        type.args.map((arg) => instantiateMatched(arg, instantiation)),
      )
    : (instantiation.get(getSchemeKey(type)) ?? type);

const expandAbbreviations = (scope: NameScope, term: Term): Term => {
  const [head, args] = stripComb(term);
  const expandedArgs = args.map((arg) => expandAbbreviations(scope, arg));
  if (head.kind === "Abs")
    return betapplys(
      mkAbs(head.name, head.type, expandAbbreviations(scope, head.body)),
      expandedArgs,
    );
  const info = head.kind === "Const" ? scope.consts.get(head.name) : undefined;
  if (head.kind !== "Const" || info?.abbreviation === undefined)
    return betapplys(head, expandedArgs);
  const instantiation = new Map<string, Typ>();
  matchScheme(info.type, head.type, instantiation);
  return betapplys(
    mapTypes((type) => instantiateMatched(type, instantiation), info.abbreviation),
    expandedArgs,
  );
};

export const checkProps = (
  scope: NameScope,
  props: readonly PropToCheck[],
  options: CheckOptions,
): Term[] => {
  const inference: Inference = {
    substitution: new Map(),
    freeTypes: new Map(options.fixedTypes),
    varTypes: new Map(),
    getVarType: options.varTypes ?? (() => undefined),
    nextParam: 0,
    nextDummy: 0,
  };
  const expected = new Map<string, Typ>();
  const elaborated = props.map((prop) => {
    const [term, type] = elaborate(scope, inference, prop.fixed, [], prop.ast);
    unify(
      inference,
      type,
      prop.type === undefined ? mkType("prop") : instantiateTVars(inference, prop.type, expected),
    );
    return term;
  });
  if (
    !options.isPattern &&
    elaborated.some((term) =>
      existsSubterm((sub) => sub.kind === "Var" && sub.name === "_dummy_", term),
    )
  )
    throw new TlaIsabelleError("ERROR", "Illegal dummy pattern(s) in term");
  const expanded = elaborated.map((term) =>
    expandAbbreviations(
      scope,
      mapTypes((type) => normalize(inference, type), term),
    ),
  );
  const params: number[] = [];
  const seenParams = new Set<number>();
  const collectTypeParams = (type: Typ): void => {
    if (type.kind === "TVar") {
      if (isParam(type) && !seenParams.has(type.index)) {
        seenParams.add(type.index);
        params.push(type.index);
      }
      return;
    }
    if (type.kind === "Type" && type.maxidx >= 0) {
      const args = type.args;
      for (let index = 0; index < args.length; index += 1) collectTypeParams(args[index]);
    }
  };
  const collectTermParams = (term: Term): void => {
    if (term.maxidx < 0) return;
    switch (term.kind) {
      case "App":
        collectTermParams(term.fun);
        collectTermParams(term.arg);
        return;
      case "Abs":
        collectTypeParams(term.type);
        collectTermParams(term.body);
        return;
      case "Const":
      case "Free":
      case "Var":
        collectTypeParams(term.type);
        return;
      case "Bound":
        return;
    }
  };
  for (let index = 0; index < expanded.length; index += 1) collectTermParams(expanded[index]);
  if (params.length === 0) return expanded;
  const used = new Set<string>();
  for (const type of options.fixedTypes.values())
    foldAtyps(
      (atom, current: Set<string>) => (atom.kind === "TFree" ? current.add(atom.name) : current),
      type,
      used,
    );
  const fresh = (name: string): string => (used.has(name) ? fresh(bumpString(name)) : name);
  const names = new Map<number, string>();
  let currentName = "'a";
  for (let index = 0; index < params.length; index += 1) {
    const nextName = fresh(currentName);
    names.set(params[index], nextName);
    currentName = bumpString(nextName);
  }
  const fixType = (type: Typ): Typ => {
    if (type.kind === "Type") {
      if (type.maxidx < 0) return type;
      const args = type.args;
      let nextArgs: Typ[] | undefined;
      for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        const nextArg = fixType(arg);
        if (nextArgs !== undefined) {
          nextArgs[index] = nextArg;
        } else if (nextArg !== arg) {
          nextArgs = args.slice();
          nextArgs[index] = nextArg;
        }
      }
      return nextArgs === undefined ? type : mkType(type.name, nextArgs);
    }
    if (type.kind === "TVar" && isParam(type)) {
      return options.isPattern
        ? mkTVar(names.get(type.index) ?? "'a", 0)
        : mkTFree(names.get(type.index) ?? "'a");
    }
    return type;
  };
  return expanded.map((term) => mapTypes(fixType, term));
};
