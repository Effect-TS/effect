import ts from "@typescript/typescript6";
import { TlaTypeScriptError } from "../errors";
import { getPresent } from "../get-present";
import { createNames, type Names } from "./names";
import {
  formatProofString,
  getDomain,
  getIndexValueType,
  isBooleanType,
  isNumberType,
  isPrimitiveType,
  isSetType,
  isStringType,
} from "./proof-domains";

const Kind = ts.SyntaxKind;

export type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

export interface StateVariable {
  symbol: ts.Symbol;
  name: string;
  node: ts.VariableDeclaration;
  type: ts.Type;
}

export interface ProofConstant {
  symbol: ts.Symbol;
  name: string;
  node: ts.VariableDeclaration;
}

export interface ProofFunction {
  symbol: ts.Symbol;
  name: string;
  node: FunctionNode;
  isExported: boolean;
  isWriting: boolean;
  isRoot: boolean;
}

export interface ProofModule {
  checker: ts.TypeChecker;
  variables: readonly StateVariable[];
  constants: ReadonlyMap<ts.Symbol, ProofConstant>;
  functions: ReadonlyMap<ts.Symbol, ProofFunction>;
  /** The names the module defines at its top level, which a parameter or a bound name avoids. */
  takenNames: ReadonlySet<string>;
}

export interface Parameter {
  name: string;
  domain: string;
}

export interface Definition {
  name: string;
  text: string;
}

export interface Operator {
  name: string;
  parameters: Parameter[];
}

export interface Action extends Operator {
  guard?: string;
  breakStep?: string;
  text: string;
}

interface Conditional {
  condition: Value;
  whenTrue: Value;
  whenFalse: Value;
}

interface Value {
  text: string;
  precedence: number;
  /** Whether the text is a name or a literal, which a LET binding wouldn't shorten. */
  isSimple?: boolean;
  conditional?: Conditional;
  /** The state path an object local was read from, with each index as [], which a write under it stales. */
  alias?: string;
  /** The state path whose write may have changed the object, after which a read is an error. */
  stale?: string;
}

interface Binding {
  name: string;
  value: string;
}

interface Environment {
  transfer?: "break" | "continue";
  values: Map<ts.Symbol, Value>;
  returned: Value | undefined;
}

interface Scope {
  inLoop?: boolean;
  environment: Environment;
  names: Names;
  lets: Binding[];
  localFunctions: Map<ts.Symbol, FunctionNode>;
}

type Tree =
  | { kind: "leaf"; environment: Environment; isDone: boolean }
  | { kind: "branch"; condition: Value; whenTrue: Tree; whenFalse: Tree };

type PathKey = { kind: "field"; name: string } | { kind: "index"; value: Value };

interface Target {
  symbol: ts.Symbol;
  root: Value;
  keys: PathKey[];
  /** The path as an alias shape, for a target rooted at a state variable. */
  shape: string | undefined;
}

interface Mutation {
  environment: Environment;
  value: Value;
}

interface BinaryOperator {
  token: string;
  precedence: number;
  associativity: "both" | "left" | "none";
}

type Segment = { kind: "spread"; value: Value } | { kind: "elements"; values: Value[] };

const ATOM = 100;

const PREFIX_NOT = 4;

const PREFIX_DOMAIN = 9;

const PREFIX_MINUS = 12;

const SET_ENUMERATION = 8;

const CONDITIONAL = 0;

const LINE_WIDTH = 80;

// TLA+ gives conjunction and disjunction the same precedence. Preserve
// the TypeScript tree when combining them, including on the left.
const CONJUNCTION: BinaryOperator = { token: "/\\", precedence: 3, associativity: "none" };
const DISJUNCTION: BinaryOperator = { token: "\\/", precedence: 3, associativity: "none" };
const EQUAL: BinaryOperator = { token: "=", precedence: 5, associativity: "none" };
const UNEQUAL: BinaryOperator = { token: "#", precedence: 5, associativity: "none" };
const MEMBER: BinaryOperator = { token: "\\in", precedence: 5, associativity: "none" };
const UNION: BinaryOperator = { token: "\\cup", precedence: 8, associativity: "both" };
const DIFFERENCE: BinaryOperator = { token: "\\", precedence: 8, associativity: "left" };
const PLUS: BinaryOperator = { token: "+", precedence: 10, associativity: "both" };
const MINUS: BinaryOperator = { token: "-", precedence: 10, associativity: "left" };
const TIMES: BinaryOperator = { token: "*", precedence: 13, associativity: "both" };
const CONCATENATION: BinaryOperator = { token: "\\o", precedence: 13, associativity: "both" };
const POWER: BinaryOperator = { token: "^", precedence: 14, associativity: "none" };

const RELATIONS = new Map<ts.SyntaxKind, BinaryOperator>([
  [Kind.LessThanToken, { token: "<", precedence: 5, associativity: "none" }],
  [Kind.LessThanEqualsToken, { token: "<=", precedence: 5, associativity: "none" }],
  [Kind.GreaterThanToken, { token: ">", precedence: 5, associativity: "none" }],
  [Kind.GreaterThanEqualsToken, { token: ">=", precedence: 5, associativity: "none" }],
]);

const ARITHMETIC = new Map<ts.SyntaxKind, BinaryOperator>([
  [Kind.PlusToken, PLUS],
  [Kind.MinusToken, MINUS],
  [Kind.AsteriskToken, TIMES],
  [Kind.AsteriskAsteriskToken, POWER],
]);

const COMPOUND = new Map<ts.SyntaxKind, ts.SyntaxKind>([
  [Kind.PlusEqualsToken, Kind.PlusToken],
  [Kind.MinusEqualsToken, Kind.MinusToken],
  [Kind.AsteriskEqualsToken, Kind.AsteriskToken],
  [Kind.PercentEqualsToken, Kind.PercentToken],
  [Kind.AsteriskAsteriskEqualsToken, Kind.AsteriskAsteriskToken],
]);

type Helper = "Abs" | "Max" | "Min" | "Remainder" | "FloorDiv";

const HELPERS: readonly Definition[] = [
  { name: "Abs", text: "Abs(a) == IF a >= 0 THEN a ELSE -a" },
  { name: "Max", text: "Max(a, b) == IF a >= b THEN a ELSE b" },
  { name: "Min", text: "Min(a, b) == IF a <= b THEN a ELSE b" },
  {
    name: "Remainder",
    text: "Remainder(a, b) == IF a >= 0 THEN a % Abs(b) ELSE -((-a) % Abs(b))",
  },
  { name: "FloorDiv", text: "FloorDiv(a, b) == IF b > 0 THEN a \\div b ELSE (-a) \\div (-b)" },
];

export const MUTATORS: ReadonlySet<string> = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "add",
  "delete",
  "clear",
]);

/** The names the proof module defines beside the program's own. */
export const PROOF_NAMES: ReadonlySet<string> = new Set([
  "TypeOK",
  "Inv",
  "Invariance",
  ...HELPERS.map((helper) => helper.name),
]);

const atom = (text: string): Value => ({ text, precedence: ATOM });

const simple = (text: string): Value => ({ text, precedence: ATOM, isSimple: true });

const wrap = (value: Value, minimum: number) =>
  value.precedence < minimum ? `(${value.text})` : value.text;

const getBinary = (operator: BinaryOperator, left: Value, right: Value): Value => {
  const precedence = operator.precedence;
  const leftText = wrap(left, operator.associativity === "none" ? precedence + 1 : precedence);
  const rightText = wrap(right, operator.associativity === "both" ? precedence : precedence + 1);
  return { text: `${leftText} ${operator.token} ${rightText}`, precedence };
};

const getApplication = (operator: string, args: readonly Value[]) =>
  atom(`${operator}(${args.map((argument) => argument.text).join(", ")})`);

const getLength = (value: Value) => atom(`Len(${value.text})`);

const getTuple = (values: readonly Value[]) =>
  atom(`<<${values.map((value) => value.text).join(", ")}>>`);

const getConditional = (condition: Value, whenTrue: Value, whenFalse: Value): Value => ({
  text: `IF ${condition.text} THEN ${whenTrue.text} ELSE ${whenFalse.text}`,
  precedence: CONDITIONAL,
  conditional: { condition, whenTrue, whenFalse },
});

const formatValue = (value: Value, column: number): string => {
  const conditional = value.conditional;
  if (conditional === undefined || column + value.text.length <= LINE_WIDTH) return value.text;
  const inner = column + 7;
  return `IF ${conditional.condition.text}\n${pad(column + 2)}THEN ${formatValue(conditional.whenTrue, inner)}\n${pad(column + 2)}ELSE ${formatValue(conditional.whenFalse, inner)}`;
};

const formatLets = (lets: readonly Binding[], body: string, column: number | undefined) => {
  if (lets.length === 0) return body;
  const bindings = lets.map((binding) => `${binding.name} == ${binding.value}`);
  return column === undefined
    ? `LET ${bindings.join(" ")} IN ${body}`
    : `LET ${bindings.join(`\n${pad(column + 4)}`)}\n${pad(column)}IN  ${body.replaceAll("\n", `\n${pad(4)}`)}`;
};

export const describe = (node: ts.Node) => {
  const text = node.getText().replace(/\s+/g, " ");
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
};

const countArguments = (count: number) => `${count} argument${count === 1 ? "" : "s"}`;

const pad = (column: number) => " ".repeat(column);

const getFunctionName = (node: FunctionNode) =>
  ts.isFunctionDeclaration(node)
    ? (node.name?.text ?? "default")
    : ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)
      ? node.parent.name.text
      : "a function";

const formatKeys = (keys: readonly PathKey[]) =>
  keys.map((key) => (key.kind === "field" ? `.${key.name}` : `[${key.value.text}]`)).join("");

const getShape = (name: string, keys: readonly PathKey[]) =>
  `${name}${keys.map((key) => (key.kind === "field" ? `.${key.name}` : "[]")).join("")}`;

const isUnder = (shape: string, written: string) =>
  shape === written || (written.startsWith(shape) && /^[.[]/.test(written.slice(shape.length)));

const leaf = (environment: Environment, isDone: boolean): Tree => ({
  kind: "leaf",
  environment,
  isDone,
});

const hasDoneLeaf = (tree: Tree): boolean =>
  tree.kind === "leaf" ? tree.isDone : hasDoneLeaf(tree.whenTrue) || hasDoneLeaf(tree.whenFalse);

const mergeValues = (condition: Value, whenTrue: Value | undefined, whenFalse: Value | undefined) =>
  whenTrue === undefined || whenFalse === undefined
    ? undefined
    : whenTrue.text === whenFalse.text
      ? whenTrue
      : getConditional(condition, whenTrue, whenFalse);

const mergeEnvironments = (
  condition: Value,
  whenTrue: Environment,
  whenFalse: Environment,
): Environment => ({
  values: new Map(
    [...whenTrue.values].flatMap((entry) => {
      const merged = mergeValues(condition, entry[1], whenFalse.values.get(entry[0]));
      return merged === undefined ? [] : [[entry[0], merged]];
    }),
  ),
  returned: mergeValues(condition, whenTrue.returned, whenFalse.returned),
});

const mergeTree = (tree: Tree): Environment =>
  tree.kind === "leaf"
    ? tree.environment
    : mergeEnvironments(tree.condition, mergeTree(tree.whenTrue), mergeTree(tree.whenFalse));

const mapLeaves = (tree: Tree, map: (inner: Tree & { kind: "leaf" }) => Tree): Tree =>
  tree.kind === "leaf"
    ? map(tree)
    : {
        ...tree,
        whenTrue: mapLeaves(tree.whenTrue, map),
        whenFalse: mapLeaves(tree.whenFalse, map),
      };

const runThen = (tree: Tree, rest: (environment: Environment) => Tree) =>
  hasDoneLeaf(tree)
    ? mapLeaves(tree, (inner) => (inner.isDone ? inner : rest(inner.environment)))
    : rest(mergeTree(tree));

const formatTree = (
  tree: Tree,
  column: number | undefined,
  formatLeaf: (environment: Environment, column: number | undefined) => string[],
): string => {
  if (tree.kind === "leaf") {
    const lines = formatLeaf(tree.environment, column);
    if (lines.length === 1) return lines[0];
    // Inline relations have no stable indentation. Delimit each conjunct
    // so an IF's ELSE cannot absorb a following UNCHANGED clause.
    if (column === undefined) return "((" + lines.join(") /\\ (") + "))";
    return lines.map((line) => `/\\ ${line}`).join(`\n${pad(column ?? 0)}`);
  }
  const inner = column === undefined ? undefined : column + 7;
  const whenTrue = formatTree(tree.whenTrue, inner, formatLeaf);
  const whenFalse = formatTree(tree.whenFalse, inner, formatLeaf);
  const single = `IF ${tree.condition.text} THEN ${whenTrue} ELSE ${whenFalse}`;
  return column === undefined || (!single.includes("\n") && column + single.length <= LINE_WIDTH)
    ? single
    : `IF ${tree.condition.text}\n${pad(column + 2)}THEN ${whenTrue}\n${pad(column + 2)}ELSE ${whenFalse}`;
};

const joinDefinition = (signature: string, body: string) =>
  body.includes("\n") || signature.length + body.length + 4 > LINE_WIDTH
    ? `${signature} ==\n  ${body}`
    : `${signature} == ${body}`;

export const createTranslator = (module: ProofModule) => {
  const checker = module.checker;
  const definitions: Definition[] = [];
  const helpers = new Set<string>();
  const compiled = new Map<ts.Symbol, Operator>();
  const compiling = new Set<ts.Symbol>();
  const recursive = new Set<ts.Symbol>();
  const localCompiled = new Map<FunctionNode, Operator>();
  const localCompiling = new Set<FunctionNode>();
  const localRecursive = new Set<FunctionNode>();
  const inlining: FunctionNode[] = [];
  const variableSymbols = new Map(module.variables.map((variable) => [variable.symbol, variable]));
  const stateValues: ReadonlyMap<ts.Symbol, Value> = new Map(
    module.variables.map((variable) => [variable.symbol, simple(variable.name)]),
  );

  const useHelper = (helper: Helper) => {
    if (helper === "Remainder") helpers.add("Abs");
    helpers.add(helper);
    return helper;
  };

  const getSymbol = (node: ts.Node) =>
    ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);

  const getType = (node: ts.Node) => checker.getTypeAtLocation(node);

  const isArray = (node: ts.Node) => {
    const type = getType(node);
    return checker.isArrayType(type) || checker.isTupleType(type);
  };

  const isRecordMap = (node: ts.Node) => getIndexValueType(checker, getType(node)) !== undefined;

  const isGlobal = (node: ts.Expression, name: string) =>
    ts.isIdentifier(node) &&
    node.text === name &&
    getSymbol(node)?.valueDeclaration?.getSourceFile().isDeclarationFile === true;

  const createFunctionNames = () => createNames(new Set([...PROOF_NAMES, ...module.takenNames]));

  const createScope = (
    values: Map<ts.Symbol, Value>,
    names: Names,
    lets: Binding[],
    localFunctions = new Map<ts.Symbol, FunctionNode>(),
  ): Scope => ({
    environment: { values, returned: undefined },
    names,
    lets,
    localFunctions,
  });

  const withEnvironment = (scope: Scope, environment: Environment): Scope => ({
    environment,
    names: scope.names,
    lets: scope.lets,
    inLoop: scope.inLoop,
    localFunctions: scope.localFunctions,
  });

  const bindValue = (symbol: ts.Symbol, value: Value, scope: Scope) => {
    if (value.isSimple === true) return value;
    const known = scope.lets.find((binding) => binding.value === value.text);
    const name = known === undefined ? scope.names.getFresh(symbol.name) : known.name;
    if (known === undefined) scope.lets.push({ name, value: value.text });
    const bound = simple(name);
    scope.environment.values.set(symbol, bound);
    return bound;
  };

  const requireBoolean = (node: ts.Expression, scope: Scope) => {
    if (!isBooleanType(getType(node))) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${describe(node)} as a condition: it isn't a boolean, so compare it explicitly`,
        node,
      );
    }
    return translateExpression(node, scope);
  };

  const requireNumber = (node: ts.Expression, scope: Scope) => {
    if (!isNumberType(getType(node))) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${describe(node)} as a number: it has the type ${checker.typeToString(getType(node))}`,
        node,
      );
    }
    return translateExpression(node, scope);
  };

  const getIndex = (node: ts.Expression, scope: Scope): Value => {
    if (ts.isNumericLiteral(node)) return simple(String(Number(node.text) + 1));
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === Kind.MinusToken &&
      ts.isNumericLiteral(node.right) &&
      node.right.text === "1"
    ) {
      return requireNumber(node.left, scope);
    }
    return getBinary(PLUS, requireNumber(node, scope), simple("1"));
  };

  const getParameterSymbols = (node: FunctionNode) =>
    node.parameters.map((parameter) => {
      if (
        !ts.isIdentifier(parameter.name) ||
        parameter.initializer !== undefined ||
        parameter.dotDotDotToken !== undefined ||
        parameter.questionToken !== undefined
      ) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove ${getFunctionName(node)}: give each parameter a name and no default`,
          parameter,
        );
      }
      if (parameter.type === undefined) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove ${getFunctionName(node)}: give its parameter ${parameter.name.text} a type`,
          parameter,
        );
      }
      return getPresent(getSymbol(parameter.name));
    });

  const getParameters = (node: FunctionNode, names: Names) =>
    getParameterSymbols(node).map((symbol, index): [ts.Symbol, Parameter] => {
      const parameter = node.parameters[index];
      return [
        symbol,
        {
          name: names.getFresh(symbol.name),
          domain: getDomain(checker, getType(parameter.name), getPresent(parameter.type)),
        },
      ];
    });

  const getSignature = (name: string, parameters: readonly [ts.Symbol, Parameter][]) =>
    parameters.length === 0
      ? name
      : `${name}(${parameters.map((parameter) => parameter[1].name).join(", ")})`;

  const createFunctionScope = (parameters: readonly [ts.Symbol, Parameter][], names: Names) =>
    createScope(
      new Map([
        ...stateValues,
        ...parameters.map((parameter): [ts.Symbol, Value] => [
          parameter[0],
          simple(parameter[1].name),
        ]),
      ]),
      names,
      [],
    );

  const defineConstant = (constant: ProofConstant) => {
    const known = compiled.get(constant.symbol);
    if (known !== undefined) return known.name;
    if (compiling.has(constant.symbol)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${constant.name}: it reads itself`,
        constant.node,
      );
    }
    if (constant.node.initializer === undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${constant.name} without a value`,
        constant.node,
      );
    }
    compiling.add(constant.symbol);
    const value = translateExpression(
      constant.node.initializer,
      createScope(new Map(), createFunctionNames(), []),
    );
    compiling.delete(constant.symbol);
    compiled.set(constant.symbol, { name: constant.name, parameters: [] });
    definitions.push({ name: constant.name, text: `${constant.name} == ${value.text}` });
    return constant.name;
  };

  const defineOperator = (proofFunction: ProofFunction, target = definitions): Operator => {
    const known = compiled.get(proofFunction.symbol);
    if (known !== undefined) return known;
    const names = createFunctionNames();
    const parameters = getParameters(proofFunction.node, names);
    const operator = {
      name: proofFunction.name,
      parameters: parameters.map((parameter) => parameter[1]),
    };
    // Publish the signature before translating the body. A recursive call can
    // then refer to the operator without expanding the call indefinitely.
    compiled.set(proofFunction.symbol, operator);
    if (compiling.has(proofFunction.symbol)) {
      recursive.add(proofFunction.symbol);
      return operator;
    }
    compiling.add(proofFunction.symbol);
    const scope = createFunctionScope(parameters, names);
    const body = formatLets(scope.lets, translateBody(proofFunction.node, scope, 2).text, 2);
    compiling.delete(proofFunction.symbol);
    target.push({
      name: proofFunction.name,
      text:
        (recursive.has(proofFunction.symbol)
          ? `RECURSIVE ${proofFunction.name}(${parameters.map(() => "_").join(", ")})\n`
          : "") + joinDefinition(getSignature(proofFunction.name, parameters), body),
    });
    return operator;
  };

  const defineLocalOperator = (node: FunctionNode, scope: Scope): Operator => {
    const known = localCompiled.get(node);
    if (known !== undefined) return known;
    const names = createFunctionNames();
    const parameters = getParameters(node, names);
    const operator = {
      name: names.getFresh(getFunctionName(node)),
      parameters: parameters.map((parameter) => parameter[1]),
    };
    localCompiled.set(node, operator);
    if (localCompiling.has(node)) {
      localRecursive.add(node);
      return operator;
    }
    localCompiling.add(node);
    for (const [symbol, value] of scope.environment.values) {
      if (!value.isSimple && !variableSymbols.has(symbol)) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove ${getFunctionName(node)}: its closure captures a computed local value`,
          node,
        );
      }
    }
    const values = new Map(scope.environment.values);
    for (const [symbol, parameter] of parameters) values.set(symbol, simple(parameter.name));
    const localScope = createScope(values, names, [], scope.localFunctions);
    const body = formatLets(localScope.lets, translateBody(node, localScope, 2).text, 2);
    localCompiling.delete(node);
    definitions.push({
      name: operator.name,
      text:
        (localRecursive.has(node)
          ? `RECURSIVE ${operator.name}(${parameters.map(() => "_").join(", ")})\n`
          : "") + joinDefinition(getSignature(operator.name, parameters), body),
    });
    return operator;
  };

  const translateIdentifier = (node: ts.Identifier, scope: Scope): Value => {
    const symbol = getSymbol(node);
    const bound = symbol === undefined ? undefined : scope.environment.values.get(symbol);
    if (bound?.stale !== undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove a read of ${node.text} after a write to ${bound.stale}, which may have changed the object it holds: read the state again`,
        node,
      );
    }
    if (symbol !== undefined && bound !== undefined) return bindValue(symbol, bound, scope);
    const constant = symbol === undefined ? undefined : module.constants.get(symbol);
    if (constant !== undefined) return simple(defineConstant(constant));
    if (symbol !== undefined && module.functions.has(symbol)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove a function as a value: call ${node.text} instead`,
        node,
      );
    }
    if (symbol !== undefined && variableSymbols.has(symbol)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove a constant that reads the state variable ${node.text}`,
        node,
      );
    }
    throw new TlaTypeScriptError(`tla-ts can't prove ${node.text}`, node);
  };

  const getCallback = (node: ts.Expression) => {
    if (
      (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) ||
      node.parameters.length > 2 ||
      node.parameters.some(
        (parameter) =>
          !ts.isIdentifier(parameter.name) ||
          parameter.initializer !== undefined ||
          parameter.dotDotDotToken !== undefined,
      )
    ) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove the callback ${describe(node)}: write an arrow function of an element and an index`,
        node,
      );
    }
    return node;
  };

  const translateCallback = (
    callback: FunctionNode,
    scope: Scope,
    bind: (symbol: ts.Symbol, position: number) => Value,
  ) => {
    const inner = createScope(
      new Map([
        ...scope.environment.values,
        ...callback.parameters.map((parameter, position): [ts.Symbol, Value] => {
          const symbol = getPresent(getSymbol(parameter.name));
          return [symbol, bind(symbol, position)];
        }),
      ]),
      scope.names,
      [],
    );
    const body = translateBody(callback, inner, undefined);
    return inner.lets.length === 0
      ? body
      : { text: formatLets(inner.lets, body.text, undefined), precedence: CONDITIONAL };
  };

  const requireTest = (
    callback: FunctionNode,
    scope: Scope,
    bind: (symbol: ts.Symbol, position: number) => Value,
  ) => {
    const returnType = checker.getSignatureFromDeclaration(callback)?.getReturnType();
    if (returnType === undefined || !isBooleanType(returnType)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${describe(callback)} as a test: it doesn't return a boolean`,
        callback,
      );
    }
    return translateCallback(callback, scope, bind);
  };

  const translateIteration = (
    receiver: Value,
    callback: ts.Expression,
    scope: Scope,
    isTest: boolean,
    build: (index: string, body: Value) => Value,
  ): Value => {
    const index = scope.names.getFresh("i");
    const element = simple(`${wrap(receiver, ATOM)}[${index}]`);
    const bind = (_symbol: ts.Symbol, position: number) =>
      position === 0
        ? element
        : { ...getBinary(MINUS, simple(index), simple("1")), isSimple: true };
    const node = getCallback(callback);
    return build(
      index,
      isTest ? requireTest(node, scope, bind) : translateCallback(node, scope, bind),
    );
  };

  const translateArguments = (args: readonly ts.Expression[], scope: Scope) =>
    args.map((argument) => {
      if (ts.isSpreadElement(argument)) {
        throw new TlaTypeScriptError("tla-ts can't prove a spread argument", argument);
      }
      return translateExpression(argument, scope);
    });

  const translateMathCall = (node: ts.CallExpression, method: string, scope: Scope): Value => {
    const args = node.arguments;
    if (method === "trunc" && args.length === 1 && ts.isPropertyAccessExpression(args[0]) &&
        args[0].name.text === "length" && isArray(args[0].expression)) {
      // The length of a sequence is already a natural number.
      return requireNumber(args[0], scope);
    }
    if (method === "floor" && args.length === 1) {
      const quotient = args[0];
      if (ts.isBinaryExpression(quotient) && quotient.operatorToken.kind === Kind.SlashToken) {
        return getApplication(useHelper("FloorDiv"), [
          requireNumber(quotient.left, scope),
          requireNumber(quotient.right, scope),
        ]);
      }
      throw new TlaTypeScriptError(
        "tla-ts can't prove Math.floor except of a quotient: write Math.floor(a / b)",
        node,
      );
    }
    if ((method === "max" || method === "min") && args.length === 2) {
      return getApplication(
        useHelper(method === "max" ? "Max" : "Min"),
        args.map((argument) => requireNumber(argument, scope)),
      );
    }
    if (method === "abs" && args.length === 1) {
      return getApplication(useHelper("Abs"), [requireNumber(args[0], scope)]);
    }
    throw new TlaTypeScriptError(
      `tla-ts can't prove Math.${method} with ${countArguments(args.length)}: it proves Math.floor(a / b), Math.max(a, b), Math.min(a, b) and Math.abs(a)`,
      node,
    );
  };

  const translateArrayCall = (
    node: ts.CallExpression,
    receiver: Value,
    method: string,
    scope: Scope,
  ): Value | undefined => {
    const args = node.arguments;
    const domain = `DOMAIN ${wrap(receiver, ATOM)}`;
    if (method === "includes" && args.length === 1) {
      const sought = args[0];
      if (!isPrimitiveType(getType(sought))) {
        throw new TlaTypeScriptError(
          "tla-ts can't prove includes of an object, which JavaScript compares by identity: use some",
          sought,
        );
      }
      const index = scope.names.getFresh("i");
      const element = atom(`${wrap(receiver, ATOM)}[${index}]`);
      return {
        text: `\\E ${index} \\in ${domain} : ${getBinary(EQUAL, element, translateExpression(sought, scope)).text}`,
        precedence: CONDITIONAL,
      };
    }
    if ((method === "every" || method === "some") && args.length === 1) {
      return translateIteration(receiver, args[0], scope, true, (index, body) => ({
        text: `${method === "every" ? "\\A" : "\\E"} ${index} \\in ${domain} : ${body.text}`,
        precedence: CONDITIONAL,
      }));
    }
    if (method === "map" && args.length === 1) {
      return translateIteration(receiver, args[0], scope, false, (index, body) =>
        atom(`[${index} \\in ${domain} |-> ${body.text}]`),
      );
    }
    if (method === "filter") {
      throw new TlaTypeScriptError(
        "tla-ts can't prove filter, whose test TLAPS can't prime: count or test the elements with every or some",
        node,
      );
    }
    if (method === "slice" && args.length <= 2) {
      const start = args[0] === undefined ? simple("1") : getIndex(args[0], scope);
      const end = args[1] === undefined ? getLength(receiver) : requireNumber(args[1], scope);
      return getApplication("SubSeq", [receiver, start, end]);
    }
    if (method === "concat" && args.length === 1 && isArray(args[0])) {
      return getBinary(CONCATENATION, receiver, translateExpression(args[0], scope));
    }
    if (method === "at" && args.length === 1) {
      const position = args[0];
      const offset =
        ts.isPrefixUnaryExpression(position) &&
        position.operator === Kind.MinusToken &&
        ts.isNumericLiteral(position.operand)
          ? -Number(position.operand.text)
          : ts.isNumericLiteral(position)
            ? Number(position.text)
            : undefined;
      if (offset === undefined) {
        throw new TlaTypeScriptError("tla-ts can't prove at except of a literal index", node);
      }
      const index =
        offset >= 0
          ? simple(String(offset + 1))
          : offset === -1
            ? getLength(receiver)
            : getBinary(MINUS, getLength(receiver), simple(String(-offset - 1)));
      return atom(`${wrap(receiver, ATOM)}[${index.text}]`);
    }
    return undefined;
  };

  const translateMethodCall = (node: ts.CallExpression, scope: Scope): Value => {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken !== undefined) {
      throw new TlaTypeScriptError(`tla-ts can't prove the call ${describe(node)}`, node);
    }
    const method = callee.name.text;
    const receiverNode = callee.expression;
    if (isGlobal(receiverNode, "Math")) return translateMathCall(node, method, scope);
    if (MUTATORS.has(method)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${describe(node)} inside an expression: call it as a statement, or assign its result to a const`,
        node,
      );
    }
    const receiver = translateExpression(receiverNode, scope);
    const array = isArray(receiverNode)
      ? translateArrayCall(node, receiver, method, scope)
      : undefined;
    if (array !== undefined) return array;
    if (isSetType(getType(receiverNode)) && method === "has" && node.arguments.length === 1) {
      return getBinary(MEMBER, translateExpression(node.arguments[0], scope), receiver);
    }
    throw new TlaTypeScriptError(
      `tla-ts can't prove the method ${method} of ${describe(receiverNode)}`,
      node,
    );
  };

  const getCalledFunction = (node: ts.CallExpression, scope?: Scope) => {
    const symbol = ts.isIdentifier(node.expression) ? getSymbol(node.expression) : undefined;
    const local = symbol === undefined ? undefined : scope?.localFunctions.get(symbol);
    if (local !== undefined) return local;
    const resolved = symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(symbol)
      : symbol;
    const callee = symbol === undefined ? undefined : module.functions.get(symbol) ?? module.functions.get(resolved!);
    if (callee !== undefined && node.arguments.length !== callee.node.parameters.length) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove a call of ${callee.name} with ${countArguments(node.arguments.length)}: it takes ${callee.node.parameters.length}`,
        node,
      );
    }
    return callee;
  };

  const translateCall = (node: ts.CallExpression, scope: Scope): Value => {
    if (node.questionDotToken !== undefined) {
      throw new TlaTypeScriptError("tla-ts can't prove an optional call", node);
    }
    const callee = getCalledFunction(node, scope);
    if (callee === undefined) return translateMethodCall(node, scope);
    const local = ts.isIdentifier(node.expression)
      ? scope.localFunctions.get(getSymbol(node.expression)!)
      : undefined;
    if (local === callee) {
      const operator = defineLocalOperator(callee, scope);
      if (localCompiling.has(callee)) localRecursive.add(callee);
      const args = translateArguments(node.arguments, scope);
      return args.length === 0 ? simple(operator.name) : getApplication(operator.name, args);
    }
    if ("node" in callee === false) {
      const body = callee.body;
      const expression = body !== undefined && ts.isBlock(body) && body.statements.length === 1 && ts.isReturnStatement(body.statements[0])
        ? body.statements[0].expression
        : body !== undefined && !ts.isBlock(body) ? body : undefined;
      if (expression === undefined) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove a call of ${getFunctionName(callee)} inside an expression: local functions must be effect-free expressions`,
          node,
        );
      }
      const values = new Map(scope.environment.values);
      for (const [index, parameter] of callee.parameters.entries()) {
        values.set(getPresent(getSymbol(parameter.name)), translateExpression(node.arguments[index], scope));
      }
      return translateExpression(expression, createScope(values, scope.names, scope.lets, scope.localFunctions));
    }
    if (callee.isWriting) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove a call of ${callee.name} inside an expression: it changes the state, so call it as a statement`,
        node,
      );
    }
    if (compiling.has(callee.symbol)) recursive.add(callee.symbol);
    const operator = defineOperator(callee).name;
    const args = translateArguments(node.arguments, scope);
    return args.length === 0 ? simple(operator) : getApplication(operator, args);
  };

  const translateArrayLiteral = (node: ts.ArrayLiteralExpression, scope: Scope): Value => {
    const segments: Segment[] = [];
    for (const element of node.elements) {
      if (ts.isSpreadElement(element)) {
        if (!isArray(element.expression)) {
          throw new TlaTypeScriptError(
            "tla-ts can't prove a spread of a value that isn't an array",
            element,
          );
        }
        segments.push({ kind: "spread", value: translateExpression(element.expression, scope) });
        continue;
      }
      if (ts.isOmittedExpression(element)) {
        throw new TlaTypeScriptError("tla-ts can't prove an array with a hole", element);
      }
      const last = segments.at(-1);
      const value = translateExpression(element, scope);
      if (last?.kind === "elements") last.values.push(value);
      else segments.push({ kind: "elements", values: [value] });
    }
    const first = segments[0];
    const second = segments[1];
    if (first === undefined) return simple("<<>>");
    if (
      segments.length === 2 &&
      first.kind === "spread" &&
      second.kind === "elements" &&
      second.values.length === 1
    ) {
      return getApplication("Append", [first.value, second.values[0]]);
    }
    return segments
      .map((segment) => (segment.kind === "spread" ? segment.value : getTuple(segment.values)))
      .reduce((left, right) => getBinary(CONCATENATION, left, right));
  };

  const translateObjectLiteral = (node: ts.ObjectLiteralExpression, scope: Scope): Value => {
    const fields = node.properties.flatMap((property) => {
      if (ts.isSpreadAssignment(property)) return [];
      const name = property.name;
      if (
        name === undefined ||
        !ts.isIdentifier(name) ||
        !(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
      ) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove the property ${describe(property)}: write it as name: value`,
          property,
        );
      }
      const value = ts.isPropertyAssignment(property)
        ? translateExpression(property.initializer, scope)
        : translateIdentifier(property.name, scope);
      return [{ name: name.text, value }];
    });
    const spread = node.properties[0];
    if (spread !== undefined && ts.isSpreadAssignment(spread)) {
      if (node.properties.slice(1).some(ts.isSpreadAssignment) || fields.length === 0) {
        throw new TlaTypeScriptError(
          "tla-ts can't prove an object spread except of one object followed by the fields that change",
          node,
        );
      }
      const base = translateExpression(spread.expression, scope);
      return atom(
        `[${wrap(base, ATOM)} EXCEPT ${fields.map((field) => `!.${field.name} = ${field.value.text}`).join(", ")}]`,
      );
    }
    if (node.properties.some(ts.isSpreadAssignment)) {
      throw new TlaTypeScriptError(
        "tla-ts can't prove an object spread except of one object followed by the fields that change",
        node,
      );
    }
    if (fields.length === 0) {
      throw new TlaTypeScriptError("tla-ts can't prove an empty object: give it a field", node);
    }
    return atom(`[${fields.map((field) => `${field.name} |-> ${field.value.text}`).join(", ")}]`);
  };

  const translatePropertyAccess = (node: ts.PropertyAccessExpression, scope: Scope): Value => {
    if (node.questionDotToken !== undefined) {
      throw new TlaTypeScriptError("tla-ts can't prove an optional property access", node);
    }
    const object = node.expression;
    const field = node.name.text;
    const objectType = getType(object);
    if (field === "length" && (isArray(object) || isStringType(objectType))) {
      return getLength(translateExpression(object, scope));
    }
    if (field === "size" && isSetType(objectType)) {
      return atom(`Cardinality(${translateExpression(object, scope).text})`);
    }
    if (isRecordMap(object)) {
      return atom(
        `${wrap(translateExpression(object, scope), ATOM)}[${formatProofString(field, node)}]`,
      );
    }
    if (objectType.flags & ts.TypeFlags.Union && !isPrimitiveType(objectType)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove the property ${field} of ${describe(object)}, whose type is the union ${checker.typeToString(objectType)}`,
        node,
      );
    }
    if (
      (objectType.flags & ts.TypeFlags.Object) === 0 ||
      objectType.getProperty(field) === undefined
    ) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove the property ${field} of ${describe(object)}`,
        node,
      );
    }
    return atom(`${wrap(translateExpression(object, scope), ATOM)}.${field}`);
  };

  const translateExpression = (node: ts.Expression, scope: Scope): Value => {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isTypeAssertionExpression(node)
    ) {
      return translateExpression(node.expression, scope);
    }
    if (ts.isNumericLiteral(node)) {
      const value = Number(node.text);
      if (!Number.isInteger(value)) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove the number ${node.text}: it proves integers`,
          node,
        );
      }
      return simple(String(value));
    }
    if (ts.isBigIntLiteral(node)) return simple(String(BigInt(node.text.slice(0, -1))));
    if (node.kind === Kind.TrueKeyword) return simple("TRUE");
    if (node.kind === Kind.FalseKeyword) return simple("FALSE");
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return simple(formatProofString(node.text, node));
    }
    if (ts.isIdentifier(node)) return translateIdentifier(node, scope);
    if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === Kind.ExclamationToken) {
        return {
          text: `~${wrap(requireBoolean(node.operand, scope), ATOM)}`,
          precedence: PREFIX_NOT,
        };
      }
      if (node.operator === Kind.MinusToken) {
        return {
          text: `-${wrap(requireNumber(node.operand, scope), PREFIX_MINUS)}`,
          precedence: PREFIX_MINUS,
        };
      }
      if (node.operator === Kind.PlusToken) return requireNumber(node.operand, scope);
    }
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${describe(node)} inside an expression: write it as a statement`,
        node,
      );
    }
    if (ts.isConditionalExpression(node)) {
      return getConditional(
        requireBoolean(node.condition, scope),
        translateExpression(node.whenTrue, scope),
        translateExpression(node.whenFalse, scope),
      );
    }
    if (ts.isBinaryExpression(node)) return translateBinary(node, scope);
    if (ts.isPropertyAccessExpression(node)) return translatePropertyAccess(node, scope);
    if (ts.isElementAccessExpression(node)) {
      if (node.questionDotToken !== undefined) {
        throw new TlaTypeScriptError("tla-ts can't prove an optional element access", node);
      }
      const object = wrap(translateExpression(node.expression, scope), ATOM);
      if (isArray(node.expression)) {
        return atom(`${object}[${getIndex(node.argumentExpression, scope).text}]`);
      }
      if (isRecordMap(node.expression)) {
        return atom(`${object}[${translateExpression(node.argumentExpression, scope).text}]`);
      }
      throw new TlaTypeScriptError(
        `tla-ts can't prove an index into ${describe(node.expression)}, which is neither an array nor a Record`,
        node,
      );
    }
    if (ts.isCallExpression(node)) return translateCall(node, scope);
    if (ts.isNewExpression(node)) {
      if (!isGlobal(node.expression, "Set")) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove ${describe(node)}: it proves new Set`,
          node,
        );
      }
      const source = node.arguments?.[0];
      if (source === undefined) return simple("{}");
      if (!ts.isArrayLiteralExpression(source) || source.elements.some(ts.isSpreadElement)) {
        throw new TlaTypeScriptError("tla-ts can't prove new Set except of an array literal", node);
      }
      return {
        text: `{${source.elements.map((element) => translateExpression(element, scope).text).join(", ")}}`,
        precedence: source.elements.length === 0 ? ATOM : SET_ENUMERATION,
      };
    }
    if (ts.isArrayLiteralExpression(node)) return translateArrayLiteral(node, scope);
    if (ts.isObjectLiteralExpression(node)) return translateObjectLiteral(node, scope);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      throw new TlaTypeScriptError(
        "tla-ts can't prove a function as a value except as the callback of every, some or map",
        node,
      );
    }
    throw new TlaTypeScriptError(`tla-ts can't prove ${describe(node)}`, node);
  };

  const requireExponent = (node: ts.Expression, scope: Scope) => {
    if (!ts.isNumericLiteral(node)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${describe(node.parent)}: write the exponent as a literal, since a negative one gives a fraction`,
        node,
      );
    }
    return requireNumber(node, scope);
  };

  const translateArithmetic = (operator: ts.SyntaxKind, left: Value, right: Value): Value =>
    operator === Kind.PercentToken
      ? getApplication(useHelper("Remainder"), [left, right])
      : getBinary(getPresent(ARITHMETIC.get(operator)), left, right);

  const translateBinary = (node: ts.BinaryExpression, scope: Scope): Value => {
    const kind = node.operatorToken.kind;
    if (kind === Kind.EqualsToken || COMPOUND.has(kind)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove the assignment ${describe(node)} inside an expression: write it as a statement`,
        node,
      );
    }
    if (kind === Kind.PlusToken && isStringType(getType(node.left))) {
      if (!isStringType(getType(node.right))) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove ${describe(node)}: + proves two numbers or two strings`,
          node,
        );
      }
      return getBinary(
        CONCATENATION,
        translateExpression(node.left, scope),
        translateExpression(node.right, scope),
      );
    }
    if (ARITHMETIC.has(kind) || kind === Kind.PercentToken) {
      return translateArithmetic(
        kind,
        requireNumber(node.left, scope),
        kind === Kind.AsteriskAsteriskToken
          ? requireExponent(node.right, scope)
          : requireNumber(node.right, scope),
      );
    }
    const relation = RELATIONS.get(kind);
    if (relation !== undefined) {
      return getBinary(relation, requireNumber(node.left, scope), requireNumber(node.right, scope));
    }
    if (kind === Kind.SlashToken) {
      throw new TlaTypeScriptError(
        "tla-ts can't prove / of numbers, which may not be an integer: write Math.floor(a / b)",
        node,
      );
    }
    if (kind === Kind.EqualsEqualsEqualsToken || kind === Kind.ExclamationEqualsEqualsToken) {
      if (!isPrimitiveType(getType(node.left)) || !isPrimitiveType(getType(node.right))) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove ${describe(node)}, which JavaScript compares by identity: compare the fields or elements`,
          node,
        );
      }
      return getBinary(
        kind === Kind.EqualsEqualsEqualsToken ? EQUAL : UNEQUAL,
        translateExpression(node.left, scope),
        translateExpression(node.right, scope),
      );
    }
    if (kind === Kind.EqualsEqualsToken || kind === Kind.ExclamationEqualsToken) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${describe(node)}, which coerces its operands: write ${kind === Kind.EqualsEqualsToken ? "===" : "!=="}`,
        node,
      );
    }
    if (kind === Kind.AmpersandAmpersandToken || kind === Kind.BarBarToken) {
      return getBinary(
        kind === Kind.AmpersandAmpersandToken ? CONJUNCTION : DISJUNCTION,
        requireBoolean(node.left, scope),
        requireBoolean(node.right, scope),
      );
    }
    if (kind === Kind.InKeyword && isRecordMap(node.right)) {
      return getBinary(MEMBER, translateExpression(node.left, scope), {
        text: `DOMAIN ${wrap(translateExpression(node.right, scope), ATOM)}`,
        precedence: PREFIX_DOMAIN,
      });
    }
    throw new TlaTypeScriptError(
      `tla-ts can't prove the operator ${node.operatorToken.getText()}`,
      node,
    );
  };

  const getTarget = (node: ts.Expression, scope: Scope): Target => {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node)
    ) {
      return getTarget(node.expression, scope);
    }
    if (ts.isIdentifier(node)) {
      const symbol = getSymbol(node);
      const root = symbol === undefined ? undefined : scope.environment.values.get(symbol);
      if (symbol === undefined || root === undefined) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove a write to ${node.text}, which is neither a state variable nor a local`,
          node,
        );
      }
      const variable = variableSymbols.get(symbol);
      return {
        symbol,
        root: bindValue(symbol, root, scope),
        keys: [],
        shape: variable?.name,
      };
    }
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      node.questionDotToken === undefined
    ) {
      const base = getTarget(node.expression, scope);
      if (base.shape === undefined) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove a write into ${describe(node.expression)}, which may hold an object the state holds: write to the state variable`,
          node,
        );
      }
      if (ts.isPropertyAccessExpression(node)) {
        const key: PathKey = isRecordMap(node.expression)
          ? { kind: "index", value: simple(formatProofString(node.name.text, node)) }
          : { kind: "field", name: node.name.text };
        return { ...base, keys: [...base.keys, key], shape: getShape(base.shape, [key]) };
      }
      if (!isArray(node.expression) && !isRecordMap(node.expression)) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove a write into ${describe(node.expression)}, which is neither an array nor a Record`,
          node,
        );
      }
      const value = isArray(node.expression)
        ? getIndex(node.argumentExpression, scope)
        : translateExpression(node.argumentExpression, scope);
      return { ...base, keys: [...base.keys, { kind: "index", value }], shape: `${base.shape}[]` };
    }
    throw new TlaTypeScriptError(`tla-ts can't prove a write to ${describe(node)}`, node);
  };

  const getCurrent = (target: Target) =>
    atom(`${wrap(target.root, ATOM)}${formatKeys(target.keys)}`);

  const updateTarget = (
    target: Target,
    environment: Environment,
    change: (old: Value) => Value,
    isInPlace = target.keys.length > 0,
  ): Environment => {
    const value =
      target.keys.length === 0
        ? change(target.root)
        : atom(
            `[${wrap(target.root, ATOM)} EXCEPT !${formatKeys(target.keys)} = ${change(simple("@")).text}]`,
          );
    const values = new Map(environment.values).set(target.symbol, value);
    const written = target.shape;
    if (isInPlace && written !== undefined) {
      for (const [symbol, held] of values) {
        if (held.alias !== undefined && isUnder(held.alias, written)) {
          values.set(symbol, { ...held, stale: written });
        }
      }
    }
    return { ...environment, values };
  };

  const translateMutation = (node: ts.CallExpression, scope: Scope): Mutation | undefined => {
    const callee = node.expression;
    if (
      !ts.isPropertyAccessExpression(callee) ||
      callee.questionDotToken !== undefined ||
      !MUTATORS.has(callee.name.text)
    ) {
      return undefined;
    }
    const method = callee.name.text;
    const receiver = callee.expression;
    const target = getTarget(receiver, scope);
    if (target.shape === undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${describe(node)}, which may change an object the state holds: call ${method} on the state variable`,
        node,
      );
    }
    const current = getCurrent(target);
    const args = translateArguments(node.arguments, scope);
    const update = (change: (old: Value) => Value) =>
      updateTarget(target, scope.environment, change, true);
    if (isArray(receiver)) {
      const grown = getBinary(PLUS, getLength(current), simple(String(args.length)));
      if (method === "push" && args.length >= 1) {
        return {
          environment: update((old) =>
            args.length === 1
              ? getApplication("Append", [old, args[0]])
              : getBinary(CONCATENATION, old, getTuple(args)),
          ),
          value: grown,
        };
      }
      if (method === "unshift" && args.length >= 1) {
        return {
          environment: update((old) => getBinary(CONCATENATION, getTuple(args), old)),
          value: grown,
        };
      }
      if (method === "pop" && args.length === 0) {
        return {
          environment: update((old) =>
            getApplication("SubSeq", [
              old,
              simple("1"),
              getBinary(MINUS, getLength(old), simple("1")),
            ]),
          ),
          value: atom(`${current.text}[Len(${current.text})]`),
        };
      }
      if (method === "shift" && args.length === 0) {
        return {
          environment: update((old) => getApplication("Tail", [old])),
          value: getApplication("Head", [current]),
        };
      }
    }
    if (isSetType(getType(receiver))) {
      if (method === "add" && args.length === 1) {
        const add = (old: Value) => getBinary(UNION, old, atom(`{${args[0].text}}`));
        return { environment: update(add), value: add(current) };
      }
      if (method === "delete" && args.length === 1) {
        return {
          environment: update((old) => getBinary(DIFFERENCE, old, atom(`{${args[0].text}}`))),
          value: getBinary(MEMBER, args[0], current),
        };
      }
      if (method === "clear" && args.length === 0) {
        return { environment: update(() => simple("{}")), value: simple("{}") };
      }
    }
    throw new TlaTypeScriptError(
      `tla-ts can't prove the method ${method} of ${describe(receiver)}`,
      node,
    );
  };

  const getReadShape = (node: ts.Expression, scope: Scope): string | undefined => {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node)
    ) {
      return getReadShape(node.expression, scope);
    }
    if (ts.isIdentifier(node)) {
      const symbol = getSymbol(node);
      const held = symbol === undefined ? undefined : scope.environment.values.get(symbol);
      return held?.alias ?? (symbol === undefined ? undefined : variableSymbols.get(symbol)?.name);
    }
    if (ts.isPropertyAccessExpression(node) && node.questionDotToken === undefined) {
      const base = getReadShape(node.expression, scope);
      return base === undefined ? undefined : `${base}.${node.name.text}`;
    }
    if (ts.isElementAccessExpression(node) && node.questionDotToken === undefined) {
      const base = getReadShape(node.expression, scope);
      return base === undefined ? undefined : `${base}[]`;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const base = getReadShape(node.expression.expression, scope);
      return base !== undefined && (method === "pop" || method === "shift" || method === "at")
        ? `${base}[]`
        : undefined;
    }
    return undefined;
  };

  // Evaluate a final postfix argument after all earlier arguments. Restrict
  // this case to projections, which cannot observe the updated global state.
  const translateProjection = (node: ts.CallExpression, scope: Scope): Mutation | undefined => {
    const last = node.arguments.at(-1);
    if (!last || !ts.isPostfixUnaryExpression(last) || !ts.isIdentifier(last.operand) ||
        node.questionDotToken) return;
    const callee = getCalledFunction(node, scope);
    if (!callee || !('node' in callee) || callee.isWriting) return;
    const body = callee.node.body;
    if (!body) return;
    const result = ts.isBlock(body)
      ? body.statements.length === 1 && ts.isReturnStatement(body.statements[0])
        ? body.statements[0].expression
        : undefined
      : body;
    if (!result || !ts.isIdentifier(result)) return;
    const position = getParameterSymbols(callee.node).indexOf(getPresent(getSymbol(result)));
    if (position < 0 || !isPrimitiveType(getType(result))) return;
    const args = translateArguments(node.arguments.slice(0, -1), scope);
    const previous = requireNumber(last.operand, scope);
    const operator = last.operator === Kind.PlusPlusToken ? PLUS : MINUS;
    return {
      value: position === args.length ? previous : args[position],
      environment: updateTarget(getTarget(last.operand, scope), scope.environment, (old) =>
        getBinary(operator, old, simple("1")),
      ),
    };
  };

  const translateInitializer = (node: ts.Expression, scope: Scope): Mutation => {
    const mutation = ts.isCallExpression(node)
      ? translateProjection(node, scope) ?? translateMutation(node, scope)
      : undefined;
    return mutation ?? { environment: scope.environment, value: translateExpression(node, scope) };
  };

  const runStatements = (
    statements: readonly ts.Statement[],
    index: number,
    scope: Scope,
  ): Tree => {
    if (index === statements.length) return leaf(scope.environment, false);
    const statement = statements[index];
    const rest = (environment: Environment) =>
      runStatements(statements, index + 1, withEnvironment(scope, environment));
    if (ts.isEmptyStatement(statement)) return rest(scope.environment);
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
      scope.localFunctions.set(getPresent(getSymbol(statement.name)), statement);
      return rest(scope.environment);
    }
    if (scope.inLoop && ts.isBreakOrContinueStatement(statement) && !statement.label) {
      const transfer = ts.isBreakStatement(statement) ? "break" : "continue";
      return leaf({ ...scope.environment, transfer }, true);
    }
    if (ts.isReturnStatement(statement)) {
      const returned =
        statement.expression === undefined
          ? undefined
          : translateExpression(statement.expression, scope);
      return leaf({ ...scope.environment, returned }, true);
    }
    if (ts.isBlock(statement)) return runThen(runStatements(statement.statements, 0, scope), rest);
    if (ts.isIfStatement(statement)) {
      const test = statement.expression;
      // A sequence is truthy even when empty. Restrict this to an identifier
      // so no computation or effect is erased.
      const condition = ts.isIdentifier(test) && isArray(test)
        ? simple("TRUE")
        : requireBoolean(test, scope);
      const whenTrue = runStatements([statement.thenStatement], 0, scope);
      const whenFalse =
        statement.elseStatement === undefined
          ? leaf(scope.environment, false)
          : runStatements([statement.elseStatement], 0, scope);
      return runThen({ kind: "branch", condition, whenTrue, whenFalse }, rest);
    }
    if (ts.isSwitchStatement(statement)) return runThen(runSwitch(statement, scope), rest);
    if (ts.isVariableStatement(statement)) {
      let environment = scope.environment;
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) {
          throw new TlaTypeScriptError(
            "tla-ts can't prove a destructuring declaration: name each value",
            declaration,
          );
        }
        if (declaration.initializer === undefined) {
          throw new TlaTypeScriptError(
            `tla-ts can't prove ${declaration.name.text} without a value: give it one where it's declared`,
            declaration,
          );
        }
        if (
          ts.isIdentifier(declaration.name) &&
          (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))
        ) {
          scope.localFunctions.set(getPresent(getSymbol(declaration.name)), declaration.initializer);
          continue;
        }
        const initialized = translateInitializer(
          declaration.initializer,
          withEnvironment(scope, environment),
        );
        const alias = isPrimitiveType(getType(declaration.name))
          ? undefined
          : getReadShape(declaration.initializer, withEnvironment(scope, environment));
        environment = {
          ...initialized.environment,
          values: new Map(initialized.environment.values).set(
            getPresent(getSymbol(declaration.name)),
            alias === undefined ? initialized.value : { ...initialized.value, alias },
          ),
        };
      }
      return rest(environment);
    }
    if (ts.isExpressionStatement(statement)) return runEffect(statement.expression, scope, rest);
    if (ts.isThrowStatement(statement)) {
      throw new TlaTypeScriptError(
        "tla-ts can't prove a function that throws: return early to leave the state as it is, or make the condition an invariant",
        statement,
      );
    }
    if (
      ts.isForStatement(statement) ||
      ts.isForOfStatement(statement) ||
      ts.isForInStatement(statement) ||
      ts.isWhileStatement(statement) ||
      ts.isDoStatement(statement)
    ) {
      throw new TlaTypeScriptError(
        "tla-ts can't prove a loop: write the iteration with every, some or map",
        statement,
      );
    }
    throw new TlaTypeScriptError(
      `tla-ts can't prove the statement ${describe(statement)}`,
      statement,
    );
  };

  const getClauseBody = (clause: ts.CaseOrDefaultClause, isLast: boolean) => {
    const only = clause.statements[0];
    const statements =
      clause.statements.length === 1 && ts.isBlock(only) ? only.statements : clause.statements;
    const last = statements.at(-1);
    const isBroken = last !== undefined && ts.isBreakStatement(last);
    if (!isBroken && !isLast && (last === undefined || !ts.isReturnStatement(last))) {
      throw new TlaTypeScriptError(
        "tla-ts can't prove a case that falls through: end it with break or return",
        clause,
      );
    }
    const body = isBroken ? statements.slice(0, -1) : statements;
    const hasBreak = (node: ts.Node): boolean =>
      ts.isBreakStatement(node) ||
      (!ts.isSwitchStatement(node) && ts.forEachChild(node, hasBreak) === true);
    if (body.some(hasBreak)) {
      throw new TlaTypeScriptError(
        "tla-ts can't prove a break except at the end of a case",
        clause,
      );
    }
    return body;
  };

  const runSwitch = (statement: ts.SwitchStatement, scope: Scope): Tree => {
    if (!isPrimitiveType(getType(statement.expression))) {
      throw new TlaTypeScriptError(
        "tla-ts can't prove a switch on a value that isn't a number, a string or a boolean",
        statement.expression,
      );
    }
    const switched = translateExpression(statement.expression, scope);
    const clauses = statement.caseBlock.clauses;
    const arms: { condition: Value; body: readonly ts.Statement[] }[] = [];
    let fallback: readonly ts.Statement[] | undefined;
    let pending: Value[] = [];
    for (const [position, clause] of clauses.entries()) {
      if (ts.isCaseClause(clause)) {
        pending.push(getBinary(EQUAL, switched, translateExpression(clause.expression, scope)));
      }
      if (clause.statements.length === 0 && position < clauses.length - 1) continue;
      const body = getClauseBody(clause, position === clauses.length - 1);
      if (ts.isCaseClause(clause)) {
        arms.push({
          condition: pending.reduce((left, right) => getBinary(DISJUNCTION, left, right)),
          body,
        });
      } else if (pending.length > 0) {
        throw new TlaTypeScriptError(
          "tla-ts can't prove a case that falls through to default",
          clause,
        );
      } else {
        fallback = body;
      }
      pending = [];
    }
    const build = (position: number): Tree => {
      const arm = arms[position];
      if (arm === undefined) {
        return fallback === undefined
          ? leaf(scope.environment, false)
          : runStatements(fallback, 0, scope);
      }
      return {
        kind: "branch",
        condition: arm.condition,
        whenTrue: runStatements(arm.body, 0, scope),
        whenFalse: build(position + 1),
      };
    };
    return build(0);
  };

  const inlineCall = (
    node: ts.CallExpression,
    callee: ProofFunction | FunctionNode,
    scope: Scope,
    rest: (environment: Environment) => Tree,
  ): Tree => {
    const calleeNode = "node" in callee ? callee.node : callee;
    const calleeName = "name" in callee && typeof callee.name === "string" ? callee.name : getFunctionName(calleeNode);
    if (inlining.includes(calleeNode)) {
      throw new TlaTypeScriptError(`tla-ts can't prove ${calleeName}: it calls itself`, node);
    }
    const body = calleeNode.body;
    if (body === undefined || !ts.isBlock(body)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${calleeName}: a function that changes the state needs a block body`,
        calleeNode,
      );
    }
    const args = translateArguments(node.arguments, scope);
    const bound = new Map(scope.environment.values);
    for (const [index, symbol] of getParameterSymbols(calleeNode).entries()) {
      bound.set(symbol, args[index]);
    }
    inlining.push(calleeNode);
    const tree = runStatements(body.statements, 0, createScope(bound, scope.names, scope.lets, scope.localFunctions));
    inlining.pop();
    const resume = (environment: Environment) =>
      rest({ values: environment.values, returned: scope.environment.returned });
    return hasDoneLeaf(tree)
      ? mapLeaves(tree, (inner) => resume(inner.environment))
      : resume(mergeTree(tree));
  };

  const runEffect = (
    node: ts.Expression,
    scope: Scope,
    rest: (environment: Environment) => Tree,
  ): Tree => {
    if (ts.isParenthesizedExpression(node)) return runEffect(node.expression, scope, rest);
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      const compound = COMPOUND.get(kind);
      if (kind === Kind.EqualsToken) {
        const initialized = translateInitializer(node.right, scope);
        return rest(
          updateTarget(
            getTarget(node.left, scope),
            initialized.environment,
            () => initialized.value,
          ),
        );
      }
      if (compound !== undefined) {
        const target = getTarget(node.left, scope);
        if (compound === Kind.PlusToken && isStringType(getType(node.left))) {
          const operand = translateExpression(node.right, scope);
          if (!isStringType(getType(node.right))) {
            throw new TlaTypeScriptError(
              `tla-ts can't prove ${describe(node)}: += proves two numbers or two strings`,
              node,
            );
          }
          return rest(
            updateTarget(target, scope.environment, (old) =>
              getBinary(CONCATENATION, old, operand),
            ),
          );
        }
        if (!isNumberType(getType(node.left))) {
          throw new TlaTypeScriptError(
            `tla-ts can't prove ${describe(node)} of a value that isn't a number`,
            node,
          );
        }
        const operand =
          compound === Kind.AsteriskAsteriskToken
            ? requireExponent(node.right, scope)
            : requireNumber(node.right, scope);
        return rest(
          updateTarget(target, scope.environment, (old) =>
            translateArithmetic(compound, old, operand),
          ),
        );
      }
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === Kind.PlusPlusToken || node.operator === Kind.MinusMinusToken)
    ) {
      const operator = node.operator === Kind.PlusPlusToken ? PLUS : MINUS;
      return rest(
        updateTarget(getTarget(node.operand, scope), scope.environment, (old) =>
          getBinary(operator, old, simple("1")),
        ),
      );
    }
    if (ts.isCallExpression(node)) {
      const callee = getCalledFunction(node, scope);
      if (callee !== undefined && ("node" in callee ? callee.isWriting : true)) {
        return inlineCall(node, callee, scope, rest);
      }
      if (callee !== undefined) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove a call of ${callee.name} as a statement: it changes nothing`,
          node,
        );
      }
      const mutation = translateMutation(node, scope);
      if (mutation !== undefined) return rest(mutation.environment);
    }
    throw new TlaTypeScriptError(
      `tla-ts can't prove the statement ${describe(node)}: it changes nothing`,
      node,
    );
  };

  const translateBody = (node: FunctionNode, scope: Scope, column: number | undefined): Value => {
    const body = node.body;
    if (body === undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${getFunctionName(node)} without a body`,
        node,
      );
    }
    if (!ts.isBlock(body)) return translateExpression(body, scope);
    const tree = runStatements(body.statements, 0, scope);
    const getReturned = (environment: Environment) => {
      if (environment.returned === undefined) {
        throw new TlaTypeScriptError(
          `tla-ts can't prove ${getFunctionName(node)}: it returns no value on some path`,
          node,
        );
      }
      return environment.returned;
    };
    return {
      text: formatTree(tree, column, (environment, innerColumn) => [
        innerColumn === undefined
          ? getReturned(environment).text
          : formatValue(getReturned(environment), innerColumn),
      ]),
      precedence: tree.kind === "leaf" ? getReturned(tree.environment).precedence : CONDITIONAL,
    };
  };

  const getVariableDomain = (variable: StateVariable) =>
    getDomain(checker, variable.type, variable.node.type ?? variable.node);

  const getInit = (variable: StateVariable) => {
    const initializer = variable.node.initializer;
    if (initializer === undefined) return `${variable.name} \\in ${getVariableDomain(variable)}`;
    const value = translateExpression(
      initializer,
      createScope(new Map(stateValues), createFunctionNames(), []),
    );
    return `${variable.name} = ${wrap(value, EQUAL.precedence + 1)}`;
  };

  const formatStep = (environment: Environment, column: number | undefined) => {
    const changed = module.variables.filter(
      (variable) => getPresent(environment.values.get(variable.symbol)).text !== variable.name,
    );
    if (changed.length === 0) return ["UNCHANGED vars"];
    const unchanged = module.variables.filter((variable) => !changed.includes(variable));
    const names = unchanged.map((variable) => variable.name);
    const bullet = (changed.length === 1 && unchanged.length === 0 ? 0 : 3) + (column ?? 0);
    return [
      ...changed.map((variable) => {
        const prefix = `${variable.name}' = `;
        const value = getPresent(environment.values.get(variable.symbol));
        // Equality binds more tightly than conjunction and disjunction.
        // Keep the entire assigned expression on the right of the equality.
        const rhs = column === undefined ? value.text : formatValue(value, bullet + prefix.length);
        return prefix + (value.precedence <= EQUAL.precedence ? "(" + rhs + ")" : rhs);
      }),
      ...(unchanged.length === 0
        ? []
        : [`UNCHANGED ${names.length === 1 ? names[0] : `<<${names.join(", ")}>>`}`]),
    ];
  };

  // Only paths reaching the back edge must decrease the measure. A break
  // can follow writes, so check its postcondition in the resulting state.
  const loopStep = (body: ts.Block, scope: Scope) => {
    const loop = body.statements[0];
    if (
      body.statements.length !== 1 ||
      !(ts.isWhileStatement(loop) || ts.isForStatement(loop)) ||
      (ts.isForStatement(loop) && (loop.initializer || !loop.condition))
    ) {
      throw new TlaTypeScriptError(
        "A ranked action must contain only a while loop or a guarded for loop without an initializer",
        body,
      );
    }
    const condition = ts.isWhileStatement(loop) ? loop.expression : getPresent(loop.condition);
    const guard = requireBoolean(condition, scope).text;
    const enabled = formatLets(scope.lets, guard, 2);
    const statements = ts.isBlock(loop.statement) ? loop.statement.statements : [loop.statement];
    const bodyTree = runStatements(statements, 0, { ...scope, inLoop: true });
    const update = ts.isForStatement(loop) ? loop.incrementor : undefined;
    let hasBreak = false;
    const tree = mapLeaves(bodyTree, (branch) => {
      const { environment, isDone } = branch;
      if (environment.transfer === "break") {
        hasBreak = true;
        return branch;
      }
      if (isDone && environment.transfer !== "continue") {
        throw new TlaTypeScriptError("A ranked loop cannot return from its body", loop);
      }
      // Both normal fallthrough and continue execute the for increment.
      return update
        ? runEffect(update, withEnvironment(scope, environment), (next) => leaf(next, false))
        : branch;
    });
    const relation = (breaking: boolean) => {
      const paths = formatTree(tree, undefined, (environment, column) =>
        (environment.transfer === "break") === breaking
          ? formatStep(environment, column)
          : ["FALSE"],
      );
      return "(" + guard + ") /\\ (" + paths + ")";
    };
    return {
      guard: enabled,
      step: relation(false),
      breakStep: hasBreak ? formatLets(scope.lets, relation(true), undefined) : undefined,
    };
  };

  const getAction = (proofFunction: ProofFunction, ranked = false, requires?: string): Action => {
    const body = proofFunction.node.body;
    if (body === undefined || !ts.isBlock(body)) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove ${proofFunction.name}: an action that changes the state needs a block body`,
        proofFunction.node,
      );
    }
    const names = createFunctionNames();
    const parameters = getParameters(proofFunction.node, names);
    const scope = createFunctionScope(parameters, names);
    const loop = ranked ? loopStep(body, scope) : undefined;
    const step = loop?.step ?? formatTree(runStatements(body.statements, 0, scope), requires ? undefined : 2, formatStep);
    return {
      guard: loop?.guard,
      breakStep: loop?.breakStep,
      name: proofFunction.name,
      parameters: parameters.map((parameter) => parameter[1]),
      text: joinDefinition(
        getSignature(proofFunction.name, parameters),
        requires
          ? requires + " /\\ (" + formatLets(scope.lets, step, undefined) + ")"
          : formatLets(scope.lets, step, 2),
      ),
    };
  };

  const getHelperDefinitions = () => HELPERS.filter((helper) => helpers.has(helper.name));

  return {
    definitions,
    defineConstant,
    defineOperator,
    getVariableDomain,
    getInit,
    getAction,
    getHelperDefinitions,
  };
};
