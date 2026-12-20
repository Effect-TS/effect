import {
  getChildren,
  hasSameSetAsPrevious,
  isAssumeProve,
  isLocallyResolved,
  isRecursiveConstruction,
  type Definition,
  type Expression,
  type OperatorDefinition,
} from "./ast";
import { generateLoop } from "./codegen";
import { isNonconstantOperator } from "./dependencies";
import {
  isStackOverflow,
  TlaAssertionError,
  TlaError,
  TlaEvaluationError,
  TlaNativeDifferenceError,
} from "./errors";
import {
  createCaseConditionError,
  createCaseExhaustedError,
  createCompiledThunk,
  createConditionError,
  createJunctionError,
  createNoChoiceError,
  expectBooleanBody,
  expectFilterPredicate,
  expectFunction,
  expectImplication,
  findGlobalName,
  getChoiceElements,
  getDeferredValue,
  getStartupValue,
  getOperatorCode,
  getDomainOperator,
  getFieldSelector,
  getMissingArgumentDescriber,
  getQuantifierElements,
  getSortedFields,
  getSubsetOperator,
  hasDuplicateFields,
  isArgumentBinding,
  isEquivalent,
  isUniformPredicate,
  negate,
  readBinding,
  resolveGlobalOperator,
  type ArgumentBinding,
  type Builtin,
  type Closure,
  type Context,
  type Environment,
  type OperatorCode,
  type StrictArgument,
} from "./evaluate";
import {
  addBoundedElement,
  applyFunction,
  createEnumeratedSet,
  createNormalizedSet,
  createRecord,
  createSortedFunction,
  createSortedRecord,
  createTuple,
  createWrittenRecord,
  findDomainPosition,
  getFieldSlots,
  getFunctionDomain,
  getLazySubsetAt,
  getLazySubsetCount,
  getRecordShape,
  getSortedFiniteElements,
  getValueHash,
  hasShapedNames,
  isElementOf,
  isInterchangeableValue,
  isReducibleSet,
  isTlcInteger,
  updateFunction,
  valuesEqual,
  type Value,
  type OperatorValue,
} from "./values";

type Thunk = () => Value;

type NativeFunction = (...args: (Value | Thunk)[]) => Value;

interface Slot {
  call: NativeFunction;
}

interface NativeOperator {
  closure: Closure;
  strict: boolean[];
  slot: Slot;
  native: NativeFunction | null | undefined;
}

interface Registry {
  environment: Environment;
  operators: Map<Expression, NativeOperator>;
  strictness: Map<Expression, boolean[]>;
  readers: Map<Expression, Set<Closure>>;
  pending: Closure[];
  queued: Set<Expression>;
  rounds: Map<Expression, number>;
  isAnalyzing: boolean;
  context: Context | undefined;
  calls: number;
  interpretedDepth: number;
  shapeChecked: WeakSet<object>;
}

type Binding =
  | { kind: "Value"; code: string }
  | { kind: "Thunk"; code: string }
  | { kind: "Operator"; code: string; strict: boolean[] | undefined; arity: number };

type Scope = ReadonlyMap<string, Binding>;

interface Unit {
  registry: Registry;
  references: unknown[];
  counter: number;
  inlined: number;
}

const MAX_INLINED = 8;

interface Block {
  locals: string[];
}

class Unsupported extends Error {}

const NATIVE_MODE = globalThis.process?.env.TLA_TS_NATIVE;

const createRegistry = (environment: Environment): Registry => ({
  environment,
  operators: new Map(),
  strictness: new Map(),
  readers: new Map(),
  pending: [],
  queued: new Set(),
  rounds: new Map(),
  isAnalyzing: false,
  context: undefined,
  calls: 0,
  interpretedDepth: 0,
  shapeChecked: new WeakSet(),
});

const isNativeEnvironment = (environment: Environment) =>
  NATIVE_MODE !== "off" &&
  environment.runtimeModules.size > 0 &&
  environment.callStack === undefined &&
  environment.coverage === undefined;

const isRuntimeOperator = (closure: Closure, environment: Environment) =>
  closure.scope === undefined &&
  closure.site === undefined &&
  closure.params.every((param) => param.arity === 0) &&
  environment.runtimeModules.has(closure.body.location.range?.module ?? "") &&
  !environment.bodyValues.has(closure.body) &&
  !environment.boundSubstitutions.lets.has(closure.body) &&
  !isNonconstantOperator(closure, environment);

interface Strictness {
  registry: Registry;
  budget: { remaining: number } | undefined;
  owner: Closure | undefined;
  names: StrictNames | undefined;
}

interface StrictNames {
  name: string;
  value: StrictName;
  parent: StrictNames | undefined;
}

const lookupName = (names: StrictNames | undefined, name: string) => {
  for (let node = names; node !== undefined; node = node.parent) {
    if (node.name === name) return node.value;
  }
  return undefined;
};

type StrictName =
  | { kind: "Parameter" }
  | { kind: "Definition"; reads: () => ReadonlySet<string> }
  | { kind: "Operator"; strict: () => boolean[] }
  | { kind: "Other" };

const NO_READS: ReadonlySet<string> = new Set();

const union = (left: ReadonlySet<string>, right: ReadonlySet<string>) => {
  if (right.size === 0) return left;
  if (left.size === 0) return right;
  const result = new Set(left);
  for (const name of right) result.add(name);
  return result;
};

const intersect = (left: ReadonlySet<string>, right: ReadonlySet<string>) => {
  if (left.size === 0 || right.size === 0) return NO_READS;
  const result = new Set<string>();
  for (const name of left) if (right.has(name)) result.add(name);
  return result;
};

const withNames = (strictness: Strictness, names: [string, StrictName][]): Strictness => ({
  registry: strictness.registry,
  budget: strictness.budget,
  owner: strictness.owner,
  names: names.reduce<StrictNames | undefined>(
    (parent, entry) => ({ name: entry[0], value: entry[1], parent }),
    strictness.names,
  ),
});

const OTHER: StrictName = { kind: "Other" };

const getLocalStrictness = (
  strictness: Strictness,
  definition: OperatorDefinition,
): (() => boolean[]) => {
  let strict: boolean[] | undefined;
  return () => {
    if (strict !== undefined) return strict;
    strict = definition.params.map(() => true);
    const self: StrictName = { kind: "Operator", strict: () => strict ?? [] };
    for (;;) {
      const reads = getReads(
        withNames(strictness, [
          [definition.name, self],
          ...definition.params.map((param): [string, StrictName] => [
            param.name,
            { kind: "Parameter" },
          ]),
        ]),
        definition.body,
      );
      const next = definition.params.map((param) => reads.has(param.name));
      if (next.every((isStrict, index) => isStrict === strict?.[index])) return strict;
      strict = next;
    }
  };
};

const getLetNames = (strictness: Strictness, definitions: Definition[]) => {
  let scope = strictness;
  for (const definition of definitions) {
    if (definition.kind === "Operator" && definition.params.length > 0) {
      const strict = getLocalStrictness(scope, definition);
      scope = withNames(scope, [[definition.name, { kind: "Operator", strict }]]);
    } else if (definition.kind === "Operator") {
      const inner = scope;
      let reads: ReadonlySet<string> | undefined;
      scope = withNames(scope, [
        [
          definition.name,
          { kind: "Definition", reads: () => (reads ??= getReads(inner, definition.body)) },
        ],
      ]);
    } else {
      scope = withNames(scope, [[definition.name, OTHER]]);
    }
  }
  return scope;
};

const getStrictReads = (
  strictness: Strictness,
  args: Expression[],
  strict: readonly boolean[],
): ReadonlySet<string> => {
  let result = NO_READS;
  for (let index = 0; index < args.length; index++) {
    if (strict[index]) result = union(result, getReads(strictness, args[index]));
  }
  return result;
};

const getEagerReads = (strictness: Strictness, expressions: Expression[]): ReadonlySet<string> => {
  let result = NO_READS;
  for (let index = 0; index < expressions.length; index++) {
    if (expressions[index].kind !== "Lambda") {
      result = union(result, getReads(strictness, expressions[index]));
    }
  }
  return result;
};

const getBranchReads = (
  strictness: Strictness,
  condition: ReadonlySet<string>,
  branches: Expression[],
): ReadonlySet<string> => {
  let common: ReadonlySet<string> | undefined;
  for (let index = 0; index < branches.length; index++) {
    if (common !== undefined && common.isSubsetOf(condition)) return condition;
    const branchReads = getReads(strictness, branches[index]);
    common = common === undefined ? branchReads : intersect(common, branchReads);
  }
  return union(condition, common ?? NO_READS);
};

const getReads = (strictness: Strictness, expression: Expression): ReadonlySet<string> => {
  const budget = strictness.budget;
  if (budget !== undefined && --budget.remaining < 0) return NO_READS;
  switch (expression.kind) {
    case "Identifier": {
      const name = isLocallyResolved(expression)
        ? lookupName(strictness.names, expression.name)
        : undefined;
      if (name?.kind === "Parameter") return new Set([expression.name]);
      if (name?.kind === "Definition") return name.reads();
      return NO_READS;
    }
    case "Apply": {
      const args = expression.args;
      if (expression.operator === "=>" || expression.operator === "~") {
        return getReads(strictness, args[0]);
      }
      if (isLocallyResolved(expression)) {
        const name = lookupName(strictness.names, expression.operator);
        if (name?.kind === "Operator") return getStrictReads(strictness, args, name.strict());
        return getEagerReads(strictness, args);
      }
      const operator = resolveGlobalOperator(expression.operator, strictness.registry.environment);
      if (operator?.kind === "Closure") {
        if (operator.params.some((param) => param.arity > 0)) return NO_READS;
        return getStrictReads(strictness, args, readStrictness(strictness, operator));
      }
      if (operator?.kind === "Builtin" && !operator.isLazy) return getEagerReads(strictness, args);
      const replaced = strictness.registry.environment.replacedDefinitions.get(expression.operator);
      if (operator?.kind === "Builtin" && replaced !== undefined) {
        const closure = getReplacedClosure(replaced);
        if (closure === undefined) return NO_READS;
        return getStrictReads(strictness, args, readStrictness(strictness, closure));
      }
      return NO_READS;
    }
    case "And":
    case "Or":
      return getReads(strictness, expression.operands[0]);
    case "If":
      return getBranchReads(strictness, getReads(strictness, expression.condition), [
        expression.consequent,
        expression.alternative,
      ]);
    case "Case": {
      const first = expression.arms[0];
      const bodies = expression.arms.map((arm) => arm.body);
      if (expression.other !== undefined) bodies.push(expression.other);
      return getBranchReads(
        strictness,
        first === undefined ? NO_READS : getReads(strictness, first.condition),
        bodies,
      );
    }
    case "Let":
      return getReads(getLetNames(strictness, expression.definitions), expression.body);
    case "Forall":
    case "Exists":
    case "SetMap":
    case "FunctionConstruction":
      return getReads(strictness, expression.bounds[0].set);
    case "Choose":
      return expression.set === undefined ? NO_READS : getReads(strictness, expression.set);
    case "SetFilter":
      return getReads(strictness, expression.bound.set);
    case "SetEnumeration":
    case "Tuple":
      return getAllReads(strictness, expression.elements);
    case "Record": {
      let result = NO_READS;
      for (const field of expression.fields) {
        result = union(result, getReads(strictness, field.value));
      }
      return result;
    }
    case "Except":
      return getReads(strictness, expression.function);
    case "FunctionApplication":
      return union(
        getReads(strictness, expression.function),
        getAllReads(strictness, expression.args),
      );
    case "FieldAccess":
      return getReads(strictness, expression.record);
    case "Label":
      return getReads(strictness, expression.body);
    case "Selection":
      return getReads(strictness, expression.expression);
    default:
      return NO_READS;
  }
};

const getAllReads = (strictness: Strictness, expressions: Expression[]): ReadonlySet<string> => {
  let result = NO_READS;
  for (let index = 0; index < expressions.length; index++) {
    result = union(result, getReads(strictness, expressions[index]));
  }
  return result;
};

const getReplacedClosure = (definition: Definition): Closure | undefined =>
  definition.kind === "Operator" && definition.params.every((param) => param.arity === 0)
    ? {
        kind: "Closure",
        name: definition.name,
        params: definition.params,
        body: definition.body,
        scope: undefined,
        site: undefined,
      }
    : undefined;

const findStrictness = (registry: Registry, closure: Closure) => {
  const reads = getReads(
    {
      registry,
      budget: undefined,
      owner: closure,
      names: closure.params.reduce<StrictNames | undefined>(
        (parent, param) => ({ name: param.name, value: { kind: "Parameter" }, parent }),
        undefined,
      ),
    },
    closure.body,
  );
  return closure.params.map((param) => reads.has(param.name));
};

const readStrictness = (strictness: Strictness, closure: Closure) => {
  const owner = strictness.owner;
  if (owner !== undefined) {
    const readers = strictness.registry.readers.get(closure.body);
    if (readers === undefined) strictness.registry.readers.set(closure.body, new Set([owner]));
    else readers.add(owner);
  }
  return getStrictness(strictness.registry, closure);
};

const MAX_ANALYZED_SIZE = 20_000;

const MAX_ANALYSIS_ROUNDS = 4;

const isBeyondSize = (expression: Expression, limit: number) => {
  let count = 0;
  const visit = (node: Expression): boolean => {
    if (++count > limit) return true;
    return getChildren(node).some(visit);
  };
  return visit(expression);
};

const getStrictness = (registry: Registry, closure: Closure): boolean[] => {
  const known = registry.strictness.get(closure.body);
  if (known !== undefined) return known;
  if (isBeyondSize(closure.body, MAX_ANALYZED_SIZE)) {
    const none = closure.params.map(() => false);
    registry.strictness.set(closure.body, none);
    return none;
  }
  const optimistic = closure.params.map(() => true);
  registry.strictness.set(closure.body, optimistic);
  registry.pending.push(closure);
  registry.queued.add(closure.body);
  if (registry.isAnalyzing) return optimistic;
  registry.isAnalyzing = true;
  try {
    for (let head = 0; head < registry.pending.length; head++) {
      const next = registry.pending[head];
      registry.queued.delete(next.body);
      const previous = registry.strictness.get(next.body) ?? [];
      const turns = (registry.rounds.get(next.body) ?? 0) + 1;
      registry.rounds.set(next.body, turns);
      const found =
        turns > MAX_ANALYSIS_ROUNDS ? next.params.map(() => false) : findStrictness(registry, next);
      if (found.some((isStrict, index) => isStrict !== previous[index])) {
        registry.strictness.set(next.body, found);
        for (const reader of registry.readers.get(next.body) ?? []) {
          if (registry.queued.has(reader.body)) continue;
          registry.queued.add(reader.body);
          registry.pending.push(reader);
        }
      }
    }
  } finally {
    registry.pending = [];
    registry.queued.clear();
    registry.isAnalyzing = false;
  }
  return registry.strictness.get(closure.body) ?? [];
};

const addReference = (unit: Unit, value: unknown) => {
  unit.references.push(value);
  return `X[${unit.references.length - 1}]`;
};

const createLocal = (unit: Unit, block: Block) => {
  const name = `l${unit.counter++}`;
  block.locals.push(name);
  return name;
};

const createName = (unit: Unit) => `n${unit.counter++}`;

const readBindingCode = (binding: Binding) => {
  if (binding.kind === "Operator") throw new Unsupported("an operator as a value");
  return binding.kind === "Value" ? binding.code : `${binding.code}()`;
};

const compileThunk = (unit: Unit, scope: Scope, expression: Expression): string => {
  if (expression.kind === "Identifier" && isLocallyResolved(expression)) {
    const binding = scope.get(expression.name);
    if (binding?.kind === "Thunk") return binding.code;
    if (binding?.kind === "Value") return `() => ${binding.code}`;
  }
  const block: Block = { locals: [] };
  const code = compileExpression(unit, block, scope, expression);
  const constant = getConstant(unit, code);
  return constant === undefined
    ? `H.lazy(() => {${declare(block)} return ${code}; })`
    : addReference(unit, () => constant);
};

const getConstant = (unit: Unit, code: string): unknown => {
  const reference = /^X\[(\d+)\]$/.exec(code);
  if (reference !== null) return unit.references[Number(reference[1])];
  if (/^-?\d+$/.test(code)) return Number(code);
  return /^"(?:[^"\\]|\\.)*"$/.test(code) ? JSON.parse(code) : undefined;
};

const declare = (block: Block) =>
  block.locals.length === 0 ? "" : ` let ${block.locals.join(", ")};`;

const compileArguments = (
  unit: Unit,
  block: Block,
  scope: Scope,
  args: Expression[],
  strict: boolean[],
) =>
  args.map((argument, index) =>
    strict[index]
      ? compileExpression(unit, block, scope, argument)
      : compileThunk(unit, scope, argument),
  );

const getOperatorArgumentName = (argument: Expression) => {
  if (argument.kind === "OperatorReference") return argument.operator;
  if (argument.kind === "Identifier") return argument.name;
  throw new Unsupported("an operator argument of this form");
};

const compileOperatorArgument = (
  unit: Unit,
  scope: Scope,
  argument: Expression,
  arity: number,
): string => {
  const environment = unit.registry.environment;
  const params = Array.from({ length: arity }, () => createName(unit));
  if (argument.kind === "Lambda") {
    if (argument.params.length !== arity) throw new Unsupported("a LAMBDA of another arity");
    const inner = new Map(scope);
    for (const [index, param] of argument.params.entries()) {
      inner.set(param, { kind: "Value", code: params[index] });
    }
    const block: Block = { locals: [] };
    const body = compileExpression(unit, block, inner, argument.body);
    return `((${params.join(", ")}) => {${declare(block)} return ${body}; })`;
  }
  const name = getOperatorArgumentName(argument);
  const local = isLocallyResolved(argument) ? scope.get(name) : undefined;
  if (local?.kind === "Operator") {
    if (local.strict === undefined) return local.code;
    const strict = local.strict;
    return `((${params.join(", ")}) => ${local.code}(${params.map((param, index) => (strict[index] ? param : `() => ${param}`)).join(", ")}))`;
  }
  if (local !== undefined) throw new Unsupported("a value as an operator");
  const operator = resolveGlobalOperator(name, environment);
  if (operator?.kind === "Closure") {
    if (operator.params.length !== arity || operator.params.some((param) => param.arity > 0)) {
      throw new Unsupported("an operator argument of another arity");
    }
    const callee = getNativeOperator(unit.registry, operator);
    const slot = addReference(unit, callee.slot);
    return `((${params.join(", ")}) => ${slot}.call(${params.map((param, index) => (callee.strict[index] ? param : `() => ${param}`)).join(", ")}))`;
  }
  if (operator?.kind === "Builtin" && !operator.isLazy && operator.arity === arity) {
    const builtin = addReference(unit, operator);
    return `((${params.join(", ")}) => ${builtin}.evaluate([${params.join(", ")}], R.context))`;
  }
  throw new Unsupported(`the operator argument ${name}`);
};

const getOperatorArity = (scope: Scope, argument: Expression, environment: Environment) => {
  if (argument.kind === "Lambda") return argument.params.length;
  const name = getOperatorArgumentName(argument);
  const local = isLocallyResolved(argument) ? scope.get(name) : undefined;
  if (local?.kind === "Operator") return local.arity;
  const operator = local === undefined ? resolveGlobalOperator(name, environment) : undefined;
  if (operator?.kind === "Closure") return operator.params.length;
  if (operator?.kind === "Builtin") return operator.arity;
  throw new Unsupported(`the operator argument ${name}`);
};

const compileBuiltinCall = (
  unit: Unit,
  block: Block,
  scope: Scope,
  builtin: Builtin,
  expression: Expression & { kind: "Apply" },
): string => {
  const environment = unit.registry.environment;
  const args = expression.args;
  if (builtin.name === "DOMAIN") {
    const domain = addReference(unit, getDomainOperator(expression));
    return `${domain}(${compileExpression(unit, block, scope, args[0])})`;
  }
  if (builtin.name === "TLCEval" && args.length === 1) {
    return compileExpression(unit, block, scope, args[0]);
  }
  if (builtin.name === "\\subseteq" && builtin.evaluateBinary !== undefined && args.length === 2) {
    const subset = addReference(unit, getSubsetOperator(expression, builtin.evaluateBinary));
    return `${subset}(${compileExpression(unit, block, scope, args[0])}, ${compileExpression(unit, block, scope, args[1])})`;
  }
  if (builtin.isLazy) {
    const replaced = environment.replacedDefinitions.get(expression.operator);
    const closure = replaced === undefined ? undefined : getReplacedClosure(replaced);
    if (closure === undefined) throw new Unsupported(`the lazy builtin ${builtin.name}`);
    const callee = getNativeOperator(unit.registry, closure);
    if (builtin.evaluateValues !== undefined) {
      const values = args.map(() => createLocal(unit, block));
      const assigned = args.map(
        (argument, index) =>
          `${values[index]} = ${compileExpression(unit, block, scope, argument)}`,
      );
      const replacedCall = `${addReference(unit, callee.slot)}.call(${values.map((value, index) => (callee.strict[index] ? value : `() => ${value}`)).join(", ")})`;
      return `(${assigned.join(", ")}, ${addReference(unit, builtin)}.evaluateValues([${values.join(", ")}], R.context) ?? ${replacedCall})`;
    }
    if (builtin.kept === undefined || args.length !== 2) {
      return `${addReference(unit, callee.slot)}.call(${compileArguments(unit, block, scope, args, callee.strict).join(", ")})`;
    }
    const kept = addReference(unit, builtin.kept);
    const first = createLocal(unit, block);
    const strictCall = `${addReference(unit, callee.slot)}.call(${callee.strict[0] ? first : `() => ${first}`}, ${callee.strict[1] ? compileExpression(unit, block, scope, args[1]) : compileThunk(unit, scope, args[1])})`;
    return `(${first} = ${compileExpression(unit, block, scope, args[0])}, ${kept}.accepts(${first}) ? ${kept}.evaluate(${first}, ${compileExpression(unit, block, scope, args[1])}, R.context) : ${strictCall})`;
  }
  const isValueArgument = (argument: Expression) => {
    if (argument.kind === "Lambda" || argument.kind === "OperatorReference") return false;
    if (argument.kind !== "Identifier") return true;
    if (isLocallyResolved(argument)) return scope.get(argument.name)?.kind !== "Operator";
    const operator = resolveGlobalOperator(argument.name, environment);
    return (
      operator === undefined ||
      (operator.kind === "Closure" ? operator.params.length : operator.arity) === 0
    );
  };
  const strings =
    (builtin.name === "\\in" || builtin.name === "\\notin") &&
    args.length === 2 &&
    args[1].kind === "SetEnumeration" &&
    args[1].elements.every((element) => element.kind === "String")
      ? args[1].elements.map((element) => (element.kind === "String" ? element.value : ""))
      : undefined;
  if (strings !== undefined && isValueArgument(args[0])) {
    return `H.inStrings(${compileExpression(unit, block, scope, args[0])}, ${addReference(unit, strings)}, ${builtin.name === "\\notin"})`;
  }
  const reference = addReference(unit, builtin);
  const domain = args[1];
  if (
    (builtin.name === "\\in" || builtin.name === "\\notin") &&
    args.length === 2 &&
    domain.kind === "Apply" &&
    domain.args.length === 1 &&
    !isLocallyResolved(domain) &&
    resolveGlobalOperator(domain.operator, environment)?.name === "DOMAIN" &&
    isValueArgument(args[0]) &&
    isValueArgument(domain.args[0])
  ) {
    return `H.inDomain(${compileExpression(unit, block, scope, args[0])}, ${compileExpression(unit, block, scope, domain.args[0])}, ${addReference(unit, getDomainOperator(domain))}, ${reference}, ${builtin.name === "\\notin"})`;
  }
  if (args.every(isValueArgument)) {
    const values = args.map((argument) => compileExpression(unit, block, scope, argument));
    if (builtin.evaluateUnary !== undefined && values.length === 1) {
      return `${reference}.evaluateUnary(${values[0]})`;
    }
    if (builtin.evaluateBinary !== undefined && values.length === 2) {
      return `${reference}.evaluateBinary(${values[0]}, ${values[1]})`;
    }
    return `${reference}.evaluate([${values.join(", ")}], R.context)`;
  }
  const values = args.map((argument) => {
    if (isValueArgument(argument)) return compileExpression(unit, block, scope, argument);
    const arity = getOperatorArity(scope, argument, environment);
    return `H.operatorValue(${compileOperatorArgument(unit, scope, argument, arity)}, ${arity})`;
  });
  return `${reference}.evaluate([${values.join(", ")}], R.context)`;
};

const compileApply = (
  unit: Unit,
  block: Block,
  scope: Scope,
  expression: Expression & { kind: "Apply" },
): string => {
  const args = expression.args;
  const compile = (node: Expression) => compileExpression(unit, block, scope, node);
  if (isAssumeProve(expression)) throw new Unsupported("an ASSUME/PROVE");
  const node = () => addReference(unit, expression);
  if (expression.operator === "=>") {
    return `(H.implication(${compile(args[0])}, ${node()}, "P") ? H.implication(${compile(args[1])}, ${node()}, "Q") : true)`;
  }
  if (expression.operator === "~" && args.length === 1) {
    return `H.negate(${compile(args[0])}, ${node()})`;
  }
  if (expression.operator === "<=>") {
    return `H.equivalent(${compile(args[0])}, ${compile(args[1])}, ${node()})`;
  }
  if (isLocallyResolved(expression)) {
    const binding = scope.get(expression.operator);
    if (binding?.kind !== "Operator") throw new Unsupported("a call of a value");
    if (binding.arity !== args.length) throw new Unsupported("a call of another arity");
    const strict = binding.strict;
    const values =
      strict === undefined ? args.map(compile) : compileArguments(unit, block, scope, args, strict);
    return `${binding.code}(${values.join(", ")})`;
  }
  const environment = unit.registry.environment;
  const operator = resolveGlobalOperator(expression.operator, environment);
  if (operator?.kind === "Closure") {
    if (operator.params.length !== args.length) throw new Unsupported("a call of another arity");
    if (operator.params.some((param) => param.arity > 0)) {
      return compileInlineCall(unit, block, scope, operator, args);
    }
    const callee = getNativeOperator(unit.registry, operator);
    return `${addReference(unit, callee.slot)}.call(${compileArguments(unit, block, scope, args, callee.strict).join(", ")})`;
  }
  if (operator?.kind === "Builtin")
    return compileBuiltinCall(unit, block, scope, operator, expression);
  throw new Unsupported(`the operator ${expression.operator}`);
};

const compileInlineCall = (
  unit: Unit,
  block: Block,
  scope: Scope,
  closure: Closure,
  args: Expression[],
): string => {
  if (isRecursiveBody(closure) || unit.inlined >= MAX_INLINED) {
    throw new Unsupported("a recursive operator with operator parameters");
  }
  const inner = new Map<string, Binding>();
  const bindings = closure.params.map((param, index) => {
    const code = createLocal(unit, block);
    if (param.arity > 0) {
      inner.set(param.name, { kind: "Operator", code, strict: undefined, arity: param.arity });
      return `${code} = ${compileOperatorArgument(unit, scope, args[index], param.arity)}`;
    }
    inner.set(param.name, { kind: "Thunk", code });
    return `${code} = ${compileThunk(unit, scope, args[index])}`;
  });
  unit.inlined++;
  try {
    return `(${[...bindings, compileExpression(unit, block, inner, closure.body)].join(", ")})`;
  } finally {
    unit.inlined--;
  }
};

const isRecursiveBody = (closure: Closure) => {
  const visit = (node: Expression): boolean =>
    (node.kind === "Apply" && !isLocallyResolved(node) && node.operator === closure.name) ||
    getChildren(node).some(visit);
  return visit(closure.body);
};

const LET_READ_BUDGET = 4_000;

const compileLet = (
  unit: Unit,
  block: Block,
  scope: Scope,
  expression: Expression & { kind: "Let" },
  compileBody: (inner: Scope) => string,
  isStatement: boolean,
) => {
  const environment = unit.registry.environment;
  if (
    environment.boundSubstitutions.lets.has(expression) ||
    (expression.instances?.length ?? 0) > 0
  ) {
    throw new Unsupported("a LET of substitutions or instances");
  }
  const inner = new Map(scope);
  const definitions = expression.definitions;
  const created: string[] = [];
  const evaluated: string[] = [];
  const strictness: Strictness = {
    registry: unit.registry,
    budget: { remaining: LET_READ_BUDGET },
    owner: undefined,
    names: definitions.reduce<StrictNames | undefined>(
      (parent, definition) => ({ name: definition.name, value: { kind: "Parameter" }, parent }),
      undefined,
    ),
  };
  const bodyReads = getReads(getLetBodyNames(strictness, definitions), expression.body);
  for (const definition of definitions) {
    if (definition.kind !== "Operator") throw new Unsupported("a LET function definition");
    const code = createLocal(unit, block);
    if (definition.params.length > 0) {
      if (definition.params.some((param) => param.arity > 0)) {
        throw new Unsupported("a LET operator with operator parameters");
      }
      const strict = getLocalStrictness(
        {
          registry: unit.registry,
          budget: { remaining: LET_READ_BUDGET },
          owner: undefined,
          names: undefined,
        },
        definition,
      )();
      inner.set(definition.name, {
        kind: "Operator",
        code,
        strict,
        arity: definition.params.length,
      });
      created.push(`${code} = ${compileLocalOperator(unit, inner, definition, strict)}`);
    } else if (bodyReads.has(definition.name)) {
      evaluated.push(
        `${code} = ${compileExpression(unit, block, new Map(inner), definition.body)}`,
      );
      inner.set(definition.name, { kind: "Value", code });
    } else {
      created.push(`${code} = ${compileThunk(unit, new Map(inner), definition.body)}`);
      inner.set(definition.name, { kind: "Thunk", code });
    }
  }
  const body = compileBody(inner);
  const assignments = [...created, ...evaluated];
  return isStatement
    ? `${assignments.map((assignment) => `${assignment};`).join(" ")} ${body}`
    : `(${[...assignments, body].join(", ")})`;
};

const getLetBodyNames = (strictness: Strictness, definitions: Definition[]) =>
  withNames(
    strictness,
    definitions.flatMap((definition): [string, StrictName][] =>
      definition.kind === "Operator" && definition.params.length > 0
        ? [
            [
              definition.name,
              { kind: "Operator", strict: getLocalStrictness(strictness, definition) },
            ],
          ]
        : [],
    ),
  );

const compileLocalOperator = (
  unit: Unit,
  scope: Scope,
  definition: OperatorDefinition,
  strict: boolean[],
) => {
  const params = definition.params.map(() => createName(unit));
  const inner = new Map(scope);
  for (const [index, param] of definition.params.entries()) {
    inner.set(param.name, { kind: strict[index] ? "Value" : "Thunk", code: params[index] });
  }
  const block: Block = { locals: [] };
  const body = compileExpression(unit, block, inner, definition.body);
  return `((${params.join(", ")}) => {${declare(block)} return ${body}; })`;
};

const MAX_NESTED_ARMS = 16;

const getVersion = (unit: Unit) => JSON.stringify(unit.registry.environment.runtime.version);

const getBoundName = (pattern: { kind: "Name"; name: string } | { kind: "Tuple" }) => {
  if (pattern.kind !== "Name") throw new Unsupported("a bound tuple");
  return pattern.name;
};

const compileExpression = (
  unit: Unit,
  block: Block,
  scope: Scope,
  expression: Expression,
): string => {
  const environment = unit.registry.environment;
  const bodyValue = environment.bodyValues.get(expression);
  if (bodyValue !== undefined) return addReference(unit, bodyValue);
  const compile = (node: Expression) => compileExpression(unit, block, scope, node);
  const node = () => addReference(unit, expression);
  switch (expression.kind) {
    case "Number":
      if (!isTlcInteger(expression.value)) {
        throw new Unsupported("a number beyond TLC's integers");
      }
      return String(expression.value);
    case "String":
      return JSON.stringify(expression.value);
    case "Identifier": {
      if (expression.resolution?.isSelf) throw new Unsupported("a recursive function's name");
      if (environment.boundSubstitutions.references.has(expression)) {
        throw new Unsupported("a substituted name");
      }
      if (isLocallyResolved(expression)) {
        const binding = scope.get(expression.name);
        if (binding === undefined) throw new Unsupported(`the local ${expression.name}`);
        return readBindingCode(binding);
      }
      const global = findGlobalName(expression.name, environment);
      if (global?.kind === "Value") return addReference(unit, global.value);
      if (global?.kind !== "Definition") throw new Unsupported(`the name ${expression.name}`);
      const definition = global.definition;
      if (definition.kind !== "Operator" || definition.params.length > 0) {
        throw new Unsupported(`the definition ${expression.name}`);
      }
      const id = environment.facts.ids.get(definition);
      const startup = getStartupValue(definition, environment);
      if (startup !== undefined) return addReference(unit, startup);
      const callee = getNativeOperator(unit.registry, {
        kind: "Closure",
        name: definition.name,
        params: [],
        body: definition.body,
        scope: undefined,
        site: undefined,
        definition,
      });
      const call = `${addReference(unit, callee.slot)}.call()`;
      return id === undefined
        ? call
        : `(startup[${id}] ?? H.deferred(R, ${addReference(unit, definition)}, ${id}) ?? ${call})`;
    }
    case "Apply":
      return compileApply(unit, block, scope, expression);
    case "And":
    case "Or": {
      const reference = node();
      const operands = expression.operands.map(
        (operand, index) => `H.junct(${compile(operand)}, ${reference}, ${index})`,
      );
      return `(${operands.join(expression.kind === "And" ? " && " : " || ")})`;
    }
    case "If":
      return `(H.condition(${compile(expression.condition)}, ${node()}) ? ${compile(expression.consequent)} : ${compile(expression.alternative)})`;
    case "Case": {
      const other =
        expression.other === undefined ? `H.caseExhausted(${node()})` : compile(expression.other);
      if (expression.arms.length <= MAX_NESTED_ARMS) {
        return expression.arms.reduceRight(
          (rest, arm) =>
            `(H.caseCondition(${compile(arm.condition)}, ${addReference(unit, arm.condition)}) ? ${compile(arm.body)} : ${rest})`,
          other,
        );
      }
      const arms = expression.arms.map(
        (arm) =>
          `if (H.caseCondition(${compile(arm.condition)}, ${addReference(unit, arm.condition)})) return ${compile(arm.body)};`,
      );
      return `(() => { ${arms.join(" ")} return ${other}; })()`;
    }
    case "Let":
      return compileLet(
        unit,
        block,
        scope,
        expression,
        (inner) => compileExpression(unit, block, inner, expression.body),
        false,
      );
    case "Forall":
    case "Exists":
    case "SetMap": {
      const isMapping = expression.kind === "SetMap";
      const isForall = expression.kind === "Forall";
      const reference = isMapping ? undefined : node();
      const inner = new Map(scope);
      const lists = expression.bounds.map(() => createName(unit));
      const declarations = expression.bounds.map((bound, index) =>
        hasSameSetAsPrevious(expression.bounds, index)
          ? `const ${lists[index]} = ${lists[index - 1]};`
          : `const ${lists[index]} = H.enumerate(${compileExpression(unit, block, scope, bound.set)}, ${addReference(unit, bound.set)}, ${getVersion(unit)});`,
      );
      const elements = expression.bounds.map((bound) => {
        const element = createName(unit);
        inner.set(getBoundName(bound.pattern), { kind: "Value", code: element });
        return element;
      });
      const mapped = isMapping ? createName(unit) : undefined;
      const bodyBlock: Block = { locals: [] };
      const body = compileExpression(
        unit,
        bodyBlock,
        inner,
        isMapping ? expression.expression : expression.body,
      );
      const test = isMapping
        ? `H.addBounded(${mapped}, ${body});`
        : `if (H.body(${body}, ${reference}) !== ${isForall}) return ${!isForall};`;
      // TLC's loop over the last bound is the outermost.
      const loops = elements.reduce(
        (code, element, index) => generateLoop(unit, createName, lists[index], element, code),
        `${declare(bodyBlock)} ${test}`,
      );
      return isMapping
        ? `(() => { ${declarations.join(" ")} const ${mapped} = []; ${loops} return H.set(${mapped}); })()`
        : `(() => { ${declarations.join(" ")} ${loops} return ${isForall}; })()`;
    }
    case "Choose": {
      const set = expression.set;
      if (set === undefined) throw new Unsupported("an unbounded CHOOSE");
      const name = getBoundName(expression.pattern);
      const reference = node();
      const list = createName(unit);
      const element = createName(unit);
      const inner = new Map(scope);
      inner.set(name, { kind: "Value", code: element });
      const bodyBlock: Block = { locals: [] };
      const stop = isUniformPredicate(expression.pattern, expression.body, environment)
        ? " else break;"
        : "";
      const chosen = compileExpression(unit, bodyBlock, inner, expression.body);
      const test = `${declare(bodyBlock)} if (H.body(${chosen}, ${reference})) return ${element};${stop}`;
      return `(() => { const ${list} = H.choiceElements(${compile(set)}, ${reference}, ${addReference(unit, set)}, ${getVersion(unit)}); ${generateLoop(unit, createName, list, element, test)} return H.noChoice(${reference}); })()`;
    }
    case "SetFilter": {
      const name = getBoundName(expression.bound.pattern);
      const reference = node();
      const base = createName(unit);
      const list = createName(unit);
      const kept = createName(unit);
      const element = createName(unit);
      const inner = new Map(scope);
      inner.set(name, { kind: "Value", code: element });
      const bodyBlock: Block = { locals: [] };
      const stop = isUniformPredicate(expression.bound.pattern, expression.predicate, environment)
        ? " else break;"
        : "";
      const predicate = compileExpression(unit, bodyBlock, inner, expression.predicate);
      const test = `${declare(bodyBlock)} if (H.filterPredicate(${predicate}, ${reference})) H.addBounded(${kept}, ${element});${stop}`;
      return `(() => { const ${base} = ${compile(expression.bound.set)}; if (!H.isReducible(${base})) H.bail(); const ${list} = ${base}.kind === "Interval" ? ${base} : H.finiteElements(${base}); const ${kept} = []; ${generateLoop(unit, createName, list, element, test)} return H.normalizedSet(${kept}); })()`;
    }
    case "SetEnumeration":
    case "Tuple": {
      const literals = expression.elements.map((element) =>
        element.kind === "String" || (element.kind === "Number" && isTlcInteger(element.value))
          ? element.value
          : undefined,
      );
      if (literals.every((literal) => literal !== undefined)) {
        return addReference(
          unit,
          expression.kind === "Tuple" ? createTuple(literals) : createEnumeratedSet(literals),
        );
      }
      const elements = expression.elements.map(compile).join(", ");
      return expression.kind === "Tuple" ? `H.tuple([${elements}])` : `H.set([${elements}])`;
    }
    case "FunctionConstruction": {
      const bound = expression.bounds[0];
      if (expression.bounds.length !== 1 || isRecursiveConstruction(expression)) {
        throw new Unsupported("a function of several bounds or a recursive one");
      }
      const name = getBoundName(bound.pattern);
      const domain = createName(unit);
      const keys = createName(unit);
      const key = createName(unit);
      const inner = new Map(scope);
      inner.set(name, { kind: "Value", code: key });
      const bodyBlock: Block = { locals: [] };
      const value = compileExpression(unit, bodyBlock, inner, expression.body);
      return `(() => { const ${domain} = ${compile(bound.set)}; if (!H.isReducible(${domain})) H.bail(); const ${keys} = H.functionDomain(${domain}, false); return H.sortedFunction(${keys}, ${keys}.map((${key}) => {${declare(bodyBlock)} return ${value}; })); })()`;
    }
    case "Record": {
      const fields = getSortedFields(expression.fields);
      const values = expression.fields.map((field) => compile(field.value));
      if (hasDuplicateFields(fields)) {
        return `H.createRecord([${expression.fields.map((field, index) => `[${JSON.stringify(field.name)}, ${values[index]}]`).join(", ")}])`;
      }
      const names = fields.map((field) => field.name);
      const shape = getRecordShape(names);
      const writtenNames = expression.fields.map((field) => field.name);
      if (writtenNames.some((name, index) => name !== names[index])) {
        const writtenIndexes = fields.map((field) => expression.fields.indexOf(field));
        return `H.writtenRecord(${addReference(unit, names)}, ${addReference(unit, writtenIndexes)}, [${values.join(", ")}], ${addReference(unit, writtenNames)}, ${shape})`;
      }
      return `H.record(${addReference(unit, names)}, [${values.join(", ")}], ${shape})`;
    }
    case "Except": {
      const current = createLocal(unit, block);
      const updates = expression.updates.map((update) => {
        const keys = update.path.map((step) =>
          step.kind === "Field"
            ? JSON.stringify(step.name)
            : step.args.length === 1
              ? compile(step.args[0])
              : `H.tuple([${step.args.map(compile).join(", ")}])`,
        );
        const previous = createName(unit);
        const inner = new Map(scope);
        inner.set("@", { kind: "Value", code: previous });
        const valueBlock: Block = { locals: [] };
        const value = compileExpression(unit, valueBlock, inner, update.value);
        return `${current} = H.exceptUpdate(${current}, [${keys.join(", ")}], (${previous}) => {${declare(valueBlock)} return ${value}; })`;
      });
      return `(${[`${current} = ${compile(expression.function)}`, ...updates, current].join(", ")})`;
    }
    case "ExceptAt": {
      const binding = scope.get("@");
      if (binding === undefined) throw new Unsupported("@ outside an EXCEPT");
      return readBindingCode(binding);
    }
    case "FunctionApplication": {
      const describe = addReference(unit, getMissingArgumentDescriber(environment.runtime.version));
      const argument =
        expression.args.length === 1
          ? compile(expression.args[0])
          : `H.tuple([${expression.args.map(compile).join(", ")}])`;
      return `H.apply(H.expectFunction(${compile(expression.function)}, ${node()}), ${argument}, ${describe})`;
    }
    case "FieldAccess": {
      const record = createLocal(unit, block);
      const slot = createLocal(unit, block);
      const slots = addReference(unit, getFieldSlots(expression.field));
      return `(${record} = ${compile(expression.record)}, ${record}.shape > 0 && (${slot} = ${slots}[${record}.shape]) >= 0 ? ${record}.range[${slot}] : ${addReference(unit, getFieldSelector(expression))}(${record}))`;
    }
    case "Label":
      return compile(expression.body);
    case "Selection":
      return compile(expression.expression);
    default:
      throw new Unsupported(`a ${expression.kind}`);
  }
};

const compileTail = (
  unit: Unit,
  block: Block,
  scope: Scope,
  expression: Expression,
  self: { closure: Closure; carriers: string[]; strict: boolean[] },
): string => {
  const environment = unit.registry.environment;
  const tail = (node: Expression, inner: Scope = scope) =>
    compileTail(unit, block, inner, node, self);
  if (environment.bodyValues.has(expression)) {
    return `return ${compileExpression(unit, block, scope, expression)};`;
  }
  switch (expression.kind) {
    case "If":
      return `if (H.condition(${compileExpression(unit, block, scope, expression.condition)}, ${addReference(unit, expression)})) { ${tail(expression.consequent)} } else { ${tail(expression.alternative)} }`;
    case "Case": {
      const arms = expression.arms.map(
        (arm) =>
          `if (H.caseCondition(${compileExpression(unit, block, scope, arm.condition)}, ${addReference(unit, arm.condition)})) { ${tail(arm.body)} }`,
      );
      const other =
        expression.other === undefined
          ? `H.caseExhausted(${addReference(unit, expression)});`
          : tail(expression.other);
      return `${arms.join(" ")} ${other}`;
    }
    case "Let":
      return compileLet(
        unit,
        block,
        scope,
        expression,
        (inner) => tail(expression.body, inner),
        true,
      );
    case "Label":
      return tail(expression.body);
    case "Apply": {
      const callee = isLocallyResolved(expression)
        ? undefined
        : resolveGlobalOperator(expression.operator, environment);
      if (callee?.kind !== "Closure" || callee.body !== self.closure.body) break;
      const isForced = expression.args.map(
        (argument, index) =>
          !self.strict[index] &&
          argument.kind !== "Identifier" &&
          argument.kind !== "String" &&
          argument.kind !== "Number",
      );
      const values = expression.args.map((argument, index) =>
        self.strict[index] || isForced[index]
          ? compileExpression(unit, block, scope, argument)
          : compileThunk(unit, scope, argument),
      );
      const temporaries = values.map(() => createName(unit));
      return `{ ${values.map((value, index) => `const ${temporaries[index]} = ${value};`).join(" ")} ${self.carriers.map((carrier, index) => `${carrier} = ${isForced[index] ? `() => ${temporaries[index]}` : temporaries[index]};`).join(" ")} continue; }`;
    }
    default:
      break;
  }
  return `return ${compileExpression(unit, block, scope, expression)};`;
};

const lazy = (evaluate: Thunk): Thunk => {
  let value: Value | undefined;
  let compute: Thunk | undefined = evaluate;
  return () => {
    if (value === undefined) {
      if (compute === undefined) throw BAIL;
      value = compute();
      compute = undefined;
    }
    return value;
  };
};

const BAIL = new TlaEvaluationError("tla-ts evaluates this call in the interpreter");

const createHelpers = () => ({
  lazy,
  deferred: (registry: Registry, definition: Definition, definitionId: number) =>
    getDeferredValue(definition, definitionId, registry.environment),
  inStrings: (value: Value, strings: string[], isNegated: boolean) =>
    (typeof value === "string"
      ? strings.includes(value)
      : isElementOf(value, createEnumeratedSet([...strings]))) !== isNegated,
  inDomain: (
    key: Value,
    value: Value,
    getDomain: (value: Value) => Value,
    member: Builtin,
    isNegated: boolean,
  ) => {
    const position =
      typeof value === "object" && value.kind === "Function"
        ? findDomainPosition(value, key)
        : undefined;
    return position === undefined
      ? member.evaluate([key, getDomain(value)])
      : (position !== -1) !== isNegated;
  },
  bail: (): never => {
    throw BAIL;
  },
  apply: applyFunction,
  expectFunction,
  tuple: createTuple,
  set: createEnumeratedSet,
  record: createSortedRecord,
  writtenRecord: createWrittenRecord,
  createRecord,
  implication: expectImplication,
  negate,
  equivalent: isEquivalent,
  body: expectBooleanBody,
  condition: (value: Value, expression: Expression) => {
    if (typeof value !== "boolean") throw createConditionError(expression, value);
    return value;
  },
  junct: (value: Value, expression: Expression & { kind: "And" | "Or" }, index: number) => {
    if (typeof value !== "boolean") throw createJunctionError(expression, index, value);
    return value;
  },
  caseCondition: (value: Value, condition: Expression) => {
    if (typeof value !== "boolean") throw createCaseConditionError(condition, value);
    return value;
  },
  caseExhausted: (expression: Expression & { kind: "Case" }): never => {
    throw createCaseExhaustedError(expression);
  },
  enumerate: getQuantifierElements,
  lazySubsetCount: getLazySubsetCount,
  lazySubsetAt: getLazySubsetAt,
  choiceElements: getChoiceElements,
  noChoice: (expression: Expression & { kind: "Choose" }): never => {
    throw createNoChoiceError(expression);
  },
  filterPredicate: expectFilterPredicate,
  isReducible: isReducibleSet,
  finiteElements: getSortedFiniteElements,
  addBounded: addBoundedElement,
  normalizedSet: createNormalizedSet,
  functionDomain: getFunctionDomain,
  sortedFunction: createSortedFunction,
  exceptUpdate: (current: Value, keys: Value[], getValue: (previous: Value) => Value) => {
    let isFound = false;
    const updated = updateFunction(current, keys, 0, (previous) => {
      isFound = true;
      return getValue(previous);
    });
    if (!isFound) throw BAIL;
    return updated;
  },
  operatorValue: (call: NativeFunction, arity: number): OperatorValue => ({
    kind: "Operator",
    name: "argument",
    javaClass: "OpLambdaValue",
    arity,
    call: (args) => call(...args),
  }),
});

const HELPERS = createHelpers();

const compileOperator = (registry: Registry, operator: NativeOperator) => {
  const closure = operator.closure;
  const unit: Unit = { registry, references: [], counter: 0, inlined: 0 };
  const carriers = closure.params.map(() => createName(unit));
  const params = closure.params.map(() => createName(unit));
  const scope = new Map<string, Binding>(
    closure.params.map((param, index) => [
      param.name,
      { kind: operator.strict[index] ? "Value" : "Thunk", code: params[index] },
    ]),
  );
  const block: Block = { locals: [] };
  try {
    const body = compileTail(unit, block, scope, closure.body, {
      closure,
      carriers,
      strict: operator.strict,
    });
    const source = `"use strict";
return function ${closure.name.replace(/\W/g, "_")}(${carriers.join(", ")}) { for (;;) { ${params.map((param, index) => `const ${param} = ${carriers[index]};`).join(" ")}${declare(block)} ${body} } };`;
    // eslint-disable-next-line no-new-func
    const factory = new Function("H,X,startup,R", source);
    const native: NativeFunction = factory(
      HELPERS,
      unit.references,
      registry.environment.startupValues,
      registry,
    );
    return native;
  } catch (error) {
    if (error instanceof Unsupported) {
      return undefined;
    }
    throw error;
  }
};

const createInterpretedCall =
  (registry: Registry, operator: NativeOperator): NativeFunction =>
  (...args) => {
    const context = registry.context;
    if (context === undefined) throw BAIL;
    const bindings = args.map((argument): ArgumentBinding =>
      typeof argument === "function"
        ? createCompiledThunk(operator.closure.body, argument, context)
        : { kind: "Value", value: argument, argument: undefined, isSelf: false },
    );
    return getOperatorCode(operator.closure, registry.environment).call(context, ...bindings);
  };

const getNativeOperator = (registry: Registry, closure: Closure): NativeOperator => {
  const known = registry.operators.get(closure.body);
  if (known !== undefined) return known;
  const operator: NativeOperator = {
    closure,
    strict: getStrictness(registry, closure),
    slot: {
      call: () => {
        throw BAIL;
      },
    },
    native: undefined,
  };
  registry.operators.set(closure.body, operator);
  operator.slot.call = (...args) => compileSlot(registry, operator)(...args);
  return operator;
};

const compileSlot = (registry: Registry, operator: NativeOperator) => {
  if (operator.native === undefined) {
    operator.native = isRuntimeOperator(operator.closure, registry.environment)
      ? (compileOperator(registry, operator) ?? null)
      : null;
  }
  operator.slot.call = operator.native ?? createInterpretedCall(registry, operator);
  return operator.slot.call;
};

interface Outcome {
  value: Value | undefined;
  error: unknown;
}

const getOutcome = (evaluate: () => Value): Outcome => {
  try {
    return { value: evaluate(), error: undefined };
  } catch (error) {
    return { value: undefined, error };
  }
};

const isSameOutcome = (native: Outcome, interpreted: Outcome, shapeChecked: WeakSet<object>) =>
  native.value === undefined
    ? native.error === BAIL ||
      isStackOverflow(native.error) ||
      (interpreted.value === undefined && !isNativeFault(native.error))
    : interpreted.value !== undefined &&
      valuesEqual(native.value, interpreted.value) &&
      isInterchangeableValue(native.value, interpreted.value) &&
      getValueHash(native.value) === getValueHash(interpreted.value) &&
      hasShapedNames(native.value, shapeChecked) &&
      hasShapedNames(interpreted.value, shapeChecked);

const isNativeFault = (error: unknown) =>
  error instanceof TlaNativeDifferenceError ||
  (!(error instanceof TlaError) && !isStackOverflow(error));

const ACTIVATION_CALLS = 200_000;

const createNativeOperatorCode = (
  registry: Registry,
  closure: Closure,
  interpreted: (context: Context, ...bindings: ArgumentBinding[]) => Value,
  generated: OperatorCode,
): OperatorCode => {
  const environment = registry.environment;
  let native: NativeFunction | null | undefined;
  let strict: boolean[] = [];
  const getNative = () => {
    if (native !== undefined) return native;
    if (!isRuntimeOperator(closure, environment)) {
      native = null;
      return native;
    }
    const operator = getNativeOperator(registry, closure);
    compileSlot(registry, operator);
    native = operator.native ?? null;
    strict = operator.strict;
    return native;
  };
  const evaluateNatively = (
    call: NativeFunction,
    context: Context,
    bindings: ArgumentBinding[],
  ) => {
    const outer = registry.context;
    registry.context = context;
    try {
      return call(
        ...bindings.map((binding, index) =>
          strict[index] ? readBinding(binding, context) : lazy(() => readBinding(binding, context)),
        ),
      );
    } finally {
      registry.context = outer;
    }
  };
  const evaluateInterpreted = (context: Context, bindings: ArgumentBinding[]) => {
    registry.interpretedDepth++;
    try {
      return interpreted(context, ...bindings);
    } finally {
      registry.interpretedDepth--;
    }
  };
  const isActive = () => {
    if (registry.calls >= ACTIVATION_CALLS || NATIVE_MODE === "differential") return true;
    registry.calls++;
    return false;
  };
  const paramCount = closure.params.length;
  const callSlow = (context: Context, bindings: ArgumentBinding[]) => {
    if (registry.interpretedDepth > 0) return interpreted(context, ...bindings);
    const call = isActive() ? getNative() : null;
    if (call === null) return generated.call(context, ...bindings);
    if (NATIVE_MODE === "differential" && registry.context === undefined) {
      const nativeOutcome = getOutcome(() => evaluateNatively(call, context, bindings));
      const interpretedOutcome = getOutcome(() => evaluateInterpreted(context, bindings));
      if (!isSameOutcome(nativeOutcome, interpretedOutcome, registry.shapeChecked)) {
        throw nativeOutcome.error instanceof TlaNativeDifferenceError
          ? nativeOutcome.error
          : new TlaNativeDifferenceError(
              nativeOutcome.value === undefined
                ? `tla-ts's native evaluation of ${closure.name} failed: ${String(nativeOutcome.error)}`
                : `tla-ts's native evaluation of ${closure.name} differs from the interpreter's`,
            );
      }
      if (interpretedOutcome.value === undefined) throw interpretedOutcome.error;
      return interpretedOutcome.value;
    }
    try {
      return evaluateNatively(call, context, bindings);
    } catch (error) {
      if (NATIVE_MODE === "differential" && isNativeFault(error)) {
        throw error instanceof TlaNativeDifferenceError
          ? error
          : new TlaNativeDifferenceError(
              `tla-ts's native evaluation of ${closure.name} failed: ${String(error)}`,
            );
      }
      if (
        error instanceof TlaAssertionError ||
        (registry.context !== undefined && isStackOverflow(error))
      ) {
        throw error;
      }
      return evaluateInterpreted(context, bindings);
    }
  };
  const strictSlow = (context: Context, args: StrictArgument[]) => {
    const call = native === undefined ? (isActive() ? getNative() : null) : native;
    if (call === null) return generated.strict(context, ...args);
    const reads = generated.head?.reads ?? [];
    if (NATIVE_MODE !== "differential" && registry.interpretedDepth === 0) {
      const outer = registry.context;
      registry.context = context;
      try {
        // eslint-disable-next-line unicorn/no-new-array
        const nativeArgs = new Array<Value | Thunk>(paramCount);
        for (let position = 0; position < reads.length; position++) {
          const targetIndex = reads[position].index;
          const argument = args[position];
          if (isArgumentBinding(argument)) {
            nativeArgs[targetIndex] = strict[targetIndex]
              ? readBinding(argument, context)
              : lazy(() => readBinding(argument, context));
          } else {
            nativeArgs[targetIndex] = strict[targetIndex] ? argument : lazy(() => argument);
          }
        }
        let position = reads.length;
        for (let index = 0; index < paramCount; index++) {
          if (nativeArgs[index] !== undefined) continue;
          const argument = args[position++];
          if (isArgumentBinding(argument)) {
            nativeArgs[index] = strict[index]
              ? readBinding(argument, context)
              : lazy(() => readBinding(argument, context));
          } else {
            nativeArgs[index] = strict[index] ? argument : lazy(() => argument);
          }
        }
        return call(...nativeArgs);
      } catch (error) {
        if (error instanceof TlaAssertionError || (outer !== undefined && isStackOverflow(error))) {
          throw error;
        }
        const fallbackBindings: ArgumentBinding[] = [];
        const toBinding = (argument: StrictArgument): ArgumentBinding =>
          isArgumentBinding(argument)
            ? argument
            : { kind: "Value", value: argument, argument: undefined, isSelf: false };
        for (let position = 0; position < reads.length; position++) {
          fallbackBindings[reads[position].index] = toBinding(args[position]);
        }
        let position = reads.length;
        for (let index = 0; index < paramCount; index++) {
          if (fallbackBindings[index] === undefined) {
            fallbackBindings[index] = toBinding(args[position++]);
          }
        }
        registry.context = outer;
        return evaluateInterpreted(context, fallbackBindings);
      } finally {
        registry.context = outer;
      }
    }
    const bindings: ArgumentBinding[] = [];
    const getBinding = (argument: StrictArgument): ArgumentBinding =>
      isArgumentBinding(argument)
        ? argument
        : { kind: "Value", value: argument, argument: undefined, isSelf: false };
    for (const [position, read] of reads.entries()) {
      bindings[read.index] = getBinding(args[position]);
    }
    let position = reads.length;
    for (let index = 0; index < paramCount; index++) {
      if (bindings[index] === undefined) bindings[index] = getBinding(args[position++]);
    }
    return code.call(context, ...bindings);
  };
  let callMethod: OperatorCode["call"];
  let strictMethod: OperatorCode["strict"];
  if (NATIVE_MODE !== "differential" && paramCount === 1) {
    callMethod = (context, binding0) => {
      if (registry.interpretedDepth > 0) return interpreted(context, binding0);
      if (registry.calls < ACTIVATION_CALLS) {
        registry.calls++;
        return generated.call(context, binding0);
      }
      const func = native === undefined ? getNative() : native;
      if (func === null) return generated.call(context, binding0);
      const outer = registry.context;
      registry.context = context;
      try {
        return func(
          strict[0] ? readBinding(binding0, context) : lazy(() => readBinding(binding0, context)),
        );
      } catch (error) {
        if (error instanceof TlaAssertionError || (outer !== undefined && isStackOverflow(error))) {
          throw error;
        }
        registry.context = outer;
        return evaluateInterpreted(context, [binding0]);
      } finally {
        registry.context = outer;
      }
    };
    strictMethod = (context, arg0) => {
      let func = native;
      if (func === undefined) {
        if (registry.calls < ACTIVATION_CALLS) {
          registry.calls++;
          return generated.strict(context, arg0);
        }
        func = getNative();
      }
      if (func === null) return generated.strict(context, arg0);
      if (registry.interpretedDepth === 0 && strict[0] && !isArgumentBinding(arg0)) {
        const outer = registry.context;
        registry.context = context;
        try {
          return func(arg0);
        } catch (error) {
          if (
            error instanceof TlaAssertionError ||
            (outer !== undefined && isStackOverflow(error))
          ) {
            throw error;
          }
          registry.context = outer;
          return evaluateInterpreted(context, [
            { kind: "Value", value: arg0, argument: undefined, isSelf: false },
          ]);
        } finally {
          registry.context = outer;
        }
      }
      return strictSlow(context, [arg0]);
    };
  } else if (NATIVE_MODE !== "differential" && paramCount === 2) {
    callMethod = (context, binding0, binding1) => {
      if (registry.interpretedDepth > 0) return interpreted(context, binding0, binding1);
      if (registry.calls < ACTIVATION_CALLS) {
        registry.calls++;
        return generated.call(context, binding0, binding1);
      }
      const func = native === undefined ? getNative() : native;
      if (func === null) return generated.call(context, binding0, binding1);
      const outer = registry.context;
      registry.context = context;
      try {
        return func(
          strict[0] ? readBinding(binding0, context) : lazy(() => readBinding(binding0, context)),
          strict[1] ? readBinding(binding1, context) : lazy(() => readBinding(binding1, context)),
        );
      } catch (error) {
        if (error instanceof TlaAssertionError || (outer !== undefined && isStackOverflow(error))) {
          throw error;
        }
        registry.context = outer;
        return evaluateInterpreted(context, [binding0, binding1]);
      } finally {
        registry.context = outer;
      }
    };
    strictMethod = (context, arg0, arg1) => {
      let func = native;
      if (func === undefined) {
        if (registry.calls < ACTIVATION_CALLS) {
          registry.calls++;
          return generated.strict(context, arg0, arg1);
        }
        func = getNative();
      }
      if (func === null) return generated.strict(context, arg0, arg1);
      const reads = generated.head?.reads;
      if (
        registry.interpretedDepth === 0 &&
        reads !== undefined &&
        reads.length === 2 &&
        reads[0].index === 0 &&
        reads[1].index === 1 &&
        strict[0] &&
        strict[1] &&
        !isArgumentBinding(arg0) &&
        !isArgumentBinding(arg1)
      ) {
        const outer = registry.context;
        registry.context = context;
        try {
          return func(arg0, arg1);
        } catch (error) {
          if (
            error instanceof TlaAssertionError ||
            (outer !== undefined && isStackOverflow(error))
          ) {
            throw error;
          }
          registry.context = outer;
          return evaluateInterpreted(context, [
            { kind: "Value", value: arg0, argument: undefined, isSelf: false },
            { kind: "Value", value: arg1, argument: undefined, isSelf: false },
          ]);
        } finally {
          registry.context = outer;
        }
      }
      return strictSlow(context, [arg0, arg1]);
    };
  } else if (NATIVE_MODE !== "differential" && paramCount === 3) {
    callMethod = (context, binding0, binding1, binding2) => {
      if (registry.interpretedDepth > 0) return interpreted(context, binding0, binding1, binding2);
      if (registry.calls < ACTIVATION_CALLS) {
        registry.calls++;
        return generated.call(context, binding0, binding1, binding2);
      }
      const func = native === undefined ? getNative() : native;
      if (func === null) return generated.call(context, binding0, binding1, binding2);
      const outer = registry.context;
      registry.context = context;
      try {
        return func(
          strict[0] ? readBinding(binding0, context) : lazy(() => readBinding(binding0, context)),
          strict[1] ? readBinding(binding1, context) : lazy(() => readBinding(binding1, context)),
          strict[2] ? readBinding(binding2, context) : lazy(() => readBinding(binding2, context)),
        );
      } catch (error) {
        if (error instanceof TlaAssertionError || (outer !== undefined && isStackOverflow(error))) {
          throw error;
        }
        registry.context = outer;
        return evaluateInterpreted(context, [binding0, binding1, binding2]);
      } finally {
        registry.context = outer;
      }
    };
    strictMethod = (context, arg0, arg1, arg2) => {
      let func = native;
      if (func === undefined) {
        if (registry.calls < ACTIVATION_CALLS) {
          registry.calls++;
          return generated.strict(context, arg0, arg1, arg2);
        }
        func = getNative();
      }
      if (func === null) return generated.strict(context, arg0, arg1, arg2);
      const reads = generated.head?.reads;
      if (
        registry.interpretedDepth === 0 &&
        reads !== undefined &&
        reads.length === 3 &&
        reads[0].index === 0 &&
        reads[1].index === 1 &&
        reads[2].index === 2 &&
        strict[0] &&
        strict[1] &&
        strict[2] &&
        !isArgumentBinding(arg0) &&
        !isArgumentBinding(arg1) &&
        !isArgumentBinding(arg2)
      ) {
        const outer = registry.context;
        registry.context = context;
        try {
          return func(arg0, arg1, arg2);
        } catch (error) {
          if (
            error instanceof TlaAssertionError ||
            (outer !== undefined && isStackOverflow(error))
          ) {
            throw error;
          }
          registry.context = outer;
          return evaluateInterpreted(context, [
            { kind: "Value", value: arg0, argument: undefined, isSelf: false },
            { kind: "Value", value: arg1, argument: undefined, isSelf: false },
            { kind: "Value", value: arg2, argument: undefined, isSelf: false },
          ]);
        } finally {
          registry.context = outer;
        }
      }
      return strictSlow(context, [arg0, arg1, arg2]);
    };
  } else if (NATIVE_MODE !== "differential" && paramCount === 4) {
    callMethod = (context, binding0, binding1, binding2, binding3) => {
      if (registry.interpretedDepth > 0) {
        return interpreted(context, binding0, binding1, binding2, binding3);
      }
      if (registry.calls < ACTIVATION_CALLS) {
        registry.calls++;
        return generated.call(context, binding0, binding1, binding2, binding3);
      }
      const func = native === undefined ? getNative() : native;
      if (func === null) return generated.call(context, binding0, binding1, binding2, binding3);
      const outer = registry.context;
      registry.context = context;
      try {
        return func(
          strict[0] ? readBinding(binding0, context) : lazy(() => readBinding(binding0, context)),
          strict[1] ? readBinding(binding1, context) : lazy(() => readBinding(binding1, context)),
          strict[2] ? readBinding(binding2, context) : lazy(() => readBinding(binding2, context)),
          strict[3] ? readBinding(binding3, context) : lazy(() => readBinding(binding3, context)),
        );
      } catch (error) {
        if (error instanceof TlaAssertionError || (outer !== undefined && isStackOverflow(error))) {
          throw error;
        }
        registry.context = outer;
        return evaluateInterpreted(context, [binding0, binding1, binding2, binding3]);
      } finally {
        registry.context = outer;
      }
    };
    strictMethod = (context, arg0, arg1, arg2, arg3) => {
      let func = native;
      if (func === undefined) {
        if (registry.calls < ACTIVATION_CALLS) {
          registry.calls++;
          return generated.strict(context, arg0, arg1, arg2, arg3);
        }
        func = getNative();
      }
      if (func === null) return generated.strict(context, arg0, arg1, arg2, arg3);
      return strictSlow(context, [arg0, arg1, arg2, arg3]);
    };
  } else {
    callMethod = (context, ...bindings) => callSlow(context, bindings);
    strictMethod = (context, ...args) => strictSlow(context, args);
  }
  const code: OperatorCode = {
    call: callMethod,
    strict: strictMethod,
    get head() {
      return generated.head;
    },
    set head(head) {
      generated.head = head;
    },
    get isInterpreted() {
      return generated.isInterpreted && !(isActive() && getNative() !== null);
    },
  };
  return code;
};

export const createNativeCompiler = () => {
  let registry: Registry | undefined;
  return {
    getNativeOperatorCode: (
      closure: Closure,
      environment: Environment,
      interpreted: (context: Context, ...bindings: ArgumentBinding[]) => Value,
      generated: OperatorCode,
    ) => {
      if (
        !isNativeEnvironment(environment) ||
        closure.scope !== undefined ||
        closure.site !== undefined ||
        !environment.runtimeModules.has(closure.body.location.range?.module ?? "")
      ) {
        return undefined;
      }
      registry ??= createRegistry(environment);
      return createNativeOperatorCode(registry, closure, interpreted, generated);
    },
    getNativeOperatorCount: () =>
      [...(registry?.operators.values() ?? [])].filter(
        (operator) => typeof operator.native === "function",
      ).length,
  };
};
