import {
  getBuiltBody,
  getDefinitionNameTable,
  getLazyDefinitionList,
  type LazyDefinitionList,
} from "./lazy-body";
import {
  hasSameSetAsPrevious,
  isRecursiveConstruction,
  type AssumeProve,
  type Bound,
  type BoundPattern,
  type Definition,
  type Expression,
  type Fact,
  type Instance,
  type LetExpression,
  type Module,
  type ModuleUnit,
  type NewSymbol,
  type OperatorParam,
  type Proof,
  type ProofStep,
  type SourceLocation,
  type SourceRange,
  type Theorem,
} from "./ast";
import { formatRange, TlaSyntaxError, type CodedSanyError, type SanyError } from "./errors";
import {
  forEachChild,
  frameSubstitutions,
  getSubstitutedOccurrence,
  isCalledCopy,
  substitutionFrames,
} from "./instances";
import { parenthesizedRanges } from "./parser";
import {
  collectSemanticErrors,
  compareLocations,
  getBoundNames,
  getKeyName,
  getPatternNames,
  isBefore,
  isInstantiated,
  SELECTION_NAME,
  type SelectedDefinition,
} from "./resolve";
import { resolveSynonym } from "./tlc/jar-data";
import { STANDARD_LEVELS } from "./standard-definitions";
import { withRangeEnd } from "./source-location";

export interface LevelData {
  level: number;
  isCorrect: boolean;
  params: Set<string>;
  constraints: Map<string, number>;
  argConstraints: Map<string, number>;
  argParams: ArgumentParams;
  allParams: ReadonlySet<string>;
  nonLeibnizParams: ReadonlySet<string>;
  appliedParams: ReadonlySet<string> | undefined;
  requiredLeibnizArgs: ReadonlyMap<string, RequiredLeibnizArg>;
}

interface RequiredLeibnizArg {
  param: string;
  position: number;
  module: string;
  constant: string;
}

export interface OperatorLevels extends LevelData {
  name: string;
  formals: OperatorParam[];
  maxLevels: number[];
  weights: number[];
  minMaxLevels: (readonly number[])[];
  conditions: ReadonlySet<string>;
  nonLeibniz: ReadonlySet<number>;
}

export interface InstanceSubstitutes {
  params: OperatorParam[];
  substitutions: Map<string, Expression>;
}

export interface InstanceCopy extends InstanceSubstitutes {
  source: Definition;
  module: string;
}

export interface ModuleLevels {
  isConstant: boolean;
  constants: Map<string, number>;
  variables: Set<string>;
  constraints: Map<string, number>;
  argConstraints: Map<string, number>;
  argParams: ArgumentParams;
}

interface InstancedDefinition extends ModuleLevels {
  source: OperatorLevels;
}

interface ArgumentParam {
  operator: string;
  index: number;
  param: string;
}

export type ArgumentParams = Map<string, ArgumentParam>;

interface SubstitutedSource {
  constraints: [string, number][];
  argConstraints: [string, number][];
  argParams: ArgumentParam[];
}

interface SubstitutedBody extends SubstitutedSource {
  level: number;
  isCorrect: boolean;
  params: string[];
  allParams: ReadonlySet<string>;
  nonLeibnizParams: ReadonlySet<string>;
  appliedParams: ReadonlySet<string> | undefined;
  requiredLeibnizArgs: Iterable<RequiredLeibnizArg>;
}

interface Instanced {
  definition: Definition;
  copy: InstanceCopy;
  params: string[];
}

interface FoundOriginal {
  expression: Expression;
  scope: Scope;
  instanced: Instanced | undefined;
}

export interface LetInstance extends InstanceSubstitutes {
  copies: Map<string, InstanceCopy>;
  getArgParams: () => ArgumentParams;
  getSubstitutionNames: () => string[];
  substitutesCheck: InstanceLevelCheck["substitutesCheck"];
}

export interface InstanceLevels {
  getCopy: (definition: Definition) => InstanceCopy | undefined;
  getSelectedDefinition: (expression: Expression) => SelectedDefinition | undefined;
  getOriginalName: (name: string) => string | undefined;
  getLetInstance: (instance: Instance) => LetInstance | undefined;
  getInstanced: (copy: InstanceCopy) => InstancedDefinition;
  getOriginal: (copy: InstanceCopy, target: Expression) => LevelData;
  checkInstantiation: (instance: Instance, instancer: string, scope: Scope) => SanyError[];
  getInstanceDefinitions: (instance: Instance) => Definition[];
  getSubstitutes: (instance: Instance) => InstanceSubstitutes | undefined;
  getModuleLevels: (module: string) => ModuleLevels;
}

interface LevelContext {
  module?: string;
  constants: Map<string, number>;
  variables: Set<string>;
  getDefinition: (name: string) => Definition | undefined;
  getQualifiedName?: (name: string) => string | undefined;
  getPreparedLevels?: (name: string) => OperatorLevels | undefined;
  instances: InstanceLevels;
  recursiveSections: WeakMap<Definition, SectionMember[]>;
  // SANY keeps each node's first level check, though a label checked again, here or in a module it sees, is level-correct.
  checkedNodes?: WeakMap<Expression, boolean>;
  goalSelections?: WeakMap<Expression, Expression>;
  statementLevels?: Map<Expression | AssumeProve, LevelData>;
}

export interface InstanceLevelCheck {
  location: SourceLocation;
  check: () => SanyError[];
  substitutes: InstanceSubstitutes;
  substitutesCheck: "Definition" | "Theorem" | "Instance";
}

type ScopeEntry =
  | { kind: "Formal"; arity: number; level: number; binder?: object }
  | { kind: "Let"; definition: Definition; scope: Scope }
  | { kind: "ExceptAt"; operands: Operand[]; count: number };

const EXCEPT_AT = "@";

type ConstantLocal =
  | { kind: "Formal"; name: string; bit: number }
  | { kind: "Bound"; name: string }
  | {
      kind: "Let";
      name: string;
      params: number;
      applied: number | undefined;
      allParams: ReadonlySet<string> | undefined;
      nonLeibnizParams: Set<string> | undefined;
    }
  | { kind: "Pending"; name: string };

const MAX_CONSTANT_NAMES = 30;

export type Scope = Map<string, ScopeEntry>;

type Resolved =
  | { kind: "Declared"; name: string; level: number; arity: number }
  | { kind: "Defined"; levels: OperatorLevels }
  | { kind: "Unknown"; name: string };

export interface SectionMember {
  definition: Definition;
  scope: Scope;
  isRechecked: boolean;
}

interface RecursiveSection {
  location: SourceLocation;
  members: SectionMember[];
}

interface BoundFrame {
  names: string[];
  binder: object | undefined;
}

type ScopeFrame = Definition | LetExpression | BoundFrame;

type Operand =
  | { kind: "Value"; data: LevelData }
  | { kind: "Operator"; data: OperatorLevels }
  | { kind: "Declared"; data: LevelData; declared: OperatorParam };

export const CONSTANT_LEVEL = 0;
export const VARIABLE_LEVEL = 1;
export const ACTION_LEVEL = 2;
export const TEMPORAL_LEVEL = 3;

const NEW_SYMBOL_LEVELS = {
  Constant: CONSTANT_LEVEL,
  Variable: VARIABLE_LEVEL,
  State: VARIABLE_LEVEL,
  Action: ACTION_LEVEL,
  Temporal: TEMPORAL_LEVEL,
} satisfies Record<NewSymbol["level"], number>;

const SEPARATOR = "\u0000";

export const createBoundScope = (bindings: [string, Definition | undefined][]) =>
  bindings.reduce<Scope>(
    (outer, binding) =>
      new Map(outer).set(
        binding[0],
        binding[1]
          ? { kind: "Let", definition: binding[1], scope: outer }
          : { kind: "Formal", arity: 0, level: CONSTANT_LEVEL },
      ),
    new Map(),
  );

export const getArgumentKey = (operator: string, index: number) =>
  `${operator}${SEPARATOR}${index}`;

const getArgumentParamKey = (operator: string, index: number, param: string) =>
  `${operator}${SEPARATOR}${index}${SEPARATOR}${param}`;

export const parseArgumentKey = (key: string) => {
  const parts = key.split(SEPARATOR);
  return { operator: parts[0], index: Number(parts[1]) };
};

export const addArgumentParam = (
  params: ArgumentParams,
  operator: string,
  index: number,
  param: string,
) => {
  const key = getArgumentParamKey(operator, index, param);
  if (!params.has(key)) params.set(key, { operator, index, param });
};

const renameArgumentParam = (parameter: ArgumentParam, rename: (name: string) => string) => ({
  operator: rename(parameter.operator),
  index: parameter.index,
  param: rename(parameter.param),
});

const getFormalRenamer = (formals: OperatorParam[], sourceFormals: OperatorParam[]) => {
  const prefix = formals.length - sourceFormals.length;
  const renamed = new Map(
    sourceFormals.map((formal, index) => [formal.name, formals[prefix + index].name]),
  );
  return (name: string) => renamed.get(name) ?? name;
};

const getConditionKey = (operator: number, operand: number, argument: number) =>
  `${operator},${operand},${argument}`;

const EMPTY_PARAMS: ReadonlySet<string> = new Set();

const addParams = (target: Set<string> | undefined, params: ReadonlySet<string>) => {
  if (params.size === 0) return target;
  const result = target ?? new Set<string>();
  for (const param of params) result.add(param);
  return result;
};

// Deviation from SANY: tla-ts counts an operator argument's nonLeibnizParams where the receiving operator uses it, which OpArgNode#levelCheck leaves empty, so SANY accepts F(a) == H(LAMBDA b : a') for H(K(_)) == K(1).
const getNonLeibnizParams = (operand: Operand, isUsed: boolean) =>
  operand.kind === "Operator" && !isUsed ? EMPTY_PARAMS : operand.data.nonLeibnizParams;

const hasAppliedParams = (data: LevelData) => data.appliedParams !== undefined;

const NO_LEVEL_DATA: readonly LevelData[] = [];

const NO_NAMES: readonly string[] = [];

const getFormalOperand = (operator: OperatorLevels, operands: Operand[], formal: string) => {
  for (let index = 0; index < operator.formals.length; index++) {
    if (operator.formals[index].name === formal) return operands[index];
  }
  return undefined;
};

const hasCondition = (
  operator: OperatorLevels,
  operandIndex: number,
  otherIndex: number,
  argumentIndex: number,
) => operator.conditions.has(getConditionKey(operandIndex, otherIndex, argumentIndex));

const addAppliedParams = (applied: Set<string>, data: LevelData, formals: OperatorParam[]) => {
  for (const param of data.appliedParams ?? data.params) {
    if (!formals.some((formal) => formal.name === param)) applied.add(param);
  }
};

const addOperandAppliedParams = (applied: Set<string>, operand: Operand) =>
  addAppliedParams(applied, operand.data, operand.kind === "Operator" ? operand.data.formals : []);

export const NO_REQUIRED_LEIBNIZ_ARGS: ReadonlyMap<string, RequiredLeibnizArg> = new Map();

const addRequiredLeibnizArgs = (
  target: Map<string, RequiredLeibnizArg> | undefined,
  args: Iterable<RequiredLeibnizArg>,
) => {
  let result = target;
  for (const argument of args) {
    const key = getArgumentKey(argument.param, argument.position);
    if (result?.has(key)) continue;
    result ??= new Map();
    result.set(key, argument);
  }
  return result;
};

// Deviation from SANY: InstanceNode checks only a defined operator for Leibniz, so SANY accepts P(F)!Use for P(G(_)) == INSTANCE Pure WITH Op <- G.
const getSubstitutedLeibnizArgs = (
  module: string,
  constant: string,
  operand: Operand,
): RequiredLeibnizArg[] => {
  if (operand.kind === "Declared") {
    return Array.from({ length: operand.declared.arity }, (_value, position) => ({
      param: operand.declared.name,
      position,
      module,
      constant,
    }));
  }
  if (operand.kind !== "Operator") return [];
  const formals = operand.data.formals;
  return [...operand.data.argParams.values()].flatMap((parameter) => {
    return formals.some((formal) => formal.name === parameter.param)
      ? [{ param: parameter.operator, position: parameter.index, module, constant }]
      : [];
  });
};

const createData = (level = 0): LevelData => ({
  level,
  isCorrect: true,
  params: new Set(),
  constraints: new Map(),
  argConstraints: new Map(),
  argParams: new Map(),
  allParams: EMPTY_PARAMS,
  nonLeibnizParams: EMPTY_PARAMS,
  appliedParams: undefined,
  requiredLeibnizArgs: NO_REQUIRED_LEIBNIZ_ARGS,
});

export const putConstraint = (constraints: Map<string, number>, name: string, level: number) =>
  constraints.set(name, Math.min(level, constraints.get(name) ?? TEMPORAL_LEVEL));

export const putArgConstraint = (constraints: Map<string, number>, key: string, level: number) =>
  constraints.set(key, Math.max(level, constraints.get(key) ?? 0));

const mergeConstraints = (data: LevelData, part: LevelData) => {
  for (const entry of part.constraints) {
    putConstraint(data.constraints, entry[0], entry[1]);
  }
  for (const entry of part.argConstraints) {
    putArgConstraint(data.argConstraints, entry[0], entry[1]);
  }
  for (const entry of part.argParams) {
    data.argParams.set(entry[0], entry[1]);
  }
};

const createSignature = (
  name: string,
  level: number,
  maxLevels: number[],
  weights: number[],
): OperatorLevels => ({
  ...createData(level),
  name,
  formals: [],
  maxLevels,
  weights,
  minMaxLevels: [],
  conditions: new Set(),
  nonLeibniz: new Set(weights.flatMap((weight, index) => (weight === 0 ? [index] : []))),
});

export const getMaxLevel = (operator: OperatorLevels, index: number) =>
  operator.formals.length === 0 && operator.maxLevels.length > 0
    ? operator.maxLevels[Math.min(index, operator.maxLevels.length - 1)]
    : (operator.maxLevels[index] ?? TEMPORAL_LEVEL);

export const getWeight = (operator: OperatorLevels, index: number) =>
  operator.formals.length === 0 && operator.weights.length > 0
    ? operator.weights[Math.min(index, operator.weights.length - 1)]
    : (operator.weights[index] ?? 1);

const isApplied = (operator: OperatorLevels, index: number) => {
  const formal = operator.formals[index];
  return formal === undefined || operator.appliedParams === undefined
    ? getWeight(operator, index) === 1
    : operator.appliedParams.has(formal.name);
};

const CORE_SIGNATURES = new Map(
  (
    [
      ["=", 0, [2, 2], [1, 1]],
      ["#", 0, [2, 2], [1, 1]],
      ["\\in", 0, [2, 2], [1, 1]],
      ["\\notin", 0, [2, 2], [1, 1]],
      ["\\subseteq", 0, [2, 2], [1, 1]],
      ["\\cup", 0, [2, 2], [1, 1]],
      ["\\cap", 0, [2, 2], [1, 1]],
      ["\\", 0, [2, 2], [1, 1]],
      ["=>", 0, [3, 3], [1, 1]],
      ["<=>", 0, [3, 3], [1, 1]],
      ["/\\", 0, [3, 3], [1, 1]],
      ["\\/", 0, [3, 3], [1, 1]],
      ["~", 0, [3], [1]],
      ["SUBSET", 0, [2], [1]],
      ["UNION", 0, [2], [1]],
      ["DOMAIN", 0, [2], [1]],
      ["~>", 3, [3, 3], [0, 0]],
      ["-+->", 3, [3, 3], [0, 0]],
      ["\\cdot", 2, [2, 2], [0, 0]],
      ["TRUE", 0, [], []],
      ["FALSE", 0, [], []],
      ["BOOLEAN", 0, [], []],
      ["STRING", 0, [], []],
    ] as const
  ).map((signature): [string, OperatorLevels] => [
    signature[0],
    createSignature(signature[0], signature[1], [...signature[2]], [...signature[3]]),
  ]),
);

const PRIME_LEVELS = createSignature("'", 2, [1], [0]);
const UNCHANGED_LEVELS = createSignature("UNCHANGED", 2, [1], [0]);
const ENABLED_LEVELS = createSignature("ENABLED", 1, [2], [0]);
const ALWAYS_LEVELS = createSignature("[]", 3, [3], [0]);
const EVENTUALLY_LEVELS = createSignature("<>", 3, [3], [0]);
export const AND_LEVELS = createSignature("$ConjList", 0, [3], [1]);
export const OR_LEVELS = createSignature("$DisjList", 0, [3], [1]);
export const IF_LEVELS = createSignature("$IfThenElse", 0, [3], [1]);
export const CASE_LEVELS = createSignature("$Case", 0, [3], [1]);
export const FORALL_LEVELS = createSignature("$BoundedForall", 0, [3], [1]);
export const EXISTS_LEVELS = createSignature("$BoundedExists", 0, [3], [1]);
const UNBOUNDED_FORALL_LEVELS = createSignature("$UnboundedForall", 0, [3], [1]);
const UNBOUNDED_EXISTS_LEVELS = createSignature("$UnboundedExists", 0, [3], [1]);
const TEMPORAL_FORALL_LEVELS = createSignature("$TemporalForall", 3, [3], [0]);
const TEMPORAL_EXISTS_LEVELS = createSignature("$TemporalExists", 3, [3], [0]);
export const BOUNDED_CHOOSE_LEVELS = createSignature("$BoundedChoose", 0, [2], [1]);
export const UNBOUNDED_CHOOSE_LEVELS = createSignature("$UnboundedChoose", 0, [2], [1]);
export const SET_ENUMERATE_LEVELS = createSignature("$SetEnumerate", 0, [2], [1]);
export const TUPLE_LEVELS = createSignature("$Tuple", 0, [2], [1]);
const SET_OF_FCNS_LEVELS = createSignature("$SetOfFcns", 0, [2], [1]);
const CARTESIAN_PROD_LEVELS = createSignature("$CartesianProd", 0, [2], [1]);
export const SUBSET_OF_LEVELS = createSignature("$SubsetOf", 0, [2], [1]);
export const SET_OF_ALL_LEVELS = createSignature("$SetOfAll", 0, [2], [1]);
export const FCN_CONSTRUCTOR_LEVELS = createSignature("$FcnConstructor", 0, [3], [1]);
export const RCD_CONSTRUCTOR_LEVELS = createSignature("$RcdConstructor", 0, [3], [1]);
const SET_OF_RCDS_LEVELS = createSignature("$SetOfRcds", 0, [2], [1]);
export const EXCEPT_LEVELS = createSignature("$Except", 0, [2], [1]);
export const PAIR_LEVELS = createSignature("$Pair", 0, [3], [1]);
export const SEQ_LEVELS = createSignature("$Seq", 0, [2], [1]);
export const APPLY_LEVELS = createSignature("$FcnApply", 0, [2, 2], [1, 1]);
export const SELECT_LEVELS = createSignature("$RcdSelect", 0, [2, 0], [1, 1]);
const SQUARE_ACT_LEVELS = createSignature("$SquareAct", 2, [2, 1], [0, 0]);
const ANGLE_ACT_LEVELS = createSignature("$AngleAct", 2, [2, 1], [0, 0]);
const WF_LEVELS = createSignature("$WF", 3, [1, 2], [0, 0]);
const SF_LEVELS = createSignature("$SF", 3, [1, 2], [0, 0]);

export const getSignatureLevels = (name: string) =>
  CORE_SIGNATURES.get(name) ?? STANDARD_LEVELS.get(name);

const bindFormals = (scope: Scope, formals: OperatorParam[], binder?: object) =>
  formals.length === 0
    ? scope
    : new Map([
        ...scope,
        ...formals.map((formal): [string, ScopeEntry] => [
          formal.name,
          { kind: "Formal", arity: formal.arity, level: CONSTANT_LEVEL, binder },
        ]),
      ]);

const hasFormal = (formals: OperatorParam[], name: string) => {
  for (let index = 0; index < formals.length; index++) {
    if (formals[index].name === name) return true;
  }
  return false;
};

const toFormals = (names: string[]) => names.map((name) => ({ name, arity: 0 }));

const getFormals = (definition: Definition) =>
  definition.kind === "Operator" ? definition.params : [];

const getSubstituted = (expression: Expression): Expression | undefined =>
  substitutionFrames.has(expression)
    ? expression
    : expression.kind === "Let"
      ? getSubstituted(expression.body)
      : undefined;

const getMissingOriginalError = (expression: Expression) =>
  new TlaSyntaxError(
    `Cannot find the instanced original of a selection at line ${expression.location.line}, column ${expression.location.column}`,
  );

const getDefinitionBody = (definition: Definition): Expression =>
  definition.kind === "Function"
    ? {
        kind: "FunctionConstruction",
        bounds: definition.bounds,
        body: definition.body,
        location: definition.location,
      }
    : definition.body;

const toOperatorLevels = (name: string, formals: OperatorParam[], data: LevelData) => {
  const removeFormals = (params: ReadonlySet<string>) => {
    if (!formals.some((formal) => params.has(formal.name))) return params;
    const kept = new Set<string>();
    for (const param of params) {
      if (!hasFormal(formals, param)) kept.add(param);
    }
    return kept;
  };
  const nonLeibniz = new Set<number>();
  for (let index = 0; index < formals.length; index++) {
    if (data.nonLeibnizParams.has(formals[index].name)) nonLeibniz.add(index);
  }
  const conditions = new Set<string>();
  for (let operatorIndex = 0; operatorIndex < formals.length; operatorIndex++) {
    const operator = formals[operatorIndex];
    for (let paramIndex = 0; paramIndex < formals.length; paramIndex++) {
      for (let argumentIndex = 0; argumentIndex < operator.arity; argumentIndex++) {
        const key = getArgumentParamKey(operator.name, argumentIndex, formals[paramIndex].name);
        if (data.argParams.has(key)) {
          conditions.add(getConditionKey(operatorIndex, paramIndex, argumentIndex));
        }
      }
    }
  }
  const levels: OperatorLevels = {
    level: data.level,
    isCorrect: data.isCorrect,
    params: new Set(),
    constraints: new Map(),
    argConstraints: new Map(),
    argParams: new Map(),
    allParams: removeFormals(data.allParams),
    nonLeibnizParams: removeFormals(data.nonLeibnizParams),
    appliedParams: data.appliedParams,
    name,
    formals,
    nonLeibniz,
    requiredLeibnizArgs: data.requiredLeibnizArgs,
    maxLevels: formals.map((formal) =>
      Math.min(TEMPORAL_LEVEL, data.constraints.get(formal.name) ?? TEMPORAL_LEVEL),
    ),
    weights: formals.map((formal) => (data.params.has(formal.name) ? 1 : 0)),
    minMaxLevels: formals.map((formal) =>
      Array.from(
        { length: formal.arity },
        (_value, index) => data.argConstraints.get(getArgumentKey(formal.name, index)) ?? 0,
      ),
    ),
    conditions,
  };
  for (const param of data.params) {
    if (!hasFormal(formals, param)) levels.params.add(param);
  }
  for (const entry of data.constraints) {
    const key = entry[0];
    if (!hasFormal(formals, key)) levels.constraints.set(key, entry[1]);
  }
  for (const entry of data.argConstraints) {
    const key = entry[0];
    if (!hasFormal(formals, parseArgumentKey(key).operator))
      levels.argConstraints.set(key, entry[1]);
  }
  for (const entry of data.argParams) {
    const parameter = entry[1];
    if (!hasFormal(formals, parameter.operator) || !hasFormal(formals, parameter.param)) {
      levels.argParams.set(entry[0], parameter);
    }
  }
  return levels;
};

const addInstanceDefinitions = (instances: InstanceLevels, instance: Instance, scope: Scope) => {
  const definitions = instances.getInstanceDefinitions(instance);
  for (const definition of definitions)
    scope.set(definition.name, { kind: "Let", definition, scope });
  return definitions;
};

const createLetScope = (expression: LetExpression, scope: Scope) => {
  const inner: Scope = new Map(scope);
  for (const definition of expression.definitions)
    inner.set(definition.name, { kind: "Let", definition, scope: inner });
  return inner;
};

const createPlaceholder = (definition: Definition, maxLevel: number, weight: number) => {
  const formals = getFormals(definition);
  return {
    ...createData(),
    name: definition.name,
    formals,
    maxLevels: formals.map(() => maxLevel),
    weights: formals.map(() => weight),
    minMaxLevels: formals.map(() => []),
    conditions: new Set<string>(),
    nonLeibniz: new Set<number>(),
  };
};

const getRecursiveSections = (
  base: Scope,
  root: ModuleUnit[] | LetExpression,
  hasRecursiveLet = true,
  getInstanceSymbols = (_instance: Instance): Definition[] => [],
  lazyMeta?: LazyDefinitionList,
  moduleDefs?: readonly Definition[],
) => {
  const sections: RecursiveSection[] = [];
  const pending: Set<string>[] = [];
  const frames: ScopeFrame[] = [];
  const scopes: (Scope | undefined)[] = [];
  let pendingCount = 0;
  let depth = 0;

  const getScope = () => {
    let start = frames.length;
    while (start > 0 && scopes[start - 1] === undefined) start--;
    let scope = scopes[start - 1] ?? base;
    for (let index = start; index < frames.length; index++) {
      const frame = frames[index];
      scope =
        "names" in frame
          ? bindFormals(scope, toFormals(frame.names), frame.binder)
          : frame.kind === "Let"
            ? createLetScope(frame, scope)
            : frame.kind === "Function"
              ? bindFormals(scope, toFormals(getBoundNames(frame.bounds)))
              : bindFormals(scope, frame.params, frame);
      scopes[index] = scope;
    }
    return scope;
  };

  const walkInFrame = (frame: ScopeFrame, expression: Expression) => {
    frames.push(frame);
    scopes.push(undefined);
    walkExpression(expression);
    frames.pop();
    scopes.pop();
  };

  const walkExpression = (expression: Expression): void => {
    if (expression.kind !== "Let") {
      return forEachChild(expression, (child, bound) =>
        bound.length === 0
          ? walkExpression(child)
          : walkInFrame(
              { names: bound, binder: expression.kind === "Lambda" ? expression : undefined },
              child,
            ),
      );
    }
    frames.push(expression);
    scopes.push(undefined);
    depth++;
    walkUnits(getLetUnits(expression), (instance) =>
      expression.definitions.filter(
        (definition) =>
          definition.name.startsWith(`${instance.name}!`) &&
          (definition.kind === "Function" || definition.theoremRange === undefined),
      ),
    );
    depth--;
    walkExpression(expression.body);
    frames.pop();
    scopes.pop();
  };

  const walkDefinition = (definition: Definition) => {
    if (definition.kind === "Function") {
      for (let index = 0; index < definition.bounds.length; index++) {
        walkExpression(definition.bounds[index].set);
      }
    }
    walkInFrame(definition, definition.body);
    if (pendingCount === 0) return;
    const names = (pending[depth] ??= new Set());
    if (definition.isRecursive && names.delete(definition.name)) {
      pendingCount--;
      return;
    }
    sections.at(-1)?.members.push({ definition, scope: getScope(), isRechecked: names.size > 0 });
  };

  const declareRecursive = (definitions: Definition[], location: SourceLocation) => {
    if (pendingCount === 0) sections.push({ location, members: [] });
    const names = (pending[depth] ??= new Set());
    for (const definition of definitions) {
      if (names.has(definition.name)) continue;
      names.add(definition.name);
      pendingCount++;
    }
    for (const definition of definitions)
      sections.at(-1)?.members.push({ definition, scope: getScope(), isRechecked: true });
  };

  const walkUnits = (
    units: ModuleUnit[],
    getInnerInstanceSymbols: (instance: Instance) => Definition[],
    lazyMeta?: LazyDefinitionList,
    moduleDefs?: readonly Definition[],
  ) => {
    const recursiveDefinitions = new Map<string, Definition[]>();
    if (lazyMeta !== undefined && moduleDefs !== undefined && !hasRecursiveLet) {
      const recursiveNames = new Set<string>();
      for (let i = 0; i < lazyMeta.extraUnits.length; i++) {
        const u = lazyMeta.extraUnits[i];
        if (u.kind === "Recursive") {
          for (let j = 0; j < u.declarations.length; j++) {
            recursiveNames.add(u.declarations[j].name);
          }
        }
      }
      if (recursiveNames.size === 0) return;
      const table = getDefinitionNameTable(moduleDefs);
      if (table.uniqueCount === moduleDefs.length) {
        for (const name of recursiveNames) {
          const idx = table.getIndex(name);
          if (idx !== -1) {
            const def = moduleDefs[idx];
            if (def.isRecursive) {
              const named = recursiveDefinitions.get(def.name);
              if (named) named.push(def);
              else recursiveDefinitions.set(def.name, [def]);
            }
          }
        }
      } else {
        const getNameAt = lazyMeta.getNameAt;
        for (let i = 0; i < moduleDefs.length; i++) {
          if (recursiveNames.has(getNameAt(i))) {
            const def = moduleDefs[i];
            if (def.isRecursive) {
              const named = recursiveDefinitions.get(def.name);
              if (named) named.push(def);
              else recursiveDefinitions.set(def.name, [def]);
            }
          }
        }
      }
      const unitMap = lazyMeta.unitMap;
      const extraUnits = lazyMeta.extraUnits;
      for (let i = 0; i < unitMap.length; i++) {
        const m = unitMap[i];
        if (pendingCount === 0) {
          if (m >= 0) continue;
          const extra = extraUnits[-m - 1];
          if (extra.kind !== "Recursive") continue;
          declareRecursive(
            extra.declarations.flatMap(
              (declaration) => recursiveDefinitions.get(declaration.name) ?? [],
            ),
            extra.location,
          );
          continue;
        }
        const unit = units[i];
        if (unit.kind === "Recursive") {
          declareRecursive(
            unit.declarations.flatMap(
              (declaration) => recursiveDefinitions.get(declaration.name) ?? [],
            ),
            unit.location,
          );
          continue;
        }
        if (unit.kind === "Instance") {
          const isRechecked = (pending[depth] ??= new Set()).size > 0;
          for (const definition of getInnerInstanceSymbols(unit.instance))
            sections.at(-1)?.members.push({ definition, scope: getScope(), isRechecked });
        }
        if (unit.kind === "Assumption") walkExpression(unit.assumption.expression);
        else if (unit.kind === "Theorem" && unit.theorem.statement.kind !== "AssumeProve") {
          walkExpression(unit.theorem.statement);
        } else if (unit.kind === "Definition") walkDefinition(unit.definition);
      }
      return;
    }
    for (const unit of units) {
      if (unit.kind !== "Definition" || !unit.definition.isRecursive) continue;
      const named = recursiveDefinitions.get(unit.definition.name);
      if (named) named.push(unit.definition);
      else recursiveDefinitions.set(unit.definition.name, [unit.definition]);
    }
    for (const unit of units) {
      if (unit.kind === "Recursive") {
        declareRecursive(
          unit.declarations.flatMap(
            (declaration) => recursiveDefinitions.get(declaration.name) ?? [],
          ),
          unit.location,
        );
        continue;
      }
      if (unit.kind === "Instance" && pendingCount > 0) {
        // SANY puts the definitions an INSTANCE creates, but not its theorems, in the recursive section open where it is written.
        const isRechecked = (pending[depth] ??= new Set()).size > 0;
        for (const definition of getInnerInstanceSymbols(unit.instance))
          sections.at(-1)?.members.push({ definition, scope: getScope(), isRechecked });
      }
      if (pendingCount === 0 && !hasRecursiveLet) continue;
      if (unit.kind === "Assumption") walkExpression(unit.assumption.expression);
      else if (unit.kind === "Theorem" && unit.theorem.statement.kind !== "AssumeProve") {
        walkExpression(unit.theorem.statement);
      } else if (unit.kind === "Definition") walkDefinition(unit.definition);
    }
  };

  if (Array.isArray(root)) walkUnits(root, getInstanceSymbols, lazyMeta, moduleDefs);
  else walkExpression(root);
  return sections;
};

const getLetUnits = (expression: LetExpression) =>
  [
    ...(expression.recursive ?? []).map((declaration) => ({
      location: declaration.location,
      unit: {
        kind: "Recursive",
        declarations: [declaration],
        location: declaration.location,
      } satisfies ModuleUnit,
    })),
    ...expression.definitions
      .filter(
        (definition) =>
          !isInstantiated(definition) &&
          !isCalledCopy(definition) &&
          !("isLetSubstitute" in definition),
      )
      .map((definition) => ({
        location: definition.location,
        unit: { kind: "Definition", definition } satisfies ModuleUnit,
      })),
    ...(expression.instances ?? []).map((instance) => ({
      location: instance.location,
      unit: { kind: "Instance", instance } satisfies ModuleUnit,
    })),
  ]
    .toSorted((left, right) => (isBefore(left.location, right.location) ? -1 : 1))
    .map((entry) => entry.unit);

type LevelMessage =
  | { kind: "Level"; message: string; code?: string }
  | { kind: "Leibniz"; message: string };

const LOGICAL_OPERATORS = new Set(["/\\", "\\/", "=>", "<=>"]);

const isMixed = (levels: number[]) =>
  levels.includes(ACTION_LEVEL) && levels.includes(TEMPORAL_LEVEL);

const getWrittenRange = (expression: Expression) =>
  parenthesizedRanges.get(expression) ?? expression.location.range;

const isOperatorApplication = (expression: Expression) =>
  expression.kind !== "Let" && expression.kind !== "Label";

const getApplicationError = (operator: OperatorLevels, detail: string) =>
  `Level error in applying operator ${resolveSynonym(operator.name)}:\n${detail}`;

const getExceedingError = (operator: OperatorLevels, index: number) =>
  getApplicationError(
    operator,
    `The level of argument ${index + 1} exceeds the maximum level allowed by the operator`,
  );

export const createLevelAnalyzer = (context: LevelContext) => {
  const definitionLevels = new Map<Definition, OperatorLevels>();
  // SANY level-checks a LAMBDA once, so a recursive section's second pass keeps its first levels.
  const lambdaLevels = new Map<Expression, OperatorLevels>();
  const selectionLevels = new Map<Expression, LevelData>();
  const checkedNodes = context.checkedNodes ?? new WeakMap<Expression, boolean>();
  const statementLevels = context.statementLevels ?? new Map<Expression | AssumeProve, LevelData>();
  let labelChecks = 0;
  const errors: CodedSanyError[] = [];
  const messages: LevelMessage[] = [];
  const foreignParams = new Map<string, { name: string; binder: object }>();
  const binderNumbers = new Map<object, number>();

  const getForeignName = (name: string, entry: ScopeEntry & { kind: "Formal" }) => {
    const binder = entry.binder ?? entry;
    const number = binderNumbers.get(binder) ?? binderNumbers.size;
    binderNumbers.set(binder, number);
    const foreign = `${name}#${number}`;
    foreignParams.set(foreign, { name, binder });
    return foreign;
  };

  const localizeParams = <Params extends ReadonlySet<string>>(params: Params, scope: Scope) => {
    let local: Set<string> | undefined;
    for (const param of params) {
      const foreign = foreignParams.get(param);
      if (foreign === undefined) continue;
      const entry = scope.get(foreign.name);
      if (entry?.kind !== "Formal" || entry.binder !== foreign.binder) continue;
      local ??= new Set(params);
      local.delete(param);
      local.add(foreign.name);
    }
    return local ?? params;
  };

  const localize = (levels: OperatorLevels, scope: Scope): OperatorLevels => {
    if (foreignParams.size === 0) return levels;
    const params = localizeParams(levels.params, scope);
    const allParams = localizeParams(levels.allParams, scope);
    const nonLeibnizParams = localizeParams(levels.nonLeibnizParams, scope);
    const appliedParams = levels.appliedParams && localizeParams(levels.appliedParams, scope);
    return params === levels.params &&
      allParams === levels.allParams &&
      nonLeibnizParams === levels.nonLeibnizParams &&
      appliedParams === levels.appliedParams
      ? levels
      : { ...levels, params, allParams, nonLeibnizParams, appliedParams };
  };

  const resolve = (name: string, scope: Scope): Resolved => {
    const entry = scope.get(name);
    if (entry?.kind === "Formal") {
      return { kind: "Declared", name, level: entry.level, arity: entry.arity };
    }
    if (entry?.kind === "Let") {
      return {
        kind: "Defined",
        levels: localize(analyzeDefinition(entry.definition, entry.scope), scope),
      };
    }
    const arity = context.constants.get(name);
    if (arity !== undefined) return { kind: "Declared", name, level: 0, arity };
    if (context.variables.has(name)) return { kind: "Declared", name, level: 1, arity: 0 };
    const definition = context.getDefinition(name);
    if (definition) {
      const levels = localize(getDefinitionLevels(name, definition), scope);
      const qualifiedName = context.getQualifiedName?.(name);
      return {
        kind: "Defined",
        levels: qualifiedName ? { ...levels, name: qualifiedName } : levels,
      };
    }
    const signature = getSignatureLevels(name);
    if (signature) return { kind: "Defined", levels: signature };
    return { kind: "Unknown", name };
  };

  const applyDeclared = (name: string, level: number, operands: Operand[]) => {
    let maximum = level;
    for (const operand of operands) maximum = Math.max(maximum, operand.data.level);
    const data = createData(maximum);
    data.isCorrect = operands.every((operand) => operand.data.isCorrect);
    data.params.add(name);
    const allParams = new Set([name]);
    let nonLeibnizParams: Set<string> | undefined;
    let requiredLeibnizArgs: Map<string, RequiredLeibnizArg> | undefined;
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index];

      for (const param of operand.data.params) {
        data.params.add(param);
        addArgumentParam(data.argParams, name, index, param);
      }
      putArgConstraint(data.argConstraints, getArgumentKey(name, index), operand.data.level);
      mergeConstraints(data, operand.data);
      for (const param of operand.data.allParams) allParams.add(param);
      nonLeibnizParams = addParams(nonLeibnizParams, operand.data.nonLeibnizParams);
      requiredLeibnizArgs = addRequiredLeibnizArgs(
        requiredLeibnizArgs,
        operand.data.requiredLeibnizArgs.values(),
      );
    }
    data.allParams = allParams;
    data.nonLeibnizParams = nonLeibnizParams ?? EMPTY_PARAMS;
    if (operands.some((operand) => hasAppliedParams(operand.data))) {
      const applied = new Set([name]);
      for (const operand of operands) addOperandAppliedParams(applied, operand);
      data.appliedParams = applied;
    }
    data.requiredLeibnizArgs = requiredLeibnizArgs ?? NO_REQUIRED_LEIBNIZ_ARGS;
    return data;
  };

  const applyDefined = (
    operator: OperatorLevels,
    operands: Operand[],
    ranges: readonly LevelData[] = NO_LEVEL_DATA,
    bound: readonly string[] = NO_NAMES,
  ) => {
    let isLevelCorrect = true;
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index];
      if (operand.data.level > getMaxLevel(operator, index)) {
        if (operator.isCorrect && operand.data.isCorrect) {
          messages.push({ kind: "Level", message: getExceedingError(operator, index) });
        }
        isLevelCorrect = false;
      }
      if (operand.kind !== "Operator") continue;
      const argument = operand.data;
      const arity = operator.formals[index]?.arity ?? 0;
      for (let position = 0; position < arity; position++) {
        const minimum = operator.minMaxLevels[index]?.[position] ?? 0;
        if (getMaxLevel(argument, position) >= minimum) continue;
        if (operator.isCorrect && argument.isCorrect) {
          messages.push({
            kind: "Level",
            message: getApplicationError(
              operator,
              `The permitted level of argument ${position + 1} of the operator argument ${index + 1} \nmust be at least ${minimum}`,
            ),
          });
        }
        isLevelCorrect = false;
      }
      for (let otherIndex = 0; otherIndex < operands.length; otherIndex++) {
        const other = operands[otherIndex];
        for (let position = 0; position < arity; position++) {
          if (
            !hasCondition(operator, index, otherIndex, position) ||
            other.data.level <= getMaxLevel(argument, position)
          ) {
            continue;
          }
          if (argument.isCorrect && other.data.isCorrect) {
            messages.push({
              kind: "Level",
              message: getExceedingError(operator, otherIndex),
              code: "HIGHER_ORDER_OPERATOR_COPARAMETER_LEVEL_CONSTRAINTS_EXCEEDED",
            });
          }
          isLevelCorrect = false;
        }
      }
    }
    let level = operator.level;
    for (let index = 0; index < ranges.length; index++) {
      level = Math.max(level, ranges[index].level);
    }
    for (let index = 0; index < operands.length; index++) {
      if (getWeight(operator, index) === 1) level = Math.max(level, operands[index].data.level);
    }
    const data = createData(level);
    for (let index = 0; index < operands.length; index++) {
      if (!operands[index].data.isCorrect) isLevelCorrect = false;
    }
    for (let index = 0; index < ranges.length; index++) {
      if (!ranges[index].isCorrect) isLevelCorrect = false;
    }
    data.isCorrect = isLevelCorrect;
    for (const param of operator.params) data.params.add(param);
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index];

      if (getWeight(operator, index) === 1) {
        for (const param of operand.data.params) data.params.add(param);
      }
    }
    for (const range of ranges) {
      for (const param of range.params) data.params.add(param);
    }
    for (const name of bound) data.params.delete(name);
    let hasApplied = hasAppliedParams(operator);
    for (let index = 0; index < ranges.length && !hasApplied; index++) {
      hasApplied = hasAppliedParams(ranges[index]);
    }
    for (let index = 0; index < operands.length && !hasApplied; index++) {
      hasApplied = isApplied(operator, index) && hasAppliedParams(operands[index].data);
    }
    if (hasApplied) {
      const applied = new Set<string>();
      addAppliedParams(applied, operator, operator.formals);
      for (const range of ranges) addAppliedParams(applied, range, []);
      for (let index = 0; index < operands.length; index++) {
        if (isApplied(operator, index)) addOperandAppliedParams(applied, operands[index]);
      }
      for (const name of bound) applied.delete(name);
      data.appliedParams = applied;
    }

    let allParams = addParams(undefined, operator.allParams);
    let nonLeibnizParams = addParams(undefined, operator.nonLeibnizParams);
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index];

      allParams = addParams(allParams, operand.data.allParams);
      nonLeibnizParams = addParams(
        nonLeibnizParams,
        getNonLeibnizParams(operand, isApplied(operator, index)),
      );
      if (operator.nonLeibniz.has(index)) {
        nonLeibnizParams = addParams(nonLeibnizParams, operand.data.allParams);
      }
    }
    for (const range of ranges) {
      allParams = addParams(allParams, range.allParams);
      nonLeibnizParams = addParams(nonLeibnizParams, range.nonLeibnizParams);
    }
    for (const name of bound) {
      allParams?.delete(name);
      nonLeibnizParams?.delete(name);
    }
    for (let operandIndex = 0; operandIndex < operands.length; operandIndex++) {
      const operand = operands[operandIndex];

      if (operand.kind !== "Operator") continue;
      for (const argumentIndex of operand.data.nonLeibniz) {
        for (let otherIndex = 0; otherIndex < operands.length; otherIndex++) {
          const other = operands[otherIndex];

          if (hasCondition(operator, operandIndex, otherIndex, argumentIndex)) {
            nonLeibnizParams = addParams(nonLeibnizParams, other.data.allParams);
          }
        }
      }
    }
    data.allParams = allParams ?? EMPTY_PARAMS;
    data.nonLeibnizParams = nonLeibnizParams ?? EMPTY_PARAMS;

    let requiredLeibnizArgs: Map<string, RequiredLeibnizArg> | undefined;
    for (const required of operator.requiredLeibnizArgs.values()) {
      const operand = getFormalOperand(operator, operands, required.param);
      if (!operator.formals.some((formal) => formal.name === required.param)) {
        requiredLeibnizArgs = addRequiredLeibnizArgs(requiredLeibnizArgs, [required]);
      } else if (operand?.kind === "Declared") {
        requiredLeibnizArgs = addRequiredLeibnizArgs(requiredLeibnizArgs, [
          { ...required, param: operand.declared.name },
        ]);
      } else if (operand?.kind === "Operator") {
        const argument = operand.data;
        // Deviation from SANY: OpApplNode never checks an operator argument that an INSTANCE substitutes for a constant, so SANY accepts P(F)!Use for F(a) == a'.
        if (argument.nonLeibniz.has(required.position)) {
          messages.push({
            kind: "Leibniz",
            message: `Error in instantiating module '${required.module}':\n A non-Leibniz operator substituted for '${required.constant}'`,
          });
          continue;
        }
        const param = argument.formals[required.position]?.name;
        for (const parameter of argument.argParams.values()) {
          if (parameter.param !== param) continue;
          requiredLeibnizArgs = addRequiredLeibnizArgs(requiredLeibnizArgs, [
            { ...required, param: parameter.operator, position: parameter.index },
          ]);
        }
      }
    }
    for (let index = 0; index < operands.length; index++) {
      requiredLeibnizArgs = addRequiredLeibnizArgs(
        requiredLeibnizArgs,
        operands[index].data.requiredLeibnizArgs.values(),
      );
    }
    for (let index = 0; index < ranges.length; index++) {
      requiredLeibnizArgs = addRequiredLeibnizArgs(
        requiredLeibnizArgs,
        ranges[index].requiredLeibnizArgs.values(),
      );
    }
    data.requiredLeibnizArgs = requiredLeibnizArgs ?? NO_REQUIRED_LEIBNIZ_ARGS;

    for (const entry of operator.constraints) {
      putConstraint(data.constraints, entry[0], entry[1]);
    }
    for (const operand of operands) {
      for (const entry of operand.data.constraints) {
        const key = entry[0];
        if (!bound.includes(key)) putConstraint(data.constraints, key, entry[1]);
      }
    }
    for (const range of ranges) {
      for (const entry of range.constraints) {
        putConstraint(data.constraints, entry[0], entry[1]);
      }
    }
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index];
      {
        for (const param of operand.data.params) {
          if (!bound.includes(param))
            putConstraint(data.constraints, param, getMaxLevel(operator, index));
        }
      }
    }
    for (let operandIndex = 0; operandIndex < operands.length; operandIndex++) {
      const operand = operands[operandIndex];

      if (operand.kind !== "Operator") continue;
      const argument = operand.data;
      for (let otherIndex = 0; otherIndex < operands.length; otherIndex++) {
        const other = operands[otherIndex];
        {
          for (let argumentIndex = 0; argumentIndex < argument.formals.length; argumentIndex++) {
            if (!hasCondition(operator, operandIndex, otherIndex, argumentIndex)) continue;
            for (const param of other.data.params)
              putConstraint(data.constraints, param, getMaxLevel(argument, argumentIndex));
          }
        }
      }
    }
    for (const parameter of operator.argParams.values()) {
      const argument = getFormalOperand(operator, operands, parameter.operator);
      if (argument?.kind === "Operator") {
        putConstraint(
          data.constraints,
          parameter.param,
          getMaxLevel(argument.data, parameter.index),
        );
      }
    }

    for (const entry of operator.argConstraints) {
      putArgConstraint(data.argConstraints, entry[0], entry[1]);
    }
    for (let index = 0; index < operands.length; index++) {
      for (const entry of operands[index].data.argConstraints) {
        putArgConstraint(data.argConstraints, entry[0], entry[1]);
      }
    }
    for (let index = 0; index < ranges.length; index++) {
      for (const entry of ranges[index].argConstraints) {
        putArgConstraint(data.argConstraints, entry[0], entry[1]);
      }
    }
    for (let operandIndex = 0; operandIndex < operands.length; operandIndex++) {
      const operand = operands[operandIndex];

      if (operand.kind !== "Declared") continue;
      const declared = operand.declared;
      for (let argumentIndex = 0; argumentIndex < declared.arity; argumentIndex++) {
        putArgConstraint(
          data.argConstraints,
          getArgumentKey(declared.name, argumentIndex),
          operator.minMaxLevels[operandIndex]?.[argumentIndex] ?? 0,
        );
      }
      for (let otherIndex = 0; otherIndex < operands.length; otherIndex++) {
        const other = operands[otherIndex];
        for (let argumentIndex = 0; argumentIndex < declared.arity; argumentIndex++) {
          if (hasCondition(operator, operandIndex, otherIndex, argumentIndex)) {
            putArgConstraint(
              data.argConstraints,
              getArgumentKey(declared.name, argumentIndex),
              other.data.level,
            );
          }
        }
      }
    }
    for (const parameter of operator.argParams.values()) {
      // Deviation from SANY: OpApplNode#levelCheck looks up alp.op here, which drops the level an argument puts on the operator parameter it is passed to, so x'' passes and TLC crashes.
      const argument = getFormalOperand(operator, operands, parameter.param);
      if (argument) {
        putArgConstraint(
          data.argConstraints,
          getArgumentKey(parameter.operator, parameter.index),
          argument.data.level,
        );
      }
    }

    for (const operand of operands) {
      for (const entry of operand.data.argParams) {
        const parameter = entry[1];
        if (!bound.includes(parameter.param)) data.argParams.set(entry[0], parameter);
      }
    }
    for (const range of ranges) {
      for (const entry of range.argParams) {
        data.argParams.set(entry[0], entry[1]);
      }
    }
    for (const entry of operator.argParams) {
      const parameter = entry[1];
      const argument = getFormalOperand(operator, operands, parameter.operator);
      if (!argument) {
        const value = getFormalOperand(operator, operands, parameter.param);
        if (!value) {
          data.argParams.set(entry[0], parameter);
          continue;
        }
        for (const param of value.data.params)
          addArgumentParam(data.argParams, parameter.operator, parameter.index, param);
        continue;
      }
      if (argument.kind === "Declared") {
        addArgumentParam(data.argParams, argument.declared.name, parameter.index, parameter.param);
      }
    }
    for (let operandIndex = 0; operandIndex < operands.length; operandIndex++) {
      const operand = operands[operandIndex];

      if (operand.kind !== "Declared") continue;
      const declared = operand.declared;
      for (let otherIndex = 0; otherIndex < operands.length; otherIndex++) {
        const other = operands[otherIndex];
        for (let argumentIndex = 0; argumentIndex < declared.arity; argumentIndex++) {
          if (!hasCondition(operator, operandIndex, otherIndex, argumentIndex)) continue;
          for (const param of other.data.params)
            addArgumentParam(data.argParams, declared.name, argumentIndex, param);
        }
      }
    }
    return data;
  };

  const toOperand = (expression: Expression, scope: Scope): Operand => {
    if (expression.kind === "Lambda") {
      const operator =
        lambdaLevels.get(expression) ??
        analyzeOperator(
          expression.operator ?? "LAMBDA",
          toFormals(expression.params),
          expression.body,
          scope,
          expression,
        );
      lambdaLevels.set(expression, operator);
      return { kind: "Operator", data: operator };
    }
    const name =
      expression.kind === "OperatorReference"
        ? expression.operator
        : expression.kind === "Identifier"
          ? expression.name
          : undefined;
    if (name !== undefined) {
      const resolved = resolve(name, scope);
      if (
        resolved.kind === "Defined" &&
        (resolved.levels.formals.length > 0 || expression.kind === "OperatorReference")
      ) {
        return { kind: "Operator", data: resolved.levels };
      }
      if (resolved.kind === "Declared" && resolved.arity > 0) {
        const data = createData();
        data.params.add(name);
        data.allParams = new Set([name]);
        return { kind: "Declared", data, declared: { name, arity: resolved.arity } };
      }
      if (expression.kind === "OperatorReference") return { kind: "Value", data: createData() };
    }
    return { kind: "Value", data: analyze(expression, scope) };
  };

  const toOperands = (expressions: Expression[], scope: Scope) =>
    expressions.map((expression) => toOperand(expression, scope));

  // SANY level-checks a goal's clause with the goal, so selecting it in the proof reports nothing new.
  const analyzeGoalSelection = (selection: Expression, operands: Operand[], scope: Scope) => {
    const reported = errors.length;
    const pending = messages.length;
    const operand = toOperand(selection, scope);
    errors.splice(reported);
    messages.splice(pending);
    return operand.kind === "Operator" ? applyDefined(operand.data, operands) : operand.data;
  };

  const applyBuiltin = (
    operator: OperatorLevels,
    expressions: Expression[],
    scope: Scope,
    bounds: Bound[] = [],
    bound = getBoundNames(bounds),
  ) => {
    const operands = toOperands(expressions, bindFormals(scope, toFormals(bound)));
    const groups = bounds.filter((_bound, index) => !hasSameSetAsPrevious(bounds, index));
    const ranges = groups.map((range) => analyze(range.set, scope));
    const data = applyDefined(operator, operands, ranges, bound);
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index];

      if (range.level <= ACTION_LEVEL) continue;
      data.isCorrect = false;
      if (!range.isCorrect) continue;
      const pattern = groups[index].pattern;
      const symbol = pattern.ranges?.[0];
      messages.push({
        kind: "Level",
        message: `Level error in applying operator ${operator.name}:\nThe level of the range for the bounded variable ${symbol ? formatRange(symbol) : getPatternNames(pattern)[0]} \nexceeds the maximum level allowed by the operator`,
      });
    }
    return data;
  };

  const applyResolved = (
    resolved: Resolved,
    operands: Operand[],
    reference: Expression,
    scope: Scope,
  ) => {
    if (resolved.kind === "Defined") return applyDefined(resolved.levels, operands);
    if (resolved.kind === "Declared") return applyDeclared(resolved.name, resolved.level, operands);
    const selection = context.goalSelections?.get(reference);
    return selection
      ? analyzeGoalSelection(selection, operands, scope)
      : applyDeclared(resolved.name, 0, operands);
  };

  const checkJunction = (levels: number[], name: string) => {
    if (isMixed(levels)) {
      messages.push({
        kind: "Level",
        message: `${name} has both temporal formula and action as arguments`,
      });
    }
  };

  const checkApply = (expression: Expression & { kind: "Apply" }, operands: Operand[]) => {
    const isLeadsTo = expression.operator === "~>" || expression.operator === "-+->";
    if (isLeadsTo && operands.some((operand) => operand.data.level === ACTION_LEVEL)) {
      messages.push({
        kind: "Level",
        message: "Action used where only temporal formula or state predicate allowed",
      });
    }
    if (LOGICAL_OPERATORS.has(expression.operator)) {
      checkJunction(
        operands.map((operand) => operand.data.level),
        resolveSynonym(expression.operator),
      );
    }
  };

  const checkTemporal = (
    expression: Expression & { kind: "Always" | "Eventually" },
    level: number,
  ) => {
    const operand = expression.expression;
    const form = expression.kind === "Always" ? "BoxAction" : "AngleAction";
    if (level !== ACTION_LEVEL || !isOperatorApplication(operand) || operand.kind === form) return;
    messages.push({
      kind: "Level",
      message:
        expression.kind === "Always"
          ? "[] followed by action not of form [A]_v"
          : "<> followed by action not of form <<A>>_v",
    });
  };

  const letCopies = new WeakMap<Definition, InstanceCopy>();

  const getInstanceArgParams = (instance: LetInstance, scope: Scope) => {
    const operands = getSubstitutes(instance, scope);
    const getParams = (param: string) => operands.get(param)?.data.params ?? [param];
    return [
      ...[...instance.getArgParams()].flatMap((entry): [string, ArgumentParam][] => {
        const parameter = entry[1];
        const operator = operands.get(parameter.operator);
        if (!operator) return [entry];
        return operator.kind === "Declared"
          ? [...getParams(parameter.param)].map((param): [string, ArgumentParam] => [
              getArgumentParamKey(operator.declared.name, parameter.index, param),
              { operator: operator.declared.name, index: parameter.index, param },
            ])
          : [];
      }),
      ...[...operands.values()].flatMap((operand) => [...operand.data.argParams]),
    ].filter((entry) =>
      instance.params.every(
        (param) => param.name !== entry[1].operator && param.name !== entry[1].param,
      ),
    );
  };

  const enterLet = (expression: LetExpression, scope: Scope) => {
    const instances = expression.instances?.flatMap(
      (instance) => context.instances.getLetInstance(instance) ?? [],
    );
    for (const instance of instances ?? []) {
      for (const definition of expression.definitions) {
        const copy = instance.copies.get(definition.name);
        if (copy) letCopies.set(definition, copy);
      }
    }
    const inner = createLetScope(expression, scope);
    const instanceUnits = expression.instances?.flatMap((instance) =>
      context.instances.getLetInstance(instance)
        ? []
        : [
            {
              location: instance.location,
              definitions: addInstanceDefinitions(context.instances, instance, inner),
            },
          ],
    );
    return { instances, inner, instanceUnits };
  };

  const analyzeLet = (expression: LetExpression, scope: Scope) => {
    const entered = enterLet(expression, scope);
    if (expression.recursive) {
      for (const section of getRecursiveSections(scope, expression))
        checkRecursiveSection(section.members);
    }
    const substituted = new Map(
      entered.instances?.flatMap((instance) =>
        instance.getSubstitutionNames().map((name): [string, LetInstance] => [name, instance]),
      ),
    );
    const analyzeSubstitutes = (instance: LetInstance) =>
      instance.getSubstitutionNames().map((name) => {
        const definition = expression.definitions.find((item) => item.name === name);
        if (!definition)
          throw new TlaSyntaxError(`Cannot find the LET instance's substitute ${name}`);
        return analyzeDefinition(definition, entered.inner);
      });
    const checked = new Set<LetInstance>();
    const ownDefinitions = (
      entered.instanceUnits?.length
        ? [
            ...expression.definitions.map((definition) => ({
              location: definition.location,
              definitions: [definition],
            })),
            ...entered.instanceUnits,
          ]
            .toSorted((left, right) => compareLocations(left.location, right.location))
            .flatMap((unit) => unit.definitions)
        : expression.definitions
    ).flatMap((definition) => {
      const instance = substituted.get(definition.name);
      if (!instance) return [analyzeDefinition(definition, entered.inner)];
      if (instance.substitutesCheck === "Instance" || checked.has(instance)) return [];
      checked.add(instance);
      return analyzeSubstitutes(instance);
    });
    const body = analyze(expression.body, entered.inner);
    const instancer = context.module;
    const instanceChecks = (expression.instances ?? []).map((instance) => {
      const letInstance = context.instances.getLetInstance(instance);
      const substitutes =
        letInstance?.substitutesCheck === "Instance" ? analyzeSubstitutes(letInstance) : [];
      if (instancer === undefined) return { substitutes, errors: [] };
      const instanceSubstitutes = letInstance
        ? undefined
        : context.instances.getSubstitutes(instance);
      if (instanceSubstitutes) getSubstitutes(instanceSubstitutes, entered.inner);
      const instantiation = context.instances.checkInstantiation(
        instance,
        instancer,
        entered.inner,
      );
      for (const error of instantiation) errors.push(error);
      return { substitutes, errors: instantiation };
    });
    const definitions = [
      ...ownDefinitions,
      ...instanceChecks.flatMap((check) => check.substitutes),
    ];
    const data = {
      level: body.level,
      isCorrect:
        body.isCorrect &&
        // SANY applies a selection's LAMBDA, and an application's level-correctness leaves out its operator's.
        definitions.every((levels) => levels.isCorrect || levels.name === SELECTION_NAME) &&
        instanceChecks.every((check) => check.errors.length === 0),
      params: new Set(body.params),
      constraints: new Map(body.constraints),
      argConstraints: new Map(body.argConstraints),
      argParams: new Map(body.argParams),
      allParams: body.allParams,
      // Deviation from SANY: tla-ts keeps a LET body's nonLeibnizParams, which LetInNode#levelCheck drops, so SANY accepts F(a) == LET L == 1 IN ENABLED (x' = a) for an operator constant.
      nonLeibnizParams: body.nonLeibnizParams,
      appliedParams: body.appliedParams,
      requiredLeibnizArgs:
        definitions.reduce(
          (required, levels) =>
            addRequiredLeibnizArgs(
              required,
              [...levels.requiredLeibnizArgs.values()].filter((argument) =>
                levels.formals.every((formal) => formal.name !== argument.param),
              ),
            ),
          addRequiredLeibnizArgs(undefined, body.requiredLeibnizArgs.values()),
        ) ?? NO_REQUIRED_LEIBNIZ_ARGS,
    };
    for (const instance of entered.instances ?? []) {
      for (const entry of getInstanceArgParams(instance, entered.inner))
        data.argParams.set(entry[0], entry[1]);
    }
    for (const levels of definitions) mergeConstraints(data, levels);
    return data;
  };

  const reportSince = (start: number, range: SourceRange | undefined, data: LevelData) => {
    if (messages.length === start) return data;
    const isLevelCorrect = messages.slice(start).every((item) => item.kind === "Leibniz");
    if (range) {
      for (const item of messages.splice(start))
        errors.push({
          location: formatRange(range),
          message: `${item.message}.`,
          code: item.kind === "Level" ? item.code : undefined,
        });
    }
    return isLevelCorrect ? data : { ...data, isCorrect: false };
  };

  const reportAt = (range: SourceRange | undefined, getData: () => LevelData) => {
    const start = messages.length;
    return reportSince(start, range, getData());
  };

  const analyze = (expression: Expression, scope: Scope) => {
    const start = messages.length;
    const labels = labelChecks;
    const data = reportSince(start, expression.location.range, analyzeNode(expression, scope));
    if (labelChecks === labels || expression.kind === "Label") return data;
    const isCorrect = checkedNodes.get(expression);
    if (isCorrect === undefined) checkedNodes.set(expression, data.isCorrect);
    return isCorrect === undefined || isCorrect === data.isCorrect ? data : { ...data, isCorrect };
  };

  const analyzeNode = (expression: Expression, scope: Scope): LevelData => {
    switch (expression.kind) {
      case "Number":
      case "Decimal":
      case "String":
        return createData();
      case "ExceptAt": {
        const data = createData();
        const entry = scope.get(EXCEPT_AT);
        if (entry?.kind !== "ExceptAt") return data;
        let allParams: Set<string> | undefined;
        for (let index = 0; index < entry.count; index++) {
          const part = entry.operands[index].data;
          mergeLevels(data, part);
          allParams = addParams(allParams, part.allParams);
        }
        data.allParams = allParams ?? EMPTY_PARAMS;
        return data;
      }
      case "EnabledVariable":
        return createData(VARIABLE_LEVEL);
      case "Identifier": {
        const selection = context.goalSelections?.get(expression);
        return selection
          ? analyzeSelected(selection, expression.name.split("!"), [], scope)
          : applyResolved(resolve(expression.name, scope), [], expression, scope);
      }
      case "Apply": {
        const operands = toOperands(expression.args, scope);
        checkApply(expression, operands);
        return applyResolved(resolve(expression.operator, scope), operands, expression, scope);
      }
      case "OperatorReference":
      case "Lambda":
        return toOperand(expression, scope).data;
      case "And":
      case "Or": {
        const isAnd = expression.kind === "And";
        if (expression.isBulleted) {
          const operands = toOperands(expression.operands, scope);
          checkJunction(
            operands.map((operand) => operand.data.level),
            `${isAnd ? "Conjunction" : "Disjunction"} list`,
          );
          return applyDefined(isAnd ? AND_LEVELS : OR_LEVELS, operands);
        }
        // SANY nests a chain of infix /\ or \/ to the left, so it checks each prefix of the chain.
        const name = isAnd ? "\\land" : "\\lor";
        const start = getWrittenRange(expression.operands[0]);
        const operands: Operand[] = [];
        let prefixLevel = CONSTANT_LEVEL;
        let isPrefixMixed = false;
        for (let index = 0; index < expression.operands.length; index++) {
          const operand = expression.operands[index];
          const analyzed = toOperand(operand, scope);
          operands.push(analyzed);
          const levels = [prefixLevel, analyzed.data.level];
          prefixLevel = Math.max(prefixLevel, analyzed.data.level);
          if (index === 0) continue;
          const end = getWrittenRange(operand);
          if (index === expression.operands.length - 1 || !start || !end) {
            checkJunction(levels, name);
            continue;
          }
          if (!isMixed(levels)) continue;
          errors.push({
            location: formatRange(withRangeEnd(start, end.end)),
            message: `${name} has both temporal formula and action as arguments.`,
          });
          isPrefixMixed = true;
        }
        const data = applyDefined(isAnd ? AND_LEVELS : OR_LEVELS, operands);
        return isPrefixMixed ? { ...data, isCorrect: false } : data;
      }
      case "Prime":
        return applyBuiltin(PRIME_LEVELS, [expression.expression], scope);
      case "Unchanged":
        return applyBuiltin(UNCHANGED_LEVELS, [expression.expression], scope);
      case "Enabled":
        return applyBuiltin(ENABLED_LEVELS, [expression.expression], scope);
      case "Always":
      case "Eventually": {
        const operand = toOperand(expression.expression, scope);
        checkTemporal(expression, operand.data.level);
        return applyDefined(expression.kind === "Always" ? ALWAYS_LEVELS : EVENTUALLY_LEVELS, [
          operand,
        ]);
      }
      case "If":
        return applyBuiltin(
          IF_LEVELS,
          [expression.condition, expression.consequent, expression.alternative],
          scope,
        );
      case "Case":
        return applyBuiltin(
          CASE_LEVELS,
          [
            ...expression.arms.flatMap((arm) => [arm.condition, arm.body]),
            ...(expression.other ? [expression.other] : []),
          ],
          scope,
        );
      case "Let":
        return analyzeLet(expression, scope);
      case "Forall":
      case "Exists": {
        const data = applyBuiltin(
          expression.kind === "Forall" ? FORALL_LEVELS : EXISTS_LEVELS,
          [expression.body],
          scope,
          expression.bounds,
        );
        const actionBound =
          data.level === TEMPORAL_LEVEL
            ? expression.bounds.find((bound) => analyze(bound.set, scope).level === ACTION_LEVEL)
            : undefined;
        const range = actionBound?.set.location.range;
        if (range) {
          errors.push({
            location: formatRange(range),
            message: "Action-level bound of quantified temporal formula.",
          });
        }
        return actionBound ? { ...data, isCorrect: false } : data;
      }
      case "UnboundedQuantifier":
        return applyBuiltin(
          expression.isTemporal
            ? expression.quantifier === "Forall"
              ? TEMPORAL_FORALL_LEVELS
              : TEMPORAL_EXISTS_LEVELS
            : expression.quantifier === "Forall"
              ? UNBOUNDED_FORALL_LEVELS
              : UNBOUNDED_EXISTS_LEVELS,
          [expression.body],
          scope,
          [],
          expression.names,
        );
      case "Choose":
        return applyBuiltin(
          expression.set ? BOUNDED_CHOOSE_LEVELS : UNBOUNDED_CHOOSE_LEVELS,
          [expression.body],
          scope,
          expression.set ? [{ pattern: expression.pattern, set: expression.set }] : [],
          getPatternNames(expression.pattern),
        );
      case "SetEnumeration":
        return applyBuiltin(SET_ENUMERATE_LEVELS, expression.elements, scope);
      case "Tuple":
        return applyBuiltin(TUPLE_LEVELS, expression.elements, scope);
      case "FunctionSet":
        return applyBuiltin(SET_OF_FCNS_LEVELS, [expression.domain, expression.range], scope);
      case "Product":
        return applyBuiltin(CARTESIAN_PROD_LEVELS, expression.factors, scope);
      case "SetFilter":
        return applyBuiltin(SUBSET_OF_LEVELS, [expression.predicate], scope, [expression.bound]);
      case "SetMap":
        return applyBuiltin(SET_OF_ALL_LEVELS, [expression.expression], scope, expression.bounds);
      case "FunctionConstruction":
        return applyBuiltin(FCN_CONSTRUCTOR_LEVELS, [expression.body], scope, expression.bounds);
      case "Record":
        return applyBuiltin(
          RCD_CONSTRUCTOR_LEVELS,
          expression.fields.map((field) => field.value),
          scope,
        );
      case "RecordSet":
        return applyBuiltin(
          SET_OF_RCDS_LEVELS,
          expression.fields.map((field) => field.value),
          scope,
        );
      case "Except": {
        const operands = [toOperand(expression.function, scope)];
        for (const update of expression.updates) {
          const path: Operand = {
            kind: "Value",
            data: reportAt(update.range, () =>
              applyDefined(
                SEQ_LEVELS,
                update.path.map((step): Operand =>
                  step.kind === "Field"
                    ? { kind: "Value", data: createData() }
                    : step.args.length === 1
                      ? toOperand(step.args[0], scope)
                      : {
                          kind: "Value",
                          data: reportAt(step.tupleRange, () =>
                            applyBuiltin(TUPLE_LEVELS, step.args, scope),
                          ),
                        },
                ),
              ),
            ),
          };
          const valueScope = new Map(scope).set(EXCEPT_AT, {
            kind: "ExceptAt",
            operands,
            count: operands.length,
          });
          operands.push({
            kind: "Value",
            data: applyDefined(PAIR_LEVELS, [path, toOperand(update.value, valueScope)]),
          });
        }
        return applyDefined(EXCEPT_LEVELS, operands);
      }
      case "FunctionApplication":
        return applyDefined(APPLY_LEVELS, [
          toOperand(expression.function, scope),
          expression.args.length === 1
            ? toOperand(expression.args[0], scope)
            : { kind: "Value", data: applyBuiltin(TUPLE_LEVELS, expression.args, scope) },
        ]);
      case "Bracket":
        return createData();
      case "FieldAccess":
        return applyDefined(SELECT_LEVELS, [
          toOperand(expression.record, scope),
          { kind: "Value", data: createData() },
        ]);
      case "BoxAction":
      case "AngleAction":
        return applyBuiltin(
          expression.kind === "BoxAction" ? SQUARE_ACT_LEVELS : ANGLE_ACT_LEVELS,
          [expression.action, expression.subscript],
          scope,
        );
      case "WeakFairness":
      case "StrongFairness":
        return applyBuiltin(
          expression.kind === "WeakFairness" ? WF_LEVELS : SF_LEVELS,
          [expression.subscript, expression.action],
          scope,
        );
      case "Label": {
        labelChecks++;
        // Deviation from SANY: tla-ts keeps a labeled body's nonLeibnizParams, which LabelNode drops, so SANY accepts F(a) == lab :: ENABLED (x' = a) for an operator constant.
        const data = analyze(expression.body, scope);
        if (checkedNodes.has(expression)) return { ...data, isCorrect: true };
        checkedNodes.set(expression, true);
        return data;
      }
      case "Selection": {
        const selected = expression.expression;
        const known = selectionLevels.get(selected);
        if (known) {
          return selected.kind === "Label" && checkedNodes.has(selected)
            ? { ...known, isCorrect: true }
            : known;
        }
        const substituted = getSubstituted(selected);
        const data = substituted
          ? analyzeSubstituted(substituted, getSelectedInstance(substituted), scope)
          : analyze(selected, scope);
        selectionLevels.set(selected, data);
        return data;
      }
      case "Subexpression": {
        const selection = context.goalSelections?.get(expression);
        if (!selection) return createData();
        const nameCount = expression.selectors.findIndex((selector) => selector.kind !== "Name");
        return analyzeSelected(
          selection,
          expression.selectors
            .slice(0, nameCount === -1 ? undefined : nameCount)
            .flatMap((selector) => (selector.kind === "Name" ? [selector.name] : [])),
          expression.selectors.flatMap((selector) => ("args" in selector ? selector.args : [])),
          scope,
        );
      }
    }
  };

  const analyzeOperator = (
    name: string,
    formals: OperatorParam[],
    body: Expression,
    scope: Scope,
    binder: object,
  ) => toOperatorLevels(name, formals, analyze(body, bindFormals(scope, formals, binder)));

  const substitutes = new WeakMap<Map<string, Expression>, Map<string, Operand>>();

  const getSubstitutes = (instance: InstanceSubstitutes, scope: Scope) => {
    const cached = substitutes.get(instance.substitutions);
    if (cached) return cached;
    const inner = bindFormals(scope, instance.params);
    const operands = new Map(
      [...instance.substitutions].map((entry): [string, Operand] => [
        entry[0],
        toOperand(entry[1], inner),
      ]),
    );
    substitutes.set(instance.substitutions, operands);
    return operands;
  };

  const addSubstitutedLevels = (
    data: LevelData,
    source: SubstitutedSource,
    operands: Map<string, Operand>,
    instanced: ModuleLevels,
  ) => {
    const getParams = (param: string) => operands.get(param)?.data.params ?? [param];
    for (const entry of source.constraints) {
      const level = instanced.isConstant
        ? entry[1]
        : instanced.constants.has(entry[0])
          ? CONSTANT_LEVEL
          : instanced.variables.has(entry[0])
            ? VARIABLE_LEVEL
            : entry[1];
      for (const name of getParams(entry[0])) putConstraint(data.constraints, name, level);
    }
    for (const entry of source.argConstraints) {
      const parameter = parseArgumentKey(entry[0]);
      const operator = operands.get(parameter.operator);
      if (!operator) putArgConstraint(data.argConstraints, entry[0], entry[1]);
      else if (operator.kind === "Declared") {
        putArgConstraint(
          data.argConstraints,
          getArgumentKey(operator.declared.name, parameter.index),
          entry[1],
        );
      }
    }
    for (const parameter of source.argParams) {
      const operator = operands.get(parameter.operator);
      if (operator?.kind === "Operator") {
        for (const name of getParams(parameter.param))
          putConstraint(data.constraints, name, getMaxLevel(operator.data, parameter.index));
      }
      const target =
        operator === undefined
          ? parameter.operator
          : operator.kind === "Declared"
            ? operator.declared.name
            : undefined;
      if (target === undefined) continue;
      const value = operands.get(parameter.param);
      if (value) {
        putArgConstraint(
          data.argConstraints,
          getArgumentKey(target, parameter.index),
          value.data.level,
        );
      }
      for (const name of operator === undefined ? [parameter.param] : getParams(parameter.param))
        addArgumentParam(data.argParams, target, parameter.index, name);
    }
  };

  const applySubstitutes = (
    body: SubstitutedBody,
    operands: Map<string, Operand>,
    instanced: ModuleLevels,
    module: string,
  ) => {
    const data = createData(
      body.params.reduce(
        (level, param) => Math.max(level, operands.get(param)?.data.level ?? 0),
        body.level,
      ),
    );
    data.isCorrect =
      body.isCorrect && [...operands.values()].every((operand) => operand.data.isCorrect);
    for (const param of body.params)
      for (const name of operands.get(param)?.data.params ?? [param]) data.params.add(name);
    const isBodyApplied = (param: string) =>
      body.appliedParams === undefined
        ? body.params.includes(param)
        : body.appliedParams.has(param);
    if (
      body.appliedParams !== undefined ||
      [...operands.values()].some((operand) => hasAppliedParams(operand.data))
    ) {
      const applied = new Set<string>();
      for (const param of body.appliedParams ?? body.params) {
        if (!operands.has(param)) applied.add(param);
      }
      for (const entry of operands) {
        if (isBodyApplied(entry[0])) addOperandAppliedParams(applied, entry[1]);
      }
      data.appliedParams = applied;
    }
    let allParams: Set<string> | undefined;
    let nonLeibnizParams: Set<string> | undefined;
    for (const param of body.allParams) {
      const operand = operands.get(param);
      const isNonLeibniz = body.nonLeibnizParams.has(param);
      if (!operand) {
        (allParams ??= new Set()).add(param);
        if (isNonLeibniz) (nonLeibnizParams ??= new Set()).add(param);
        continue;
      }
      allParams = addParams(allParams, operand.data.allParams);
      nonLeibnizParams = addParams(
        nonLeibnizParams,
        getNonLeibnizParams(operand, isBodyApplied(param)),
      );
      if (isNonLeibniz) nonLeibnizParams = addParams(nonLeibnizParams, operand.data.allParams);
    }
    data.allParams = allParams ?? EMPTY_PARAMS;
    data.nonLeibnizParams = nonLeibnizParams ?? EMPTY_PARAMS;
    let requiredLeibnizArgs = addRequiredLeibnizArgs(
      undefined,
      [...body.requiredLeibnizArgs].filter((required) => !operands.has(required.param)),
    );
    for (const entry of operands) {
      const operand = entry[1];
      requiredLeibnizArgs = addRequiredLeibnizArgs(
        requiredLeibnizArgs,
        operand.data.requiredLeibnizArgs.values(),
      );
      requiredLeibnizArgs = addRequiredLeibnizArgs(
        requiredLeibnizArgs,
        getSubstitutedLeibnizArgs(module, getKeyName(entry[0]), operand),
      );
    }
    data.requiredLeibnizArgs = requiredLeibnizArgs ?? NO_REQUIRED_LEIBNIZ_ARGS;
    addSubstitutedLevels(data, body, operands, instanced);
    return data;
  };

  const analyzeInstance = (
    innerSubstitutes: InstanceSubstitutes,
    instanced: ModuleLevels,
    scope: Scope,
  ) => {
    const operands = getSubstitutes(innerSubstitutes, scope);
    const substituted = createData();
    addSubstitutedLevels(
      substituted,
      {
        constraints: [...instanced.constraints],
        argConstraints: [...instanced.argConstraints],
        argParams: [...instanced.argParams.values()],
      },
      operands,
      instanced,
    );
    for (const operand of operands.values()) mergeConstraints(substituted, operand.data);
    const isParam = (name: string) => innerSubstitutes.params.some((param) => param.name === name);
    const data = createData();
    for (const entry of substituted.constraints) {
      const name = entry[0];
      if (!isParam(name)) data.constraints.set(name, entry[1]);
    }
    for (const entry of substituted.argConstraints) {
      const key = entry[0];
      if (!isParam(parseArgumentKey(key).operator)) data.argConstraints.set(key, entry[1]);
    }
    for (const entry of substituted.argParams) {
      const parameter = entry[1];
      if (!isParam(parameter.operator) && !isParam(parameter.param)) {
        data.argParams.set(entry[0], parameter);
      }
    }
    return data;
  };

  const analyzeInstanced = (definition: Definition, copy: InstanceCopy, scope: Scope) => {
    const instanced = context.instances.getInstanced(copy);
    const source = instanced.source;
    const formals = getFormals(definition);
    const rename = getFormalRenamer(formals, source.formals);
    const names = source.formals.map((formal) => rename(formal.name));
    const nonLeibnizNames = names.filter((_name, index) => source.nonLeibniz.has(index));
    const data = applySubstitutes(
      {
        level: source.level,
        isCorrect: source.isCorrect,
        params: [...source.params, ...names.filter((_name, index) => source.weights[index] === 1)],
        allParams: new Set([...source.allParams, ...nonLeibnizNames]),
        // Deviation from SANY: tla-ts substitutes an instanced theorem's nonLeibnizParams as SubstInNode does, which APSubstInNode omits, so SANY accepts F(a) == I(a)!T for THEOREM T == w' = 0 and w <- a.
        nonLeibnizParams: new Set([...source.nonLeibnizParams, ...nonLeibnizNames]),
        appliedParams: source.appliedParams && new Set([...source.appliedParams].map(rename)),
        requiredLeibnizArgs: [...source.requiredLeibnizArgs.values()].map((required) => ({
          ...required,
          param: rename(required.param),
        })),
        constraints: [
          ...source.constraints,
          ...names.map((name, index): [string, number] => [name, source.maxLevels[index]]),
        ],
        argConstraints: [
          ...source.argConstraints,
          ...names.flatMap((name, index) =>
            source.minMaxLevels[index].map((level, position): [string, number] => [
              getArgumentKey(name, position),
              level,
            ]),
          ),
        ],
        argParams: [
          ...[...source.argParams.values()].map((parameter) =>
            renameArgumentParam(parameter, rename),
          ),
          ...names.flatMap((operator, operatorIndex) =>
            names.flatMap((param, paramIndex) =>
              Array.from({ length: source.formals[operatorIndex].arity }, (_value, index) => index)
                .filter((index) =>
                  source.conditions.has(getConditionKey(operatorIndex, paramIndex, index)),
                )
                .map((index) => ({ operator, index, param })),
            ),
          ),
        ],
      },
      getSubstitutes(copy, scope),
      instanced,
      copy.module,
    );
    return toOperatorLevels(definition.name, formals, data);
  };

  const getGoalInstanced = (names: string[], scope: Scope): Instanced | undefined => {
    const definition = names
      .map((_name, index) => names.slice(0, names.length - index).join("!"))
      .map((name) => {
        const entry = scope.get(name);
        return entry === undefined
          ? context.getDefinition(name)
          : entry.kind === "Let"
            ? entry.definition
            : undefined;
      })
      .find((candidate) => candidate !== undefined);
    const copy = definition && (letCopies.get(definition) ?? context.instances.getCopy(definition));
    return definition && copy && { definition, copy, params: [] };
  };

  const analyzeSelected = (
    selection: Expression,
    names: string[],
    args: Expression[],
    scope: Scope,
  ) => {
    const instanced = getGoalInstanced(names, scope);
    if (!instanced) return analyzeGoalSelection(selection, toOperands(args, scope), scope);
    if (selection.kind !== "Lambda") return analyzeSubstituted(selection, instanced, scope);
    const formals = instanced.copy.params;
    return applyDefined(
      toOperatorLevels(
        "LAMBDA",
        formals,
        analyzeSubstituted(selection.body, instanced, bindFormals(scope, formals)),
      ),
      toOperands(args, scope),
    );
  };

  const getSelectedInstance = (substituted: Expression): Instanced => {
    const selected = context.instances.getSelectedDefinition(substituted);
    const copy =
      selected &&
      (letCopies.get(selected.definition) ?? context.instances.getCopy(selected.definition));
    if (!selected || !copy) throw getMissingOriginalError(substituted);
    return { definition: selected.definition, copy, params: selected.params };
  };

  const analyzeSubstituted = (target: Expression, instanced: Instanced, scope: Scope) => {
    const copy = instanced.copy;
    // SANY level-checks the instanced module before the selection, so the original keeps that check.
    const instancedLevels = context.instances.getModuleLevels(copy.module);
    const original = context.instances.getOriginal(copy, target);
    const renamed = new Map(
      instanced.params.flatMap((param): [string, string][] => {
        const name = context.instances.getOriginalName(param);
        return name === undefined ? [] : [[name, param]];
      }),
    );
    const renameFormal = getFormalRenamer(
      getFormals(instanced.definition),
      getFormals(copy.source),
    );
    const rename = (name: string) => renamed.get(name) ?? renameFormal(name);
    return applySubstitutes(
      {
        level: original.level,
        isCorrect: original.isCorrect,
        params: [...original.params].map(rename),
        allParams: new Set([...original.allParams].map(rename)),
        nonLeibnizParams: new Set([...original.nonLeibnizParams].map(rename)),
        appliedParams: original.appliedParams && new Set([...original.appliedParams].map(rename)),
        requiredLeibnizArgs: [...original.requiredLeibnizArgs.values()].map((required) => ({
          ...required,
          param: rename(required.param),
        })),
        constraints: [...original.constraints].map((entry): [string, number] => [
          rename(entry[0]),
          entry[1],
        ]),
        argConstraints: [...original.argConstraints].map((entry): [string, number] => {
          const parameter = parseArgumentKey(entry[0]);
          return [getArgumentKey(rename(parameter.operator), parameter.index), entry[1]];
        }),
        argParams: [...original.argParams.values()].map((parameter) =>
          renameArgumentParam(parameter, rename),
        ),
      },
      getSubstitutes(copy, scope),
      instancedLevels,
      copy.module,
    );
  };

  const findOriginal = (
    expression: Expression,
    target: Expression,
    scope: Scope,
    instanced: Instanced | undefined,
  ): FoundOriginal | undefined => {
    if (
      expression.location === target.location &&
      (expression.kind !== "Lambda" || target.kind === "Lambda")
    ) {
      return { expression, scope, instanced };
    }
    if (expression.kind === "Let") {
      const entered = enterLet(expression, scope);
      for (const definition of [
        ...expression.definitions,
        ...(entered.instanceUnits?.flatMap((unit) => unit.definitions) ?? []),
      ]) {
        const found = findInDefinition(definition, target, entered.inner, instanced);
        if (found) return found;
      }
      return findOriginal(expression.body, target, entered.inner, instanced);
    }
    let found: FoundOriginal | undefined;
    forEachChild(expression, (child, bound) => {
      found ??= findOriginal(child, target, bindFormals(scope, toFormals(bound)), instanced);
    });
    return found && getSubstitutedOccurrence(expression) ? { expression, scope, instanced } : found;
  };

  const findInDefinition = (
    definition: Definition,
    target: Expression,
    scope: Scope,
    instanced: Instanced | undefined,
  ) => {
    const copy = letCopies.get(definition) ?? context.instances.getCopy(definition);
    return findOriginal(
      getDefinitionBody(definition),
      target,
      bindFormals(scope, getFormals(definition)),
      copy ? { definition, copy, params: [] } : instanced,
    );
  };

  const analyzeOriginal = (definition: Definition, target: Expression): LevelData => {
    const found = findInDefinition(definition, target, new Map(), undefined);
    if (!found) {
      const original =
        target.kind === "Let" && !target.location.range
          ? target.body
          : substitutionFrames.get(target)?.findLast((frame) => !frameSubstitutions.has(frame));
      if (!original) throw getMissingOriginalError(target);
      return analyzeOriginal(definition, original);
    }
    return found.instanced
      ? analyzeSubstituted(found.expression, found.instanced, found.scope)
      : analyze(found.expression, found.scope);
  };

  const staleDefinitions = new Set<Definition>();
  const sectionBodies = new Map<Definition, OperatorLevels | undefined>();

  const getConstantCallee = (name: string, arity: number) => {
    if (context.variables.has(name)) return undefined;
    const definition = context.getDefinition(name);
    if (definition) {
      const levels = getDefinitionLevels(name, definition);
      return levels.formals.length === arity ? levels : undefined;
    }
    return getSignatureLevels(name);
  };

  const analyzeConstantOperator = (definition: Definition & { kind: "Operator" }) => {
    const bits = new Map<string, number>();
    const names: string[] = [];
    const maxima = new Uint8Array(MAX_CONSTANT_NAMES).fill(TEMPORAL_LEVEL);
    let constrained = 0;
    const argConstraints = new Map<string, number>();
    const argParams: ArgumentParams = new Map();
    let allParams: ReadonlySet<string> | undefined;
    let ownAllParams: Set<string> | undefined;
    let nonLeibnizParams: Set<string> | undefined;
    let applied: number | undefined;
    const locals: ConstantLocal[] = [];
    let boundCount = 0;
    const getBit = (name: string) => {
      const known = bits.get(name);
      if (known !== undefined || names.length === MAX_CONSTANT_NAMES) return known;
      bits.set(name, names.length);
      names.push(name);
      return names.length - 1;
    };
    const isShadowed = (name: string) =>
      boundCount > 0 && locals.some((local) => local.kind === "Bound" && local.name === name);
    const constrain = (params: number, maximum: number) => {
      constrained |= params;
      for (let rest = params; rest !== 0; rest &= rest - 1) {
        const bit = 31 - Math.clz32(rest & -rest);
        maxima[bit] = Math.min(maxima[bit], maximum);
      }
    };
    const getBits = (params: ReadonlySet<string>, formals: OperatorParam[] = []) => {
      let bitset = 0;
      for (const param of params) {
        if (hasFormal(formals, param)) continue;
        const bit = isShadowed(param) ? undefined : getBit(param);
        if (bit === undefined) return undefined;
        bitset |= 1 << bit;
      }
      return bitset;
    };
    const isFree = (bitset: number) =>
      names.every((name, bit) => (bitset & (1 << bit)) === 0 || !isShadowed(name));
    const addAllParam = (name: string) => {
      if (allParams?.has(name)) return;
      if (ownAllParams === undefined || ownAllParams !== allParams) {
        ownAllParams = new Set(allParams);
        allParams = ownAllParams;
      }
      ownAllParams.add(name);
    };
    const addAllParams = (added: ReadonlySet<string>) => {
      if (
        boundCount > 0 &&
        locals.some((local) => local.kind === "Bound" && added.has(local.name))
      ) {
        return false;
      }
      if (added.size === 0 || added === allParams) return true;
      if (allParams === undefined) {
        allParams = added;
        return true;
      }
      for (const name of added) addAllParam(name);
      return true;
    };
    const addNonLeibnizParams = (added: ReadonlySet<string>) => {
      for (const name of added) {
        if (isShadowed(name)) return false;
        nonLeibnizParams ??= new Set();
        nonLeibnizParams.add(name);
      }
      return true;
    };
    const apply = (
      callee: OperatorLevels,
      expressions: Expression[],
      exceptAt: number | undefined,
      rangeParams = 0,
      rangeApplied: number | undefined = undefined,
    ) => {
      if (
        callee.level !== CONSTANT_LEVEL ||
        !callee.isCorrect ||
        callee.nonLeibniz.size > 0 ||
        callee.requiredLeibnizArgs.size > 0
      ) {
        return undefined;
      }
      for (let index = 0; index < callee.formals.length; index++) {
        if (callee.formals[index].arity > 0) return undefined;
      }
      let params = getBits(callee.params);
      const calleeApplied =
        callee.appliedParams === undefined ? params : getBits(callee.appliedParams, callee.formals);
      if (params === undefined || calleeApplied === undefined) return undefined;
      for (const entry of callee.constraints) {
        const name = entry[0];
        const bit = isShadowed(name) ? undefined : getBit(name);
        if (bit === undefined) return undefined;
        constrain(1 << bit, entry[1]);
      }
      if (!addAllParams(callee.allParams) || !addNonLeibnizParams(callee.nonLeibnizParams)) {
        return undefined;
      }
      for (const entry of callee.argConstraints) {
        putArgConstraint(argConstraints, entry[0], entry[1]);
      }
      let isApplying = callee.appliedParams !== undefined || rangeApplied !== undefined;
      let appliedParams = calleeApplied | (rangeApplied ?? rangeParams);
      const operands: number[] | undefined = callee.argParams.size > 0 ? [] : undefined;
      for (let index = 0; index < expressions.length; index++) {
        const operand = walk(expressions[index], exceptAt);
        if (operand === undefined) return undefined;
        if (getWeight(callee, index) === 1) params |= operand;
        constrain(operand, getMaxLevel(callee, index));
        if (isApplied(callee, index)) {
          if (applied !== undefined) isApplying = true;
          appliedParams |= applied ?? operand;
        }
        operands?.push(operand);
      }
      if (operands !== undefined) {
        for (const entry of callee.argParams) {
          const parameter = entry[1];
          let position = -1;
          for (let index = 0; index < callee.formals.length && position === -1; index++) {
            if (callee.formals[index].name === parameter.param) position = index;
          }
          if (position !== -1) {
            putArgConstraint(
              argConstraints,
              getArgumentKey(parameter.operator, parameter.index),
              CONSTANT_LEVEL,
            );
          }
          if (hasFormal(callee.formals, parameter.operator)) continue;
          if (position === -1) {
            if (isShadowed(parameter.param)) return undefined;
            argParams.set(entry[0], parameter);
            continue;
          }
          for (let rest = operands[position]; rest !== 0; rest &= rest - 1) {
            const bit = 31 - Math.clz32(rest & -rest);
            addArgumentParam(argParams, parameter.operator, parameter.index, names[bit]);
          }
        }
      }
      applied = isApplying ? appliedParams : undefined;
      return params;
    };
    const applyBound = (
      callee: OperatorLevels,
      expressions: Expression[],
      sets: Expression[],
      patterns: BoundPattern[],
      exceptAt: number | undefined,
    ) => {
      let params = 0;
      let isApplying = false;
      let rangeApplied = 0;
      for (const set of sets) {
        const setParams = walk(set, exceptAt);
        if (setParams === undefined) return undefined;
        params |= setParams;
        if (applied !== undefined) isApplying = true;
        rangeApplied |= applied ?? setParams;
      }
      const depth = locals.length;
      for (const pattern of patterns) {
        if (pattern.kind !== "Name") {
          locals.length = depth;
          return undefined;
        }
        locals.push({ kind: "Bound", name: pattern.name });
      }
      boundCount += locals.length - depth;
      const inner = apply(
        callee,
        expressions,
        exceptAt,
        params,
        isApplying ? rangeApplied : undefined,
      );
      boundCount -= locals.length - depth;
      locals.length = depth;
      return inner === undefined ? undefined : params | inner;
    };
    const walkName = (name: string, args: Expression[], exceptAt: number | undefined) => {
      let local: ConstantLocal | undefined;
      for (let index = locals.length - 1; index >= 0 && local === undefined; index--) {
        if (locals[index].name === name) local = locals[index];
      }
      if (local !== undefined) {
        applied = undefined;
        if (args.length > 0 || local.kind === "Pending") return undefined;
        if (local.kind === "Bound") return 0;
        if (local.kind === "Formal") {
          addAllParam(name);
          return 1 << local.bit;
        }
        if (
          !addAllParams(local.allParams ?? EMPTY_PARAMS) ||
          !addNonLeibnizParams(local.nonLeibnizParams ?? EMPTY_PARAMS) ||
          !isFree(local.params | (local.applied ?? 0))
        ) {
          return undefined;
        }
        applied = local.applied;
        return local.params;
      }
      const arity = context.constants.get(name);
      if (arity !== undefined) {
        applied = undefined;
        const bit = arity > 0 || args.length > 0 ? undefined : getBit(name);
        if (bit === undefined) return undefined;
        addAllParam(name);
        return 1 << bit;
      }
      const callee = getConstantCallee(name, args.length);
      return callee && apply(callee, args, exceptAt);
    };
    const walk = (expression: Expression, exceptAt: number | undefined): number | undefined => {
      switch (expression.kind) {
        case "Number":
        case "Decimal":
        case "String":
          applied = undefined;
          return 0;
        case "ExceptAt":
          applied = undefined;
          return exceptAt;
        case "Identifier":
          return context.goalSelections?.has(expression)
            ? undefined
            : walkName(expression.name, [], exceptAt);
        case "Apply":
          return walkName(expression.operator, expression.args, exceptAt);
        case "And":
        case "Or":
          return apply(
            expression.kind === "And" ? AND_LEVELS : OR_LEVELS,
            expression.operands,
            exceptAt,
          );
        case "If":
          return apply(
            IF_LEVELS,
            [expression.condition, expression.consequent, expression.alternative],
            exceptAt,
          );
        case "Case":
          return apply(
            CASE_LEVELS,
            [
              ...expression.arms.flatMap((arm) => [arm.condition, arm.body]),
              ...(expression.other ? [expression.other] : []),
            ],
            exceptAt,
          );
        case "Let": {
          if (expression.recursive || expression.instances) return undefined;
          const depth = locals.length;
          for (const inner of expression.definitions)
            locals.push({ kind: "Pending", name: inner.name });
          for (let index = 0; index < expression.definitions.length; index++) {
            const inner = expression.definitions[index];
            const outerAllParams = allParams;
            const outerOwnAllParams = ownAllParams;
            const outerNonLeibnizParams = nonLeibnizParams;
            allParams = undefined;
            ownAllParams = undefined;
            nonLeibnizParams = undefined;
            const params =
              inner.kind === "Operator" && inner.params.length === 0
                ? walk(inner.body, exceptAt)
                : undefined;
            locals[depth + index] = {
              kind: "Let",
              name: inner.name,
              params: params ?? 0,
              applied,
              allParams,
              nonLeibnizParams,
            };
            allParams = outerAllParams;
            ownAllParams = outerOwnAllParams;
            nonLeibnizParams = outerNonLeibnizParams;
            if (params === undefined) {
              locals.length = depth;
              return undefined;
            }
          }
          const body = walk(expression.body, exceptAt);
          locals.length = depth;
          return body;
        }
        case "Forall":
        case "Exists":
          return applyBound(
            expression.kind === "Forall" ? FORALL_LEVELS : EXISTS_LEVELS,
            [expression.body],
            expression.bounds.map((bound) => bound.set),
            expression.bounds.map((bound) => bound.pattern),
            exceptAt,
          );
        case "Choose":
          return applyBound(
            expression.set ? BOUNDED_CHOOSE_LEVELS : UNBOUNDED_CHOOSE_LEVELS,
            [expression.body],
            expression.set ? [expression.set] : [],
            [expression.pattern],
            exceptAt,
          );
        case "SetEnumeration":
          return apply(SET_ENUMERATE_LEVELS, expression.elements, exceptAt);
        case "Tuple":
          return apply(TUPLE_LEVELS, expression.elements, exceptAt);
        case "SetFilter":
          return applyBound(
            SUBSET_OF_LEVELS,
            [expression.predicate],
            [expression.bound.set],
            [expression.bound.pattern],
            exceptAt,
          );
        case "SetMap":
          return applyBound(
            SET_OF_ALL_LEVELS,
            [expression.expression],
            expression.bounds.map((bound) => bound.set),
            expression.bounds.map((bound) => bound.pattern),
            exceptAt,
          );
        case "FunctionConstruction":
          return isRecursiveConstruction(expression)
            ? undefined
            : applyBound(
                FCN_CONSTRUCTOR_LEVELS,
                [expression.body],
                expression.bounds.map((bound) => bound.set),
                expression.bounds.map((bound) => bound.pattern),
                exceptAt,
              );
        case "Record":
          return apply(
            RCD_CONSTRUCTOR_LEVELS,
            expression.fields.map((field) => field.value),
            exceptAt,
          );
        case "Except": {
          let params = walk(expression.function, exceptAt);
          if (params === undefined) return undefined;
          let isApplying = applied !== undefined;
          let appliedParams = applied ?? params;
          constrain(params, getMaxLevel(EXCEPT_LEVELS, 0));
          for (const update of expression.updates) {
            const before = params;
            const operands = [
              ...update.path.flatMap((step) => (step.kind === "Index" ? step.args : [])),
              update.value,
            ];
            for (let index = 0; index < operands.length; index++) {
              const operand =
                index === operands.length - 1
                  ? walk(operands[index], before)
                  : walk(operands[index], exceptAt);
              if (operand === undefined) return undefined;
              if (applied !== undefined) isApplying = true;
              appliedParams |= applied ?? operand;
              params |= operand;
              constrain(operand, getMaxLevel(EXCEPT_LEVELS, 0));
            }
          }
          applied = isApplying ? appliedParams : undefined;
          return params;
        }
        case "FunctionApplication": {
          if (expression.args.length === 0) return undefined;
          const innerApplied = walk(expression.function, exceptAt);
          if (innerApplied === undefined) return undefined;
          const fnApplied = applied;
          const args =
            expression.args.length === 1
              ? walk(expression.args[0], exceptAt)
              : apply(TUPLE_LEVELS, expression.args, exceptAt);
          if (args === undefined) return undefined;
          constrain(innerApplied, getMaxLevel(APPLY_LEVELS, 0));
          constrain(args, getMaxLevel(APPLY_LEVELS, 1));
          applied =
            fnApplied === undefined && applied === undefined
              ? undefined
              : (fnApplied ?? innerApplied) | (applied ?? args);
          return innerApplied | args;
        }
        case "FieldAccess": {
          const record = walk(expression.record, exceptAt);
          if (record !== undefined) constrain(record, getMaxLevel(SELECT_LEVELS, 0));
          return record;
        }
        default:
          return undefined;
      }
    };
    for (const formal of definition.params) {
      const bit = formal.arity === 0 ? getBit(formal.name) : undefined;
      if (bit === undefined) return undefined;
      locals.push({ kind: "Formal", name: formal.name, bit });
    }
    const body = walk(definition.body, undefined);
    if (body === undefined) return undefined;
    const constraints = new Map<string, number>();
    for (const [bit, name] of names.entries()) {
      if ((constrained & (1 << bit)) !== 0) constraints.set(name, maxima[bit]);
    }
    const getNames = (bitset: number) => {
      const named = new Set<string>();
      for (let bit = 0; bit < names.length; bit++) {
        if ((bitset & (1 << bit)) !== 0) named.add(names[bit]);
      }
      return named;
    };
    return toOperatorLevels(definition.name, definition.params, {
      level: CONSTANT_LEVEL,
      isCorrect: true,
      requiredLeibnizArgs: NO_REQUIRED_LEIBNIZ_ARGS,
      params: getNames(body),
      constraints,
      argConstraints,
      argParams,
      allParams: allParams ?? EMPTY_PARAMS,
      nonLeibnizParams: nonLeibnizParams ?? EMPTY_PARAMS,
      appliedParams: applied === undefined ? undefined : getNames(applied),
    });
  };

  const analyzeStatement = (statement: Expression | AssumeProve): LevelData => {
    const cached = statementLevels.get(statement);
    if (cached) return cached;
    const data =
      statement.kind === "AssumeProve"
        ? analyzeAssumeProve(statement, new Map(), analyzer)
        : analyze(statement, new Map());
    statementLevels.set(statement, data);
    return data;
  };

  const getDefinitionLevels = (name: string, definition: Definition) =>
    (context.recursiveSections.has(definition) ? undefined : context.getPreparedLevels?.(name)) ??
    analyzeDefinition(definition, new Map());

  const analyzeDefinition = (definition: Definition, scope: Scope): OperatorLevels => {
    const members = context.recursiveSections.get(definition);
    if (members) checkRecursiveSection(members);
    const cached = definitionLevels.get(definition);
    if (cached && !staleDefinitions.delete(definition)) return cached;
    const prior = cached ?? createPlaceholder(definition, TEMPORAL_LEVEL, 0);
    definitionLevels.set(definition, prior);
    const copy = letCopies.get(definition) ?? context.instances.getCopy(definition);
    // Deviation from SANY: ThmOrAssumpDefNode#levelCheck assigns each weight to itself, so SANY levels I(x)!T without x, where tla-ts weighs x as for I(x)!D.
    const levels = copy
      ? analyzeInstanced(definition, copy, scope)
      : "statement" in definition
        ? toOperatorLevels(definition.name, [], analyzeStatement(definition.statement))
        : (definition.kind === "Operator" &&
            scope.size === 0 &&
            members === undefined &&
            foreignParams.size === 0 &&
            analyzeConstantOperator(definition)) ||
          analyzeOperator(
            definition.name,
            getFormals(definition),
            getDefinitionBody(definition),
            scope,
            definition,
          );
    const isInSection = sectionBodies.has(definition);
    if (isInSection) sectionBodies.set(definition, levels);
    if (cached === undefined && !isInSection) {
      definitionLevels.set(definition, levels);
      return levels;
    }
    const merged = {
      ...levels,
      level: Math.max(prior.level, levels.level),
      params: new Set([...prior.params, ...levels.params]),
      argParams: new Map([...prior.argParams, ...levels.argParams]),
      maxLevels: levels.maxLevels.map((level, index) => Math.min(level, prior.maxLevels[index])),
      weights: levels.weights.map((weight, index) => Math.max(weight, prior.weights[index])),
      nonLeibniz: new Set([...prior.nonLeibniz, ...levels.nonLeibniz]),
      allParams: new Set([...prior.allParams, ...levels.allParams]),
      nonLeibnizParams: new Set([...prior.nonLeibnizParams, ...levels.nonLeibnizParams]),
      appliedParams: isInSection ? undefined : levels.appliedParams,
    };
    definitionLevels.set(definition, merged);
    return merged;
  };

  const isClosedName = (name: string, bound: string[], scope: Scope) => {
    if (bound.includes(name)) return true;
    const entry = scope.get(name);
    if (entry) return entry.kind === "Formal";
    return (
      context.constants.has(name) ||
      context.variables.has(name) ||
      (!context.getDefinition(name) && CORE_SIGNATURES.has(name))
    );
  };

  const isClosed = (expression: Expression, bound: string[], scope: Scope): boolean => {
    switch (expression.kind) {
      case "Identifier":
        return isClosedName(expression.name, bound, scope);
      case "OperatorReference":
        return isClosedName(expression.operator, bound, scope);
      case "Apply":
        if (!isClosedName(expression.operator, bound, scope)) return false;
        break;
      case "Lambda":
      case "Let":
      case "Selection":
      case "Subexpression":
      case "EnabledVariable":
        return false;
    }
    let isEveryChildClosed = true;
    forEachChild(expression, (child, names) => {
      isEveryChildClosed &&= isClosed(child, [...bound, ...names], scope);
    });
    return isEveryChildClosed;
  };

  const isClosedDefinition = (member: SectionMember) => {
    const definition = member.definition;
    return (
      !("statement" in definition) &&
      !letCopies.has(definition) &&
      !context.instances.getCopy(definition) &&
      isClosed(
        getDefinitionBody(definition),
        getFormals(definition).map((formal) => formal.name),
        member.scope,
      )
    );
  };

  const setSectionAppliedParams = (members: SectionMember[]) => {
    const bindings = new Map<string, (ScopeEntry | undefined)[]>();
    for (const member of members) {
      for (const name of analyzeDefinition(member.definition, member.scope).allParams) {
        const entry = member.scope.get(name);
        const isBound =
          entry === undefined
            ? context.constants.has(name) || context.variables.has(name)
            : entry.kind === "Formal";
        const entries = bindings.get(name);
        if (!isBound || entries?.includes(entry)) continue;
        if (entries) entries.push(entry);
        else bindings.set(name, [entry]);
      }
    }
    for (const member of members) {
      const body = sectionBodies.get(member.definition);
      if (body === undefined) continue;
      const stored = analyzeDefinition(member.definition, member.scope);
      if (isClosedDefinition(member)) {
        definitionLevels.set(member.definition, {
          ...stored,
          appliedParams: new Set(
            body.appliedParams ?? [
              ...body.params,
              ...body.formals
                .filter((_formal, index) => body.weights[index] === 1)
                .map((formal) => formal.name),
            ],
          ),
        });
        continue;
      }
      const appliedParams = new Set(stored.formals.map((formal) => formal.name));
      for (const entry of bindings) {
        const name = entry[0];
        if (entry[1].includes(member.scope.get(name))) appliedParams.add(name);
      }
      definitionLevels.set(member.definition, { ...stored, appliedParams });
    }
  };

  const checkPrimedArguments = (members: SectionMember[]) => {
    for (const member of members) {
      const range = member.definition.location.range;
      if (!member.definition.isRecursive || !range) continue;
      for (const [index, level] of analyzeDefinition(
        member.definition,
        member.scope,
      ).maxLevels.entries()) {
        if (level >= ACTION_LEVEL) continue;
        errors.push({
          location: formatRange(range),
          message: `Argument ${index + 1} of recursive operator ${resolveSynonym(member.definition.name)} is primed`,
        });
      }
    }
  };

  const checkRecursiveSection = (members: SectionMember[]) => {
    if (members.some((member) => sectionBodies.has(member.definition))) return;
    for (const member of members) sectionBodies.set(member.definition, undefined);
    const recursive = members.filter((member) => member.definition.isRecursive);
    for (const member of recursive)
      definitionLevels.set(
        member.definition,
        createPlaceholder(member.definition, ACTION_LEVEL, 1),
      );
    const recheck = (member: SectionMember) => {
      if (member.definition.isRecursive) staleDefinitions.add(member.definition);
      return analyzeDefinition(member.definition, member.scope);
    };
    for (const member of members) {
      recheck(member);
      checkPrimedArguments([member]);
    }
    const firstPass = recursive.map((member) => analyzeDefinition(member.definition, member.scope));
    const level = firstPass.reduce(
      (maximum, levels) => Math.max(maximum, levels.level),
      CONSTANT_LEVEL,
    );
    const getBound = (names: (levels: OperatorLevels) => ReadonlySet<string>) => {
      const seen = new Map<string, Set<ScopeEntry | undefined>>();
      const result: { name: string; entry: ScopeEntry | undefined }[] = [];
      let hasFormal = false;
      for (let index = 0; index < recursive.length; index++) {
        const member = recursive[index];
        const scope = member.scope;
        for (const name of names(firstPass[index])) {
          const entry = scope.get(name);
          let entries = seen.get(name);
          if (entries === undefined) {
            entries = new Set([entry]);
            seen.set(name, entries);
            result.push({ name, entry });
            if (entry?.kind === "Formal") hasFormal = true;
          } else if (!entries.has(entry)) {
            entries.add(entry);
            result.push({ name, entry });
            if (entry?.kind === "Formal") hasFormal = true;
          }
        }
      }
      return { items: result, hasFormal };
    };
    const params = getBound((levels) => levels.params);
    const allParams = getBound((levels) => levels.allParams);
    const sharedPlainParams = !params.hasFormal
      ? new Set(params.items.map((item) => item.name))
      : undefined;
    const sharedPlainAllParams = !allParams.hasFormal
      ? new Set(allParams.items.map((item) => item.name))
      : undefined;
    const getMemberParams = (
      member: SectionMember,
      own: ReadonlySet<string>,
      bound: { items: { name: string; entry: ScopeEntry | undefined }[]; hasFormal: boolean },
      sharedPlain: Set<string> | undefined,
    ) => {
      if (sharedPlain !== undefined) {
        let isSubset = true;
        for (const name of own) {
          if (!sharedPlain.has(name)) {
            isSubset = false;
            break;
          }
        }
        if (isSubset) return sharedPlain;
        const memberParams = new Set(sharedPlain);
        for (const name of own) memberParams.add(name);
        return memberParams;
      }
      const memberParams = new Set(own);
      const items = bound.items;
      for (let index = 0; index < items.length; index++) {
        const param = items[index];
        const local = member.scope.get(param.name);
        memberParams.add(
          param.entry?.kind !== "Formal" ||
            local === param.entry ||
            (local?.kind === "Formal" &&
              local.binder !== undefined &&
              local.binder === param.entry.binder)
            ? param.name
            : getForeignName(param.name, param.entry),
        );
      }
      return memberParams;
    };
    for (const member of members) {
      const levels = analyzeDefinition(member.definition, member.scope);
      definitionLevels.set(member.definition, {
        ...levels,
        level: Math.max(levels.level, level),
        params: getMemberParams(member, levels.params, params, sharedPlainParams),
        allParams: getMemberParams(member, levels.allParams, allParams, sharedPlainAllParams),
      });
      if (member.isRechecked && !member.definition.isRecursive) {
        staleDefinitions.add(member.definition);
      }
    }
    for (const member of members) recheck(member);
    setSectionAppliedParams(members);
  };

  const getOperatorLevels = (name: string) => {
    const resolved = resolve(name, new Map());
    return resolved.kind === "Defined" ? resolved.levels : undefined;
  };

  const analyzer = {
    analyze,
    analyzeDefinition,
    analyzeInstance,
    analyzeOriginal,
    analyzeStatement,
    checkPrimedArguments,
    checkRecursiveSection,
    constants: context.constants,
    getSubstitutes,
    toOperand,
    getOperatorLevels,
    errors,
  };
  return analyzer;
};

export type LevelAnalyzer = ReturnType<typeof createLevelAnalyzer>;

const mergeLevels = (data: LevelData, part: LevelData) => {
  data.level = Math.max(data.level, part.level);
  for (const param of part.params) data.params.add(param);
  mergeConstraints(data, part);
};

const constrainConstants = (data: LevelData, analyzer: LevelAnalyzer) => {
  for (const param of data.params) {
    if (analyzer.constants.has(param)) putConstraint(data.constraints, param, ACTION_LEVEL);
  }
};

const analyzeAssumeProve = (
  assumeProve: AssumeProve,
  scope: Scope,
  analyzer: LevelAnalyzer,
): LevelData => {
  const inner = new Map(scope);
  const parts = assumeProve.assumptions.map((assumption) => {
    if (assumption.kind === "NewSymbol") {
      const set = assumption.set && analyzer.analyze(assumption.set, inner);
      const range = assumption.location.range;
      if (set?.level === TEMPORAL_LEVEL && range) {
        analyzer.errors.push({
          location: formatRange(range),
          message: "Level error:\nTemporal formula used as set.",
        });
      }
      const level = NEW_SYMBOL_LEVELS[assumption.level];
      inner.set(assumption.name, { kind: "Formal", arity: assumption.arity, level });
      return set ?? createData(level);
    }
    return assumption.kind === "AssumeProve"
      ? analyzeAssumeProve(assumption, inner, analyzer)
      : analyzer.analyze(assumption, inner);
  });
  parts.push(analyzer.analyze(assumeProve.conclusion, inner));
  const data = createData();
  for (const part of parts) mergeLevels(data, part);
  const getParams = (getPartParams: (part: LevelData) => ReadonlySet<string>) => {
    const params = new Set(parts.flatMap((part) => [...getPartParams(part)]));
    for (const assumption of assumeProve.assumptions) {
      if (assumption.kind === "NewSymbol") params.delete(assumption.name);
    }
    return params;
  };
  data.allParams = getParams((part) => part.allParams);
  // Deviation from SANY: tla-ts keeps an ASSUME/PROVE's nonLeibnizParams, which AssumeProveNode#levelCheck and NewSymbNode#levelCheck drop, so SANY accepts F(a) == I(a)!T for THEOREM T == ASSUME TRUE PROVE w' = 0 and w <- a.
  data.nonLeibnizParams = getParams((part) => part.nonLeibnizParams);
  if (parts.some(hasAppliedParams)) {
    data.appliedParams = getParams((part) => part.appliedParams ?? part.params);
  }
  constrainConstants(data, analyzer);
  return data;
};

export const analyzeAssumption = (expression: Expression, analyzer: LevelAnalyzer) => {
  const data = createData();
  mergeLevels(data, analyzer.analyze(expression, new Map()));
  // Deviation from SANY: AssumeNode#levelCheck passes its own empty level fields, so it never constrains the constants.
  constrainConstants(data, analyzer);
  return data;
};

const addNewSymbols = (statement: Expression | AssumeProve, scope: Scope) => {
  if (statement.kind !== "AssumeProve") return scope;
  for (const assumption of statement.assumptions) {
    if (assumption.kind !== "NewSymbol") continue;
    const level = NEW_SYMBOL_LEVELS[assumption.level];
    scope.set(assumption.name, { kind: "Formal", arity: assumption.arity, level });
  }
  return scope;
};

export const createProofChecker = (
  analyzer: LevelAnalyzer,
  instances: InstanceLevels,
  instancer: string,
) => {
  const getData = (expressions: Expression[], scope: Scope) => {
    const data = createData();
    for (const expression of expressions) mergeLevels(data, analyzer.analyze(expression, scope));
    return data;
  };
  const getStepData = (step: ProofStep, scope: Scope) => {
    const body = step.body;
    if (body.kind === "Have" || body.kind === "Case") return getData([body.expression], scope);
    if (body.kind === "Witness") {
      const data = getData(body.expressions, scope);
      for (const param of data.params) putConstraint(data.constraints, param, ACTION_LEVEL);
      return data;
    }
    if (body.kind === "Take")
      return getData(
        body.bounds.map((bound) => bound.set),
        scope,
      );
    if (body.kind === "Pick") {
      return getData([body.body, ...body.bounds.map((bound) => bound.set)], scope);
    }
    if (body.kind !== "Assert") return createData();
    return body.statement.kind === "AssumeProve"
      ? analyzeAssumeProve(body.statement, scope, analyzer)
      : getData([body.statement], scope);
  };
  const getFactData = (facts: Fact[], scope: Scope) =>
    getData(
      facts.flatMap((fact) => (fact.kind === "ModuleFact" ? [] : [fact])),
      scope,
    );
  const stepLevels = new Map<ProofStep, number>();
  // Deviation from SANY: SANY reads a LabelNode's unset level field here, so it skips the proof of a labeled temporal goal.
  const checkTemporalGoal = (proof: Proof | undefined): SanyError[] =>
    proof?.kind !== "Steps"
      ? []
      : proof.steps.flatMap((step) => {
          const location = formatRange(step.statement);
          const isConstant = stepLevels.get(step) === CONSTANT_LEVEL;
          if (
            step.body.kind === "Have" ||
            step.body.kind === "Take" ||
            step.body.kind === "Witness"
          ) {
            return isConstant
              ? []
              : [{ location, message: "Non-constant TAKE, WITNESS, or HAVE for temporal goal." }];
          }
          if (step.body.kind === "Case") {
            return [
              ...(isConstant
                ? []
                : [{ location, message: "Non-constant CASE for temporal goal." }]),
              ...checkTemporalGoal(step.proof),
            ];
          }
          return step.body.kind === "Qed" ? checkTemporalGoal(step.proof) : [];
        });
  const checkProof = (proof: Proof | undefined, scope: Scope, data?: LevelData): SanyError[] => {
    const merge = (part: LevelData) => {
      if (data) mergeLevels(data, part);
    };
    if (proof?.kind === "By") {
      merge(getFactData(proof.facts, scope));
      return analyzer.errors.splice(0);
    }
    if (proof?.kind !== "Steps") return [];
    const inner = new Map(scope);
    const checkInstance = (instance: Instance) => {
      for (const substitution of instance.substitutions)
        analyzer.toOperand(substitution.expression, inner);
      const errors = [
        ...analyzer.errors.splice(0),
        ...instances.checkInstantiation(instance, instancer, inner),
      ];
      const substitutes = data && instances.getSubstitutes(instance);
      if (substitutes) {
        merge(
          analyzer.analyzeInstance(substitutes, instances.getModuleLevels(instance.module), inner),
        );
        analyzer.errors.splice(0);
      }
      return errors;
    };
    // SANY's NonLeafProofNode#levelCheck checks the instances of a proof's definitions after its steps.
    const definedInstances: Instance[] = [];
    const errors = proof.steps.flatMap((step) => {
      const body = step.body;
      if (body.kind === "Use" || body.kind === "Hide") merge(getFactData(body.facts, inner));
      if (body.kind === "Instance") addInstanceDefinitions(instances, body, inner);
      if (body.kind === "Define") {
        for (const definition of body.definitions) {
          if (definition.kind === "Instance") {
            definedInstances.push(definition);
            addInstanceDefinitions(instances, definition, inner);
            continue;
          }
          inner.set(definition.name, { kind: "Let", definition, scope: inner });
          merge(analyzer.analyzeDefinition(definition, inner));
        }
      }
      const stepData = getStepData(step, inner);
      merge(stepData);
      stepLevels.set(step, stepData.level);
      const isTemporal = stepData.level === TEMPORAL_LEVEL;
      const pickErrors =
        body.kind === "Pick" && body.bounds.length > 0 && isTemporal
          ? body.bounds
              .filter((bound) => analyzer.analyze(bound.set, inner).level !== 0)
              .flatMap((bound) =>
                bound.set.location.range
                  ? [
                      {
                        location: formatRange(bound.set.location.range),
                        message: "Non-constant bound of temporal PICK.",
                      },
                    ]
                  : [],
              )
          : [];
      const isSuffices = body.kind === "Assert" && body.isSuffices;
      const stepErrors = [
        ...analyzer.errors.splice(0),
        ...(body.kind === "Instance" ? checkInstance(body) : []),
        ...checkProof(
          step.proof,
          body.kind === "Assert" && !isSuffices
            ? addNewSymbols(body.statement, new Map(inner))
            : inner,
          data,
        ),
        ...pickErrors,
        ...(step.proof?.kind === "Steps" && isTemporal ? checkTemporalGoal(step.proof) : []),
      ];
      if (isSuffices) addNewSymbols(body.statement, inner);
      return stepErrors;
    });
    return [...errors, ...definedInstances.flatMap(checkInstance)];
  };
  const checkTheoremProof = (theorem: Theorem, data?: LevelData) =>
    checkProof(theorem.proof, addNewSymbols(theorem.statement, new Map()), data);
  return {
    checkTemporalGoal,
    checkTheoremProof,
    getFactData,
    analyzeTheorem: (theorem: Theorem) => {
      const data = createData();
      mergeLevels(data, analyzer.analyzeStatement(theorem.statement));
      checkTheoremProof(theorem, data);
      return data;
    },
  };
};

export const addRecursiveSections = (
  module: Module,
  recursiveSections: WeakMap<Definition, SectionMember[]>,
  getInstanceSymbols: (instance: Instance) => Definition[],
) => {
  const lazyMeta = getLazyDefinitionList(module.definitions);
  const sections = getRecursiveSections(
    new Map(),
    module.units,
    module.hasRecursiveLet,
    getInstanceSymbols,
    lazyMeta,
    module.definitions,
  );
  for (const section of sections)
    for (const member of section.members) recursiveSections.set(member.definition, section.members);
  return sections;
};

export const checkModuleLevels = (
  module: Module,
  sections: RecursiveSection[],
  context: LevelContext,
  instances: InstanceLevelCheck[],
  warnings: SanyError[],
  resolvedLevels: ReadonlyMap<Definition, OperatorLevels | undefined> | undefined,
) => {
  const analyzer = createLevelAnalyzer(context);
  const proofs = createProofChecker(analyzer, context.instances, module.name);
  const getStatementLevel = (statement: Expression | AssumeProve) =>
    analyzer.analyzeStatement(statement).level;
  const statements = [
    ...module.theorems,
    ...module.assumptions.map((assumption) => ({
      ...assumption,
      statement: assumption.expression,
    })),
  ];
  const statementBodies = new Set(statements.map((statement) => statement.statement));
  const levels: (OperatorLevels | undefined)[] = module.definitions.map(() => undefined);
  const createCheck = (location: SourceLocation, run: () => void) => ({
    location,
    check: (reported: SanyError[]) => {
      run();
      reported.push(...analyzer.errors.splice(0));
    },
  });
  const getSubstitutesChecks = (substitutesCheck: InstanceLevelCheck["substitutesCheck"]) =>
    instances
      .filter((instance) => instance.substitutesCheck === substitutesCheck)
      .map((instance) =>
        createCheck(instance.location, () =>
          analyzer.getSubstitutes(instance.substitutes, new Map()),
        ),
      );
  return {
    module,
    levels,
    sections: sections.map((section) =>
      createCheck(section.location, () => analyzer.checkRecursiveSection(section.members)),
    ),
    check: (isInner: boolean) =>
      [
        (isInner ? sections : []).map((section) =>
          createCheck(section.location, () => analyzer.checkPrimedArguments(section.members)),
        ),
        [
          ...module.definitions.flatMap((definition, position) =>
            definition.name.includes("!") ||
            (getBuiltBody(definition) !== undefined && statementBodies.has(definition.body))
              ? []
              : [
                  createCheck(definition.location, () => {
                    levels[position] =
                      resolvedLevels?.get(definition) ??
                      analyzer.analyzeDefinition(definition, new Map());
                  }),
                ],
          ),
          ...getSubstitutesChecks("Definition"),
        ],
        [
          ...statements
            .filter((statement) => statement.name !== undefined)
            .map((statement) =>
              createCheck(statement.location, () => getStatementLevel(statement.statement)),
            ),
          ...getSubstitutesChecks("Theorem"),
        ],
        [
          ...module.assumptions.map((assumption) => ({
            location: assumption.location,
            check: (reported: SanyError[]) => {
              const level = getStatementLevel(assumption.expression);
              reported.push(...analyzer.errors.splice(0));
              const range = assumption.location.range;
              if (level !== CONSTANT_LEVEL && range) {
                reported.push({
                  location: formatRange(range),
                  message: `Level error: assumptions must be level 0 (Constant), \nbut this one has level ${level}.`,
                });
              }
            },
          })),
          ...module.theorems.map((theorem) => ({
            location: theorem.location,
            check: (reported: SanyError[]) => {
              const level = getStatementLevel(theorem.statement);
              reported.push(
                ...analyzer.errors.splice(0),
                ...proofs.checkTheoremProof(theorem),
                ...(level === TEMPORAL_LEVEL ? proofs.checkTemporalGoal(theorem.proof) : []),
              );
            },
          })),
          ...module.uses.map((use) =>
            createCheck(use.location, () => proofs.getFactData(use.facts, new Map())),
          ),
          ...instances.map((instance) => ({
            location: instance.location,
            check: (reported: SanyError[]) => {
              if (instance.substitutesCheck === "Instance") {
                analyzer.getSubstitutes(instance.substitutes, new Map());
              }
              reported.push(...analyzer.errors.splice(0), ...instance.check());
            },
          })),
        ],
      ].flatMap((units) => collectSemanticErrors(units, warnings)),
  };
};
