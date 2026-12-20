import ts from "@typescript/typescript6";
import { hasModifier } from "../context";
import { printCode } from "./code-tree";
import { getNumber } from "./code-store";
import { getPresent } from "../../get-present";
import { TlaInvariantError } from "../../errors";
import { getUnitsOf } from "./units";

const {
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isBinaryExpression,
  isBindingElement,
  isBlock,
  isCallExpression,
  isConditionalExpression,
  isDeleteExpression,
  isDoStatement,
  isElementAccessExpression,
  isEmptyStatement,
  isExpressionStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isIfStatement,
  isMethodDeclaration,
  isNewExpression,
  isNoSubstitutionTemplateLiteral,
  isNonNullExpression,
  isNumericLiteral,
  isObjectLiteralExpression,
  isOmittedExpression,
  isParameter,
  isParenthesizedExpression,
  isPostfixUnaryExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isSpreadElement,
  isStringLiteral,
  isTypeAssertionExpression,
  isTypeOfExpression,
  isVariableDeclaration,
  isVariableStatement,
  isWhileStatement,
} = ts;

const SK = ts.SyntaxKind;
const NF = ts.NodeFlags;
const forEachChild = ts.forEachChild;

const getIdentifierText = (node: ts.Node) => {
  if (!isIdentifier(node)) throw new TlaInvariantError("A name must be an identifier");
  return node.text;
};

const METHODS = new Set(["push", "pop", "shift", "includes", "has", "add", "delete", "get", "set"]);
const MUTATORS = new Set(["push", "pop", "shift", "add", "delete", "set"]);

const getComparatorOrder = (node: ts.Expression) => {
  if (!isArrowFunction(node) || node.parameters.length !== 2) return undefined;
  const names = node.parameters.map((parameter) =>
    isIdentifier(parameter.name) &&
    parameter.initializer === undefined &&
    parameter.dotDotDotToken === undefined
      ? parameter.name.text
      : undefined,
  );
  const body = node.body;
  if (names.includes(undefined) || names[0] === names[1] || !isBinaryExpression(body)) {
    return undefined;
  }
  if (body.operatorToken.kind !== SK.MinusToken) return undefined;
  if (!isIdentifier(body.left) || !isIdentifier(body.right)) return undefined;
  const operands = [body.left.text, body.right.text].join(" ");
  return operands === `${names[0]} ${names[1]}`
    ? "ascending"
    : operands === `${names[1]} ${names[0]}`
      ? "descending"
      : undefined;
};

const READING_METHODS = new Set([
  "every",
  "some",
  "map",
  "filter",
  "find",
  "slice",
  "includes",
  "has",
  "get",
  "with",
  "values",
  "keys",
]);

const READING_OPERATORS = new Set([
  SK.EqualsEqualsEqualsToken,
  SK.ExclamationEqualsEqualsToken,
  SK.EqualsEqualsToken,
  SK.ExclamationEqualsToken,
  SK.LessThanToken,
  SK.LessThanEqualsToken,
  SK.GreaterThanToken,
  SK.GreaterThanEqualsToken,
  SK.PlusToken,
  SK.MinusToken,
  SK.AsteriskToken,
  SK.SlashToken,
  SK.PercentToken,
  SK.AsteriskAsteriskToken,
]);

const CALLBACK_METHODS = new Map([
  ["every", "LEvery"],
  ["some", "LSome"],
  ["map", "LMap"],
  ["filter", "LFilter"],
  ["find", "LFind"],
]);

const SET_METHODS = new Set([
  "union",
  "intersection",
  "difference",
  "symmetricDifference",
  "isSubsetOf",
  "isSupersetOf",
  "isDisjointFrom",
]);
const SET_MAKERS = new Set(["union", "intersection", "difference", "symmetricDifference"]);

const MATH_FUNCTIONS = new Set(
  "abs acos acosh asin asinh atan atanh cbrt ceil clz32 cos cosh exp expm1 f16round floor fround log log2 log10 log1p round sign sin sinh sqrt tan tanh trunc".split(
    " ",
  ),
);

const ARITHMETIC = new Map([
  [SK.PlusToken, "+"],
  [SK.MinusToken, "-"],
  [SK.AsteriskToken, "*"],
  [SK.SlashToken, "/"],
  [SK.PercentToken, "%"],
  [SK.AsteriskAsteriskToken, "**"],
]);

const COMPOUND = new Map([
  [SK.PlusEqualsToken, "+"],
  [SK.MinusEqualsToken, "-"],
  [SK.AsteriskEqualsToken, "*"],
  [SK.SlashEqualsToken, "/"],
  [SK.PercentEqualsToken, "%"],
]);

const RELATIONS = new Map([
  [SK.LessThanToken, "<"],
  [SK.GreaterThanToken, ">"],
  [SK.LessThanEqualsToken, "<="],
  [SK.GreaterThanEqualsToken, ">="],
]);

const PLAIN_OPERATORS = new Map<ts.SyntaxKind, { name: string; kind: PlainKind }>([
  [SK.PlusToken, { name: "PlainAdd", kind: "int" }],
  [SK.MinusToken, { name: "PlainSub", kind: "int" }],
  [SK.AsteriskToken, { name: "PlainMul", kind: "int" }],
  [SK.PercentToken, { name: "PlainMod", kind: "int" }],
  [SK.AsteriskAsteriskToken, { name: "PlainPow", kind: "int" }],
  [SK.LessThanToken, { name: "PlainLt", kind: "bool" }],
  [SK.LessThanEqualsToken, { name: "PlainLe", kind: "bool" }],
  [SK.GreaterThanToken, { name: "PlainGt", kind: "bool" }],
  [SK.GreaterThanEqualsToken, { name: "PlainGe", kind: "bool" }],
]);

const PLAIN_LIMIT = 2 ** 30;

type PlainKind = "int" | "bool";

interface PlainValue {
  text: string;
  kind: PlainKind;
}

interface PlainFunction {
  name: string;
  operator: string;
  arity: number;
  kind: PlainKind;
  isRecursive: boolean;
}

export const isIndexKey = (text: string) =>
  /^(?:0|[1-9][0-9]*)$/.test(text) && Number(text) < 2 ** 32 - 1;

interface Scope {
  m: string;
  w: string;
  locals: ReadonlyMap<string, string>;
  body: ts.Node;
  fresh: ReadonlySet<string>;
  fields?: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

interface Value {
  text: string;
  isFresh: boolean;
}

type Rest = (mName: string, wName: string) => string | undefined;

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

interface Twin {
  operator: string;
  fields: (string[] | undefined)[];
  isFresh: boolean;
}

interface Compiled {
  operator: string;
  isPure: boolean;
  isFresh: boolean;
}

interface NativeFunctions {
  definitions: string[];
  getOperator: (name: string) => string | undefined;
  getExpressionOperator: (node: ts.Expression, parameters: string[]) => string | undefined;
}

interface Purity {
  isPure: boolean;
  isFresh: boolean;
}

interface PropertyPath {
  root: string;
  keys: string[];
}

interface PathRoot {
  root: string;
  depth: number;
}

export const getNativeFunctions = (
  file: ts.SourceFile,
  lowered: readonly string[],
): NativeFunctions => {
  const functions = new Map<string, FunctionNode>();
  const mutable = new Set<string>();
  for (const statement of file.statements) {
    if (isVariableStatement(statement) && (statement.declarationList.flags & NF.Let) !== 0) {
      for (const declaration of statement.declarationList.declarations) {
        if (isIdentifier(declaration.name)) mutable.add(declaration.name.text);
      }
    }
    if (isFunctionDeclaration(statement) && statement.name !== undefined) {
      functions.set(statement.name.text, statement);
    }
    if (isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const initializer = declaration.initializer;
        if (
          isIdentifier(declaration.name) &&
          initializer !== undefined &&
          (isArrowFunction(initializer) || isFunctionExpression(initializer))
        ) {
          functions.set(declaration.name.text, initializer);
        }
      }
    }
  }
  const bindings = new Set(lowered);
  const definitions: string[] = [];
  const compiled = new Map<string, Compiled | undefined>();
  const compiling: { name: string; operator: string; isRecursive: boolean }[] = [];
  let count = 0;
  const fresh = (prefix: string) => {
    count += 1;
    return `${prefix === "Native" ? prefix : `nv${prefix}`}${count}`;
  };
  const isBinding = (name: string, scope: Scope) => !scope.locals.has(name) && bindings.has(name);
  const isReadOnlyParameter = (
    functionNode: FunctionNode,
    index: number,
    visiting = new Set<FunctionNode>(),
  ): boolean => {
    const param = functionNode.parameters[index];
    if (param === undefined || !isIdentifier(param.name) || param.dotDotDotToken !== undefined) {
      return false;
    }
    if (param.initializer !== undefined || functionNode.body === undefined) return false;
    if (visiting.has(functionNode)) return true;
    const inner = new Set([...visiting, functionNode]);
    const name = param.name.text;
    let isReadOnly = true;
    const visit = (node: ts.Node, isNested: boolean) => {
      if (!isReadOnly) return;
      if (isIdentifier(node) && node.text === "arguments") isReadOnly = false;
      const declared =
        isVariableDeclaration(node) ||
        isParameter(node) ||
        isFunctionDeclaration(node) ||
        isBindingElement(node)
          ? node.name
          : undefined;
      const isRedeclared =
        declared !== undefined &&
        node !== param &&
        (!isIdentifier(declared) || declared.text === name);
      if (isRedeclared) isReadOnly = false;
      if (isIdentifier(node) && node.text === name && node !== param.name && !isNameOnly(node)) {
        if (isNested || !isReadUse(node, inner)) isReadOnly = false;
      }
      forEachChild(node, (child) =>
        visit(
          child,
          isNested ||
            isArrowFunction(child) ||
            isFunctionExpression(child) ||
            isFunctionDeclaration(child),
        ),
      );
    };
    visit(functionNode.body, false);
    return isReadOnly;
  };
  const isNameOnly = (node: ts.Identifier) => {
    const parent = node.parent;
    return (
      (isPropertyAccessExpression(parent) && parent.name === node) ||
      (isPropertyAssignment(parent) && parent.name === node) ||
      (isMethodDeclaration(parent) && parent.name === node)
    );
  };
  const getFieldReads = (functionNode: FunctionNode, index: number): string[] | undefined => {
    const param = functionNode.parameters[index];
    if (param === undefined || !isIdentifier(param.name)) return undefined;
    const name = param.name.text;
    const fields: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        isPropertyAccessExpression(node) &&
        isIdentifier(node.expression) &&
        node.expression.text === name &&
        isIdentifier(node.name) &&
        !fields.includes(node.name.text)
      ) {
        fields.push(node.name.text);
      }
      forEachChild(node, visit);
    };
    if (functionNode.body !== undefined) visit(functionNode.body);
    return fields.length > 0 ? fields : undefined;
  };
  const isReadUse = (node: ts.Expression, visiting: Set<FunctionNode>): boolean => {
    const parent = node.parent;
    if (
      isParenthesizedExpression(parent) ||
      isAsExpression(parent) ||
      isNonNullExpression(parent) ||
      isSatisfiesExpression(parent)
    ) {
      return isReadUse(parent, visiting);
    }
    if (isPropertyAccessExpression(parent) && parent.expression === node) {
      const call = parent.parent;
      return isCallExpression(call) && call.expression === parent
        ? READING_METHODS.has(parent.name.text) && isReadUse(call, visiting)
        : isReadUse(parent, visiting);
    }
    if (isElementAccessExpression(parent)) {
      return parent.argumentExpression === node || isReadUse(parent, visiting);
    }
    if (isCallExpression(parent) && parent.expression !== node) {
      const callee = isIdentifier(parent.expression)
        ? functions.get(parent.expression.text)
        : undefined;
      return (
        callee !== undefined &&
        isReadOnlyParameter(callee, parent.arguments.indexOf(node), visiting)
      );
    }
    if (isBinaryExpression(parent)) {
      const kind = parent.operatorToken.kind;
      if (
        kind === SK.AmpersandAmpersandToken ||
        kind === SK.BarBarToken ||
        kind === SK.QuestionQuestionToken
      ) {
        return isReadUse(parent, visiting);
      }
      return READING_OPERATORS.has(kind);
    }
    if (isPrefixUnaryExpression(parent)) {
      return parent.operator !== SK.PlusPlusToken && parent.operator !== SK.MinusMinusToken;
    }
    if (isConditionalExpression(parent)) {
      return parent.condition === node || isReadUse(parent, visiting);
    }
    return (
      isTypeOfExpression(parent) ||
      ((isIfStatement(parent) || isWhileStatement(parent) || isDoStatement(parent)) &&
        parent.expression === node)
    );
  };
  const constants = new Map<string, string>();
  const getConstant = (text: string) => {
    const known = constants.get(text);
    if (known !== undefined) return known;
    const name = fresh("Constant");
    constants.set(text, name);
    definitions.push(`${name} == ${text}`);
    return name;
  };

  const getCallee = (node: ts.Expression, scope: Scope) =>
    isIdentifier(node) && !scope.locals.has(node.text) && !bindings.has(node.text)
      ? compileFunction(node.text)
      : undefined;

  const compileArguments = (
    args: readonly ts.Expression[],
    scope: Scope,
    isOwned: boolean,
  ): string[] | undefined => {
    const values = args.map((argument) => compileExpression(argument, scope));
    return values.some((value) => value === undefined)
      ? undefined
      : values.map((value) =>
          isOwned && value !== undefined && !value.isFresh
            ? `LOwn(${value.text})`
            : (value?.text ?? ""),
        );
  };

  const compileCallback = (
    node: ts.Expression | undefined,
    scope: Scope,
    isOwned: boolean,
  ): string | undefined => {
    if (node !== undefined && isIdentifier(node)) {
      const callee = getCallee(node, scope);
      const functionNode = functions.get(node.text);
      if (
        callee === undefined ||
        functionNode === undefined ||
        !callee.isPure ||
        functionNode.parameters.length > 2
      ) {
        return undefined;
      }
      const params = [fresh("p"), fresh("p")];
      const call = `LValue(${callee.operator}(${[scope.m, scope.w, ...params.slice(0, functionNode.parameters.length)].join(", ")}))`;
      return `LAMBDA ${params.join(", ")} : ${isOwned && !callee.isFresh ? `LOwn(${call})` : call}`;
    }
    if (
      node === undefined ||
      !isArrowFunction(node) ||
      node.parameters.length > 2 ||
      node.parameters.some(
        (parameter) =>
          !isIdentifier(parameter.name) ||
          parameter.initializer !== undefined ||
          parameter.dotDotDotToken !== undefined,
      ) ||
      (ts.getModifiers(node) ?? []).length > 0
    ) {
      return undefined;
    }
    const params = [fresh("p"), fresh("p")];
    const locals = new Map(scope.locals);
    for (const [index, parameter] of node.parameters.entries())
      locals.set(getIdentifierText(parameter.name), params[index]);
    const inner = { ...scope, locals };
    const state = { isPure: true, isFresh: true };
    const body = isBlock(node.body)
      ? (() => {
          const text = compileStatements(
            node.body.statements,
            inner,
            (mName, wName) => result(mName, wName, "Undefined"),
            state,
          );
          return text === undefined ? undefined : { text: `LValue(${text})`, isFresh: false };
        })()
      : compileExpression(node.body, inner);
    return body === undefined || !state.isPure
      ? undefined
      : `LAMBDA ${params.join(", ")} : ${isOwned && !body.isFresh ? `LOwn(${body.text})` : body.text}`;
  };

  const isRealmGlobal = (name: string, scope: Scope) =>
    !scope.locals.has(name) && !bindings.has(name) && !functions.has(name);

  const compileIterator = (node: ts.Expression, scope: Scope): Value | undefined => {
    if (
      !isCallExpression(node) ||
      node.questionDotToken !== undefined ||
      !isPropertyAccessExpression(node.expression) ||
      node.expression.questionDotToken !== undefined ||
      !isIdentifier(node.expression.name)
    ) {
      return undefined;
    }
    const method = node.expression.name.text;
    if ((method === "values" || method === "keys") && node.arguments.length === 0) {
      const receiver = compileExpression(node.expression.expression, scope);
      return receiver === undefined
        ? undefined
        : {
            text: `${method === "values" ? "LValues" : "LKeys"}(${receiver.text})`,
            isFresh: false,
          };
    }
    if ((method !== "filter" && method !== "map") || node.arguments.length !== 1) return undefined;
    const iterator = compileIterator(node.expression.expression, scope);
    const callback = compileCallback(node.arguments[0], scope, method === "map");
    return iterator === undefined || callback === undefined
      ? undefined
      : {
          text: `${method === "map" ? "LMap" : "LFilter"}(${iterator.text}, ${callback})`,
          isFresh: false,
        };
  };

  const compileTwinCall = (
    node: ts.CallExpression,
    functionNode: FunctionNode,
    callee: Compiled,
    padded: string[],
    scope: Scope,
  ): Value | undefined => {
    const twin = getTwin(getIdentifierText(node.expression));
    if (twin === undefined) return undefined;
    const lets: string[] = [];
    const bails: string[] = [];
    const calleeArgs = [...padded];
    const twinArgs: string[] = [];
    for (let index = 0; index < functionNode.parameters.length; index++) {
      const read = twin.fields[index];
      const argument = node.arguments[index];
      if (read === undefined) {
        twinArgs.push(padded[index]);
        continue;
      }
      if (argument === undefined || !isObjectLiteralExpression(argument)) return undefined;
      const locals = new Map<string, string>();
      let literal = "LEmptyObject";
      for (const property of argument.properties) {
        const isPlain =
          isPropertyAssignment(property) ||
          (isShorthandPropertyAssignment(property) &&
            property.objectAssignmentInitializer === undefined);
        const key =
          isPlain && (isIdentifier(property.name) || isStringLiteral(property.name))
            ? property.name.text
            : undefined;
        if (key === undefined || key === "__proto__" || isIndexKey(key)) return undefined;
        const value = isPropertyAssignment(property)
          ? compileExpression(property.initializer, scope)
          : isShorthandPropertyAssignment(property)
            ? compileExpression(property.name, scope)
            : undefined;
        if (value === undefined) return undefined;
        const local = fresh("f");
        lets.push(`LET ${local} == ${value.text} IN`);
        bails.push(`${local}.type = "bail"`);
        literal = `LPut(${literal}, ${getUnitsOf(key)}, ${local})`;
        locals.set(key, local);
      }
      const fields = read.map((field) => locals.get(field));
      if (fields.some((field) => field === undefined)) return undefined;
      calleeArgs[index] = literal;
      twinArgs.push(...fields.map((field) => field ?? ""));
    }
    return {
      text: `(${lets.join(" ")} IF ${bails.join(" \\/ ")} THEN LValue(${callee.operator}(${[scope.m, scope.w, ...calleeArgs].join(", ")})) ELSE LValue(${twin.operator}(${[scope.m, scope.w, ...twinArgs].join(", ")})))`,
      isFresh: callee.isFresh && twin.isFresh,
    };
  };

  const compileCall = (node: ts.CallExpression, scope: Scope): Value | undefined => {
    const callee = getCallee(node.expression, scope);
    if (callee !== undefined) {
      const functionNode = functions.get(getIdentifierText(node.expression));
      const values = node.arguments.map((argument, index) =>
        isObjectLiteralExpression(argument) &&
        functionNode !== undefined &&
        isReadOnlyParameter(functionNode, index)
          ? compileObjectLiteral(argument, scope, true)
          : compileExpression(argument, scope),
      );
      const args = values.some((value) => value === undefined)
        ? undefined
        : values.map((value) => value?.text ?? "");
      if (!callee.isPure || args === undefined || functionNode === undefined) return undefined;
      if (args.length > functionNode.parameters.length) return undefined;
      const padded = [
        ...args,
        ...functionNode.parameters.slice(args.length).map(() => "Undefined"),
      ];
      return (
        compileTwinCall(node, functionNode, callee, padded, scope) ?? {
          text: `LValue(${callee.operator}(${[scope.m, scope.w, ...padded].join(", ")}))`,
          isFresh: callee.isFresh,
        }
      );
    }
    const source = node.arguments[0];
    if (
      isPropertyAccessExpression(node.expression) &&
      isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "Array" &&
      !scope.locals.has("Array") &&
      !bindings.has("Array") &&
      !functions.has("Array") &&
      node.expression.name.text === "from" &&
      node.arguments.length === 2 &&
      source !== undefined &&
      isObjectLiteralExpression(source) &&
      source.properties.length === 1 &&
      isPropertyAssignment(source.properties[0]) &&
      isIdentifier(source.properties[0].name) &&
      source.properties[0].name.text === "length"
    ) {
      const length = compileExpression(source.properties[0].initializer, scope);
      const callback = compileCallback(node.arguments[1], scope, true);
      return length === undefined || callback === undefined
        ? undefined
        : { text: `LFrom(${length.text}, ${callback})`, isFresh: true };
    }
    if (
      isPropertyAccessExpression(node.expression) &&
      isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "Math" &&
      isRealmGlobal("Math", scope) &&
      MATH_FUNCTIONS.has(node.expression.name.text) &&
      node.arguments.length >= 1
    ) {
      const args = compileArguments(node.arguments, scope, false);
      return args === undefined
        ? undefined
        : { text: `LMath("${node.expression.name.text}", ${args[0]})`, isFresh: false };
    }
    if (
      isPropertyAccessExpression(node.expression) &&
      isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "Object" &&
      isRealmGlobal("Object", scope) &&
      node.expression.name.text === "values" &&
      node.arguments.length === 1
    ) {
      const object = compileExpression(node.arguments[0], scope);
      return object === undefined
        ? undefined
        : { text: `LObjectValues(${object.text})`, isFresh: false };
    }
    if (isPropertyAccessExpression(node.expression) && isIdentifier(node.expression.name)) {
      const method = node.expression.name.text;
      if (SET_METHODS.has(method) && node.arguments.length === 1) {
        const receiver = compileExpression(node.expression.expression, scope);
        const other = compileExpression(node.arguments[0], scope);
        return receiver === undefined || other === undefined
          ? undefined
          : {
              text: `LSetMethod(${receiver.text}, "${method}", ${other.text})`,
              isFresh: SET_MAKERS.has(method),
            };
      }
      const iterating = CALLBACK_METHODS.get(method);
      if (iterating !== undefined || method === "slice") {
        const iterator = compileIterator(node.expression.expression, scope);
        if (iterator !== undefined && (method === "filter" || method === "map")) return undefined;
        const receiver = iterator ?? compileExpression(node.expression.expression, scope);
        if (receiver === undefined || (iterator !== undefined && method === "slice")) {
          return undefined;
        }
        if (method === "slice") {
          const args = compileArguments(node.arguments, scope, false);
          return args === undefined || args.length > 2
            ? undefined
            : {
                text: `LSlice(${receiver.text}, ${args[0] ?? "Undefined"}, ${args[1] ?? "Undefined"})`,
                isFresh: false,
              };
        }
        const callback =
          node.arguments.length === 1
            ? compileCallback(node.arguments[0], scope, method === "map")
            : undefined;
        return callback === undefined || iterating === undefined
          ? undefined
          : {
              text: `${iterating}(${receiver.text}, ${callback})`,
              isFresh: method === "map",
            };
      }
      if (method === "sort") {
        const receiver = compileExpression(node.expression.expression, scope);
        const order =
          node.arguments.length === 0 ? "string" : getComparatorOrder(node.arguments[0]);
        return receiver === undefined ||
          !receiver.isFresh ||
          order === undefined ||
          node.arguments.length > 1
          ? undefined
          : { text: `LSort(${receiver.text}, "${order}")`, isFresh: true };
      }
      if (method === "with") {
        const receiver = compileExpression(node.expression.expression, scope);
        const args = compileArguments(node.arguments, scope, false);
        return receiver === undefined || args?.length !== 2
          ? undefined
          : { text: `LWith(${receiver.text}, ${args[0]}, ${args[1]})`, isFresh: true };
      }
      if (!METHODS.has(method) || MUTATORS.has(method)) return undefined;
      const receiver = compileExpression(node.expression.expression, scope);
      const args = compileArguments(node.arguments, scope, false);
      if (receiver === undefined || args === undefined) return undefined;
      return {
        text: `LMethod(${receiver.text}, "${method}", <<${args.join(", ")}>>).v`,
        isFresh: false,
      };
    }
    return undefined;
  };

  const compileObjectLiteral = (
    node: ts.ObjectLiteralExpression,
    scope: Scope,
    isBorrowed: boolean,
  ): Value | undefined => {
    let text = "LEmptyObject";
    for (const property of node.properties) {
      if (isSpreadAssignment(property)) {
        const value = compileExpression(property.expression, scope);
        if (value === undefined) return undefined;
        text = `LSpread(${text}, ${value.text})`;
        continue;
      }
      const name = property.name;
      const key =
        name !== undefined && (isIdentifier(name) || isStringLiteral(name)) ? name.text : undefined;
      if (key === undefined || key === "__proto__" || isIndexKey(key)) return undefined;
      const value = isPropertyAssignment(property)
        ? compileExpression(property.initializer, scope)
        : isShorthandPropertyAssignment(property) &&
            property.objectAssignmentInitializer === undefined
          ? compileExpression(property.name, scope)
          : undefined;
      if (value === undefined) return undefined;
      text = `LPut(${text}, ${getUnitsOf(key)}, ${value.isFresh || isBorrowed ? value.text : `LOwn(${value.text})`})`;
    }
    return { text, isFresh: true };
  };

  const compileExpression = (node: ts.Expression, scope: Scope): Value | undefined => {
    if (
      isParenthesizedExpression(node) ||
      isAsExpression(node) ||
      isNonNullExpression(node) ||
      isSatisfiesExpression(node) ||
      isTypeAssertionExpression(node)
    ) {
      return compileExpression(node.expression, scope);
    }
    if (isNumericLiteral(node)) {
      return {
        text: getConstant(`Num(${printCode(getNumber(Number(node.text)))})`),
        isFresh: false,
      };
    }
    if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) {
      return { text: getConstant(`Str(${getUnitsOf(node.text)})`), isFresh: false };
    }
    if (node.kind === SK.TrueKeyword) return { text: "True", isFresh: false };
    if (node.kind === SK.FalseKeyword) return { text: "False", isFresh: false };
    if (node.kind === SK.NullKeyword) return { text: "Null", isFresh: false };
    if (isIdentifier(node)) {
      const local = scope.locals.get(node.text);
      if (local !== undefined) return { text: local, isFresh: false };
      if (bindings.has(node.text)) return { text: `${scope.m}.${node.text}`, isFresh: false };
      return node.text === "undefined" && !functions.has(node.text)
        ? { text: "Undefined", isFresh: false }
        : undefined;
    }
    if (isPropertyAccessExpression(node)) {
      const field =
        isIdentifier(node.expression) && node.questionDotToken === undefined
          ? scope.fields?.get(node.expression.text)?.get(node.name.text)
          : undefined;
      if (field !== undefined) return { text: field, isFresh: false };
      const object = compileExpression(node.expression, scope);
      return node.questionDotToken !== undefined || !isIdentifier(node.name) || object === undefined
        ? undefined
        : { text: `LGet(${object.text}, ${getUnitsOf(node.name.text)})`, isFresh: false };
    }
    if (isElementAccessExpression(node)) {
      const object = compileExpression(node.expression, scope);
      const key = compileExpression(node.argumentExpression, scope);
      return node.questionDotToken !== undefined || object === undefined || key === undefined
        ? undefined
        : { text: `LIndex(${object.text}, ${key.text})`, isFresh: false };
    }
    if (isPrefixUnaryExpression(node)) {
      const operand = compileExpression(node.operand, scope);
      if (operand === undefined) return undefined;
      const operator = new Map([
        [SK.ExclamationToken, "LNot"],
        [SK.MinusToken, "LNegate"],
        [SK.PlusToken, "LPlus"],
      ]).get(node.operator);
      return operator === undefined
        ? undefined
        : { text: `${operator}(${operand.text})`, isFresh: false };
    }
    if (isConditionalExpression(node)) {
      const condition = compileExpression(node.condition, scope);
      const whenTrue = compileExpression(node.whenTrue, scope);
      const whenFalse = compileExpression(node.whenFalse, scope);
      if (condition === undefined || whenTrue === undefined || whenFalse === undefined)
        return undefined;
      const name = fresh("c");
      return {
        text: `(LET ${name} == ${condition.text} IN IF ${name}.type = "bail" THEN LBail ELSE IF LTruthy(${name}) THEN ${whenTrue.text} ELSE ${whenFalse.text})`,
        isFresh: whenTrue.isFresh && whenFalse.isFresh,
      };
    }
    if (isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      const left = compileExpression(node.left, scope);
      const right = compileExpression(node.right, scope);
      if (left === undefined || right === undefined) return undefined;
      const arithmetic = ARITHMETIC.get(kind);
      if (arithmetic !== undefined) {
        return { text: `LArith("${arithmetic}", ${left.text}, ${right.text})`, isFresh: false };
      }
      const relation = RELATIONS.get(kind);
      if (relation !== undefined) {
        return { text: `LRelation("${relation}", ${left.text}, ${right.text})`, isFresh: false };
      }
      const equality = new Map([
        [SK.EqualsEqualsEqualsToken, `LStrict(${left.text}, ${right.text})`],
        [SK.ExclamationEqualsEqualsToken, `LNot(LStrict(${left.text}, ${right.text}))`],
        [SK.EqualsEqualsToken, `LLoose(${left.text}, ${right.text})`],
        [SK.ExclamationEqualsToken, `LNot(LLoose(${left.text}, ${right.text}))`],
      ]).get(kind);
      if (equality !== undefined) return { text: equality, isFresh: false };
      const name = fresh("c");
      const isFresh = left.isFresh && right.isFresh;
      if (kind === SK.AmpersandAmpersandToken || kind === SK.BarBarToken) {
        const isAnd = kind === SK.AmpersandAmpersandToken;
        return {
          text: `(LET ${name} == ${left.text} IN IF ${name}.type = "bail" THEN LBail ELSE IF ${isAnd ? "" : "~"}LTruthy(${name}) THEN ${right.text} ELSE ${name})`,
          isFresh,
        };
      }
      if (kind === SK.QuestionQuestionToken) {
        return {
          text: `(LET ${name} == ${left.text} IN IF ${name}.type = "bail" THEN LBail ELSE IF ${name}.type \\in {"undefined", "null"} THEN ${right.text} ELSE ${name})`,
          isFresh,
        };
      }
      return undefined;
    }
    if (isObjectLiteralExpression(node)) return compileObjectLiteral(node, scope, false);
    if (isArrayLiteralExpression(node)) {
      if (node.elements.some(isOmittedExpression)) return undefined;
      const parts: string[] = [];
      for (const [index, element] of node.elements.entries()) {
        if (isSpreadElement(element)) {
          const spread = compileExpression(element.expression, scope);
          if (spread === undefined) return undefined;
          parts.push(`LSpreadElems(${spread.text})`);
        } else if (index === 0 || isSpreadElement(node.elements[index - 1])) {
          const end = node.elements.findIndex(
            (other, otherIndex) => otherIndex > index && isSpreadElement(other),
          );
          const owned = compileArguments(
            node.elements.slice(index, end === -1 ? undefined : end),
            scope,
            true,
          );
          if (owned === undefined) return undefined;
          parts.push(`<<${owned.join(", ")}>>`);
        }
      }
      return {
        text: `LArray(${parts.length === 0 ? "<<>>" : parts.join(" \\o ")})`,
        isFresh: true,
      };
    }
    if (isCallExpression(node) && node.questionDotToken === undefined)
      return compileCall(node, scope);
    if (
      isNewExpression(node) &&
      isIdentifier(node.expression) &&
      node.expression.text === "Set" &&
      isRealmGlobal("Set", scope) &&
      (node.arguments ?? []).length <= 1
    ) {
      const source = node.arguments?.[0];
      const values =
        source === undefined
          ? { text: "Undefined", isFresh: false }
          : (compileIterator(source, scope) ?? compileExpression(source, scope));
      return values === undefined ? undefined : { text: `LNewSet(${values.text})`, isFresh: true };
    }
    return undefined;
  };

  const getPath = (node: ts.Expression, scope: Scope): PropertyPath | undefined => {
    if (isParenthesizedExpression(node) || isNonNullExpression(node) || isAsExpression(node)) {
      return getPath(node.expression, scope);
    }
    if (isIdentifier(node)) {
      return isBinding(node.text, scope) ? { root: node.text, keys: [] } : undefined;
    }
    if (
      isPropertyAccessExpression(node) &&
      node.questionDotToken === undefined &&
      isIdentifier(node.name)
    ) {
      const base = getPath(node.expression, scope);
      return base === undefined
        ? undefined
        : { root: base.root, keys: [...base.keys, `Str(${getUnitsOf(node.name.text)})`] };
    }
    if (isElementAccessExpression(node) && node.questionDotToken === undefined) {
      const base = getPath(node.expression, scope);
      const key = compileExpression(node.argumentExpression, scope);
      return base === undefined || key === undefined
        ? undefined
        : { root: base.root, keys: [...base.keys, key.text] };
    }
    return undefined;
  };

  const updatePath = (
    path: PropertyPath,
    scope: Scope,
    change: (value: string) => string,
    rest: (mName: string, result: string) => string | undefined,
  ): string | undefined => {
    const names = path.keys.map(() => fresh("k"));
    const containers = [`${scope.m}.${path.root}`, ...path.keys.map(() => fresh("o"))];
    const reads = path.keys.map(
      (key, index) =>
        `${names[index]} == ${key}\n  ${containers[index + 1]} == LIndex(${containers[index]}, ${names[index]})`,
    );
    const changed = fresh("r");
    const rebuilt = path.keys.reduceRight(
      (inner, _index, index) => `LAssign(${containers[index]}, ${names[index]}, ${inner})`,
      `${changed}.c`,
    );
    const updated = fresh("u");
    const mName = fresh("m");
    const next = rest(mName, `${changed}.v`);
    return next === undefined
      ? undefined
      : `LET ${[...reads, `${changed} == ${change(containers.at(-1) ?? "")}`, `${updated} == ${rebuilt}`].join("\n  ")}\n  IN IF ${updated}.type = "bail" THEN LBail ELSE\n  LET ${mName} == [${scope.m} EXCEPT !.${path.root} = ${updated}] IN\n  ${next}`;
  };

  const getPathRoot = (node: ts.Expression): PathRoot | undefined => {
    if (isParenthesizedExpression(node) || isNonNullExpression(node) || isAsExpression(node)) {
      return getPathRoot(node.expression);
    }
    if (isIdentifier(node)) return { root: node.text, depth: 0 };
    if (!isPropertyAccessExpression(node) && !isElementAccessExpression(node)) return undefined;
    const base = getPathRoot(node.expression);
    return base === undefined ? undefined : { root: base.root, depth: base.depth + 1 };
  };

  const getChange = (node: ts.Node): PathRoot | "any" | undefined => {
    if (
      isBinaryExpression(node) &&
      (node.operatorToken.kind === SK.EqualsToken || COMPOUND.has(node.operatorToken.kind))
    ) {
      if (isIdentifier(node.left)) return undefined;
      const target = getPathRoot(node.left);
      return target === undefined ? "any" : { root: target.root, depth: target.depth - 1 };
    }
    if (
      (isPrefixUnaryExpression(node) || isPostfixUnaryExpression(node)) &&
      (node.operator === SK.PlusPlusToken || node.operator === SK.MinusMinusToken)
    ) {
      if (isIdentifier(node.operand)) return undefined;
      const target = getPathRoot(node.operand);
      return target === undefined ? "any" : { root: target.root, depth: target.depth - 1 };
    }
    if (isDeleteExpression(node)) return "any";
    if (!isCallExpression(node)) return undefined;
    if (isIdentifier(node.expression) && functions.has(node.expression.text)) {
      return compileFunction(node.expression.text)?.isPure === true ? undefined : "any";
    }
    if (
      isPropertyAccessExpression(node.expression) &&
      isIdentifier(node.expression.name) &&
      MUTATORS.has(node.expression.name.text)
    ) {
      return getPathRoot(node.expression.expression) ?? "any";
    }
    return undefined;
  };

  const isChangedAfter = (body: ts.Node, position: number, root: string, depth: number) => {
    const isChanged = (node: ts.Node): boolean => {
      if (node.getStart() >= position) {
        const change = getChange(node);
        if (
          change === "any" ||
          (change !== undefined &&
            (!bindings.has(change.root) || (change.root === root && change.depth >= depth)))
        ) {
          return true;
        }
      }
      return forEachChild(node, isChanged) ?? false;
    };
    return isChanged(body);
  };

  const isReadAfter = (body: ts.Node, position: number, name: string) => {
    const isRead = (node: ts.Node): boolean =>
      (isIdentifier(node) && node.text === name && node.getStart() >= position) ||
      (forEachChild(node, isRead) ?? false);
    return isRead(body);
  };

  const isDeclaredOnce = (body: ts.Node, name: string) => {
    let innerCount = 0;
    const visit = (node: ts.Node): void => {
      if (
        (isVariableDeclaration(node) || isParameter(node) || isBindingElement(node)) &&
        isIdentifier(node.name) &&
        node.name.text === name
      ) {
        innerCount += 1;
      }
      forEachChild(node, visit);
    };
    visit(body);
    return innerCount === 1;
  };

  const isExiting = (statement: ts.Statement): boolean =>
    isReturnStatement(statement) ||
    (isBlock(statement) && statement.statements.some(isExiting)) ||
    (isIfStatement(statement) &&
      statement.elseStatement !== undefined &&
      isExiting(statement.thenStatement) &&
      isExiting(statement.elseStatement));

  const result = (mName: string, wName: string, value: string) =>
    `[type |-> "ok", m |-> ${mName}, w |-> ${wName}, v |-> ${value}]`;

  const compileStatements = (
    statements: readonly ts.Statement[],
    scope: Scope,
    rest: Rest,
    state: Purity,
  ): string | undefined => {
    if (statements.length === 0) return rest(scope.m, scope.w);
    const statement = statements[0];
    const after = statements.slice(1);
    const next: Rest = (mName, wName) =>
      compileStatements(after, { ...scope, m: mName, w: wName }, rest, state);
    if (isEmptyStatement(statement)) return next(scope.m, scope.w);
    if (isReturnStatement(statement)) {
      const value =
        statement.expression === undefined
          ? { text: "Undefined", isFresh: false }
          : compileExpression(statement.expression, scope);
      if (value === undefined) return undefined;
      const local =
        statement.expression !== undefined && isIdentifier(statement.expression)
          ? scope.locals.get(statement.expression.text)
          : undefined;
      if (!value.isFresh && (local === undefined || !scope.fresh.has(local))) state.isFresh = false;
      const name = fresh("v");
      return `LET ${name} == ${value.text} IN IF ${name}.type = "bail" THEN LBail ELSE ${result(scope.m, scope.w, name)}`;
    }
    if (isBlock(statement)) {
      return compileStatements(
        statement.statements,
        scope,
        (mName, wName) => next(mName, wName),
        state,
      );
    }
    if (isVariableStatement(statement)) {
      const isBlockScoped = (statement.declarationList.flags & NF.BlockScoped) !== 0;
      const declarations = statement.declarationList.declarations;
      if (
        !isBlockScoped ||
        declarations.some(
          (declaration) => !isIdentifier(declaration.name) || declaration.initializer === undefined,
        )
      ) {
        return undefined;
      }
      const locals = new Map(scope.locals);
      const held = new Set(scope.fresh);
      const lines: string[] = [];
      for (const declaration of declarations) {
        const initializer = getPresent(declaration.initializer);
        const inner = { ...scope, locals };
        const value = compileExpression(initializer, inner);
        if (value === undefined) return undefined;
        const name = fresh("l");
        const text = getIdentifierText(declaration.name);
        const path = value.isFresh ? undefined : getPath(initializer, inner);
        const isHeld =
          value.isFresh ||
          (path !== undefined &&
            !isChangedAfter(scope.body, statement.getEnd(), path.root, path.keys.length));
        lines.push(`${name} == ${isHeld ? value.text : `LOwn(${value.text})`}`);
        if (value.isFresh && isDeclaredOnce(scope.body, text)) held.add(name);
        locals.set(text, name);
      }
      const body = compileStatements(after, { ...scope, locals, fresh: held }, rest, state);
      const names = [...locals.values()].slice(scope.locals.size);
      return body === undefined
        ? undefined
        : `LET ${lines.join("\n      ")}\n  IN IF ${names.map((name) => `${name}.type = "bail"`).join(" \\/ ")} THEN LBail ELSE\n  ${body}`;
    }
    if (isIfStatement(statement)) {
      const condition = compileExpression(statement.expression, scope);
      if (condition === undefined) return undefined;
      const name = fresh("c");
      const isJoined =
        !isExiting(statement.thenStatement) ||
        (statement.elseStatement !== undefined && !isExiting(statement.elseStatement));
      const joined = fresh("j");
      const branchRest: Rest = isJoined
        ? (mName, wName) => `[type |-> "next", m |-> ${mName}, w |-> ${wName}, v |-> Undefined]`
        : next;
      const whenTrue = compileStatements([statement.thenStatement], scope, branchRest, state);
      const whenFalse =
        statement.elseStatement === undefined
          ? branchRest(scope.m, scope.w)
          : compileStatements([statement.elseStatement], scope, branchRest, state);
      if (whenTrue === undefined || whenFalse === undefined) return undefined;
      const choice = `LET ${name} == ${condition.text} IN IF ${name}.type = "bail" THEN LBail ELSE IF LTruthy(${name}) THEN\n  ${whenTrue}\n  ELSE\n  ${whenFalse}`;
      if (!isJoined) return choice;
      const tail = next(`${joined}.m`, `${joined}.w`);
      return tail === undefined
        ? undefined
        : `LET ${joined} == ${choice}\n  IN IF ${joined}.type # "next" THEN ${joined} ELSE\n  ${tail}`;
    }
    if (isExpressionStatement(statement)) {
      return compileEffect(statement.expression, scope, next, state);
    }
    return undefined;
  };

  const compileEffect = (
    node: ts.Expression,
    scope: Scope,
    next: Rest,
    state: Purity,
  ): string | undefined => {
    const written = (mName: string) => {
      state.isPure = false;
      return next(mName, "TRUE");
    };
    if (isParenthesizedExpression(node)) return compileEffect(node.expression, scope, next, state);
    if (isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      const operator = COMPOUND.get(kind);
      if (kind !== SK.EqualsToken && operator === undefined) return undefined;
      const value = compileExpression(node.right, scope);
      const target = node.left;
      if (value === undefined) return undefined;
      const local = isIdentifier(node.right) ? scope.locals.get(node.right.text) : undefined;
      const isGiven =
        local !== undefined &&
        isIdentifier(node.right) &&
        scope.fresh.has(local) &&
        !isReadAfter(scope.body, node.getEnd(), node.right.text);
      const owned = value.isFresh || isGiven ? value.text : `LOwn(${value.text})`;
      if (isIdentifier(target)) {
        if (!isBinding(target.text, scope) || !mutable.has(target.text)) return undefined;
        const name = fresh("v");
        const mName = fresh("m");
        const assigned =
          operator === undefined
            ? owned
            : `LArith("${operator}", ${scope.m}.${target.text}, ${value.text})`;
        const body = written(mName);
        return body === undefined
          ? undefined
          : `LET ${name} == ${assigned} IN IF ${name}.type = "bail" THEN LBail ELSE\n  LET ${mName} == [${scope.m} EXCEPT !.${target.text} = ${name}] IN\n  ${body}`;
      }
      const path =
        isPropertyAccessExpression(target) || isElementAccessExpression(target)
          ? getPath(target, scope)
          : undefined;
      if (path === undefined || path.keys.length === 0) return undefined;
      const container = { root: path.root, keys: path.keys.slice(0, -1) };
      const key = fresh("k");
      return updatePath(
        container,
        scope,
        (object) =>
          `LET ${key} == ${path.keys.at(-1)} IN [c |-> LAssign(${object}, ${key}, ${operator === undefined ? owned : `LArith("${operator}", LIndex(${object}, ${key}), ${value.text})`}), v |-> Undefined]`,
        (mName) => written(mName),
      );
    }
    if (isPrefixUnaryExpression(node) || isPostfixUnaryExpression(node)) {
      const delta =
        node.operator === SK.PlusPlusToken ? 1 : node.operator === SK.MinusMinusToken ? -1 : 0;
      if (delta === 0) return undefined;
      const target = node.operand;
      if (isIdentifier(target)) {
        if (!isBinding(target.text, scope) || !mutable.has(target.text)) return undefined;
        const name = fresh("v");
        const mName = fresh("m");
        const body = written(mName);
        return body === undefined
          ? undefined
          : `LET ${name} == LIncrement(${scope.m}.${target.text}, ${delta}) IN IF ${name}.type = "bail" THEN LBail ELSE\n  LET ${mName} == [${scope.m} EXCEPT !.${target.text} = ${name}] IN\n  ${body}`;
      }
      const path = getPath(target, scope);
      if (path === undefined || path.keys.length === 0) return undefined;
      const key = fresh("k");
      return updatePath(
        { root: path.root, keys: path.keys.slice(0, -1) },
        scope,
        (object) =>
          `LET ${key} == ${path.keys.at(-1)} IN [c |-> LAssign(${object}, ${key}, LIncrement(LIndex(${object}, ${key}), ${delta})), v |-> Undefined]`,
        (mName) => written(mName),
      );
    }
    if (isCallExpression(node) && node.questionDotToken === undefined) {
      const callee = getCallee(node.expression, scope);
      const functionNode = isIdentifier(node.expression)
        ? functions.get(node.expression.text)
        : undefined;
      if (callee !== undefined && functionNode !== undefined) {
        const args = compileArguments(node.arguments, scope, !callee.isPure);
        if (args === undefined || args.length > functionNode.parameters.length) return undefined;
        const padded = [
          ...args,
          ...functionNode.parameters.slice(args.length).map(() => "Undefined"),
        ];
        const name = fresh("r");
        if (!callee.isPure) state.isPure = false;
        const body = next(`${name}.m`, `${name}.w`);
        return body === undefined
          ? undefined
          : `LET ${name} == ${callee.operator}(${[scope.m, scope.w, ...padded].join(", ")}) IN IF ${name}.type = "bail" THEN LBail ELSE\n  ${body}`;
      }
      if (isPropertyAccessExpression(node.expression) && isIdentifier(node.expression.name)) {
        const method = node.expression.name.text;
        const path = getPath(node.expression.expression, scope);
        const values = node.arguments.map((argument) => compileExpression(argument, scope));
        const args = values.some((value) => value === undefined)
          ? undefined
          : values.map((value) =>
              value === undefined || value.isFresh ? (value?.text ?? "") : `LOwn(${value.text})`,
            );
        const owned =
          (method === "set" && values.length === 2 && values[1]?.isFresh === true) ||
          (method === "add" && values.length === 1 && values[0]?.isFresh === true)
            ? `${method}Owned`
            : method;
        if (MUTATORS.has(method) && path !== undefined && args !== undefined) {
          return updatePath(
            path,
            scope,
            (object) => `LMethod(${object}, "${owned}", <<${args.join(", ")}>>)`,
            (mName) => written(mName),
          );
        }
      }
    }
    const value = compileExpression(node, scope);
    if (value === undefined) return undefined;
    const name = fresh("v");
    const body = next(scope.m, scope.w);
    return body === undefined
      ? undefined
      : `LET ${name} == ${value.text} IN IF ${name}.type = "bail" THEN LBail ELSE\n  ${body}`;
  };

  const plainCompiled = new Map<string, PlainFunction | undefined>();
  const plainCompiling: PlainFunction[] = [];

  const compilePlain = (
    node: ts.Expression,
    locals: ReadonlyMap<string, string>,
  ): PlainValue | undefined => {
    if (
      isParenthesizedExpression(node) ||
      isAsExpression(node) ||
      isNonNullExpression(node) ||
      isSatisfiesExpression(node)
    ) {
      return compilePlain(node.expression, locals);
    }
    if (isNumericLiteral(node)) {
      const value = Number(node.text);
      return Number.isInteger(value) && value < PLAIN_LIMIT
        ? { text: String(value), kind: "int" }
        : undefined;
    }
    if (node.kind === SK.TrueKeyword) return { text: "1", kind: "bool" };
    if (node.kind === SK.FalseKeyword) return { text: "0", kind: "bool" };
    if (isIdentifier(node)) {
      const local = locals.get(node.text);
      return local === undefined ? undefined : { text: local, kind: "int" };
    }
    if (isPrefixUnaryExpression(node)) {
      const operand = compilePlain(node.operand, locals);
      if (node.operator === SK.MinusToken && operand?.kind === "int") {
        return { text: `PlainNeg(${operand.text})`, kind: "int" };
      }
      return node.operator === SK.ExclamationToken && operand?.kind === "bool"
        ? { text: `PlainNot(${operand.text})`, kind: "bool" }
        : undefined;
    }
    if (isConditionalExpression(node)) {
      const condition = compilePlain(node.condition, locals);
      const whenTrue = compilePlain(node.whenTrue, locals);
      const whenFalse = compilePlain(node.whenFalse, locals);
      if (
        condition?.kind !== "bool" ||
        whenTrue === undefined ||
        whenTrue.kind !== whenFalse?.kind
      ) {
        return undefined;
      }
      const name = fresh("pc");
      return {
        text: `(LET ${name} == ${condition.text} IN IF ${name} = PlainBail THEN PlainBail ELSE IF ${name} = 1 THEN ${whenTrue.text} ELSE ${whenFalse.text})`,
        kind: whenTrue.kind,
      };
    }
    if (isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      const left = compilePlain(node.left, locals);
      const right = compilePlain(node.right, locals);
      if (left === undefined || right === undefined) return undefined;
      const operator = PLAIN_OPERATORS.get(kind);
      if (operator !== undefined) {
        return left.kind === "int" && right.kind === "int"
          ? { text: `${operator.name}(${left.text}, ${right.text})`, kind: operator.kind }
          : undefined;
      }
      if (
        (kind === SK.EqualsEqualsEqualsToken || kind === SK.ExclamationEqualsEqualsToken) &&
        left.kind === right.kind
      ) {
        const equal = `PlainEqual(${left.text}, ${right.text})`;
        return {
          text: kind === SK.EqualsEqualsEqualsToken ? equal : `PlainNot(${equal})`,
          kind: "bool",
        };
      }
      if (
        (kind === SK.AmpersandAmpersandToken || kind === SK.BarBarToken) &&
        left.kind === "bool" &&
        right.kind === "bool"
      ) {
        const name = fresh("pc");
        const stop = kind === SK.AmpersandAmpersandToken ? 0 : 1;
        return {
          text: `(LET ${name} == ${left.text} IN IF ${name} = PlainBail \\/ ${name} = ${stop} THEN ${name} ELSE ${right.text})`,
          kind: "bool",
        };
      }
      return undefined;
    }
    if (!isCallExpression(node) || node.questionDotToken !== undefined) return undefined;
    const quotient = node.arguments[0];
    if (
      isPropertyAccessExpression(node.expression) &&
      isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "Math" &&
      !locals.has("Math") &&
      !bindings.has("Math") &&
      !functions.has("Math") &&
      node.expression.name.text === "floor" &&
      node.arguments.length === 1 &&
      quotient !== undefined &&
      isBinaryExpression(quotient) &&
      quotient.operatorToken.kind === SK.SlashToken
    ) {
      const dividend = compilePlain(quotient.left, locals);
      const divisor = compilePlain(quotient.right, locals);
      return dividend?.kind === "int" && divisor?.kind === "int"
        ? { text: `PlainFloorDiv(${dividend.text}, ${divisor.text})`, kind: "int" }
        : undefined;
    }
    const callee = isIdentifier(node.expression) ? node.expression.text : undefined;
    if (callee === undefined || locals.has(callee) || bindings.has(callee)) return undefined;
    const plain = compilePlainFunction(callee);
    const args = node.arguments.map((argument) => compilePlain(argument, locals));
    return plain === undefined ||
      args.length !== plain.arity ||
      args.some((argument) => argument?.kind !== "int")
      ? undefined
      : {
          text: `${plain.operator}(${args.map((argument) => argument?.text).join(", ")})`,
          kind: plain.kind,
        };
  };

  const compilePlainFunction = (name: string): PlainFunction | undefined => {
    if (plainCompiled.has(name)) return plainCompiled.get(name);
    const innermost = plainCompiling.at(-1);
    if (innermost?.name === name) {
      innermost.isRecursive = true;
      return innermost;
    }
    if (plainCompiling.some((entry) => entry.name === name)) return undefined;
    const functionNode = functions.get(name);
    const body = functionNode?.body;
    if (
      functionNode === undefined ||
      body === undefined ||
      functionNode.asteriskToken !== undefined ||
      (ts.getModifiers(functionNode) ?? []).length > 0 ||
      functionNode.parameters.some(
        (parameter) =>
          !isIdentifier(parameter.name) ||
          parameter.initializer !== undefined ||
          parameter.dotDotDotToken !== undefined ||
          parameter.questionToken !== undefined,
      )
    ) {
      plainCompiled.set(name, undefined);
      return undefined;
    }
    const params = functionNode.parameters.map(() => fresh("pp"));
    const locals = new Map(
      functionNode.parameters.map((parameter, index) => [
        getIdentifierText(parameter.name),
        params[index],
      ]),
    );
    for (const kind of ["int", "bool"] as const) {
      const entry: PlainFunction = {
        name,
        operator: fresh("Plain"),
        arity: params.length,
        kind,
        isRecursive: false,
      };
      plainCompiling.push(entry);
      const value = isBlock(body)
        ? compilePlainReturns(body.statements, locals)
        : compilePlain(body, locals);
      plainCompiling.pop();
      if (value === undefined && !entry.isRecursive) break;
      if (value === undefined || (entry.isRecursive && value.kind !== kind)) continue;
      entry.kind = value.kind;
      if (entry.isRecursive) {
        definitions.push(`RECURSIVE ${entry.operator}(${params.map(() => "_").join(", ")})`);
      }
      definitions.push(`${entry.operator}(${params.join(", ")}) ==\n  ${value.text}`);
      plainCompiled.set(name, entry);
      return entry;
    }
    plainCompiled.set(name, undefined);
    return undefined;
  };

  const compilePlainReturns = (
    statements: readonly ts.Statement[],
    locals: ReadonlyMap<string, string>,
  ): PlainValue | undefined => {
    const [first, ...rest] = statements;
    if (first === undefined) return undefined;
    if (isReturnStatement(first)) {
      return rest.length === 0 && first.expression !== undefined
        ? compilePlain(first.expression, locals)
        : undefined;
    }
    if (!isIfStatement(first)) return undefined;
    const condition = compilePlain(first.expression, locals);
    const branch = (statement: ts.Statement | undefined) =>
      statement === undefined
        ? compilePlainReturns(rest, locals)
        : compilePlainReturns(isBlock(statement) ? statement.statements : [statement], locals);
    const whenTrue = branch(first.thenStatement);
    const whenFalse =
      first.elseStatement === undefined ? branch(undefined) : branch(first.elseStatement);
    if (
      condition?.kind !== "bool" ||
      whenTrue === undefined ||
      whenTrue.kind !== whenFalse?.kind ||
      (first.elseStatement !== undefined && rest.length > 0)
    ) {
      return undefined;
    }
    const name = fresh("pc");
    return {
      text: `(LET ${name} == ${condition.text} IN IF ${name} = PlainBail THEN PlainBail ELSE IF ${name} = 1 THEN ${whenTrue.text} ELSE ${whenFalse.text})`,
      kind: whenTrue.kind,
    };
  };

  const compileBody = (functionNode: FunctionNode, scope: Scope, state: Purity) => {
    const body = functionNode.body;
    if (body === undefined) return undefined;
    if (isBlock(body)) {
      return compileStatements(
        body.statements,
        scope,
        (mName, wName) => {
          state.isFresh = false;
          return result(mName, wName, "Undefined");
        },
        state,
      );
    }
    const value = compileExpression(body, scope);
    const vName = fresh("v");
    if (value?.isFresh !== true) state.isFresh = false;
    return value === undefined
      ? undefined
      : `LET ${vName} == ${value.text} IN IF ${vName}.type = "bail" THEN LBail ELSE ${result("m", "w", vName)}`;
  };

  const twins = new Map<string, Twin | undefined>();
  const getTwin = (name: string): Twin | undefined => {
    if (twins.has(name)) return twins.get(name);
    twins.set(name, undefined);
    const functionNode = functions.get(name);
    const generic = compiled.get(name);
    if (
      functionNode === undefined ||
      generic === undefined ||
      compiling.some((entry) => entry.name === name)
    ) {
      return undefined;
    }
    const fields = functionNode.parameters.map((_parameter, index) =>
      getFieldReads(functionNode, index),
    );
    if (fields.every((read) => read === undefined)) return undefined;
    const formals = functionNode.parameters.map((_parameter, index) =>
      (fields[index] ?? [undefined]).map(() => fresh("p")),
    );
    const names = functionNode.parameters.map((parameter) => getIdentifierText(parameter.name));
    const scope: Scope = {
      m: "m",
      w: "w",
      body: functionNode,
      fresh: new Set(),
      locals: new Map(
        names.flatMap((paramName, index) =>
          fields[index] === undefined ? [[paramName, formals[index][0]]] : [],
        ),
      ),
      fields: new Map(
        names.flatMap((paramName, index) => {
          const read = fields[index];
          return read === undefined
            ? []
            : [
                [
                  paramName,
                  new Map(read.map((field, position) => [field, formals[index][position]])),
                ],
              ];
        }),
      ),
    };
    const state = { isPure: true, isFresh: true };
    const text = compileBody(functionNode, scope, state);
    if (text === undefined || !state.isPure) return undefined;
    const operator = `${generic.operator}Fields`;
    definitions.push(`${operator}(${["m", "w", ...formals.flat()].join(", ")}) ==\n  ${text}`);
    const twin = { operator, fields, isFresh: state.isFresh };
    twins.set(name, twin);
    return twin;
  };

  const compileFunction = (name: string): Compiled | undefined => {
    if (compiled.has(name)) return compiled.get(name);
    const innermost = compiling.at(-1);
    if (innermost?.name === name) {
      innermost.isRecursive = true;
      return { operator: innermost.operator, isPure: true, isFresh: false };
    }
    if (compiling.some((entry) => entry.name === name)) return undefined;
    const functionNode = functions.get(name);
    compiled.set(name, undefined);
    if (
      functionNode === undefined ||
      functionNode.asteriskToken !== undefined ||
      hasModifier(functionNode, SK.AsyncKeyword)
    ) {
      return undefined;
    }
    const usesThis = (node: ts.Node): boolean =>
      node.kind === SK.ThisKeyword ||
      (isIdentifier(node) && node.text === "arguments") ||
      ((!isFunctionLike(node) || node === functionNode) && (forEachChild(node, usesThis) ?? false));
    if (
      functionNode.parameters.some(
        (parameter) =>
          !isIdentifier(parameter.name) ||
          parameter.initializer !== undefined ||
          parameter.dotDotDotToken !== undefined,
      ) ||
      usesThis(functionNode)
    ) {
      return undefined;
    }
    const params = functionNode.parameters.map(() => fresh("p"));
    const operator = fresh("Native");
    const entry = { name, operator, isRecursive: false };
    compiled.delete(name);
    compiling.push(entry);
    const scope: Scope = {
      m: "m",
      w: "w",
      body: functionNode,
      fresh: new Set(),
      locals: new Map(
        functionNode.parameters.map((parameter, index) => [
          getIdentifierText(parameter.name),
          params[index],
        ]),
      ),
    };
    const state = { isPure: true, isFresh: true };
    const text = compileBody(functionNode, scope, state);
    compiling.pop();
    if (text === undefined || (entry.isRecursive && !state.isPure)) {
      compiled.set(name, undefined);
      return undefined;
    }
    const formals = ["m", "w", ...params];
    const plain = params.length === 0 ? undefined : compilePlainFunction(name);
    const plainValue = fresh("pv");
    const plainText =
      plain === undefined
        ? text
        : `LET ${plainValue} == IF ${params.map((param) => `${param}.type = "number" /\\ ${param}.value.k = "int"`).join(" /\\ ")} THEN ${plain.operator}(${params.map((param) => `${param}.value.i`).join(", ")}) ELSE PlainBail IN\n  IF ${plainValue} = PlainBail THEN ${text} ELSE ${result("m", "w", plain.kind === "int" ? `Num(NumIntNum(${plainValue}))` : `IF ${plainValue} = 1 THEN True ELSE False`)}`;
    if (entry.isRecursive)
      definitions.push(`RECURSIVE ${operator}(${formals.map(() => "_").join(", ")})`);
    definitions.push(`${operator}(${formals.join(", ")}) ==\n  ${plainText}`);
    const done = { operator, isPure: state.isPure, isFresh: state.isFresh && !entry.isRecursive };
    compiled.set(name, done);
    return done;
  };

  const getExpressionOperator = (node: ts.Expression, parameters: string[]) => {
    const params = parameters.map(() => fresh("p"));
    const scope: Scope = {
      m: "m",
      w: "w",
      body: node,
      fresh: new Set(),
      locals: new Map(parameters.map((parameter, index) => [parameter, params[index]])),
    };
    const value = compileExpression(node, scope);
    if (value === undefined) return undefined;
    const operator = fresh("Native");
    const vName = fresh("v");
    definitions.push(
      `${operator}(${["m", "w", ...params].join(", ")}) ==\n  LET ${vName} == ${value.text} IN IF ${vName}.type = "bail" THEN LBail ELSE ${result("m", "w", vName)}`,
    );
    return operator;
  };

  return {
    definitions,
    getOperator: (name) => compileFunction(name)?.operator,
    getExpressionOperator,
  };
};
