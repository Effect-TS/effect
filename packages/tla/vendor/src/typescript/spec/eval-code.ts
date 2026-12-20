import ts from "@typescript/typescript6";
import { TlaInvariantError } from "../../errors";
import { applyFunction, getNormalizedSetElements, type Value } from "../../values";
import type { CodeDefinition } from "./code-tree";
import { getOuterParts, isReference } from "./locals";
import { getUnitsOf, getUnitsText } from "./units";

const SK = ts.SyntaxKind;
const forEachChild = ts.forEachChild;
const SK_LAST_TOKEN = SK.LastToken;
const SK_IDENTIFIER = SK.Identifier;
const SK_CALL_EXPRESSION = SK.CallExpression;
const SK_NEW_EXPRESSION = SK.NewExpression;
const SK_PARENTHESIZED_EXPRESSION = SK.ParenthesizedExpression;
const SK_BINARY_EXPRESSION = SK.BinaryExpression;
const SK_PROPERTY_ACCESS_EXPRESSION = SK.PropertyAccessExpression;
const SK_VARIABLE_DECLARATION = SK.VariableDeclaration;
const SK_EXPRESSION_STATEMENT = SK.ExpressionStatement;
const SK_STRING_LITERAL = SK.StringLiteral;
const SK_NO_SUBSTITUTION_TEMPLATE_LITERAL = SK.NoSubstitutionTemplateLiteral;
const SK_EQUALS_TOKEN = SK.EqualsToken;
const SK_PLUS_TOKEN = SK.PlusToken;
const SK_COMMA_TOKEN = SK.CommaToken;
const SK_IMPORT_KEYWORD = SK.ImportKeyword;
const SK_SOURCE_FILE = SK.SourceFile;
const SK_BLOCK = SK.Block;
const SK_CLASS_DECLARATION = SK.ClassDeclaration;
const SK_CLASS_EXPRESSION = SK.ClassExpression;
const SK_FUNCTION_DECLARATION = SK.FunctionDeclaration;
const SK_FUNCTION_EXPRESSION = SK.FunctionExpression;
const SK_ARROW_FUNCTION = SK.ArrowFunction;
const SK_METHOD_DECLARATION = SK.MethodDeclaration;
const SK_GET_ACCESSOR = SK.GetAccessor;
const SK_SET_ACCESSOR = SK.SetAccessor;
const SK_CONSTRUCTOR = SK.Constructor;

const EVAL_CANDIDATE_RE = /\beval\b|\\u(?:00(?:65|76|61|6[cC])|\{0*(?:65|76|61|6[cC])\})/g;
const FUNCTION_CANDIDATE_RE =
  /\b(?:Function|GeneratorFunction|AsyncFunction|AsyncGeneratorFunction)\b|\\u(?:00(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])|\{0*(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])\})/g;
const EVAL_OR_FUNCTION_CANDIDATE_RE =
  /\b(?:eval|Function|GeneratorFunction|AsyncFunction|AsyncGeneratorFunction)\b|\\u(?:00(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])|\{0*(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])\})/g;

const findMatchPositions = (regex: RegExp, text: string): number[] => {
  regex.lastIndex = 0;
  const positions: number[] = [];
  for (;;) {
    const match = regex.exec(text);
    if (match === null) break;
    positions.push(match.index);
  }
  return positions;
};

const hasPositionInRange = (positions: readonly number[], start: number, end: number): boolean => {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (positions[mid] < start) low = mid + 1;
    else high = mid;
  }
  return low < positions.length && positions[low] < end;
};

export interface EvalKey {
  source: string;
  isStrict: boolean;
  isInFunction: boolean;
  hasSuperProperty: boolean;
  hasSuperCall: boolean;
  privateNames: readonly string[];
}

export type EvalParse =
  | { kind: "rejected" }
  | { kind: "parsed"; sourceFile: ts.SourceFile }
  | { kind: "unknown" };

export type FunctionParse =
  | { kind: "rejected" }
  | { kind: "parsed"; node: ts.FunctionExpression }
  | { kind: "unknown" };

type EvalSource =
  | { kind: "rejected"; key: EvalKey }
  | { kind: "unknown"; key: EvalKey }
  | { kind: "parsed"; key: EvalKey; sourceFile: ts.SourceFile };

type AgentSource =
  | { kind: "rejected"; source: string }
  | { kind: "unknown"; source: string }
  | { kind: "parsed"; source: string; sourceFile: ts.SourceFile };

type FunctionKind = "normal" | "generator" | "async" | "asyncGenerator";

export interface FunctionKey {
  kind: FunctionKind;
  params: string;
  body: string;
}

type FunctionSource =
  | { kind: "rejected"; key: FunctionKey }
  | { kind: "unknown"; key: FunctionKey }
  | { kind: "parsed"; key: FunctionKey; node: ts.FunctionExpression };

export type LearnedSource =
  | { kind: "eval"; key: EvalKey }
  | { kind: "function"; key: FunctionKey }
  | { kind: "agent"; source: string }
  | { kind: "group" };

export interface EvalSources {
  sources: readonly EvalSource[];
  functions: readonly FunctionSource[];
  agents: readonly AgentSource[];
  ancestors: ReadonlySet<ts.Node>;
  hasCalls: boolean;
}

interface EvalScope {
  isStrict: boolean;
  isInFunction: boolean;
  hasSuperProperty: boolean;
  hasSuperCall: boolean;
  privateNames: readonly string[];
}

export const hasUseStrict = (statements: readonly ts.Statement[]) => {
  for (let i = 0; i < statements.length; i++) {
    const statement = statements[i];
    if (statement.kind !== SK_EXPRESSION_STATEMENT) return false;
    const expr = (statement as ts.ExpressionStatement).expression;
    if (expr.kind !== SK_STRING_LITERAL) return false;
    if (expr.getText().slice(1, -1) === "use strict") return true;
  }
  return false;
};

export const isDirectEval = (node: ts.Node) => {
  if (
    node.kind !== SK_CALL_EXPRESSION ||
    (node as ts.CallExpression).questionDotToken !== undefined
  )
    return false;
  let callee: ts.Expression = (node as ts.CallExpression).expression;
  while (callee.kind === SK_PARENTHESIZED_EXPRESSION) {
    callee = (callee as ts.ParenthesizedExpression).expression;
  }
  return callee.kind === SK_IDENTIFIER && (callee as ts.Identifier).text === "eval";
};

const getConstantString = (node: ts.Expression): string | undefined => {
  if (node.kind === SK_PARENTHESIZED_EXPRESSION) {
    return getConstantString((node as ts.ParenthesizedExpression).expression);
  }
  if (node.kind === SK_STRING_LITERAL || node.kind === SK_NO_SUBSTITUTION_TEMPLATE_LITERAL) {
    return (node as ts.StringLiteralLike).text;
  }
  if (
    node.kind !== SK_BINARY_EXPRESSION ||
    (node as ts.BinaryExpression).operatorToken.kind !== SK_PLUS_TOKEN
  ) {
    return undefined;
  }
  const binary = node as ts.BinaryExpression;
  const left = getConstantString(binary.left);
  const right = getConstantString(binary.right);
  return left === undefined || right === undefined ? undefined : left + right;
};

const FUNCTION_KINDS = new Map<string, FunctionKind>([
  ["Function", "normal"],
  ["GeneratorFunction", "generator"],
  ["AsyncFunction", "async"],
  ["AsyncGeneratorFunction", "asyncGenerator"],
]);

const getCalleeName = (node: ts.Expression): string | undefined => {
  if (node.kind === SK_PARENTHESIZED_EXPRESSION) {
    return getCalleeName((node as ts.ParenthesizedExpression).expression);
  }
  if (
    node.kind === SK_BINARY_EXPRESSION &&
    (node as ts.BinaryExpression).operatorToken.kind === SK_COMMA_TOKEN
  ) {
    return getCalleeName((node as ts.BinaryExpression).right);
  }
  if (node.kind === SK_IDENTIFIER) return (node as ts.Identifier).text;
  return node.kind === SK_PROPERTY_ACCESS_EXPRESSION
    ? (node as ts.PropertyAccessExpression).name.text
    : undefined;
};

const getEvalAliases = (sourceFile: ts.SourceFile, evalPositions: readonly number[]) => {
  const aliases = new Set<string>();
  const visit = (node: ts.Node): void => {
    const kind = node.kind;
    if (kind <= SK_LAST_TOKEN) return;
    if (node.pos >= 0 && !hasPositionInRange(evalPositions, node.pos, node.end)) return;
    if (kind === SK_VARIABLE_DECLARATION) {
      const decl = node as ts.VariableDeclaration;
      if (
        decl.name.kind === SK_IDENTIFIER &&
        decl.initializer !== undefined &&
        getCalleeName(decl.initializer) === "eval"
      ) {
        aliases.add((decl.name as ts.Identifier).text);
      }
    } else if (kind === SK_BINARY_EXPRESSION) {
      const binary = node as ts.BinaryExpression;
      if (
        binary.operatorToken.kind === SK_EQUALS_TOKEN &&
        binary.left.kind === SK_IDENTIFIER &&
        getCalleeName(binary.right) === "eval"
      ) {
        aliases.add((binary.left as ts.Identifier).text);
      }
    }
    forEachChild(node, visit);
  };
  visit(sourceFile);
  return aliases;
};

const getFunctionCall = (node: ts.CallExpression | ts.NewExpression) => {
  const callee = node.expression;
  const isCall =
    node.kind === SK_CALL_EXPRESSION &&
    callee.kind === SK_PROPERTY_ACCESS_EXPRESSION &&
    (callee as ts.PropertyAccessExpression).name.text === "call";
  const name = getCalleeName(isCall ? (callee as ts.PropertyAccessExpression).expression : callee);
  const kind = name === undefined ? undefined : FUNCTION_KINDS.get(name);
  const args = node.arguments ?? [];
  return kind === undefined ? undefined : { kind, args: isCall ? args.slice(1) : args };
};

const getPrivateNames = (node: ts.ClassLikeDeclaration) =>
  node.members.flatMap((member) =>
    member.name !== undefined && ts.isPrivateIdentifier(member.name) ? [member.name.text] : [],
  );

const getBody = (node: ts.Node) => {
  const kind = node.kind;
  return kind === SK_FUNCTION_DECLARATION ||
    kind === SK_FUNCTION_EXPRESSION ||
    kind === SK_ARROW_FUNCTION ||
    kind === SK_METHOD_DECLARATION ||
    kind === SK_GET_ACCESSOR ||
    kind === SK_SET_ACCESSOR ||
    kind === SK_CONSTRUCTOR
    ? (node as ts.FunctionLikeDeclaration).body
    : undefined;
};

export const isStrictScope = (node: ts.Node) => {
  const kind = node.kind;
  if (kind === SK_CLASS_DECLARATION || kind === SK_CLASS_EXPRESSION) return true;
  const body = getBody(node);
  return (
    body !== undefined && body.kind === SK_BLOCK && hasUseStrict((body as ts.Block).statements)
  );
};

const hasImportCall = (node: ts.Node): boolean =>
  (node.kind === SK_CALL_EXPRESSION &&
    (node as ts.CallExpression).expression.kind === SK_IMPORT_KEYWORD) ||
  (forEachChild(node, hasImportCall) ?? false);

const isMethodLike = (node: ts.Node) => {
  const kind = node.kind;
  return (
    kind === SK_METHOD_DECLARATION ||
    kind === SK_GET_ACCESSOR ||
    kind === SK_SET_ACCESSOR ||
    kind === SK_CONSTRUCTOR
  );
};

const findArgumentsChild = (child: ts.Node): true | undefined =>
  getContainsArguments(child) ? true : undefined;

export const getContainsArguments = (node: ts.Node): boolean => {
  const kind = node.kind;
  if (kind === SK_IDENTIFIER) {
    const id = node as ts.Identifier;
    return id.text === "arguments" && isReference(id);
  }
  if (kind <= SK_LAST_TOKEN) return false;
  const outer = getOuterParts(node);
  if (outer !== undefined) return outer.some(getContainsArguments);
  return forEachChild(node, findArgumentsChild) ?? false;
};

const getEvalKey = (call: ts.CallExpression, source: string, outer: EvalScope): EvalKey => {
  let isStrict = outer.isStrict;
  let thisScope: Omit<EvalScope, "isStrict" | "privateNames"> | undefined;
  const privateNames = [...outer.privateNames];
  let child: ts.Node = call;
  for (let node = call.parent; !ts.isSourceFile(node); node = node.parent) {
    if (isStrictScope(node)) isStrict = true;
    if (ts.isClassLike(node) && node.members.some((member) => member === child)) {
      privateNames.push(...getPrivateNames(node));
    }
    if (thisScope === undefined) {
      if (ts.isPropertyDeclaration(node) && node.initializer === child) {
        thisScope = { isInFunction: true, hasSuperProperty: true, hasSuperCall: false };
      } else if (ts.isClassStaticBlockDeclaration(node)) {
        thisScope = { isInFunction: true, hasSuperProperty: true, hasSuperCall: false };
      } else if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) {
        thisScope = {
          isInFunction: true,
          hasSuperProperty: isMethodLike(node),
          hasSuperCall:
            ts.isConstructorDeclaration(node) &&
            (node.parent.heritageClauses ?? []).some(
              (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
            ),
        };
      }
    }
    child = node;
  }
  const scope = thisScope ?? outer;
  return {
    source,
    isStrict,
    isInFunction: scope.isInFunction,
    hasSuperProperty: scope.hasSuperProperty,
    hasSuperCall: scope.hasSuperCall,
    privateNames: [...new Set(privateNames)].sort(),
  };
};

const getKeyText = (key: EvalKey | FunctionKey) => JSON.stringify(key);

const FUNCTION_GOALS: readonly FunctionKind[] = ["normal", "generator", "async", "asyncGenerator"];

export const getLearnedSource = (key: Value | undefined): LearnedSource => {
  if (key === undefined) return { kind: "group" };
  const goal = applyFunction(key, "goal");
  if (goal === "agent") {
    return { kind: "agent", source: getUnitsText(applyFunction(key, "source")) };
  }
  if (goal === "eval") {
    return {
      kind: "eval",
      key: {
        source: getUnitsText(applyFunction(key, "source")),
        isStrict: applyFunction(key, "strict") === true,
        isInFunction: applyFunction(key, "newTarget") === true,
        hasSuperProperty: applyFunction(key, "superProperty") === true,
        hasSuperCall: applyFunction(key, "superCall") === true,
        privateNames: getNormalizedSetElements(applyFunction(key, "privateNames"), true)
          .map(getUnitsText)
          .sort(),
      },
    };
  }
  const kind = FUNCTION_GOALS.find((functionGoal) => functionGoal === goal);
  if (kind === undefined) throw new TlaInvariantError("An eval key must have a goal JS.tla parses");
  return {
    kind: "function",
    key: {
      kind,
      params: getUnitsText(applyFunction(key, "params")),
      body: getUnitsText(applyFunction(key, "body")),
    },
  };
};

const GLOBAL_SCOPE: EvalScope = {
  isStrict: false,
  isInFunction: false,
  hasSuperProperty: false,
  hasSuperCall: false,
  privateNames: [],
};

export const hasEvalOrFunctionCalls = (sourceFile: ts.SourceFile): boolean => {
  const text = sourceFile.text;
  const evalPositions = findMatchPositions(EVAL_CANDIDATE_RE, text);
  const hasEvalText = evalPositions.length > 0;
  const functionPositions = findMatchPositions(FUNCTION_CANDIDATE_RE, text);
  const hasFunctionText = functionPositions.length > 0;
  if (!hasEvalText && !hasFunctionText) return false;
  const aliases = hasEvalText ? getEvalAliases(sourceFile, evalPositions) : undefined;
  const candidatePositions =
    aliases !== undefined && aliases.size > 0
      ? undefined
      : hasEvalText && hasFunctionText
        ? findMatchPositions(EVAL_OR_FUNCTION_CANDIDATE_RE, text)
        : hasEvalText
          ? evalPositions
          : functionPositions;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    const kind = node.kind;
    if (kind <= SK_LAST_TOKEN) return;
    if (
      candidatePositions !== undefined &&
      node.pos >= 0 &&
      !hasPositionInRange(candidatePositions, node.pos, node.end)
    ) {
      return;
    }
    if (kind === SK_CALL_EXPRESSION) {
      const callNode = node as ts.CallExpression;
      if (hasEvalText) {
        if (isDirectEval(callNode)) {
          found = true;
          return;
        }
        const name = getCalleeName(callNode.expression);
        if (
          name === "eval" ||
          (callNode.expression.kind === SK_IDENTIFIER &&
            aliases !== undefined &&
            aliases.has((callNode.expression as ts.Identifier).text))
        ) {
          found = true;
          return;
        }
      }
      if (hasFunctionText && getFunctionCall(callNode) !== undefined) {
        found = true;
        return;
      }
    } else if (
      hasFunctionText &&
      kind === SK_NEW_EXPRESSION &&
      getFunctionCall(node as ts.NewExpression) !== undefined
    ) {
      found = true;
      return;
    }
    forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

export const getEvalSources = (
  files: readonly {
    sourceFile: ts.SourceFile;
    kind: string;
    cachedMeta?: { readonly hasEvalOrFunction: boolean };
    ensureSourceFile?: () => ts.SourceFile;
  }[],
  parse: (key: EvalKey) => EvalParse,
  parseFunction: (key: FunctionKey) => FunctionParse,
  parseAgent: (source: string) => EvalParse,
  learned: readonly LearnedSource[],
): EvalSources => {
  const sources = new Map<string, EvalSource>();
  const functions = new Map<string, FunctionSource>();
  const agents = new Map<string, AgentSource>();
  const ancestors = new Set<ts.Node>();
  let hasCalls = learned.length > 0;
  const visitFile = (sourceFile: ts.SourceFile, outer: EvalScope) => {
    const text = sourceFile.text;
    const evalPositions = findMatchPositions(EVAL_CANDIDATE_RE, text);
    const hasEvalText = evalPositions.length > 0;
    const functionPositions = findMatchPositions(FUNCTION_CANDIDATE_RE, text);
    const hasFunctionText = functionPositions.length > 0;
    if (!hasEvalText && !hasFunctionText) return;
    const aliases = hasEvalText ? getEvalAliases(sourceFile, evalPositions) : undefined;
    const candidatePositions =
      aliases !== undefined && aliases.size > 0
        ? undefined
        : hasEvalText && hasFunctionText
          ? findMatchPositions(EVAL_OR_FUNCTION_CANDIDATE_RE, text)
          : hasEvalText
            ? evalPositions
            : functionPositions;
    const visit = (node: ts.Node): void => {
      const kind = node.kind;
      if (kind <= SK_LAST_TOKEN) return;
      if (
        candidatePositions !== undefined &&
        node.pos >= 0 &&
        !hasPositionInRange(candidatePositions, node.pos, node.end)
      ) {
        return;
      }
      if (kind === SK_CALL_EXPRESSION) {
        const callNode = node as ts.CallExpression;
        if (hasEvalText) {
          if (isDirectEval(callNode)) {
            hasCalls = true;
            for (
              let ancestor: ts.Node = callNode;
              ancestor.kind !== SK_SOURCE_FILE;
              ancestor = ancestor.parent
            ) {
              ancestors.add(ancestor);
            }
            const source =
              callNode.arguments.length === 0
                ? undefined
                : getConstantString(callNode.arguments[0]);
            if (source !== undefined) addSource(getEvalKey(callNode, source, outer));
          } else {
            const name = getCalleeName(callNode.expression);
            if (
              name === "eval" ||
              (callNode.expression.kind === SK_IDENTIFIER &&
                aliases !== undefined &&
                aliases.has((callNode.expression as ts.Identifier).text))
            ) {
              hasCalls = true;
              const source =
                callNode.arguments.length === 0
                  ? undefined
                  : getConstantString(callNode.arguments[0]);
              if (source !== undefined) addSource({ source, ...GLOBAL_SCOPE });
            }
          }
        }
        if (hasFunctionText) {
          const call = getFunctionCall(callNode);
          if (call !== undefined) {
            hasCalls = true;
            const strings = call.args.map(getConstantString);
            if (strings.every((part) => part !== undefined)) {
              addFunction({
                kind: call.kind,
                params: strings.slice(0, -1).join(","),
                body: strings.at(-1) ?? "",
              });
            }
          }
        }
      } else if (hasFunctionText && kind === SK_NEW_EXPRESSION) {
        const call = getFunctionCall(node as ts.NewExpression);
        if (call !== undefined) {
          hasCalls = true;
          const strings = call.args.map(getConstantString);
          if (strings.every((part) => part !== undefined)) {
            addFunction({
              kind: call.kind,
              params: strings.slice(0, -1).join(","),
              body: strings.at(-1) ?? "",
            });
          }
        }
      }
      forEachChild(node, visit);
    };
    visit(sourceFile);
  };
  const addFunction = (key: FunctionKey) => {
    const text = getKeyText(key);
    if (functions.has(text)) return;
    const parsed = parseFunction(key);
    if (parsed.kind !== "parsed" || hasImportCall(parsed.node)) {
      functions.set(
        text,
        parsed.kind === "rejected" ? { kind: "rejected", key } : { kind: "unknown", key },
      );
      return;
    }
    functions.set(text, { kind: "parsed", key, node: parsed.node });
    visitFile(parsed.node.getSourceFile(), GLOBAL_SCOPE);
  };
  const addSource = (key: EvalKey) => {
    const text = getKeyText(key);
    if (sources.has(text)) return;
    const parsed = parse(key);
    if (parsed.kind !== "parsed" || hasImportCall(parsed.sourceFile)) {
      sources.set(
        text,
        parsed.kind === "rejected" ? { kind: "rejected", key } : { kind: "unknown", key },
      );
      return;
    }
    sources.set(text, { kind: "parsed", key, sourceFile: parsed.sourceFile });
    visitFile(parsed.sourceFile, {
      ...key,
      isStrict: key.isStrict || hasUseStrict(parsed.sourceFile.statements),
    });
  };
  for (const file of files) {
    if (file.cachedMeta !== undefined) {
      if (!file.cachedMeta.hasEvalOrFunction) continue;
      if (file.ensureSourceFile !== undefined) {
        file.sourceFile = file.ensureSourceFile();
        file.ensureSourceFile = undefined;
      }
    }
    EVAL_OR_FUNCTION_CANDIDATE_RE.lastIndex = 0;
    if (!EVAL_OR_FUNCTION_CANDIDATE_RE.test(file.sourceFile.text)) {
      continue;
    }
    visitFile(file.sourceFile, {
      isStrict: file.kind === "module" || hasUseStrict(file.sourceFile.statements),
      isInFunction: file.kind === "commonjs",
      hasSuperProperty: false,
      hasSuperCall: false,
      privateNames: [],
    });
  }
  const addAgent = (source: string) => {
    if (agents.has(source)) return;
    const parsed = parseAgent(source);
    if (parsed.kind !== "parsed" || hasImportCall(parsed.sourceFile)) {
      agents.set(
        source,
        parsed.kind === "rejected" ? { kind: "rejected", source } : { kind: "unknown", source },
      );
      return;
    }
    agents.set(source, { kind: "parsed", source, sourceFile: parsed.sourceFile });
    visitFile(parsed.sourceFile, {
      ...GLOBAL_SCOPE,
      isStrict: hasUseStrict(parsed.sourceFile.statements),
    });
  };
  for (const source of learned) {
    if (source.kind === "eval") addSource(source.key);
    if (source.kind === "function") addFunction(source.key);
    if (source.kind === "agent") addAgent(source.source);
  }
  return {
    sources: [...sources.values()],
    functions: [...functions.values()],
    agents: [...agents.values()],
    ancestors,
    hasCalls,
  };
};

export type EvalEntry =
  | { kind: "rejected"; key: EvalKey }
  | { kind: "unknown"; key: EvalKey }
  | {
      kind: "compiled";
      key: EvalKey;
      name: string;
      isStrict: boolean;
      hasBody: boolean;
      containsArguments: boolean;
    };

export type FunctionEntry =
  | { kind: "rejected"; key: FunctionKey }
  | { kind: "unknown"; key: FunctionKey }
  | { kind: "compiled"; key: FunctionKey; code: string; production: string };

export type AgentEntry =
  | { kind: "rejected"; source: string }
  | { kind: "unknown"; source: string }
  | { kind: "compiled"; source: string; name: string };

const getBool = (isTrue: boolean) => (isTrue ? "TRUE" : "FALSE");

const getKey = (key: EvalKey) =>
  `[goal |-> "eval", source |-> ${getUnitsOf(key.source)}, strict |-> ${getBool(key.isStrict)}, newTarget |-> ${getBool(key.isInFunction)}, superProperty |-> ${getBool(key.hasSuperProperty)}, superCall |-> ${getBool(key.hasSuperCall)}, privateNames |-> {${key.privateNames.map(getUnitsOf).join(", ")}}]`;

const getAgentKey = (source: string) => `[goal |-> "agent", source |-> ${getUnitsOf(source)}]`;

export const LEARN_EVAL: CodeDefinition = {
  name: "LearnEval",
  arity: 2,
  text: "LearnEval(key, message) == Assert(FALSE, message)",
};

export const getAgentDefinitions = (
  agents: readonly AgentEntry[],
  learned: readonly LearnedSource[],
): CodeDefinition[] => {
  const compiled = agents.flatMap((entry) => (entry.kind === "compiled" ? [entry] : []));
  const parses = agents.flatMap((entry) =>
    entry.kind === "unknown"
      ? []
      : `(${getAgentKey(entry.source)} :> ${
          entry.kind === "rejected"
            ? "[ok |-> FALSE]"
            : `[ok |-> TRUE, code |-> ${compiled.indexOf(entry) + 1}]`
        })`,
  );
  return [
    {
      name: "AgentParses",
      arity: 0,
      text: `AgentParses ==\n  ${parses.length === 0 ? "<<>>" : parses.join("\n  @@ ")}`,
    },
    {
      name: "AgentRun",
      arity: 2,
      text: `AgentRun(s, code) ==\n  ${
        compiled.length === 0
          ? `Assert(FALSE, "tla-ts can't run an agent's script that the program doesn't compile")`
          : `CASE ${compiled.map((entry, index) => `code = ${index + 1} -> ${entry.name}(s)`).join("\n    [] ")}`
      }`,
    },
    {
      name: "AgentScript",
      arity: 2,
      text: `AgentScript(s, source) ==
  LET key == [goal |-> "agent", source |-> source] IN
  IF key \\notin DOMAIN AgentParses THEN ${getMiss(
    "key",
    "Len(key.source)",
    agents.flatMap((entry) => (entry.kind === "unknown" ? [getAgentKey(entry.source)] : [])),
    "$262.agent.start",
    learned,
  )}
  ELSE IF ~AgentParses[key].ok THEN ThrowError(s, "SyntaxError")
  ELSE AgentRun(s, AgentParses[key].code)`,
    },
  ];
};

const getFunctionKey = (key: FunctionKey) =>
  `[goal |-> "${key.kind}", params |-> ${getUnitsOf(key.params)}, body |-> ${getUnitsOf(key.body)}]`;

const MOST_LEARNED_SOURCES = 64;

const MOST_LEARNED_UNITS = 65_536;

const getLearnedUnits = (source: LearnedSource) =>
  source.kind === "eval"
    ? source.key.source.length
    : source.kind === "function"
      ? source.key.params.length + source.key.body.length
      : source.kind === "agent"
        ? source.source.length
        : 0;

const getMiss = (
  key: string,
  size: string,
  unknown: readonly string[],
  name: string,
  learned: readonly LearnedSource[],
) => {
  const units = learned.reduce((total, source) => total + getLearnedUnits(source), 0);
  return `IF ${key} \\in {${unknown.join(", ")}} THEN Assert(FALSE, "tla-ts can't run ${name} of a string that TypeScript can't parse or that calls import()")
  ELSE ${
    learned.length < MOST_LEARNED_SOURCES
      ? `IF ${size} > ${MOST_LEARNED_UNITS - units} THEN Assert(FALSE, "tla-ts can't run eval or Function of strings that the program builds as it runs, past ${MOST_LEARNED_UNITS} code units in all")
  ELSE LearnEval(${key}, "tla-ts can't run ${name} of a string that the program doesn't spell out")`
      : `Assert(FALSE, "tla-ts can't run eval or Function of more than ${MOST_LEARNED_SOURCES} strings that the program builds as it runs")`
  }`;
};

export const getEvalDefinitions = (
  entries: readonly EvalEntry[],
  functions: readonly FunctionEntry[],
  learned: readonly LearnedSource[],
): CodeDefinition[] => {
  const compiled = entries.flatMap((entry) => (entry.kind === "compiled" ? [entry] : []));
  const compiledFunctions = functions.flatMap((entry) =>
    entry.kind === "compiled" ? [entry] : [],
  );
  const functionParses = functions.flatMap((entry) =>
    entry.kind === "unknown"
      ? []
      : `(${getFunctionKey(entry.key)} :> ${
          entry.kind === "rejected"
            ? "[ok |-> FALSE]"
            : `[ok |-> TRUE, production |-> "${entry.production}", code |-> ${compiledFunctions.indexOf(entry) + 1}]`
        })`,
  );
  const parses = entries.flatMap((entry) =>
    entry.kind === "unknown"
      ? []
      : `(${getKey(entry.key)} :> ${
          entry.kind === "rejected"
            ? "[ok |-> FALSE]"
            : `[ok |-> TRUE, strict |-> ${getBool(entry.isStrict)}, hasBody |-> ${getBool(entry.hasBody)}, containsArguments |-> ${getBool(entry.containsArguments)}, code |-> ${compiled.indexOf(entry) + 1}]`
        })`,
  );
  return [
    {
      name: "EvalParses",
      arity: 0,
      text: `EvalParses ==\n  ${parses.length === 0 ? "<<>>" : parses.join("\n  @@ ")}`,
    },
    {
      name: "EvalRun",
      arity: 3,
      text: `EvalRun(s, ctx, code) ==\n  ${
        compiled.length === 0
          ? `Assert(FALSE, "tla-ts can't run eval code that the program doesn't compile")`
          : `CASE ${compiled.map((entry, index) => `code = ${index + 1} -> ${entry.name}(s, ctx)`).join("\n    [] ")}`
      }`,
    },
    {
      name: "EvalPerform",
      arity: 5,
      text: `EvalPerform(s, ctx, x, strictCaller, direct) ==
  IF ~IsString(x) THEN Ok(s, x) ELSE
  LET thisEnv == IF direct THEN E(s, GetThisEnvironment(s, ctx.lex)) ELSE E(s, s.globalEnv)
      inFunction == thisEnv.kind = "function"
      fn == IF inFunction THEN O(s, thisEnv.fn).slots ELSE Empty
      key == [goal |-> "eval", source |-> x.value, strict |-> strictCaller, newTarget |-> inFunction,
              superProperty |-> inFunction /\\ HasSuperBinding(s, GetThisEnvironment(s, ctx.lex)),
              superCall |-> inFunction /\\ fn.ctorKind = "derived",
              privateNames |-> IF direct THEN PrivateNamesIn(ctx.priv) ELSE {}]
  IN IF key \\notin DOMAIN EvalParses THEN ${getMiss(
    "key",
    "Len(key.source)",
    entries.flatMap((entry) => (entry.kind === "unknown" ? [getKey(entry.key)] : [])),
    "eval",
    learned,
  )}
  ELSE LET parsed == EvalParses[key] IN
  IF ~parsed.ok THEN ThrowError(s, "SyntaxError")
  ELSE IF ~parsed.hasBody THEN Ok(s, Undefined)
  ELSE IF inFunction /\\ fn.initializerName # Empty /\\ parsed.containsArguments THEN ThrowError(s, "SyntaxError")
  ELSE
  LET lex == AllocEnv([s EXCEPT !.evalCount = @ + 1],
                      [kind |-> "declarative", outer |-> IF direct THEN ctx.lex ELSE s.globalEnv, b |-> <<>>,
                       parse |-> s.evalCount + 1])
      var == IF parsed.strict THEN lex.e ELSE IF direct THEN ctx.var ELSE s.globalEnv
  IN EvalRun(lex.s, IF direct THEN Context(lex.e, var, ctx.priv, ctx.fn) ELSE Context(lex.e, var, NoPrivateEnvironment, Null), parsed.code)`,
    },
    {
      name: "FunctionParses",
      arity: 0,
      text: `FunctionParses ==\n  ${functionParses.length === 0 ? "<<>>" : functionParses.join("\n  @@ ")}`,
    },
    {
      name: "FunctionCode",
      arity: 1,
      text: `FunctionCode(code) ==\n  ${
        compiledFunctions.length === 0
          ? `Assert(FALSE, "tla-ts can't run a function that the program doesn't compile")`
          : `CASE ${compiledFunctions.map((entry, index) => `code = ${index + 1} -> ${entry.code}`).join("\n    [] ")}`
      }`,
    },
    {
      name: "DynamicFunctionCreate",
      arity: 5,
      // Deviation from JS.tla: each call parses anew, so its tagged templates get objects of their own.
      text: `DynamicFunctionCreate(s, constructor, newTarget, kind, args) ==
  LET nt == IF newTarget = Undefined THEN constructor ELSE newTarget
      params == IF args = <<>> THEN <<>> ELSE SubSeq(args, 1, Len(args) - 1)
      strings == ToStrings(s, params, <<>>)
  IN IF IsAbrupt(strings) THEN strings ELSE
  LET body == ToStr(strings.s, IF args = <<>> THEN EmptyStr ELSE args[Len(args)]) IN
  IF IsAbrupt(body) THEN body ELSE
  LET key == [goal |-> kind, params |-> JoinWithCommas(Val(strings)), body |-> Val(body).value] IN
  IF key \\notin DOMAIN FunctionParses THEN ${getMiss(
    "key",
    "Len(key.params) + Len(key.body)",
    functions.flatMap((entry) => (entry.kind === "unknown" ? [getFunctionKey(entry.key)] : [])),
    "Function",
    learned,
  )}
  ELSE LET parsed == FunctionParses[key] IN
  IF ~parsed.ok THEN ThrowError(body.s, "SyntaxError") ELSE
  LET fallback == CASE kind = "normal" -> "FunctionPrototype"
                    [] kind = "generator" -> "GeneratorFunctionPrototype"
                    [] kind = "async" -> "AsyncFunctionPrototype"
                    [] OTHER -> "AsyncGeneratorFunctionPrototype"
      proto == GetPrototypeFromConstructor(body.s, nt, fallback)
  IN IF IsAbrupt(proto) THEN proto ELSE
     LET env == AllocEnv([proto.s EXCEPT !.evalCount = @ + 1],
                         [kind |-> "declarative", outer |-> proto.s.globalEnv, b |-> <<>>, parse |-> proto.s.evalCount + 1])
         f == CodeFunctionCreate(env.s, Val(proto), FunctionCode(parsed.code), FALSE, env.e, NoPrivateEnvironment)
         s1 == SetFunctionName(f.s, f.v, Str(${getUnitsOf("anonymous")}), <<>>)
     IN Ok(GiveFunctionPrototype(s1, parsed.production, f.v), f.v)`,
    },
  ];
};
