import {
  forEachChild,
  getChildren,
  getReferencedName,
  hasSameSetAsPrevious,
  isAssumeProve,
  isLocallyResolved,
  isRecursiveConstruction,
  type Definition,
  type Expression,
} from "./ast";
import { isDefinitionTlcEval, isPureStateOperator, isTlcEvalReached } from "./dependencies";
import { getKeyName } from "./resolve";
import {
  bindValue,
  expectBooleanBody,
  expectImplication,
  isEquivalent,
  negate,
  findGlobalName,
  createConditionError,
  createJunctionError,
  createNoChoiceError,
  expectFilterPredicate,
  getChoiceElements,
  getFunctionBuilder,
  getLazyFilter,
  isKeptLazy,
  isUniformPredicate,
  getDomainOperator,
  getSubsetOperator,
  getEvaluator,
  getFieldSelector,
  getMissingArgumentDescriber,
  getQuantifierElements,
  isValueArgument,
  keepLazy,
  resolveGlobalOperator,
  expectFunction,
  toEmptyContext,
  toKeepLazyContext,
  toNextContext,
  createUnassignedError,
  getSortedFields,
  getUnchangedVariables,
  hasDuplicateFields,
  readBinding,
  createCompiledThunk,
  getDetachedContext,
  getLazyArgument,
  getOperatorCode,
  getStartupValue,
  hasStartupValue,
  getCalledBody,
  createCaseConditionError,
  createCaseExhaustedError,
  warnExceptMissed,
  isRuntimeBody,
  createTailCallOverflow,
  TAIL_CALL_LIMIT,
  type ArgumentBinding,
  type Closure,
  type Context,
  type Environment,
  type Evaluator,
  type OperatorCode,
  type OperatorHead,
} from "./evaluate";
import {
  addBoundedElement,
  applyFunction,
  createConstructedFunction,
  createEnumeratedSet,
  createNormalizedSet,
  createScalarTuple,
  createSortedRecord,
  createTuple,
  createWrittenRecord,
  getCardinality,
  getFunctionDomain,
  getLazySubsetAt,
  getLazySubsetCount,
  getRecordShape,
  getSortedFiniteElements,
  isElementOf,
  isBeyondSetBound,
  isEqualLikeTlc,
  isReducibleSet,
  isTlcInteger,
  updateFunction,
  type Value,
} from "./values";

interface Frame {
  context: string;
  state: string;
  next: string;
  isPrimed: boolean;
  locals: Map<string, string>;
  bindings: Map<string, string>;
  substitutions: Map<string, Substitution>;
  isDetached: boolean;
  // Set where TLC evaluates under EvalControl.KeepLazy but the frame's context doesn't carry it.
  isKeptLazy?: boolean;
}

interface Substitution {
  argument: Expression;
  frame: Frame;
}

interface Generator {
  environment: Environment;
  references: unknown[];
  helpers: string[];
  counter: number;
  hasEmptied: boolean;
  hasTlcEval: boolean | undefined;
  root: Expression;
  isUnsupported: boolean;
  inlined: Expression[];
}

const GENERATED_KINDS = new Set([
  "Apply",
  "And",
  "Or",
  "If",
  "FunctionApplication",
  "FieldAccess",
  "Record",
  "Tuple",
  "SetEnumeration",
  "Prime",
  "Unchanged",
  "Forall",
  "Exists",
  "Choose",
  "SetFilter",
  "FunctionConstruction",
]);

const expectCondition = (value: Value, expression: Expression) => {
  if (typeof value !== "boolean") throw createConditionError(expression, value);
  return value;
};

const expectJunct = (
  value: Value,
  expression: Expression & { kind: "And" | "Or" },
  index: number,
) => {
  if (typeof value !== "boolean") throw createJunctionError(expression, index, value);
  return value;
};

const isInStrings = (value: Value, strings: string[], isNegated: boolean) =>
  (typeof value === "string"
    ? strings.includes(value)
    : isElementOf(value, createEnumeratedSet([...strings]))) !== isNegated;

const createValueBinding = (value: Value): ArgumentBinding => ({
  kind: "Value",
  value,
  argument: undefined,
  isSelf: false,
});

const expectCaseCondition = (value: Value, condition: Expression) => {
  if (typeof value !== "boolean") throw createCaseConditionError(condition, value);
  return value;
};

const extendContext = (context: Context, names: string[], values: Value[]): Context => ({
  environment: context.environment,
  scope: names.reduce((scope, name, index) => bindValue(scope, name, values[index]), context.scope),
  state: context.state,
  next: context.next,
  isKeepLazy: context.isKeepLazy,
  isPrimed: context.isPrimed,
});

const createGeneratedHelpers = () => ({
  implication: expectImplication,
  negate,
  equivalent: isEquivalent,
  body: expectBooleanBody,
  condition: expectCondition,
  junct: expectJunct,
  apply: applyFunction,
  expectFunction,
  tuple: createTuple,
  set: createEnumeratedSet,
  inStrings: isInStrings,
  record: createSortedRecord,
  writtenRecord: createWrittenRecord,
  equal: isEqualLikeTlc,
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
  isBeyondBound: isBeyondSetBound,
  cardinality: getCardinality,
  functionDomain: getFunctionDomain,
  constructedFunction: createConstructedFunction,
  unassigned: (name: string, expression: Expression): never => {
    throw createUnassignedError(name, expression);
  },
  prime: toNextContext,
  keepLazyContext: toKeepLazyContext,
  read: readBinding,
  lazyArgument: getLazyArgument,
  thunk: createCompiledThunk,
  detached: getDetachedContext,
  valueBinding: createValueBinding,
  fieldBinding: (value: Value, field: string): ArgumentBinding | undefined => {
    if (
      typeof value !== "object" ||
      value.kind !== "Function" ||
      value.functionClass !== "record"
    ) {
      return undefined;
    }
    const index = value.domain.indexOf(field);
    return index === -1
      ? undefined
      : { kind: "Value", value: value.range[index], argument: undefined, isSelf: false };
  },
  caseCondition: expectCaseCondition,
  caseExhausted: (expression: Expression): never => {
    throw createCaseExhaustedError(expression);
  },
  update: updateFunction,
  exceptMissed: warnExceptMissed,
  overflow: (): never => {
    throw createTailCallOverflow();
  },
  extend: extendContext,
});

const MAX_PARAMETERS = 10_000;

export const getIntegerTuple = (elements: readonly Expression[]) => {
  const length = elements.length;
  const numbers: number[] = [];
  numbers.length = length;
  for (let index = 0; index < length; index++) {
    const element = elements[index];
    if (element.kind !== "Number" || !isTlcInteger(element.value)) return undefined;
    numbers[index] = element.value;
  }
  return createScalarTuple(numbers);
};

export const getIsCodeGenerationAllowed = () => {
  try {
    return Boolean(new Function(""));
  } catch (error) {
    if (error instanceof EvalError) return false;
    throw error;
  }
};

const addReference = (generator: Generator, value: unknown) => {
  generator.references.push(value);
  return `R[${generator.references.length - 1}]`;
};

const createLocal = (generator: Generator) => `local${generator.counter++}`;

const getFreeNames = (expression: Expression, names = new Set<string>()) => {
  const visit = (node: Expression): void => {
    const name = node.kind === "ExceptAt" ? "@" : getReferencedName(node);
    if (name !== undefined) names.add(name);
    if (node.kind !== "Selection") forEachChild(node, visit);
  };
  visit(expression);
  return names;
};

const getDelegateContext = (generator: Generator, expression: Expression, frame: Frame) => {
  if (frame.locals.size === 0 && !frame.isDetached) return frame.context;
  // TLC caches a constant TLCEval only where no name is bound, so a delegate that reaches one sees every local.
  if (generator.hasTlcEval === undefined) {
    generator.hasTlcEval = isTlcEvalReached(generator.root, generator.environment);
  }
  const isEveryLocalCaptured =
    generator.hasTlcEval && isTlcEvalReached(expression, generator.environment);
  const freeNames = getFreeNames(expression);
  const isCaptured = (entry: [string, unknown]) => isEveryLocalCaptured || freeNames.has(entry[0]);
  const captured = [...frame.locals].filter(isCaptured);
  if (frame.isDetached) {
    const bound = [
      ...[...frame.bindings].filter(isCaptured),
      ...[...frame.substitutions]
        .filter(isCaptured)
        .map((entry): [string, string] => [
          entry[0],
          generateArgumentBinding(generator, entry[1].argument, entry[1].frame),
        ]),
    ];
    const boundNames = addReference(
      generator,
      bound.map((entry) => entry[0]),
    );
    const valueNames = addReference(
      generator,
      captured.map((entry) => entry[0]),
    );
    return `H.detached(${frame.context}, ${boundNames}, [${bound.map((entry) => entry[1]).join(", ")}], ${valueNames}, [${captured.map((entry) => entry[1]).join(", ")}])`;
  }
  if (captured.length === 0) return frame.context;
  const names = addReference(
    generator,
    captured.map((entry) => entry[0]),
  );
  return `H.extend(${frame.context}, ${names}, [${captured.map((entry) => entry[1]).join(", ")}])`;
};

const generateDelegate = (generator: Generator, expression: Expression, frame: Frame) =>
  `${addReference(generator, getEvaluator(expression, generator.environment))}(${getDelegateContext(generator, expression, frame)})`;

const generateHelper = (
  generator: Generator,
  frame: Frame,
  build: (bodyFrame: Frame) => string,
) => {
  const name = `helper${generator.counter++}`;
  const outerLocals = [...frame.locals.values(), ...frame.bindings.values()];
  const bodyFrame = {
    context: "context",
    state: "state",
    next: "next",
    isPrimed: false,
    locals: new Map(frame.locals),
    bindings: new Map(frame.bindings),
    substitutions: frame.substitutions,
    isDetached: frame.isDetached,
  };
  const parameters = outerLocals.map((local) => `, ${local}`).join("");
  const hasOuterEmptied = generator.hasEmptied;
  generator.hasEmptied = false;
  const body = build(bodyFrame);
  generator.helpers.push(
    `function ${name}(context, state, next${parameters}) { let primed;${generator.hasEmptied ? " let emptied;" : ""} let applied; ${body} }`,
  );
  generator.hasEmptied = hasOuterEmptied;
  return `${name}(${frame.context}, ${frame.state}, ${frame.isPrimed ? "undefined" : frame.next}${parameters})`;
};

export const generateLoop = <Owner>(
  owner: Owner,
  createName: (owner: Owner) => string,
  list: string,
  element: string,
  code: string,
): string => {
  const position = createName(owner);
  const low = createName(owner);
  const subsets = createName(owner);
  const size = createName(owner);
  return `for (let ${position} = 0, ${low} = ${list}.low, ${subsets} = ${low} === undefined && !Array.isArray(${list}), ${size} = ${low} !== undefined ? ${list}.high - ${low} + 1 : ${subsets} ? H.lazySubsetCount(${list}) : ${list}.length; ${position} < ${size}; ${position}++) { const ${element} = ${low} !== undefined ? ${low} + ${position} : ${subsets} ? H.lazySubsetAt(${list}, ${position}) : ${list}[${position}]; ${code} }`;
};

const generateQuantifier = (
  generator: Generator,
  expression: Expression & { kind: "Forall" | "Exists" },
  frame: Frame,
) => {
  const isForall = expression.kind === "Forall";
  return generateHelper(generator, frame, (bodyFrame) => {
    const lists = expression.bounds.map(() => createLocal(generator));
    const declarations = expression.bounds.map((bound, index) =>
      hasSameSetAsPrevious(expression.bounds, index)
        ? `const ${lists[index]} = ${lists[index - 1]};`
        : `const ${lists[index]} = H.enumerate(${generateExpression(generator, bound.set, bodyFrame)}, ${addReference(generator, bound.set)}, ${JSON.stringify(generator.environment.runtime.version)});`,
    );
    const elements = expression.bounds.map((bound) => {
      const local = createLocal(generator);
      if (bound.pattern.kind === "Name") bodyFrame.locals.set(bound.pattern.name, local);
      return local;
    });
    const test = `if (H.body(${generateExpression(generator, expression.body, bodyFrame)}, ${addReference(generator, expression)}) !== ${isForall}) return ${!isForall};`;
    const loops = elements.reduce(
      (code, element, index) => generateLoop(generator, createLocal, lists[index], element, code),
      test,
    );
    return `${declarations.join(" ")} ${loops} return ${isForall};`;
  });
};

const generateChoose = (
  generator: Generator,
  expression: Expression & { kind: "Choose" },
  set: Expression,
  name: string,
  frame: Frame,
) =>
  generateHelper(generator, frame, (bodyFrame) => {
    const list = createLocal(generator);
    const element = createLocal(generator);
    const node = addReference(generator, expression);
    const elements = `H.choiceElements(${generateExpression(generator, set, bodyFrame)}, ${node}, ${addReference(generator, set)}, ${JSON.stringify(generator.environment.runtime.version)})`;
    bodyFrame.locals.set(name, element);
    const stop = isUniformPredicate(expression.pattern, expression.body, generator.environment)
      ? " else break;"
      : "";
    const test = `if (H.body(${generateExpression(generator, expression.body, bodyFrame)}, ${node})) return ${element};${stop}`;
    return `const ${list} = ${elements}; ${generateLoop(generator, createLocal, list, element, test)} return H.noChoice(${node});`;
  });

const generateSetFilter = (
  generator: Generator,
  expression: Expression & { kind: "SetFilter" },
  name: string,
  frame: Frame,
) =>
  generateHelper(generator, frame, (bodyFrame) => {
    const base = createLocal(generator);
    const list = createLocal(generator);
    const kept = createLocal(generator);
    const element = createLocal(generator);
    const node = addReference(generator, expression);
    const filterLazily = addReference(generator, getLazyFilter(expression, generator.environment));
    const lazy = `if (!H.isReducible(${base})) return ${filterLazily}(${base}, ${getDelegateContext(generator, expression, bodyFrame)});`;
    const set = generateExpression(generator, expression.bound.set, bodyFrame);
    bodyFrame.locals.set(name, element);
    const stop = isUniformPredicate(
      expression.bound.pattern,
      expression.predicate,
      generator.environment,
    )
      ? " else break;"
      : "";
    const test = `if (H.filterPredicate(${generateExpression(generator, expression.predicate, bodyFrame)}, ${node})) H.addBounded(${kept}, ${element});${stop}`;
    return `const ${base} = ${set}; ${lazy} const ${list} = ${base}.kind === "Interval" ? ${base} : H.finiteElements(${base}); const ${kept} = []; ${generateLoop(generator, createLocal, list, element, test)} return H.normalizedSet(${kept});`;
  });

const generateFunctionConstruction = (
  generator: Generator,
  expression: Expression & { kind: "FunctionConstruction" },
  name: string,
  frame: Frame,
) =>
  generateHelper(generator, frame, (bodyFrame) => {
    const domain = createLocal(generator);
    const isBeyond = createLocal(generator);
    const keys = createLocal(generator);
    const values = createLocal(generator);
    const element = createLocal(generator);
    const value = createLocal(generator);
    const builder = addReference(generator, getFunctionBuilder(expression, generator.environment));
    const builtContext = getDelegateContext(generator, expression, bodyFrame);
    const built = `if (context.isKeepLazy || !H.isReducible(${domain})) return ${builder}.build(${domain}, ${builtContext});`;
    const set = generateExpression(generator, expression.bounds[0].set, bodyFrame);
    bodyFrame.locals.set(name, element);
    const store = `const ${value} = ${generateExpression(generator, expression.body, bodyFrame)}; if (!${isBeyond}) ${values}.push(${value});`;
    return `const ${domain} = ${set}; ${built} const ${isBeyond} = H.isBeyondBound(${domain}); const ${keys} = ${isBeyond} ? ${domain} : H.functionDomain(${domain}); if (${isBeyond}) H.cardinality(${domain}); const ${values} = []; ${generateLoop(generator, createLocal, keys, element, store)} return ${isBeyond} ? ${builder}.createLazy(${domain}, ${builtContext}) : H.constructedFunction(${domain}, ${keys}, ${values});`;
  });

const getStringLiterals = (elements: Expression[]) =>
  elements.every((element) => element.kind === "String")
    ? elements.map((element) => (element.kind === "String" ? element.value : ""))
    : undefined;

const INLINED_KINDS = new Set([
  "Identifier",
  "Number",
  "String",
  "Record",
  "Tuple",
  "SetEnumeration",
  "FieldAccess",
  "If",
  "And",
  "Or",
  "Apply",
]);

const MAX_INLINED_SIZE = 40;

const MAX_INLINED_DEPTH = 4;

// TLC evaluates an argument's LazyValue at the body's one read of it, where its code can run in place.
const getInlinedSize = (body: Expression, params: Set<string>, reads: Set<string>): number => {
  if (!INLINED_KINDS.has(body.kind)) return Infinity;
  if (body.kind === "Identifier" && isLocallyResolved(body)) {
    if (!params.has(body.name) || reads.has(body.name)) return Infinity;
    reads.add(body.name);
  }
  const children = getChildren(body);
  let size = 1;
  for (let index = 0; index < children.length && size <= MAX_INLINED_SIZE; index++) {
    size += getInlinedSize(children[index], params, reads);
  }
  return size;
};

const isInlinedCall = (generator: Generator, closure: Closure, frame: Frame) =>
  frame.context === "context" &&
  !frame.isPrimed &&
  generator.inlined.length < MAX_INLINED_DEPTH &&
  !generator.inlined.includes(closure.body) &&
  !generator.environment.bodyValues.has(closure.body) &&
  getInlinedSize(closure.body, new Set(closure.params.map((param) => param.name)), new Set()) <=
    MAX_INLINED_SIZE &&
  isPureStateOperator(closure, generator.environment);

const isDirectCall = (
  environment: Environment,
  expression: Expression & { kind: "Apply" },
  closure: Closure,
) =>
  !isAssumeProve(expression) &&
  closure.scope === undefined &&
  expression.args.length === closure.params.length &&
  closure.params.every((param) => param.arity === 0) &&
  getCalledBody(expression, closure.body, environment) === undefined;

interface HeadName {
  index: number | undefined;
  definition: { body: Expression; names: ReadonlyMap<string, HeadName> } | undefined;
  isRead: boolean;
}

interface HeadNameRead {
  name: HeadName;
  isKeptLazy: boolean;
  depth: number;
}

interface HeadWalk {
  environment: Environment;
  reads: HeadNameRead[];
  depth: number;
}

const NO_HEAD: OperatorHead = { reads: [], isTotal: false };

let isFirstReadPassed = true;

export const setFirstReadPassed = (isPassed: boolean) => {
  isFirstReadPassed = isPassed;
};

const isStrictEnvironment = (environment: Environment) =>
  isFirstReadPassed &&
  environment.runtimeModules.size > 0 &&
  !environment.callStack &&
  !environment.coverage;

const isHeadCalled = (closure: Closure, environment: Environment) =>
  isStrictEnvironment(environment) &&
  closure.scope === undefined &&
  closure.params.every((param) => param.arity === 0) &&
  isPureStateOperator(closure, environment);

const walkHead = (
  expression: Expression,
  names: ReadonlyMap<string, HeadName>,
  walk: HeadWalk,
  isInnerKeptLazy: boolean,
): boolean => {
  const environment = walk.environment;
  const walkEach = (expressions: Expression[], isLazy = isInnerKeptLazy) =>
    expressions.every((child) => walkHead(child, names, walk, isLazy));
  switch (expression.kind) {
    case "Number":
      return isTlcInteger(expression.value);
    case "String":
      return true;
    case "Identifier": {
      if (environment.boundSubstitutions.references.has(expression)) return false;
      if (isLocallyResolved(expression)) {
        const name = names.get(expression.name);
        if (name === undefined || expression.resolution?.isSelf) return false;
        if (name.isRead) return true;
        name.isRead = true;
        walk.reads.push({ name, isKeptLazy: isInnerKeptLazy, depth: walk.depth });
        if (name.definition === undefined) return true;
        walk.depth++;
        const isTotal = walkHead(
          name.definition.body,
          name.definition.names,
          walk,
          isInnerKeptLazy,
        );
        walk.depth--;
        return isTotal;
      }
      const global = findGlobalName(expression.name, environment);
      return (
        global?.kind === "Value" ||
        (global?.kind === "Definition" &&
          getCalledBody(expression, global.definition.body, environment) === undefined &&
          hasStartupValue(global.definition, environment))
      );
    }
    case "Record":
      return (
        walkEach(expression.fields.map((field) => field.value)) &&
        !hasDuplicateFields(getSortedFields(expression.fields))
      );
    case "Tuple":
      return walkEach(expression.elements);
    case "SetEnumeration":
      return walkEach(expression.elements) && expression.elements.length <= 1;
    case "FieldAccess":
      walkEach([expression.record]);
      return false;
    case "Except":
      walkEach([expression.function]);
      return false;
    case "FunctionApplication":
      if (walkEach([expression.function], true)) walkEach(expression.args);
      return false;
    case "If":
      walkEach([expression.condition]);
      return false;
    case "Case":
      walkEach(expression.arms.slice(0, 1).map((arm) => arm.condition));
      return false;
    case "And":
    case "Or":
      if (expression.operands.length === 0) return true;
      walkEach([expression.operands[0]]);
      return false;
    case "Let": {
      if (!isSupportedLet(expression, environment) || expression.instances?.length) return false;
      const scope = new Map(names);
      for (const definition of expression.definitions)
        scope.set(definition.name, {
          index: undefined,
          definition: { body: definition.body, names: new Map(scope) },
          isRead: false,
        });
      return walkHead(expression.body, scope, walk, isInnerKeptLazy);
    }
    case "Apply":
      return walkApplyHead(expression, names, walk, isInnerKeptLazy);
    default:
      return false;
  }
};

const walkApplyHead = (
  expression: Expression & { kind: "Apply" },
  names: ReadonlyMap<string, HeadName>,
  walk: HeadWalk,
  isInnerKeptLazy: boolean,
) => {
  const environment = walk.environment;
  const args = expression.args;
  if (isLocallyResolved(expression) || isAssumeProve(expression)) return false;
  if (
    expression.operator === "=>" ||
    expression.operator === "~" ||
    expression.operator === "<=>"
  ) {
    walkHead(args[0], names, walk, isInnerKeptLazy);
    return false;
  }
  const callee = resolveGlobalOperator(expression.operator, environment);
  if (callee?.kind === "Closure") {
    if (!isDirectCall(environment, expression, callee) || !isHeadCalled(callee, environment)) {
      return false;
    }
    const head = getOperatorHead(callee, environment);
    return (
      head.reads.every((read) =>
        walkHead(args[read.index], names, walk, isInnerKeptLazy || read.isKeptLazy),
      ) && head.isTotal
    );
  }
  if (callee?.kind !== "Builtin") return false;
  if (callee.kept !== undefined && args.length === 2) {
    walkHead(args[0], names, walk, true);
    return false;
  }
  if (callee.isLazy || !args.every((argument) => isValueArgument(argument, environment)))
    return false;
  args.every((argument) => walkHead(argument, names, walk, isInnerKeptLazy));
  return false;
};

const getOperatorHead = (closure: Closure, environment: Environment): OperatorHead => {
  const code = getOperatorCode(closure, environment);
  if (code.head !== undefined) return code.head;
  code.head = NO_HEAD;
  if (!isHeadCalled(closure, environment)) return code.head;
  const names = new Map(
    closure.params.map((param, index): [string, HeadName] => [
      param.name,
      { index, definition: undefined, isRead: false },
    ]),
  );
  const walk: HeadWalk = { environment, reads: [], depth: 0 };
  const isTotal = walkHead(closure.body, names, walk, false);
  code.head = {
    reads: walk.reads.flatMap((read) =>
      read.name.index === undefined
        ? []
        : [{ index: read.name.index, isKeptLazy: read.isKeptLazy }],
    ),
    isTotal,
  };
  return code.head;
};

const generateCompiledThunk = (generator: Generator, expression: Expression, frame: Frame) => {
  const hasOuterEmptied = generator.hasEmptied;
  generator.hasEmptied = false;
  const code = generateExpression(generator, expression, {
    context: "context",
    state: "state",
    next: "next",
    isPrimed: false,
    locals: frame.locals,
    bindings: frame.bindings,
    substitutions: frame.substitutions,
    isDetached: true,
  });
  const declarations = generator.hasEmptied ? " let emptied;" : "";
  generator.hasEmptied = hasOuterEmptied;
  return `H.thunk(${addReference(generator, expression)}, (context) => { const state = context.state; const next = context.next; let primed;${declarations} let applied; return ${code}; }, ${frame.context})`;
};

const generateArgumentBinding = (generator: Generator, argument: Expression, frame: Frame) => {
  if (argument.kind === "String" || (argument.kind === "Number" && isTlcInteger(argument.value))) {
    return addReference(generator, {
      kind: "Value",
      value: argument.value,
      argument,
      isSelf: false,
    });
  }
  if (argument.kind === "Identifier" && !argument.resolution?.isSelf) {
    const substitution = frame.substitutions.get(argument.name);
    if (substitution !== undefined && isLocallyResolved(argument)) {
      return generateArgumentBinding(generator, substitution.argument, substitution.frame);
    }
    const binding = frame.bindings.get(argument.name);
    if (binding !== undefined && isLocallyResolved(argument)) return binding;
    const local = frame.locals.get(argument.name);
    if (local !== undefined) return `H.valueBinding(${local})`;
    const environment = generator.environment;
    const substitute = environment.boundSubstitutions.references.get(argument);
    const global =
      isLocallyResolved(argument) || substitute !== undefined
        ? undefined
        : findGlobalName(argument.name, environment);
    const value =
      global?.kind === "Value"
        ? global.value
        : global?.kind === "Definition" &&
            isStrictEnvironment(environment) &&
            getCalledBody(argument, global.definition.body, environment) === undefined
          ? getStartupValue(global.definition, environment)
          : undefined;
    if (value !== undefined) {
      return addReference(generator, { kind: "Value", value, argument: undefined, isSelf: false });
    }
  }
  const record = argument.kind === "FieldAccess" ? argument.record : undefined;
  const local =
    record?.kind === "Identifier" &&
    !(frame.substitutions.has(record.name) && isLocallyResolved(record)) &&
    isStrictEnvironment(generator.environment)
      ? frame.locals.get(record.name)
      : undefined;
  if (argument.kind === "FieldAccess" && local !== undefined) {
    return `(H.fieldBinding(${local}, ${JSON.stringify(argument.field)}) ?? ${generateCompiledThunk(generator, argument, frame)})`;
  }
  return generateCompiledThunk(generator, argument, frame);
};

const generateApply = (
  generator: Generator,
  expression: Expression & { kind: "Apply" },
  frame: Frame,
) => {
  const args = expression.args;
  if (expression.operator === "=>") {
    const left = generateExpression(generator, args[0], frame);
    const right = generateExpression(generator, args[1], frame);
    const reference = addReference(generator, expression);
    return `(H.implication(${left}, ${reference}, "P") ? H.implication(${right}, ${reference}, "Q") : true)`;
  }
  if (expression.operator === "~" && args.length === 1) {
    return `H.negate(${generateExpression(generator, args[0], frame)}, ${addReference(generator, expression)})`;
  }
  if (expression.operator === "<=>") {
    return `H.equivalent(${generateExpression(generator, args[0], frame)}, ${generateExpression(generator, args[1], frame)}, ${addReference(generator, expression)})`;
  }
  if (isLocallyResolved(expression)) return generateDelegate(generator, expression, frame);
  const builtin = resolveGlobalOperator(expression.operator, generator.environment);
  if (
    builtin?.kind === "Closure" &&
    frame.isDetached &&
    isDirectCall(generator.environment, expression, builtin)
  ) {
    if (isInlinedCall(generator, builtin, frame)) {
      generator.inlined.push(builtin.body);
      const body = generateExpression(generator, builtin.body, {
        context: frame.context,
        state: frame.state,
        next: frame.next,
        isPrimed: frame.isPrimed,
        locals: new Map(),
        bindings: new Map(),
        substitutions: new Map(
          builtin.params.map((param, index) => [param.name, { argument: args[index], frame }]),
        ),
        isDetached: true,
      });
      generator.inlined.pop();
      return body;
    }
    const environment = generator.environment;
    const code = addReference(generator, getOperatorCode(builtin, environment));
    const reads = getOperatorHead(builtin, environment).reads;
    if (
      reads.length > 0 &&
      reads.every(
        (read) => !read.isKeptLazy || isConstructionFree(args[read.index], frame, environment),
      )
    ) {
      const values = reads.map((read) => generateExpression(generator, args[read.index], frame));
      const bindings = args.flatMap((argument, index) =>
        reads.some((read) => read.index === index)
          ? []
          : [generateArgumentBinding(generator, argument, frame)],
      );
      return `${code}.strict(${[frame.context, ...values, ...bindings].join(", ")})`;
    }
    const bindings = args.map((argument) => generateArgumentBinding(generator, argument, frame));
    return `${code}.call(${[frame.context, ...bindings].join(", ")})`;
  }
  if (builtin?.kind !== "Builtin") return generateDelegate(generator, expression, frame);
  if (builtin.kept !== undefined && args.length === 2) {
    const kept = addReference(generator, builtin.kept);
    const lazy = `H.lazyArgument(${addReference(generator, args[1])}, ${getDelegateContext(generator, args[1], frame)})`;
    return `(applied = ${generateKeptLazy(generator, args[0], frame)}, ${kept}.accepts(applied) ? ${kept}.evaluate(applied, ${generateKeptLazy(generator, args[1], frame)}, ${frame.context}) : ${addReference(generator, builtin)}.evaluate([applied, ${lazy}], ${frame.context}))`;
  }
  if (builtin.name === "DOMAIN") {
    const domain = addReference(generator, getDomainOperator(expression));
    return `${domain}(${generateExpression(generator, args[0], frame)})`;
  }
  if (builtin.name === "\\subseteq" && builtin.evaluateBinary && args.length === 2) {
    const subset = addReference(generator, getSubsetOperator(expression, builtin.evaluateBinary));
    return `${subset}(${generateExpression(generator, args[0], frame)}, ${generateExpression(generator, args[1], frame)})`;
  }
  const environment = generator.environment;
  if (builtin.evaluateUnary && args.length === 1 && isValueArgument(args[0], environment)) {
    const operation = addReference(generator, builtin.evaluateUnary);
    return `${operation}(${generateExpression(generator, args[0], frame)})`;
  }
  const strings =
    (builtin.name === "\\in" || builtin.name === "\\notin") &&
    args.length === 2 &&
    args[1].kind === "SetEnumeration" &&
    isValueArgument(args[0], environment)
      ? getStringLiterals(args[1].elements)
      : undefined;
  if (strings) {
    const isNegated = builtin.name === "\\notin";
    return `H.inStrings(${generateExpression(generator, args[0], frame)}, ${addReference(generator, strings)}, ${isNegated})`;
  }
  const isBinary =
    args.length === 2 &&
    isValueArgument(args[0], environment) &&
    isValueArgument(args[1], environment);
  if (builtin.evaluateBinary && isBinary) {
    const operation = addReference(generator, builtin.evaluateBinary);
    return `${operation}(${generateExpression(generator, args[0], frame)}, ${generateExpression(generator, args[1], frame)})`;
  }
  if (
    !builtin.isLazy &&
    args.every(
      (argument) => argument.kind === "Lambda" || isGeneratedValue(argument, frame, environment),
    )
  ) {
    return `${addReference(generator, builtin)}.evaluate([${args.map((argument) => (argument.kind === "Lambda" ? generateLambda(generator, argument, frame) : generateExpression(generator, argument, frame))).join(", ")}], ${frame.context})`;
  }
  return generateDelegate(generator, expression, frame);
};

const generateLambda = (
  generator: Generator,
  lambda: Expression & { kind: "Lambda" },
  frame: Frame,
) => {
  const values = createLocal(generator);
  const lambdaFrame = { ...frame, locals: new Map(frame.locals) };
  const declarations = lambda.params.map((param, index) => {
    const local = createLocal(generator);
    lambdaFrame.locals.set(param, local);
    return `const ${local} = ${values}[${index}];`;
  });
  const call = generateHelper(
    generator,
    lambdaFrame,
    (bodyFrame) => `return ${generateExpression(generator, lambda.body, bodyFrame)};`,
  );
  return `{ kind: "Operator", name: "LAMBDA", arity: ${lambda.params.length}, call: (${values}) => { ${declarations.join(" ")} return ${call}; } }`;
};

const isGeneratedValue = (argument: Expression, frame: Frame, environment: Environment) =>
  isValueArgument(argument, environment) &&
  (argument.kind !== "Identifier" ||
    !isLocallyResolved(argument) ||
    frame.locals.has(argument.name) ||
    frame.bindings.has(argument.name) ||
    frame.substitutions.has(argument.name));

const isConstructionFree = (
  expression: Expression,
  frame: Frame,
  environment: Environment,
): boolean => {
  switch (expression.kind) {
    case "Identifier": {
      if (frame.locals.has(expression.name)) return true;
      if (isLocallyResolved(expression)) return false;
      const global = findGlobalName(expression.name, environment);
      return global?.kind === "Variable" || global?.kind === "Value";
    }
    case "Prime":
      return isConstructionFree(expression.expression, frame, environment);
    case "FieldAccess":
      return isConstructionFree(expression.record, frame, environment);
    case "FunctionApplication":
      return [expression.function, ...expression.args].every((child) =>
        isConstructionFree(child, frame, environment),
      );
    default:
      return false;
  }
};

const isReadOnly = (expression: Expression): boolean => {
  switch (expression.kind) {
    case "Identifier":
    case "Number":
    case "String":
      return true;
    case "FieldAccess":
      return isReadOnly(expression.record);
    case "FunctionApplication":
      return [expression.function, ...expression.args].every(isReadOnly);
    default:
      return false;
  }
};

const generateKeptLazy = (generator: Generator, expression: Expression, frame: Frame) => {
  const keepLazyFrame = { ...frame, context: `H.keepLazyContext(${frame.context})` };
  return isConstructionFree(expression, frame, generator.environment)
    ? generateExpression(generator, expression, { ...frame, isKeptLazy: true })
    : isReadOnly(expression)
      ? generateExpression(generator, expression, keepLazyFrame)
      : generateDelegate(generator, expression, keepLazyFrame);
};

const generateExpression = (generator: Generator, expression: Expression, frame: Frame): string => {
  const generate = (node: Expression, nodeFrame = frame) =>
    generateExpression(generator, node, nodeFrame);
  switch (expression.kind) {
    case "Number":
      if (isTlcInteger(expression.value)) return String(expression.value);
      return generateDelegate(generator, expression, frame);
    case "String":
      return JSON.stringify(expression.value);
    case "Identifier": {
      const substitution = frame.substitutions.get(expression.name);
      if (substitution !== undefined && isLocallyResolved(expression)) {
        return generateExpression(generator, substitution.argument, substitution.frame);
      }
      const local = frame.locals.get(expression.name);
      if (local) return local;
      const binding = frame.bindings.get(expression.name);
      if (binding !== undefined && isLocallyResolved(expression)) {
        return `H.read(${binding}, ${frame.context})`;
      }
      if (isLocallyResolved(expression)) {
        generator.isUnsupported ||= frame.isDetached;
        return generateDelegate(generator, expression, frame);
      }
      const global = findGlobalName(expression.name, generator.environment);
      if (global?.kind === "Variable") {
        const name = JSON.stringify(expression.name);
        const node = addReference(generator, expression);
        return `(${frame.state}?.[${global.index}] ?? H.unassigned(${name}, ${node}))`;
      }
      if (global?.kind === "Value") return addReference(generator, global.value);
      if (
        frame.isDetached &&
        global?.kind === "Definition" &&
        getCalledBody(expression, global.definition.body, generator.environment) === undefined &&
        !isDefinitionTlcEval(global.definition, generator.environment)
      ) {
        return `${addReference(generator, getEvaluator(expression, generator.environment))}(${frame.context})`;
      }
      return generateDelegate(generator, expression, frame);
    }
    case "Apply":
      return generateApply(generator, expression, frame);
    case "And":
    case "Or": {
      if (expression.operands.length === 0) return String(expression.kind === "And");
      const node = addReference(generator, expression);
      const operator = expression.kind === "And" ? " && " : " || ";
      return `(${expression.operands.map((operand, index) => `H.junct(${generate(operand)}, ${node}, ${index})`).join(operator)})`;
    }
    case "If":
      return `(H.condition(${generate(expression.condition)}, ${addReference(generator, expression)}) ? ${generate(expression.consequent)} : ${generate(expression.alternative)})`;
    case "Case": {
      if (!frame.isDetached) return generateDelegate(generator, expression, frame);
      const other = expression.other
        ? generate(expression.other)
        : `H.caseExhausted(${addReference(generator, expression)})`;
      return expression.arms.reduceRight(
        (rest, arm) =>
          `(H.caseCondition(${generate(arm.condition)}, ${addReference(generator, arm.condition)}) ? ${generate(arm.body)} : ${rest})`,
        other,
      );
    }
    case "Let":
      if (!frame.isDetached || !isSupportedLet(expression, generator.environment)) {
        return generateDelegate(generator, expression, frame);
      }
      return generateHelper(
        generator,
        frame,
        (bodyFrame) =>
          `${generateLetDeclarations(generator, expression, bodyFrame)} return ${generateExpression(generator, expression.body, bodyFrame)};`,
      );
    case "Except":
      if (!frame.isDetached) return generateDelegate(generator, expression, frame);
      if (isKeptLazy(expression, generator.environment)) {
        keepLazy(expression.function, generator.environment);
      }
      return generateHelper(generator, frame, (bodyFrame) => {
        const current = createLocal(generator);
        const node = addReference(generator, expression);
        const evaluatedFunction = generate(expression.function, bodyFrame);
        const updates = expression.updates.map((update) => {
          const keys = update.path.map((step) =>
            step.kind === "Field"
              ? JSON.stringify(step.name)
              : step.args.length === 1
                ? generate(step.args[0], bodyFrame)
                : `H.tuple([${step.args.map((argument) => generate(argument, bodyFrame)).join(", ")}])`,
          );
          const previous = createLocal(generator);
          const isFound = createLocal(generator);
          const value = generate(update.value, {
            ...bodyFrame,
            locals: new Map(bodyFrame.locals).set("@", previous),
          });
          return `let ${isFound} = false; ${current} = H.update(${current}, [${keys.join(", ")}], 0, (${previous}) => { ${isFound} = true; return ${value}; }); if (!${isFound}) H.exceptMissed(${node}, ${bodyFrame.context});`;
        });
        return `let ${current} = ${evaluatedFunction}; ${updates.join(" ")} return ${current};`;
      });
    case "ExceptAt":
      return frame.locals.get("@") ?? generateDelegate(generator, expression, frame);
    case "FunctionApplication": {
      keepLazy(expression.function, generator.environment);
      const evaluatedFunction = generateKeptLazy(generator, expression.function, frame);
      const functionCode = `(applied = ${evaluatedFunction}, typeof applied === "object" && (applied.kind === "Function" || applied.kind === "LazyFunction") ? applied : H.expectFunction(applied, ${addReference(generator, expression)}))`;
      const describeMissing = getMissingArgumentDescriber(generator.environment.runtime.version);
      const isKeepLazy = frame.isKeptLazy ? "true" : `${frame.context}.isKeepLazy === true`;
      const rest = `, ${describeMissing ? addReference(generator, describeMissing) : "undefined"}, ${isKeepLazy}`;
      if (expression.args.length === 1)
        return `H.apply(${functionCode}, ${generate(expression.args[0])}${rest})`;
      return `H.apply(${functionCode}, H.tuple([${expression.args.map((argument) => generate(argument)).join(", ")}])${rest})`;
    }
    case "FieldAccess":
      return `${addReference(generator, getFieldSelector(expression))}(${generate(expression.record)})`;
    case "Record": {
      const fields = getSortedFields(expression.fields);
      if (hasDuplicateFields(fields)) return generateDelegate(generator, expression, frame);
      const sortedNames = fields.map((field) => field.name);
      const shape = getRecordShape(sortedNames);
      const names = addReference(generator, sortedNames);
      const values = `[${expression.fields.map((field) => generate(field.value)).join(", ")}]`;
      const writtenNames = expression.fields.map((field) => field.name);
      if (writtenNames.every((name, index) => name === fields[index].name)) {
        return `H.record(${names}, ${values}, ${shape})`;
      }
      const writtenIndexes = addReference(
        generator,
        fields.map((field) => expression.fields.indexOf(field)),
      );
      return `H.writtenRecord(${names}, ${writtenIndexes}, ${values}, ${addReference(generator, writtenNames)}, ${shape})`;
    }
    case "Tuple": {
      const constant = getIntegerTuple(expression.elements);
      return constant === undefined
        ? `H.tuple([${expression.elements.map((element) => generate(element)).join(", ")}])`
        : addReference(generator, constant);
    }
    case "SetEnumeration":
      return `H.set([${expression.elements.map((element) => generate(element)).join(", ")}])`;
    case "Prime":
      if (frame.isPrimed) return generateDelegate(generator, expression, frame);
      return generate(expression.expression, {
        context: `(primed ??= H.prime(${frame.context}))`,
        state: frame.next,
        next: "undefined",
        isPrimed: true,
        locals: frame.locals,
        bindings: frame.bindings,
        substitutions: frame.substitutions,
        isDetached: frame.isDetached,
      });
    case "Unchanged": {
      const primed = generate({
        kind: "Prime",
        expression: expression.expression,
        location: expression.location,
      });
      generator.hasEmptied = true;
      const empty = generate(expression.expression, {
        context: `(emptied ??= ${addReference(generator, toEmptyContext)}(${frame.context}))`,
        state: frame.state,
        next: "undefined",
        isPrimed: false,
        locals: frame.locals,
        bindings: frame.bindings,
        substitutions: frame.substitutions,
        isDetached: frame.isDetached,
      });
      const evaluated = `H.equal(${empty}, ${primed})`;
      const subscript = expression.expression;
      const variables = getUnchangedVariables(subscript, generator.environment);
      if (
        !variables ||
        variables.length === 0 ||
        (subscript.kind === "Identifier" && generator.environment.variableIndex.has(subscript.name))
      ) {
        return evaluated;
      }
      const isAssigned = variables
        .map(
          (variable) =>
            `${frame.state}?.[${variable.index}] !== undefined && ${frame.next}?.[${variable.index}] !== undefined`,
        )
        .join(" && ");
      const isUnchanged = variables
        .map(
          (variable) =>
            `H.equal(${frame.state}[${variable.index}], ${frame.next}[${variable.index}])`,
        )
        .join(" && ");
      return `(${isAssigned} ? ${isUnchanged} : ${evaluated})`;
    }
    case "Forall":
    case "Exists":
      if (expression.bounds.every((bound) => bound.pattern.kind === "Name")) {
        return generateQuantifier(generator, expression, frame);
      }
      return generateDelegate(generator, expression, frame);
    case "Choose":
      if (expression.set && expression.pattern.kind === "Name") {
        return generateChoose(
          generator,
          expression,
          expression.set,
          expression.pattern.name,
          frame,
        );
      }
      return generateDelegate(generator, expression, frame);
    case "FunctionConstruction": {
      const bound = expression.bounds[0];
      if (
        expression.bounds.length === 1 &&
        bound.pattern.kind === "Name" &&
        !isRecursiveConstruction(expression) &&
        !isKeptLazy(expression, generator.environment)
      ) {
        return generateFunctionConstruction(generator, expression, bound.pattern.name, frame);
      }
      return generateDelegate(generator, expression, frame);
    }
    case "SetFilter":
      if (expression.bound.pattern.kind === "Name") {
        return generateSetFilter(generator, expression, expression.bound.pattern.name, frame);
      }
      return generateDelegate(generator, expression, frame);
    default:
      return generateDelegate(generator, expression, frame);
  }
};

const createGenerator = (
  environment: Environment,
  root: Expression,
  hasTlcEval: boolean | undefined,
): Generator => ({
  environment,
  references: [],
  helpers: [],
  counter: 0,
  hasEmptied: false,
  hasTlcEval,
  root,
  isUnsupported: false,
  inlined: [],
});

const GENERATED_HELPERS = createGeneratedHelpers();
const GENERATED_HELPER_COUNT = Object.keys(GENERATED_HELPERS).length;

const createGeneratedFunction = (
  generator: Generator,
  body: string,
  signature?: string[],
): OperatorCode["strict"] | undefined => {
  if (signature !== undefined && generator.isUnsupported) return undefined;
  if (GENERATED_HELPER_COUNT + generator.references.length > MAX_PARAMETERS) return undefined;
  let parameters = "";
  if (signature !== undefined) {
    for (let index = 0; index < signature.length; index++) {
      parameters += `, ${signature[index]}`;
    }
  }
  const helpersSource = generator.helpers.length > 0 ? `${generator.helpers.join("\n")}\n` : "";
  const source = `${helpersSource}return (context${parameters}) => { const state = context.state; const next = context.next; let primed;${generator.hasEmptied ? " let emptied;" : ""} let applied; ${body} };`;
  const factory = new Function("implication", "H,R", source);
  return factory(GENERATED_HELPERS.implication, GENERATED_HELPERS, generator.references);
};

const generateEvaluator = (
  expression: Expression,
  environment: Environment,
): Evaluator | undefined => {
  const generator = createGenerator(
    environment,
    expression,
    environment.facts.hasTlcEval ? true : undefined,
  );
  const frame: Frame = {
    context: "context",
    state: "state",
    next: "next",
    isPrimed: false,
    locals: new Map(),
    bindings: new Map(),
    substitutions: new Map(),
    isDetached: false,
  };
  const body = generateExpression(generator, expression, frame);
  if (body === "R[0](context)") return getEvaluator(expression, environment);
  if (generator.helpers.length === 0) {
    if (body === "R[0]") {
      const value = generator.references[0];
      if (
        typeof value === "boolean" ||
        typeof value === "number" ||
        typeof value === "string" ||
        (typeof value === "object" && value !== null && "kind" in value)
      ) {
        return () => value as Value;
      }
    }
    if (body === "R[0](R[1](context))") {
      const fn = generator.references[0];
      const arg = generator.references[1];
      if (typeof fn === "function" && typeof arg === "function") {
        return (context) => fn(arg(context));
      }
    }
    if (body === "R[0](R[1](R[2](context)))") {
      const f0 = generator.references[0];
      const f1 = generator.references[1];
      const f2 = generator.references[2];
      if (typeof f0 === "function" && typeof f1 === "function" && typeof f2 === "function") {
        return (context) => f0(f1(f2(context)));
      }
    }
    if (body === "R[0](R[1](context), R[2])") {
      const fn = generator.references[0];
      const arg0 = generator.references[1];
      const arg1 = generator.references[2];
      if (typeof fn === "function" && typeof arg0 === "function") {
        return (context) => fn(arg0(context), arg1);
      }
    }
    if (body === "R[0](R[1](context), R[2](context))") {
      const fn = generator.references[0];
      const arg0 = generator.references[1];
      const arg1 = generator.references[2];
      if (typeof fn === "function" && typeof arg0 === "function" && typeof arg1 === "function") {
        return (context) => fn(arg0(context), arg1(context));
      }
    }
  }
  return createGeneratedFunction(generator, `return ${body};`);
};

const isEagerCodegen = globalThis.process?.env.TLA_TS_EAGER_CODEGEN !== undefined;

export const getEntryCode = (expression: Expression, environment: Environment): Evaluator => {
  if (
    !environment.isCodeGenerationAllowed ||
    !GENERATED_KINDS.has(expression.kind) ||
    environment.bodyValues.has(expression)
  ) {
    return getEvaluator(expression, environment);
  }
  if (isEagerCodegen) {
    return generateEvaluator(expression, environment) ?? getEvaluator(expression, environment);
  }
  const interpreted = getEvaluator(expression, environment);
  let tier: Evaluator = (context) => {
    tier = (laterContext) => {
      tier = generateEvaluator(expression, environment) ?? interpreted;
      return tier(laterContext);
    };
    return interpreted(context);
  };
  return (context) => tier(context);
};

const OPERATOR_KINDS = new Set([...GENERATED_KINDS, "Case", "Let", "Except"]);

interface TailLoop {
  closure: Closure;
  isRuntime: boolean;
  parameters: string[];
}

const isSupportedLet = (expression: Expression & { kind: "Let" }, environment: Environment) =>
  !environment.boundSubstitutions.lets.has(expression) &&
  expression.definitions.every(
    (definition) =>
      definition.kind === "Operator" && definition.params.length === 0 && !definition.isRecursive,
  );

const getFirstDefinitions = (
  generator: Generator,
  expression: Expression & { kind: "Let" },
  frame: Frame,
) => {
  const environment = generator.environment;
  if (!isStrictEnvironment(environment) || expression.instances?.length) return [];
  const names = new Map<string, HeadName>();
  for (const name of frame.bindings.keys())
    names.set(name, { index: undefined, definition: undefined, isRead: false });
  for (const name of frame.locals.keys())
    names.set(name, { index: undefined, definition: undefined, isRead: true });
  for (const name of frame.substitutions.keys()) names.delete(name);
  const definitions = new Map<HeadName, Definition>();
  for (const definition of expression.definitions) {
    const name = {
      index: undefined,
      definition: { body: definition.body, names: new Map(names) },
      isRead: false,
    };
    names.set(definition.name, name);
    definitions.set(name, definition);
  }
  const walk: HeadWalk = { environment, reads: [], depth: 0 };
  walkHead(expression.body, names, walk, false);
  const reads = walk.reads.filter((read) => read.depth === 0);
  const firstOther = reads.findIndex((read) => {
    const definition = definitions.get(read.name);
    return (
      definition === undefined ||
      (read.isKeptLazy && !isConstructionFree(definition.body, frame, environment))
    );
  });
  return reads
    .slice(0, firstOther === -1 ? reads.length : firstOther)
    .flatMap((read) => definitions.get(read.name) ?? []);
};

const generateLetDeclarations = (
  generator: Generator,
  expression: Expression & { kind: "Let" },
  bodyFrame: Frame,
) => {
  const first = getFirstDefinitions(generator, expression, bodyFrame);
  const locals = new Map(first.map((definition) => [definition, createLocal(generator)]));
  const declarations = first.map((definition) => `let ${locals.get(definition)};`);
  const thunks = expression.definitions.map((definition) => {
    const local = locals.get(definition);
    if (local !== undefined) {
      bodyFrame.locals.set(definition.name, local);
      return "";
    }
    const binding = createLocal(generator);
    const thunk = generateCompiledThunk(generator, definition.body, bodyFrame);
    bodyFrame.bindings.set(definition.name, binding);
    return `const ${binding} = ${thunk};`;
  });
  const values = first.map(
    (definition) =>
      `${locals.get(definition)} = ${generateExpression(generator, definition.body, bodyFrame)};`,
  );
  return [...declarations, ...thunks, ...values].join(" ");
};

const isSelfCall = (expression: Expression, loop: TailLoop, environment: Environment) => {
  if (
    expression.kind !== "Apply" ||
    getKeyName(expression.operator) !== loop.closure.name ||
    isLocallyResolved(expression) ||
    expression.args.length !== loop.parameters.length
  ) {
    return false;
  }
  const callee = resolveGlobalOperator(expression.operator, environment);
  return callee?.kind === "Closure" && callee.body === loop.closure.body;
};

const hasTailCall = (expression: Expression, loop: TailLoop, environment: Environment): boolean => {
  if (expression.kind === "If") {
    return (
      hasTailCall(expression.consequent, loop, environment) ||
      hasTailCall(expression.alternative, loop, environment)
    );
  }
  if (expression.kind === "Case" && loop.isRuntime) {
    return (
      expression.arms.some((arm) => hasTailCall(arm.body, loop, environment)) ||
      (expression.other !== undefined && hasTailCall(expression.other, loop, environment))
    );
  }
  if (expression.kind === "Let") {
    return (
      !expression.definitions.some((definition) => definition.name === loop.closure.name) &&
      hasTailCall(expression.body, loop, environment)
    );
  }
  return isSelfCall(expression, loop, environment);
};

const generateTailStatement = (
  generator: Generator,
  expression: Expression,
  frame: Frame,
  loop: TailLoop,
): string => {
  if (!hasTailCall(expression, loop, generator.environment)) {
    return `return ${generateExpression(generator, expression, frame)};`;
  }
  if (expression.kind === "If") {
    return `if (H.condition(${generateExpression(generator, expression.condition, frame)}, ${addReference(generator, expression)})) { ${generateTailStatement(generator, expression.consequent, frame, loop)} } else { ${generateTailStatement(generator, expression.alternative, frame, loop)} }`;
  }
  if (expression.kind === "Case" && loop.isRuntime) {
    const other = expression.other
      ? generateTailStatement(generator, expression.other, frame, loop)
      : `H.caseExhausted(${addReference(generator, expression)});`;
    return expression.arms.reduceRight(
      (rest, arm) =>
        `if (H.caseCondition(${generateExpression(generator, arm.condition, frame)}, ${addReference(generator, arm.condition)})) { ${generateTailStatement(generator, arm.body, frame, loop)} } else { ${rest} }`,
      other,
    );
  }
  if (expression.kind === "Let") {
    generator.isUnsupported ||= !isSupportedLet(expression, generator.environment);
    const bodyFrame = {
      ...frame,
      locals: new Map(frame.locals),
      bindings: new Map(frame.bindings),
    };
    const declarations = generateLetDeclarations(generator, expression, bodyFrame);
    return `{ ${declarations} ${generateTailStatement(generator, expression.body, bodyFrame, loop)} }`;
  }
  if (expression.kind !== "Apply") return "";
  const bindings = expression.args.map((argument) =>
    loop.isRuntime &&
    argument.kind !== "Identifier" &&
    argument.kind !== "String" &&
    argument.kind !== "Number"
      ? `H.valueBinding(${generateExpression(generator, argument, frame)})`
      : generateArgumentBinding(generator, argument, frame),
  );
  const assignments = bindings.map((binding, index) => `${loop.parameters[index]} = ${binding};`);
  const turn = loop.isRuntime ? "" : ` if (++turn === ${TAIL_CALL_LIMIT}) H.overflow();`;
  return `${assignments.join(" ")}${turn} continue;`;
};

export const generateOperator = (
  closure: Closure,
  environment: Environment,
): OperatorCode["strict"] | undefined => {
  if (!OPERATOR_KINDS.has(closure.body.kind)) return undefined;
  if (!environment.isCodeGenerationAllowed) return undefined;
  const hasTlcEval =
    closure.definition !== undefined && !environment.bodyValues.has(closure.body)
      ? isDefinitionTlcEval(closure.definition, environment)
      : environment.facts.hasTlcEval
        ? true
        : undefined;
  const generator = createGenerator(environment, closure.body, hasTlcEval);
  const parameters = closure.params.map((_param, index) => `binding${index}`);
  const reads = getOperatorHead(closure, environment).reads;
  const values = reads.map((read) => `value${read.index}`);
  const lazyIndexes = closure.params.flatMap((_param, index) =>
    reads.some((read) => read.index === index) ? [] : [index],
  );
  const loop = {
    closure,
    isRuntime: isRuntimeBody(closure.body, environment),
    parameters: closure.params.map((_param, index) => `tail${index}`),
  };
  const isLooped = hasTailCall(closure.body, loop, environment);
  const frame: Frame = {
    context: "context",
    state: "state",
    next: "next",
    isPrimed: false,
    locals: new Map(
      isLooped
        ? []
        : reads.map((read, position) => [closure.params[read.index].name, values[position]]),
    ),
    bindings: new Map(
      (isLooped ? closure.params.map((_param, index) => index) : lazyIndexes).map((index) => [
        closure.params[index].name,
        parameters[index],
      ]),
    ),
    substitutions: new Map(),
    isDetached: true,
  };
  const loopStart = reads
    .map(
      (read, position) =>
        `let ${loop.parameters[read.index]} = H.valueBinding(${values[position]});`,
    )
    .join(" ");
  const body = isLooped
    ? `${loopStart} for (let turn = 0; ; ) { ${parameters.map((parameter, index) => `const ${parameter} = ${loop.parameters[index]};`).join(" ")} ${generateTailStatement(generator, closure.body, frame, loop)} }`
    : `return ${generateExpression(generator, closure.body, frame)};`;
  const signature = [
    ...values,
    ...lazyIndexes.map((index) => (isLooped ? loop.parameters : parameters)[index]),
  ];
  return createGeneratedFunction(generator, body, signature);
};
