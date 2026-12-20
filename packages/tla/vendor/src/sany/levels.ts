import { ACTION_LEVEL, CONSTANT_LEVEL, TEMPORAL_LEVEL, VARIABLE_LEVEL } from "../levels";
import {
  addSanyMessage,
  CONSTANT_DECL_KIND,
  VARIABLE_DECL_KIND,
  formatSanyLocation,
  getDeclarations,
  getOpDefs,
  getSymbolArity,
  getThmOrAssumpDefs,
  type ArgLevelConstraint,
  type ArgLevelParam,
  type ExprOrOpArgNode,
  type FormalParamNode,
  type InstanceNode,
  type LevelFields,
  type LevelNode,
  type ModuleNode,
  type OpApplNode,
  type OpDeclNode,
  type OpDefNode,
  type ProofNode,
  type RequiredLeibnizArg,
  type SanyLocation,
  type SanyMessage,
  type SemanticNode,
  type Subst,
  type SubstInNode,
  type SymbolNode,
  type ThmOrAssumpDefNode,
} from "./nodes";

type AnyDefNode = OpDefNode | ThmOrAssumpDefNode;

interface LevelCheck {
  messages: SanyMessage[];
  isTlc174: boolean;
}

const addError = (check: LevelCheck, location: SanyLocation, text: string, code?: string) =>
  addSanyMessage(check.messages, {
    location,
    text,
    isWarning: false,
    ...(code !== undefined && !check.isTlc174 && { code }),
  });

const addAll = <Item>(target: Set<Item>, source: Iterable<Item>) => {
  for (const item of source) target.add(item);
};

const getArgLevelKey = (operator: SymbolNode, index: number, param: SymbolNode) =>
  `${operator.id}:${index}:${param.id}`;

const addArgLevelParam = (
  target: Map<string, ArgLevelParam>,
  operator: SymbolNode,
  index: number,
  param: SymbolNode,
) => {
  target.set(getArgLevelKey(operator, index, param), { op: operator, index, param });
};

const addArgLevelParams = (
  target: Map<string, ArgLevelParam>,
  source: Map<string, ArgLevelParam>,
  isIncluded: (argLevelParam: ArgLevelParam) => boolean = () => true,
) => {
  for (const [key, argLevelParam] of source) {
    if (isIncluded(argLevelParam)) target.set(key, argLevelParam);
  }
};

const putLevelConstraint = (target: Map<SymbolNode, number>, param: SymbolNode, level: number) => {
  target.set(param, Math.min(level, target.get(param) ?? TEMPORAL_LEVEL));
};

const putLevelConstraints = (
  target: Map<SymbolNode, number>,
  source: Map<SymbolNode, number>,
  isIncluded: (param: SymbolNode) => boolean = () => true,
) => {
  for (const [param, level] of source) {
    if (isIncluded(param)) putLevelConstraint(target, param, level);
  }
};

const getArgLevelConstraintKey = (param: SymbolNode, position: number) => `${param.id}:${position}`;

const putArgLevelConstraint = (
  target: Map<string, ArgLevelConstraint>,
  param: SymbolNode,
  position: number,
  level: number,
) => {
  const key = getArgLevelConstraintKey(param, position);
  const old = target.get(key)?.level ?? CONSTANT_LEVEL;
  target.set(key, { param, position, level: Math.max(level, old) });
};

const putArgLevelConstraints = (
  target: Map<string, ArgLevelConstraint>,
  source: Map<string, ArgLevelConstraint>,
  isIncluded: (constraint: ArgLevelConstraint) => boolean = () => true,
) => {
  for (const constraint of source.values()) {
    if (isIncluded(constraint)) {
      putArgLevelConstraint(target, constraint.param, constraint.position, constraint.level);
    }
  }
};

const addRequiredLeibnizArgs = (node: LevelFields, args: Iterable<RequiredLeibnizArg>) => {
  let required: Map<string, RequiredLeibnizArg> | undefined;
  for (const argument of args) {
    const key = getArgLevelConstraintKey(argument.param, argument.position);
    if ((required ?? node.requiredLeibnizArgs).has(key)) continue;
    required ??= new Map(node.requiredLeibnizArgs);
    required.set(key, argument);
  }
  if (required) node.requiredLeibnizArgs = required;
};

const shareLevels = (node: LevelFields, source: LevelFields) => {
  node.levelParams = source.levelParams;
  node.allParams = source.allParams;
  node.appliedParams = source.appliedParams;
  node.requiredLeibnizArgs = source.requiredLeibnizArgs;
  node.levelConstraints = source.levelConstraints;
  node.argLevelConstraints = source.argLevelConstraints;
  node.argLevelParams = source.argLevelParams;
};

const mergeLevels = (node: LevelFields, part: LevelFields) => {
  addAll(node.levelParams, part.levelParams);
  addAll(node.allParams, part.allParams);
  putLevelConstraints(node.levelConstraints, part.levelConstraints);
  putArgLevelConstraints(node.argLevelConstraints, part.argLevelConstraints);
  addArgLevelParams(node.argLevelParams, part.argLevelParams);
};

const isOccurring = (argLevelParam: ArgLevelParam, symbols: SymbolNode[]) =>
  symbols.includes(argLevelParam.op) || symbols.includes(argLevelParam.param);

const isParam = (symbol: SymbolNode): symbol is FormalParamNode | OpDeclNode =>
  symbol.kind === "OpDecl" || symbol.kind === "FormalParam";

const isLevelNode = (node: SemanticNode): node is Exclude<SemanticNode, ModuleNode> =>
  node.kind !== "Module";

const isAnyDef = (symbol: SymbolNode): symbol is AnyDefNode =>
  symbol.kind === "OpDef" || symbol.kind === "ThmOrAssumpDef";

const getIndex = (definition: AnyDefNode, index: number) =>
  definition.kind === "OpDef" && definition.arity < 0 ? 0 : index;

const getWeight = (definition: AnyDefNode, index: number) =>
  definition.weights[getIndex(definition, index)] ?? 0;

const getMaxLevel = (definition: AnyDefNode, index: number) =>
  definition.maxLevels[getIndex(definition, index)] ?? TEMPORAL_LEVEL;

const getMinMaxLevel = (definition: AnyDefNode, operand: number, position: number) =>
  definition.minMaxLevel?.[operand]?.[position] ?? CONSTANT_LEVEL;

const isLeibnizArgument = (definition: AnyDefNode, index: number) =>
  definition.kind === "OpDef"
    ? (definition.isLeibnizArg?.[getIndex(definition, index)] ?? true)
    : (definition.isLeibnizArg[index] ?? true);

const isApplied = (definition: AnyDefNode, index: number) => {
  const param = definition.params?.[getIndex(definition, index)];
  return param === undefined || definition.appliedParams === undefined
    ? getWeight(definition, index) === 1
    : definition.appliedParams.has(param);
};

const isAppliedIn = (node: LevelFields, param: SymbolNode) =>
  (node.appliedParams ?? node.levelParams).has(param);

const hasAppliedParams = (node: LevelFields) => node.appliedParams !== undefined;

const setApplicationAppliedParams = (node: OpApplNode) => {
  const operator = node.operator;
  const parts: LevelFields[] = [...node.ranges];
  for (const [index, operand] of node.operands.entries()) {
    if (operand !== undefined && (!isAnyDef(operator) || isApplied(operator, index))) {
      parts.push(operand);
    }
  }
  if (!parts.some(hasAppliedParams) && !(isAnyDef(operator) && hasAppliedParams(operator))) {
    node.appliedParams = undefined;
    return;
  }
  const applied = new Set<SymbolNode>();
  if (isAnyDef(operator)) {
    const formals: SymbolNode[] = operator.params ?? [];
    for (const param of operator.appliedParams ?? operator.levelParams) {
      if (!formals.includes(param)) applied.add(param);
    }
  } else if (node.levelParams.has(operator)) applied.add(operator);
  for (const part of parts) addAll(applied, part.appliedParams ?? part.levelParams);
  for (const symbol of getBoundSymbols(node)) applied.delete(symbol);
  node.appliedParams = applied;
};

const getSubstitutedAppliedParams = (node: SubstInNode) => {
  const body = node.body;
  if (!hasAppliedParams(body) && !node.substs.some((subst) => hasAppliedParams(subst.expr))) {
    return undefined;
  }
  const applied = new Set<SymbolNode>();
  for (const param of body.appliedParams ?? body.levelParams) {
    if (getSubstitute(param, node.substs) === undefined) applied.add(param);
  }
  for (const subst of node.substs) {
    if (isAppliedIn(body, subst.op)) {
      addAll(applied, subst.expr.appliedParams ?? subst.expr.levelParams);
    }
  }
  return applied;
};

const isClosedOperator = (operator: SymbolNode) =>
  operator.kind === "FormalParam" ||
  operator.kind === "OpDecl" ||
  (operator.kind === "OpDef" && operator.defKind === "BuiltIn");

const isClosed = (node: LevelNode): boolean => {
  switch (node.kind) {
    case "Numeral":
    case "String":
    case "Decimal":
    case "At":
      return true;
    case "Label":
      return isClosed(node.body);
    case "OpArg":
      return isClosedOperator(node.op);
    case "OpAppl":
      return (
        isClosedOperator(node.operator) &&
        node.operands.every((operand) => operand === undefined || isClosed(operand)) &&
        node.ranges.every(isClosed)
      );
    default:
      return false;
  }
};

const setSectionAppliedParams = (members: OpDefNode[]) => {
  const allParams = members.flatMap((definition) => [...definition.allParams]);
  for (const definition of members) {
    const body = definition.body;
    if (body === undefined) continue;
    definition.appliedParams = new Set(
      isClosed(body)
        ? (body.appliedParams ?? body.levelParams)
        : [...(definition.params ?? []), ...allParams],
    );
  }
};

// Deviation from SANY: tla-ts counts an operator argument's nonLeibnizParams where the receiving operator uses it, which OpArgNode#levelCheck leaves empty, so SANY accepts F(a) == H(LAMBDA b : a') for H(K(_)) == K(1).
const getNonLeibnizParams = (operand: ExprOrOpArgNode, isUsed: boolean) =>
  operand.kind === "OpArg" && isUsed && operand.op.kind !== "Module"
    ? operand.op.nonLeibnizParams
    : operand.nonLeibnizParams;

const getOpLevelCond = (definition: AnyDefNode, operand: number, other: number, index: number) =>
  definition.opLevelCond?.[operand]?.[other]?.[index] ?? false;

const getBoundSymbols = (node: OpApplNode) => [
  ...(node.unbounded ?? []),
  ...(node.bounded ?? []).flat(),
];

const getSubstitute = (symbol: SymbolNode, substs: Subst[]) =>
  substs.find((subst) => subst.op === symbol)?.expr;

const addSubstitutedNonLeibnizParams = (node: LevelFields, body: LevelFields, subst: Subst) => {
  addAll(node.nonLeibnizParams, getNonLeibnizParams(subst.expr, isAppliedIn(body, subst.op)));
  if (!node.nonLeibnizParams.has(subst.op)) return;
  node.nonLeibnizParams.delete(subst.op);
  addAll(node.nonLeibnizParams, subst.expr.allParams);
};

// Deviation from SANY: InstanceNode checks only a defined operator for Leibniz, so SANY accepts P(F)!Use for P(G(_)) == INSTANCE Pure WITH Op <- G.
const getSubstitutedLeibnizArgs = (module: ModuleNode, subst: Subst): RequiredLeibnizArg[] => {
  if (subst.op.arity <= 0 || subst.expr.kind !== "OpArg") return [];
  const operator = subst.expr.op;
  const origin = { module: module.name, constant: subst.op.name };
  if (isParam(operator)) {
    return Array.from({ length: operator.arity }, (_value, position) => ({
      ...origin,
      param: operator,
      position,
    }));
  }
  if (!isAnyDef(operator)) return [];
  const params: SymbolNode[] = operator.params ?? [];
  return [...operator.argLevelParams.values()].flatMap((argLevelParam) =>
    params.includes(argLevelParam.param) && isParam(argLevelParam.op)
      ? [{ ...origin, param: argLevelParam.op, position: argLevelParam.index }]
      : [],
  );
};

const getSubstitutedParams = (param: SymbolNode, substs: Subst[], isAll: boolean) => {
  const substitute = getSubstitute(param, substs);
  if (substitute === undefined) return new Set([param]);
  return isAll ? substitute.allParams : substitute.levelParams;
};

const getSubstitutedArgLevelParams = (source: Map<string, ArgLevelParam>, substs: Subst[]) => {
  const result = new Map<string, ArgLevelParam>();
  for (const [key, argLevelParam] of source) {
    const substitute = getSubstitute(argLevelParam.op, substs);
    if (substitute === undefined) {
      result.set(key, argLevelParam);
      continue;
    }
    if (substitute.kind !== "OpArg" || !isParam(substitute.op)) continue;
    const operator = substitute.op;
    for (const param of getSubstitutedParams(argLevelParam.param, substs, false))
      addArgLevelParam(result, operator, argLevelParam.index, param);
  }
  return result;
};

interface ConstraintSource {
  levelConstraints: Map<SymbolNode, number>;
  argLevelConstraints: Map<string, ArgLevelConstraint>;
  argLevelParams: Map<string, ArgLevelParam>;
}

const getSubstitutedLevelConstraints = (
  body: ConstraintSource,
  substs: Subst[],
  isConstant: boolean,
  iteration: number,
  check: LevelCheck,
) => {
  const result = new Map<SymbolNode, number>();
  for (const [param, bound] of body.levelConstraints) {
    const level =
      isConstant || param.kind !== "OpDecl"
        ? bound
        : param.declKind === CONSTANT_DECL_KIND
          ? CONSTANT_LEVEL
          : param.declKind === VARIABLE_DECL_KIND
            ? VARIABLE_LEVEL
            : bound;
    for (const substituted of getSubstitutedParams(param, substs, false))
      putLevelConstraint(result, substituted, level);
  }
  for (const argLevelParam of body.argLevelParams.values()) {
    const substitute = getSubstitute(argLevelParam.op, substs);
    if (substitute?.kind !== "OpArg" || substitute.op.kind !== "OpDef") continue;
    checkLevel(substitute.op, iteration, check);
    const level = getMaxLevel(substitute.op, argLevelParam.index);
    for (const substituted of getSubstitutedParams(argLevelParam.param, substs, false))
      putLevelConstraint(result, substituted, level);
  }
  return result;
};

const getSubstitutedArgLevelConstraints = (
  body: ConstraintSource,
  substs: Subst[],
  iteration: number,
  check: LevelCheck,
) => {
  const result = new Map<string, ArgLevelConstraint>();
  for (const constraint of body.argLevelConstraints.values()) {
    const substitute = getSubstitute(constraint.param, substs);
    if (substitute === undefined) {
      putArgLevelConstraint(result, constraint.param, constraint.position, constraint.level);
    } else if (substitute.kind === "OpArg" && isParam(substitute.op)) {
      putArgLevelConstraint(result, substitute.op, constraint.position, constraint.level);
    }
  }
  for (const argLevelParam of body.argLevelParams.values()) {
    const paramSubstitute = getSubstitute(argLevelParam.param, substs);
    if (paramSubstitute === undefined) continue;
    const operatorSubstitute = getSubstitute(argLevelParam.op, substs);
    const operator =
      operatorSubstitute === undefined
        ? argLevelParam.op
        : operatorSubstitute.kind === "OpArg"
          ? operatorSubstitute.op
          : undefined;
    if (operator === undefined || !isParam(operator)) continue;
    checkLevel(paramSubstitute, iteration, check);
    putArgLevelConstraint(result, operator, argLevelParam.index, paramSubstitute.level);
  }
  return result;
};

const isConstantModule = (module: ModuleNode, check: LevelCheck) => {
  if (getDeclarations(module, VARIABLE_DECL_KIND).length > 0) return false;
  checkModuleLevels(module, check);
  if (getOpDefs(module).some((definition) => (definition.body?.level ?? 0) !== CONSTANT_LEVEL)) {
    return false;
  }
  return module.topLevel.every((node) => node.kind !== "Theorem" || node.level === CONSTANT_LEVEL);
};

const checkDefinitionBody = (node: AnyDefNode, params: FormalParamNode[], body: LevelFields) => {
  node.minMaxLevel = params.map((param) =>
    Array.from(
      { length: param.arity },
      (_value, position) =>
        body.argLevelConstraints.get(getArgLevelConstraintKey(param, position))?.level ??
        CONSTANT_LEVEL,
    ),
  );
  node.opLevelCond = params.map((param) =>
    params.map((other) =>
      Array.from({ length: param.arity }, (_value, index) =>
        body.argLevelParams.has(getArgLevelKey(param, index, other)),
      ),
    ),
  );
  addAll(node.levelParams, body.levelParams);
  addAll(node.allParams, body.allParams);
  addAll(node.nonLeibnizParams, body.nonLeibnizParams);
  node.appliedParams =
    node.kind === "OpDef" && node.recursiveSection >= 0 ? undefined : body.appliedParams;
  for (let index = 0; index < params.length; index++) {
    const param = params[index];

    node.levelParams.delete(param);
    node.allParams.delete(param);
    if (!node.nonLeibnizParams.has(param)) continue;
    node.nonLeibnizParams.delete(param);
    if (node.isLeibnizArg) node.isLeibnizArg[index] = false;
    node.isLeibniz = false;
  }
  addRequiredLeibnizArgs(node, body.requiredLeibnizArgs.values());
  node.levelConstraints = new Map(body.levelConstraints);
  for (const param of params) node.levelConstraints.delete(param);
  node.argLevelConstraints = new Map(body.argLevelConstraints);
  for (const param of params) {
    for (let position = 0; position < param.arity; position++) {
      node.argLevelConstraints.delete(getArgLevelConstraintKey(param, position));
    }
  }
  addArgLevelParams(
    node.argLevelParams,
    body.argLevelParams,
    (argLevelParam) =>
      !params.some((param) => param === argLevelParam.op) ||
      !params.some((param) => param === argLevelParam.param),
  );
};

const checkArguments = (
  node: OpApplNode,
  operator: AnyDefNode,
  isOperatorCorrect: boolean,
  iteration: number,
  check: LevelCheck,
) => {
  for (const [index, operand] of node.operands.entries()) {
    if (operand === undefined) continue;
    if (operand.level > getMaxLevel(operator, index)) {
      if (isOperatorCorrect && checkLevel(operand, iteration, check)) {
        addError(
          check,
          node.location,
          `Level error in applying operator ${operator.name}:\nThe level of argument ${index + 1} exceeds the maximum level allowed by the operator.`,
        );
      }
      node.levelCorrect = false;
    }
    if (operand.kind !== "OpArg" || !isAnyDef(operand.op)) continue;
    const argument = operand.op;
    checkLevel(argument, iteration, check);
    const arity = getSymbolArity(argument);
    for (let position = 0; position < arity; position++) {
      const minimum = getMinMaxLevel(operator, index, position);
      if (getMaxLevel(argument, position) >= minimum) continue;
      if (isOperatorCorrect && checkLevel(operand, iteration, check)) {
        addError(
          check,
          node.location,
          `Level error in applying operator ${operator.name}:\nThe permitted level of argument ${position + 1} of the operator argument ${index + 1} \nmust be at least ${minimum}.`,
        );
      }
      node.levelCorrect = false;
    }
    for (const [otherIndex, other] of node.operands.entries()) {
      for (let position = 0; position < arity; position++) {
        if (
          other === undefined ||
          !getOpLevelCond(operator, index, otherIndex, position) ||
          other.level <= getMaxLevel(argument, position)
        ) {
          continue;
        }
        if (checkLevel(operand, iteration, check) && checkLevel(other, iteration, check)) {
          addError(
            check,
            node.location,
            `Level error in applying operator ${operator.name}:\nThe level of argument ${otherIndex + 1} exceeds the maximum level allowed by the operator.`,
            "HIGHER_ORDER_OPERATOR_COPARAMETER_LEVEL_CONSTRAINTS_EXCEEDED",
          );
        }
        node.levelCorrect = false;
      }
    }
  }
  for (const [index, range] of node.ranges.entries()) {
    const isRangeCorrect = checkLevel(range, iteration, check);
    if (range.level <= ACTION_LEVEL) continue;
    if (isRangeCorrect) {
      addError(
        check,
        node.location,
        `Level error in applying operator ${operator.name}:\nThe level of the range for the bounded variable ${formatSanyLocation(node.bounded?.[index]?.[0]?.location)} \nexceeds the maximum level allowed by the operator.`,
      );
    }
    node.levelCorrect = false;
  }
};

const constrainArguments = (
  node: OpApplNode,
  operator: AnyDefNode,
  boundSymbols: Set<SymbolNode>,
  iteration: number,
  check: LevelCheck,
) => {
  const params = operator.params ?? [];
  const getArgument = (symbol: SymbolNode) =>
    node.operands.find((_operand, index) => params[index] === symbol);
  putLevelConstraints(node.levelConstraints, operator.levelConstraints);
  for (const operand of node.operands) {
    if (operand === undefined) continue;
    putLevelConstraints(
      node.levelConstraints,
      operand.levelConstraints,
      (param) => !boundSymbols.has(param),
    );
  }
  for (const range of node.ranges)
    putLevelConstraints(node.levelConstraints, range.levelConstraints);
  for (const [index, operand] of node.operands.entries()) {
    const level = getMaxLevel(operator, index);
    for (const param of operand?.levelParams ?? [])
      putLevelConstraint(node.levelConstraints, param, level);
  }
  for (const [index, operand] of node.operands.entries()) {
    if (operand?.kind !== "OpArg" || !isAnyDef(operand.op)) continue;
    const argument = operand.op;
    checkLevel(argument, iteration, check);
    const arity = getSymbolArity(argument);
    for (const [otherIndex, other] of node.operands.entries()) {
      for (let position = 0; position < arity; position++) {
        if (!getOpLevelCond(operator, index, otherIndex, position)) continue;
        const level = getMaxLevel(argument, position);
        for (const param of other?.levelParams ?? [])
          putLevelConstraint(node.levelConstraints, param, level);
        if (!argument.isLeibniz && !isLeibnizArgument(argument, position) && other) {
          addAll(node.nonLeibnizParams, other.allParams);
        }
      }
    }
  }
  for (const argLevelParam of operator.argLevelParams.values()) {
    const argument = getArgument(argLevelParam.op);
    if (argument?.kind !== "OpArg" || !isAnyDef(argument.op)) continue;
    checkLevel(argument.op, iteration, check);
    putLevelConstraint(
      node.levelConstraints,
      argLevelParam.param,
      getMaxLevel(argument.op, argLevelParam.index),
    );
  }
  putArgLevelConstraints(node.argLevelConstraints, operator.argLevelConstraints);
  for (const operand of node.operands) {
    if (operand) putArgLevelConstraints(node.argLevelConstraints, operand.argLevelConstraints);
  }
  for (const range of node.ranges)
    putArgLevelConstraints(node.argLevelConstraints, range.argLevelConstraints);
  for (const [index, operand] of node.operands.entries()) {
    if (operand?.kind !== "OpArg" || !isParam(operand.op)) continue;
    const argument = operand.op;
    for (let position = 0; position < argument.arity; position++) {
      putArgLevelConstraint(
        node.argLevelConstraints,
        argument,
        position,
        getMinMaxLevel(operator, index, position),
      );
    }
    for (const [otherIndex, other] of node.operands.entries()) {
      for (let position = 0; position < argument.arity; position++) {
        if (other === undefined || !getOpLevelCond(operator, index, otherIndex, position)) {
          continue;
        }
        putArgLevelConstraint(node.argLevelConstraints, argument, position, other.level);
      }
    }
  }
  for (const argLevelParam of operator.argLevelParams.values()) {
    // Deviation from SANY: OpApplNode#levelCheck looks up alp.op here, which drops the level an argument puts on the operator parameter it is passed to, so x'' passes and TLC crashes.
    const argument = getArgument(argLevelParam.param);
    if (argument === undefined) continue;
    checkLevel(argument, iteration, check);
    putArgLevelConstraint(
      node.argLevelConstraints,
      argLevelParam.op,
      argLevelParam.index,
      argument.level,
    );
  }
  for (const operand of node.operands) {
    if (operand === undefined) continue;
    addArgLevelParams(
      node.argLevelParams,
      operand.argLevelParams,
      (argLevelParam) => !boundSymbols.has(argLevelParam.param),
    );
  }
  for (const range of node.ranges) addArgLevelParams(node.argLevelParams, range.argLevelParams);
  for (const [key, argLevelParam] of operator.argLevelParams) {
    const argument = getArgument(argLevelParam.op);
    if (argument === undefined) {
      const paramArgument = getArgument(argLevelParam.param);
      if (paramArgument === undefined) node.argLevelParams.set(key, argLevelParam);
      else {
        checkLevel(paramArgument, iteration, check);
        for (const param of paramArgument.levelParams)
          addArgLevelParam(node.argLevelParams, argLevelParam.op, argLevelParam.index, param);
      }
      continue;
    }
    if (argument.kind === "OpArg" && isParam(argument.op)) {
      addArgLevelParam(node.argLevelParams, argument.op, argLevelParam.index, argLevelParam.param);
    }
  }
  for (const [index, operand] of node.operands.entries()) {
    if (operand?.kind !== "OpArg" || !isParam(operand.op)) continue;
    const argument = operand.op;
    for (const [otherIndex, other] of node.operands.entries()) {
      for (let position = 0; position < argument.arity; position++) {
        if (other === undefined || !getOpLevelCond(operator, index, otherIndex, position)) {
          continue;
        }
        for (const param of other.levelParams)
          addArgLevelParam(node.argLevelParams, argument, position, param);
      }
    }
  }
};

const requireLeibnizArgs = (node: OpApplNode, operator: AnyDefNode, check: LevelCheck) => {
  const params: SymbolNode[] = operator.params ?? [];
  for (const required of operator.requiredLeibnizArgs.values()) {
    const index = params.indexOf(required.param);
    if (index === -1) {
      addRequiredLeibnizArgs(node, [required]);
      continue;
    }
    const operand = node.operands[index];
    if (operand?.kind !== "OpArg") continue;
    const argument = operand.op;
    if (isParam(argument)) {
      addRequiredLeibnizArgs(node, [{ ...required, param: argument }]);
      continue;
    }
    if (!isAnyDef(argument)) continue;
    // Deviation from SANY: OpApplNode never checks an operator argument that an INSTANCE substitutes for a constant, so SANY accepts P(F)!Use for F(a) == a'.
    if (!isLeibnizArgument(argument, required.position)) {
      addError(
        check,
        node.location,
        `Error in instantiating module '${required.module}':\n A non-Leibniz operator substituted for '${required.constant}'.`,
      );
      continue;
    }
    const param = argument.params?.[required.position];
    for (const argLevelParam of argument.argLevelParams.values()) {
      if (argLevelParam.param !== param || !isParam(argLevelParam.op)) continue;
      addRequiredLeibnizArgs(node, [
        { ...required, param: argLevelParam.op, position: argLevelParam.index },
      ]);
    }
  }
  for (const operand of node.operands) {
    if (operand) addRequiredLeibnizArgs(node, operand.requiredLeibnizArgs.values());
  }
  for (const range of node.ranges) addRequiredLeibnizArgs(node, range.requiredLeibnizArgs.values());
};

const LOGICAL_OPERATOR_NAMES = new Map([
  ["\\land", "\\land"],
  ["\\lor", "\\lor"],
  ["=>", "=>"],
  ["\\equiv", "\\equiv"],
  ["$ConjList", "Conjunction list"],
  ["$DisjList", "Disjunction list"],
]);

const checkTemporalApplication = (node: OpApplNode, check: LevelCheck) => {
  const addTemporalError = (location: SanyLocation, text: string) => {
    addError(check, location, text);
    if (!check.isTlc174) node.levelCorrect = false;
  };
  const name = node.operator.name;
  const first = node.operands[0];
  if (
    (name === "[]" || name === "<>") &&
    first?.level === ACTION_LEVEL &&
    first.kind === "OpAppl"
  ) {
    const isBoxed = name === "[]";
    if (first.operator.name !== (isBoxed ? "$SquareAct" : "$AngleAct")) {
      addTemporalError(
        node.location,
        isBoxed
          ? "[] followed by action not of form [A]_v."
          : "<> followed by action not of form <<A>>_v.",
      );
    }
  }
  if (
    (name === "~>" || name === "-+->") &&
    (first?.level === ACTION_LEVEL || node.operands[1]?.level === ACTION_LEVEL)
  ) {
    addTemporalError(
      node.location,
      "Action used where only temporal formula or state predicate allowed.",
    );
  }
  const logicalName = LOGICAL_OPERATOR_NAMES.get(name);
  if (
    logicalName !== undefined &&
    node.operands.some((operand) => operand?.level === TEMPORAL_LEVEL) &&
    node.operands.some((operand) => operand?.level === ACTION_LEVEL)
  ) {
    addTemporalError(
      node.location,
      `${logicalName} has both temporal formula and action as arguments.`,
    );
  }
  if (node.level === TEMPORAL_LEVEL && (name === "$BoundedExists" || name === "$BoundedForall")) {
    for (const range of node.ranges) {
      if (range.level === ACTION_LEVEL) {
        addTemporalError(range.location, "Action-level bound of quantified temporal formula.");
      }
    }
  }
};

const checkApplication = (node: OpApplNode, iteration: number, check: LevelCheck) => {
  if (node.levelChecked >= iteration) return node.levelCorrect;
  node.levelChecked = iteration;
  node.levelCorrect = true;
  const operands = node.operands.filter(
    (operand): operand is ExprOrOpArgNode => operand !== undefined,
  );
  for (const operand of operands) {
    if (!checkLevel(operand, iteration, check)) node.levelCorrect = false;
  }
  for (const range of node.ranges) {
    if (!checkLevel(range, iteration, check)) node.levelCorrect = false;
  }
  const operator = node.operator;
  if (isAnyDef(operator)) {
    const isOperatorCorrect = checkLevel(operator, iteration, check);
    checkArguments(node, operator, isOperatorCorrect, iteration, check);
    node.level = node.operands.reduce(
      (level, operand, index) =>
        operand !== undefined && getWeight(operator, index) === 1
          ? Math.max(level, operand.level)
          : level,
      operator.level,
    );
    for (const range of node.ranges) {
      node.level = Math.max(node.level, range.level);
    }
    addAll(node.levelParams, operator.levelParams);
    addAll(node.allParams, operator.allParams);
    addAll(node.nonLeibnizParams, operator.nonLeibnizParams);
    for (const [index, operand] of node.operands.entries()) {
      if (operand === undefined) continue;
      if (getWeight(operator, index) === 1) addAll(node.levelParams, operand.levelParams);
      addAll(node.allParams, operand.allParams);
      addAll(node.nonLeibnizParams, getNonLeibnizParams(operand, isApplied(operator, index)));
      if (!isLeibnizArgument(operator, index)) addAll(node.nonLeibnizParams, operand.allParams);
    }
    for (const range of node.ranges) {
      addAll(node.levelParams, range.levelParams);
      addAll(node.allParams, range.allParams);
      addAll(node.nonLeibnizParams, range.nonLeibnizParams);
    }
    const boundSymbols = new Set<SymbolNode>(getBoundSymbols(node));
    for (const symbol of boundSymbols) {
      node.levelParams.delete(symbol);
      node.allParams.delete(symbol);
      node.nonLeibnizParams.delete(symbol);
    }
    constrainArguments(node, operator, boundSymbols, iteration, check);
    requireLeibnizArgs(node, operator, check);
  } else {
    checkLevel(operator, iteration, check);
    node.level = operands.reduce(
      (level, operand) => Math.max(level, operand.level),
      operator.kind === "Module" ? 0 : operator.level,
    );
    node.levelParams = new Set([operator]);
    node.allParams.add(operator);
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index];

      addAll(node.levelParams, operand.levelParams);
      addAll(node.allParams, operand.allParams);
      addAll(node.nonLeibnizParams, operand.nonLeibnizParams);
      addRequiredLeibnizArgs(node, operand.requiredLeibnizArgs.values());
      putLevelConstraints(node.levelConstraints, operand.levelConstraints);
      putArgLevelConstraint(node.argLevelConstraints, operator, index, operand.level);
      putArgLevelConstraints(node.argLevelConstraints, operand.argLevelConstraints);
      for (const param of operand.levelParams)
        addArgLevelParam(node.argLevelParams, operator, index, param);
      addArgLevelParams(node.argLevelParams, operand.argLevelParams);
    }
  }
  setApplicationAppliedParams(node);
  checkTemporalApplication(node, check);
  return node.levelCorrect;
};

const checkDefinition = (node: OpDefNode, iteration: number, check: LevelCheck) => {
  if (node.levelChecked >= iteration || (!node.inRecursiveSection && node.levelChecked > 0)) {
    return node.levelCorrect;
  }
  node.levelChecked = iteration;
  const body = node.body;
  if (body === undefined) {
    node.levelCorrect = node.step === undefined || checkLevel(node.step, iteration, check);
    return node.levelCorrect;
  }
  node.levelCorrect = checkLevel(body, iteration, check);
  node.level = Math.max(node.level, body.level);
  const params = node.params ?? [];
  for (let index = 0; index < params.length; index++) {
    const param = params[index];

    const bound = body.levelConstraints.get(param);
    if (bound !== undefined) node.maxLevels[index] = Math.min(node.maxLevels[index], bound);
    if (body.levelParams.has(param)) node.weights[index] = Math.max(node.weights[index], 1);
  }
  checkDefinitionBody(node, params, body);
  return node.levelCorrect;
};

const checkTheoremDefinition = (node: ThmOrAssumpDefNode, iteration: number, check: LevelCheck) => {
  if (node.levelChecked >= iteration) return node.levelCorrect;
  node.levelChecked = iteration;
  node.maxLevels = node.params.map(() => TEMPORAL_LEVEL);
  node.weights = node.params.map(() => 0);
  // SANY allocates isLeibnizArg anew for each parameter, so only the last one starts out Leibniz.
  node.isLeibnizArg = node.params.map((_param, index) => index === node.params.length - 1);
  if (node.params.length > 0) node.isLeibniz = true;
  node.levelCorrect = checkLevel(node.body, iteration, check);
  node.level = node.body.level;
  for (const [index, param] of node.params.entries()) {
    const bound = node.body.levelConstraints.get(param);
    if (bound !== undefined) node.maxLevels[index] = bound;
    // Deviation from SANY: ThmOrAssumpDefNode#levelCheck assigns each weight to itself, so SANY levels I(x)!T without x, where tla-ts weighs x as OpDefNode#levelCheck does.
    if (node.body.levelParams.has(param)) node.weights[index] = 1;
  }
  checkDefinitionBody(node, node.params, node.body);
  return node.levelCorrect;
};

export const checkModuleLevels = (module: ModuleNode, check: LevelCheck) => {
  if (module.isLevelChecked) return module.levelCorrect;
  module.isLevelChecked = true;
  const sections = module.opDefsInRecursiveSection;
  let first = 0;
  while (first < sections.length) {
    const section = sections[first].recursiveSection;
    let end = first;
    while (end < sections.length && sections[end].recursiveSection === section) {
      const definition = sections[end];
      if (definition.inRecursive) {
        definition.levelChecked = 1;
        definition.maxLevels = definition.maxLevels.map(() => ACTION_LEVEL);
        definition.weights = definition.weights.map(() => 1);
      } else definition.levelChecked = 0;
      end++;
    }
    const members = sections.slice(first, end);
    const levelParams = new Set<SymbolNode>();
    const allParams = new Set<SymbolNode>();
    let maxLevel = 0;
    for (const definition of members) {
      if (definition.inRecursive) definition.levelChecked = 0;
      checkDefinition(definition, 1, check);
      if (!definition.inRecursive) continue;
      for (const [index, level] of definition.maxLevels.entries()) {
        if (level >= ACTION_LEVEL) continue;
        addError(
          check,
          definition.location,
          `Argument ${index + 1} of recursive operator ${definition.name} is primed`,
        );
      }
      maxLevel = Math.max(maxLevel, definition.level);
      addAll(levelParams, definition.levelParams);
      addAll(allParams, definition.allParams);
    }
    for (const definition of members) {
      if (definition.inRecursive) definition.levelChecked = 2;
      definition.level = Math.max(definition.level, maxLevel);
      addAll(definition.levelParams, levelParams);
      addAll(definition.allParams, allParams);
    }
    for (const definition of members) {
      if (definition.inRecursive) definition.levelChecked = 1;
      checkDefinition(definition, 2, check);
    }
    setSectionAppliedParams(members);
    first = end;
  }
  module.levelCorrect = true;
  const recordCorrectness = (isNodeCorrect: boolean) => {
    if (!isNodeCorrect) module.levelCorrect = false;
  };
  for (const inner of module.definitions.filter(
    (definition): definition is ModuleNode => definition.kind === "Module",
  ))
    recordCorrectness(checkModuleLevels(inner, check));
  const definitions = getOpDefs(module);
  for (const definition of definitions) recordCorrectness(checkDefinition(definition, 1, check));
  for (const definition of getThmOrAssumpDefs(module))
    recordCorrectness(checkTheoremDefinition(definition, 1, check));
  for (const node of module.topLevel) recordCorrectness(checkLevel(node, 1, check));
  if (!isConstantModule(module, check)) {
    for (const declaration of getDeclarations(module, CONSTANT_DECL_KIND))
      putLevelConstraint(module.levelConstraints, declaration, CONSTANT_LEVEL);
  }
  for (const definition of definitions) {
    putLevelConstraints(module.levelConstraints, definition.levelConstraints);
    putArgLevelConstraints(module.argLevelConstraints, definition.argLevelConstraints);
    addArgLevelParams(
      module.argLevelParams,
      definition.argLevelParams,
      (argLevelParam) => !isOccurring(argLevelParam, definition.params ?? []),
    );
  }
  for (const node of module.topLevel) {
    putLevelConstraints(module.levelConstraints, node.levelConstraints);
    putArgLevelConstraints(module.argLevelConstraints, node.argLevelConstraints);
    addArgLevelParams(module.argLevelParams, node.argLevelParams);
  }
  return module.levelCorrect;
};

const checkSubnodes = (
  node: LevelFields,
  subnodes: SemanticNode[],
  iteration: number,
  check: LevelCheck,
) => {
  if (node.levelChecked >= iteration) return node.levelCorrect;
  node.levelChecked = iteration;
  for (const subnode of subnodes) {
    if (!isLevelNode(subnode)) continue;
    if (subnode.kind === "OpDef" && subnode.defKind === "ModuleInstance") continue;
    node.levelCorrect = checkLevel(subnode, iteration, check) && node.levelCorrect;
    node.level = Math.max(node.level, subnode.level);
    mergeLevels(node, subnode);
    addAll(node.nonLeibnizParams, subnode.nonLeibnizParams);
  }
  return node.levelCorrect;
};

const checkTemporalProof = (proof: ProofNode | undefined, check: LevelCheck) => {
  if (proof?.kind !== "NonLeafProof") return;
  for (const step of proof.steps) {
    if (step.kind !== "Theorem" || step.body.kind !== "OpAppl") continue;
    const name = step.body.operator.name;
    if (name === "$Take" || name === "$Witness" || name === "$Have") {
      if (step.body.level !== CONSTANT_LEVEL) {
        addError(
          check,
          step.body.location,
          "Non-constant TAKE, WITNESS, or HAVE for temporal goal.",
        );
      }
    } else if (name === "$Pfcase") {
      if (step.body.level !== CONSTANT_LEVEL) {
        addError(check, step.body.location, "Non-constant CASE for temporal goal.");
      }
      checkTemporalProof(step.proof, check);
    } else if (name === "$Qed") checkTemporalProof(step.proof, check);
  }
};

const checkInstance = (node: InstanceNode, iteration: number, check: LevelCheck) => {
  if (node.levelChecked >= iteration) return node.levelCorrect;
  node.levelChecked = iteration;
  node.levelParams = new Set();
  node.levelCorrect = true;
  const module = node.module;
  if (!checkModuleLevels(module, check)) node.levelCorrect = false;
  for (const subst of node.substs) {
    if (!checkLevel(subst.expr, iteration, check)) node.levelCorrect = false;
  }
  const isConstant = isConstantModule(module, check);
  for (const subst of node.substs) {
    if (!isConstant && subst.expr.level > subst.op.level) {
      if (checkLevel(subst.expr, iteration, check)) {
        addError(
          check,
          node.location,
          `Level error in instantiating module '${module.name}':\nThe level of the expression or operator substituted for '${subst.op.name}' \nmust be at most ${subst.op.level}.`,
        );
      }
      node.levelCorrect = false;
    }
    if (
      subst.expr.kind === "OpArg" &&
      ((subst.expr.op.kind === "OpDef" &&
        (subst.expr.op.defKind === "UserDefined" || subst.expr.op.defKind === "BuiltIn")) ||
        // Deviation from SANY: tla-ts checks that a substituted theorem is Leibniz, which InstanceNode checks only for an OpDefNode, so SANY accepts Op <- I!T for THEOREM T == w' = 0 and w <- a.
        subst.expr.op.kind === "ThmOrAssumpDef") &&
      !subst.expr.op.isLeibniz
    ) {
      addError(
        check,
        node.location,
        `Error in instantiating module '${module.name}':\n A non-Leibniz operator substituted for '${subst.op.name}'.`,
      );
    }
  }
  for (const subst of node.substs) {
    const bound = module.levelConstraints.get(subst.op);
    if (bound !== undefined && subst.expr.level > bound) {
      if (checkLevel(subst.expr, iteration, check)) {
        addError(
          check,
          node.location,
          `Level error in instantiating module '${module.name}':\nThe level of the expression or operator substituted for '${subst.op.name}' \nmust be at most ${bound}.`,
        );
      }
      node.levelCorrect = false;
    }
    if (subst.op.arity <= 0 || subst.expr.kind !== "OpArg" || subst.expr.op.kind !== "OpDef")
      continue;
    const definition = subst.expr.op;
    const isDefinitionCorrect = checkLevel(definition, iteration, check);
    for (let position = 0; position < subst.op.arity; position++) {
      const minimum = module.argLevelConstraints.get(
        getArgLevelConstraintKey(subst.op, position),
      )?.level;
      if (minimum === undefined || getMaxLevel(definition, position) >= minimum) continue;
      if (isDefinitionCorrect) {
        addError(
          check,
          node.location,
          `Level error in instantiating module '${module.name}':\nThe level of the argument ${position + 1} of the operator ${definition.name} \nmust be at least ${minimum}.`,
        );
      }
      node.levelCorrect = false;
    }
  }
  for (const argLevelParam of module.argLevelParams.values()) {
    for (const opSubst of node.substs) {
      for (const paramSubst of node.substs) {
        if (argLevelParam.op !== opSubst.op || argLevelParam.param !== paramSubst.op) continue;
        if (opSubst.expr.kind !== "OpArg") continue;
        const operator = opSubst.expr.op;
        const isOperatorCorrect = checkLevel(operator, iteration, check);
        if (operator.kind !== "OpDef") continue;
        const maximum = getMaxLevel(operator, argLevelParam.index);
        if (paramSubst.expr.level <= maximum) continue;
        if (isOperatorCorrect && checkLevel(paramSubst.expr, iteration, check)) {
          addError(
            check,
            node.location,
            `Level error when instantiating module '${module.name}':\nThe level of the argument ${argLevelParam.index} of the operator ${opSubst.op.name}' \nmust be at most ${maximum}.`,
          );
        }
        node.levelCorrect = false;
      }
    }
  }
  const isOutside = (symbol: SymbolNode) => !node.params.some((param) => param === symbol);
  putLevelConstraints(
    node.levelConstraints,
    getSubstitutedLevelConstraints(module, node.substs, isConstant, iteration, check),
    isOutside,
  );
  for (const subst of node.substs)
    putLevelConstraints(node.levelConstraints, subst.expr.levelConstraints, isOutside);
  putArgLevelConstraints(
    node.argLevelConstraints,
    getSubstitutedArgLevelConstraints(module, node.substs, iteration, check),
    (constraint) => isOutside(constraint.param),
  );
  for (const subst of node.substs)
    putArgLevelConstraints(node.argLevelConstraints, subst.expr.argLevelConstraints, (constraint) =>
      isOutside(constraint.param),
    );
  addArgLevelParams(
    node.argLevelParams,
    getSubstitutedArgLevelParams(module.argLevelParams, node.substs),
    (argLevelParam) => !isOccurring(argLevelParam, node.params),
  );
  for (const subst of node.substs)
    addArgLevelParams(
      node.argLevelParams,
      subst.expr.argLevelParams,
      (argLevelParam) => !isOccurring(argLevelParam, node.params),
    );
  return node.levelCorrect;
};

const checkLevel = (node: SemanticNode, iteration: number, check: LevelCheck): boolean => {
  if (!isLevelNode(node)) return checkModuleLevels(node, check);
  switch (node.kind) {
    case "OpAppl":
      return checkApplication(node, iteration, check);
    case "OpDef":
      return checkDefinition(node, iteration, check);
    case "ThmOrAssumpDef":
      return checkTheoremDefinition(node, iteration, check);
    case "FormalParam":
      if (node.levelChecked !== 0) return true;
      node.levelChecked = iteration;
      node.levelParams.add(node);
      node.allParams.add(node);
      return true;
    case "OpDecl":
      return true;
    case "Numeral":
    case "String":
    case "Decimal":
      if (node.levelChecked < iteration) node.levelChecked = iteration;
      return true;
    case "OpArg": {
      if (node.levelChecked >= iteration) return node.levelCorrect;
      node.levelChecked = iteration;
      const operator = node.op;
      node.levelCorrect = checkLevel(operator, iteration, check);
      if (operator.kind === "Module") return node.levelCorrect;
      node.level = operator.level;
      shareLevels(node, operator);
      return node.levelCorrect;
    }
    case "LetIn": {
      if (node.levelChecked >= iteration) return node.levelCorrect;
      node.levelChecked = iteration;
      node.levelCorrect = true;
      const definitions = node.opDefs.filter(
        (definition) => definition.kind !== "OpDef" || definition.defKind !== "ModuleInstance",
      );
      for (const definition of definitions) {
        if (!checkLevel(definition, iteration, check)) node.levelCorrect = false;
      }
      if (!checkLevel(node.body, iteration, check)) node.levelCorrect = false;
      for (const instance of node.instances) {
        if (!checkLevel(instance, iteration, check)) node.levelCorrect = false;
      }
      node.level = node.body.level;
      node.levelParams = new Set(node.body.levelParams);
      node.allParams = new Set(node.body.allParams);
      node.appliedParams = node.body.appliedParams;
      // Deviation from SANY: tla-ts keeps a LET body's nonLeibnizParams, which LetInNode#levelCheck drops, so SANY accepts F(a) == LET L == 1 IN ENABLED (x' = a) for an operator constant.
      node.nonLeibnizParams = new Set(node.body.nonLeibnizParams);
      addRequiredLeibnizArgs(node, node.body.requiredLeibnizArgs.values());
      for (const definition of definitions) {
        const params: SymbolNode[] = definition.params ?? [];
        addRequiredLeibnizArgs(
          node,
          [...definition.requiredLeibnizArgs.values()].filter(
            (required) => !params.includes(required.param),
          ),
        );
      }
      putLevelConstraints(node.levelConstraints, node.body.levelConstraints);
      for (const definition of definitions)
        putLevelConstraints(node.levelConstraints, definition.levelConstraints);
      putArgLevelConstraints(node.argLevelConstraints, node.body.argLevelConstraints);
      for (const definition of definitions)
        putArgLevelConstraints(node.argLevelConstraints, definition.argLevelConstraints);
      addArgLevelParams(node.argLevelParams, node.body.argLevelParams);
      for (const definition of definitions) {
        const params = definition.kind === "OpDef" ? (definition.params ?? []) : [];
        addArgLevelParams(
          node.argLevelParams,
          definition.argLevelParams,
          (argLevelParam) => !isOccurring(argLevelParam, params),
        );
      }
      for (const instance of node.instances)
        addArgLevelParams(node.argLevelParams, instance.argLevelParams);
      return node.levelCorrect;
    }
    case "Label": {
      if (node.levelChecked >= iteration) return true;
      node.levelChecked = iteration;
      for (const param of node.params) checkLevel(param, iteration, check);
      const isCorrect = checkLevel(node.body, iteration, check);
      node.level = node.body.level;
      shareLevels(node, node.body);
      // Deviation from SANY: tla-ts keeps a labeled body's nonLeibnizParams, which LabelNode drops, so SANY accepts F(a) == lab :: ENABLED (x' = a) for an operator constant.
      node.nonLeibnizParams = node.body.nonLeibnizParams;
      return isCorrect;
    }
    case "At": {
      if (node.levelChecked >= iteration) return true;
      node.levelChecked = iteration;
      const args = node.except.operands;
      const first = args[0];
      if (first === undefined) return true;
      checkLevel(first, iteration, check);
      node.level = first.level;
      const parts = [first];
      for (let index = 1; index < args.length; index++) {
        const argument = args[index];
        if (argument === undefined) continue;
        checkLevel(argument, iteration, check);
        if (argument === node.component) break;
        node.level = Math.max(node.level, argument.level);
        parts.push(argument);
      }
      for (const part of parts) mergeLevels(node, part);
      return true;
    }
    case "SubstIn":
    case "APSubstIn": {
      if (node.levelChecked >= iteration) return node.levelCorrect;
      node.levelChecked = iteration;
      node.levelCorrect = true;
      const body = node.body;
      if (!checkLevel(body, iteration, check)) node.levelCorrect = false;
      for (const subst of node.substs) {
        if (!checkLevel(subst.expr, iteration, check)) node.levelCorrect = false;
      }
      node.level = node.substs.reduce(
        (level, subst) =>
          body.levelParams.has(subst.op) ? Math.max(level, subst.expr.level) : level,
        body.level,
      );
      for (const param of body.levelParams)
        addAll(node.levelParams, getSubstitutedParams(param, node.substs, false));
      node.appliedParams = getSubstitutedAppliedParams(node);
      if (node.kind === "APSubstIn") {
        for (const param of body.allParams)
          addAll(node.allParams, getSubstitutedParams(param, node.substs, true));
        // Deviation from SANY: tla-ts substitutes an instanced theorem's nonLeibnizParams as SubstInNode does, which APSubstInNode omits, so SANY accepts F(a) == I(a)!T for THEOREM T == w' = 0 and w <- a.
        node.nonLeibnizParams = new Set(body.nonLeibnizParams);
        for (const subst of node.substs) {
          if (body.allParams.has(subst.op)) addSubstitutedNonLeibnizParams(node, body, subst);
        }
      } else {
        node.allParams = new Set(body.allParams);
        node.nonLeibnizParams = new Set(body.nonLeibnizParams);
        for (const subst of node.substs) {
          if (!node.allParams.has(subst.op)) continue;
          node.allParams.delete(subst.op);
          addAll(node.allParams, subst.expr.allParams);
          addSubstitutedNonLeibnizParams(node, body, subst);
        }
      }
      addRequiredLeibnizArgs(
        node,
        [...body.requiredLeibnizArgs.values()].filter(
          (required) => getSubstitute(required.param, node.substs) === undefined,
        ),
      );
      for (const subst of node.substs) {
        addRequiredLeibnizArgs(node, subst.expr.requiredLeibnizArgs.values());
        addRequiredLeibnizArgs(node, getSubstitutedLeibnizArgs(node.instantiatedModule, subst));
      }
      const isConstant = isConstantModule(node.instantiatedModule, check);
      node.levelConstraints = getSubstitutedLevelConstraints(
        body,
        node.substs,
        isConstant,
        iteration,
        check,
      );
      node.argLevelConstraints = getSubstitutedArgLevelConstraints(
        body,
        node.substs,
        iteration,
        check,
      );
      node.argLevelParams = getSubstitutedArgLevelParams(body.argLevelParams, node.substs);
      return node.levelCorrect;
    }
    case "Instance":
      return checkInstance(node, iteration, check);
    case "Assume": {
      if (node.levelChecked >= iteration) return true;
      node.levelChecked = iteration;
      const isBodyCorrect = checkLevel(node.body, iteration, check);
      const isDefinitionCorrect = !node.definition || checkLevel(node.definition, iteration, check);
      node.level = node.body.level;
      shareLevels(node, node.body);
      if (node.level !== CONSTANT_LEVEL) {
        addError(
          check,
          node.location,
          `Level error: assumptions must be level 0 (Constant), \nbut this one has level ${node.level}.`,
        );
      }
      return isBodyCorrect && isDefinitionCorrect;
    }
    case "Theorem": {
      // SANY's TheoremNode declares its own levelChecked, so levelCheckSubnodes still runs on it.
      if (node.levelChecked >= iteration) return true;
      const isCorrect = checkSubnodes(
        node,
        [node.definition ?? node.body, ...(node.proof ? [node.proof] : [])],
        iteration,
        check,
      );
      const body = node.body;
      if (
        body.kind === "OpAppl" &&
        body.operator.name === "$Pick" &&
        body.level === TEMPORAL_LEVEL
      ) {
        for (const range of body.ranges) {
          if (range.level === CONSTANT_LEVEL) continue;
          addError(check, range.location, "Non-constant bound of temporal PICK.");
        }
      }
      // Deviation from SANY: SANY reads a LabelNode's unset level field here, so it skips the proof of a labeled temporal goal.
      if (body.level === TEMPORAL_LEVEL) checkTemporalProof(node.proof, check);
      return isCorrect;
    }
    case "LeafProof":
    case "UseOrHide":
      return checkSubnodes(node, node.facts, iteration, check);
    case "NonLeafProof":
      return checkSubnodes(node, [...node.steps, ...node.instances], iteration, check);
    case "DefStep":
      return checkSubnodes(node, node.defs, iteration, check);
    case "NewSymb": {
      if (node.levelChecked >= iteration) return node.levelCorrect;
      node.levelChecked = iteration;
      node.level = node.declaration.level;
      if (node.set === undefined) return node.levelCorrect;
      node.levelCorrect = checkLevel(node.set, iteration, check);
      node.level = Math.max(node.level, node.set.level);
      if (node.level === TEMPORAL_LEVEL) {
        node.levelCorrect = false;
        addError(check, node.location, "Level error:\nTemporal formula used as set.");
      }
      shareLevels(node, node.set);
      // Deviation from SANY: tla-ts keeps a NEW symbol's set's nonLeibnizParams, which NewSymbNode#levelCheck drops, so SANY accepts F(a) == I(a)!T for THEOREM T == ASSUME NEW b \in {w'} PROVE TRUE and w <- a.
      node.nonLeibnizParams = node.set.nonLeibnizParams;
      return node.levelCorrect;
    }
    case "AssumeProve": {
      if (node.levelChecked >= iteration) return node.levelCorrect;
      node.levelChecked = iteration;
      node.levelCorrect = true;
      for (const assumption of node.assumptions) {
        if (!checkLevel(assumption, iteration, check)) node.levelCorrect = false;
      }
      checkLevel(node.goal, iteration, check);
      node.level = node.assumptions.reduce(
        (level, assumption) => Math.max(level, assumption.level),
        node.goal.level,
      );
      const parts = [node.goal, ...node.assumptions];
      for (const part of parts) {
        mergeLevels(node, part);
        // Deviation from SANY: tla-ts keeps an ASSUME/PROVE's nonLeibnizParams, which AssumeProveNode#levelCheck drops, so SANY accepts F(a) == I(a)!T for THEOREM T == ASSUME TRUE PROVE w' = 0 and w <- a.
        addAll(node.nonLeibnizParams, part.nonLeibnizParams);
      }
      if (parts.some(hasAppliedParams)) {
        const applied = new Set<SymbolNode>();
        for (const part of parts) addAll(applied, part.appliedParams ?? part.levelParams);
        node.appliedParams = applied;
      }
      if (node.levelCorrect) {
        for (const param of node.levelParams) {
          if (param.kind === "OpDecl" && param.declKind === CONSTANT_DECL_KIND) {
            putLevelConstraint(node.levelConstraints, param, ACTION_LEVEL);
          }
        }
      }
      return node.levelCorrect;
    }
  }
};
