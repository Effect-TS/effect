import ts from "@typescript/typescript6";
import { hasModifier } from "../context";
import { TlaTypeScriptError } from "../../errors";
import { isProcessDeclared } from "../common-js";
import {
  type FileLocalsAnalysis,
  type FunctionLocalsInfo,
  getLocals,
  getOuterParts,
  isLocalsBarrierNode,
  isLocalsTypeNode,
  isReference,
  type Locals,
} from "./locals";
import { getModuleId, MODULE_ID_BASE } from "./module-order";
import {
  areModuleUnitsEnabled,
  type CompiledFileUnit,
  computeUnitKey,
  getGlobalsHash,
  hashString,
  loadCompiledFileUnit,
  type ParsedFileMeta,
  saveCompiledFileUnit,
} from "./module-unit";
import type { ResolutionFailure } from "./resolve";
import {
  addUniqueTextId,
  afterBlankLine,
  apply,
  applyStatic1,
  applyStatic2,
  applyStatic3,
  boundIn,
  CODE_KINDS,
  CodeStore,
  codeUnits,
  type CodeNode,
  defineOperator,
  defineOperator2Ids,
  dot,
  except,
  exceptAt,
  exists,
  getBool,
  getCodeStore,
  getDefinitionArity,
  getDefinitionName,
  getLimbs,
  getNumber,
  ifThen,
  installCodeStore,
  letIn,
  numeral,
  onLine,
  type Operand,
  parenthesized,
  pathTo,
  recordOf,
  ref,
  setOf,
  string,
  subscript,
  swapCodeStore,
  TEXT_ASSERT,
  TEXT_COMPLETION,
  TEXT_CTX,
  TEXT_GET_VALUE_THEN,
  TEXT_IS_ABRUPT,
  TEXT_LOCAL_VALUE,
  TEXT_OK,
  TEXT_PUT_VALUE_THEN,
  TEXT_STATEMENT_RESULT,
  TEXT_VAL,
  TEXT_IS_NULLISH,
  TEXT_NOT,
  TEXT_S,
  TEXT_STR,
  TEXT_TO_BOOLEAN,
  toCode,
  tuple,
} from "./code-store";
import { type CodeDefinition, printCode } from "./code-tree";
import { getSourceUnits } from "./units";
import { getOriginalText } from "./javascript-syntax";
import {
  type AgentEntry,
  type EvalEntry,
  type EvalSources,
  type FunctionEntry,
  getContainsArguments,
  hasUseStrict,
  isDirectEval,
} from "./eval-code";

const {
  isAccessor,
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isAwaitExpression,
  isBigIntLiteral,
  isBinaryExpression,
  isBindingElement,
  isBlock,
  isBreakStatement,
  isCallExpression,
  isCaseBlock,
  isCaseClause,
  isCatchClause,
  isClassDeclaration,
  isClassExpression,
  isClassLike,
  isClassStaticBlockDeclaration,
  isComputedPropertyName,
  isConditionalExpression,
  isConstructorDeclaration,
  isContinueStatement,
  isDebuggerStatement,
  isDefaultClause,
  isDoStatement,
  isElementAccessExpression,
  isEmptyStatement,
  isExportAssignment,
  isExportDeclaration,
  isExpressionStatement,
  isForInStatement,
  isForOfStatement,
  isForStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionLike,
  isGetAccessorDeclaration,
  isIdentifier,
  isIfStatement,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isIterationStatement,
  isLabeledStatement,
  isMetaProperty,
  isMethodDeclaration,
  isNamedExports,
  isNamedImports,
  isNamespaceExport,
  isNamespaceImport,
  isNewExpression,
  isNoSubstitutionTemplateLiteral,
  isNonNullExpression,
  isNumericLiteral,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isOmittedExpression,
  isParameter,
  isParenthesizedExpression,
  isPrefixUnaryExpression,
  isPrivateIdentifier,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isReturnStatement,
  isSatisfiesExpression,
  isSemicolonClassElement,
  isSetAccessorDeclaration,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isSpreadElement,
  isStatement,
  isStringLiteral,
  isSwitchStatement,
  isTaggedTemplateExpression,
  isThrowStatement,
  isTryStatement,
  isTypeAssertionExpression,
  isVariableDeclaration,
  isVariableDeclarationList,
  isVariableStatement,
  isVoidExpression,
  isWhileStatement,
  isWithStatement,
} = ts;

const SK = ts.SyntaxKind;
const NF = ts.NodeFlags;
const forEachChild = ts.forEachChild;
const SK_IDENTIFIER = SK.Identifier;
const SK_PRIVATE_IDENTIFIER = SK.PrivateIdentifier;
const SK_STRING_LITERAL = SK.StringLiteral;
const SK_NO_SUBSTITUTION_TEMPLATE_LITERAL = SK.NoSubstitutionTemplateLiteral;
const SK_THIS_KEYWORD = SK.ThisKeyword;
const SK_SUPER_KEYWORD = SK.SuperKeyword;
const SK_LAST_TOKEN = SK.LastToken;
const SK_META_PROPERTY = SK.MetaProperty;
const SK_THROW_STATEMENT = SK.ThrowStatement;
const SK_WITH_STATEMENT = SK.WithStatement;
const SK_PROPERTY_ACCESS = SK.PropertyAccessExpression;
const SK_BINARY_EXPR = SK.BinaryExpression;
const SK_CALL_EXPR = SK.CallExpression;
const SK_EXPR_STMT = SK.ExpressionStatement;
const SK_RETURN_STMT = SK.ReturnStatement;
const SK_IF_STMT = SK.IfStatement;
const SK_PAREN_EXPR = SK.ParenthesizedExpression;
const SK_PREFIX_UNARY = SK.PrefixUnaryExpression;
const SK_POSTFIX_UNARY = SK.PostfixUnaryExpression;
const SK_CONDITIONAL = SK.ConditionalExpression;
const SK_ELEMENT_ACCESS = SK.ElementAccessExpression;
const SK_VAR_STMT = SK.VariableStatement;
const SK_VAR_DECL_LIST = SK.VariableDeclarationList;
const SK_VAR_DECL = SK.VariableDeclaration;
const SK_OBJECT_LITERAL = SK.ObjectLiteralExpression;
const SK_PROP_ASSIGNMENT = SK.PropertyAssignment;
const SK_ARRAY_LITERAL = SK.ArrayLiteralExpression;
const SK_NEW_EXPR = SK.NewExpression;
const SK_BLOCK = SK.Block;
const SK_SOURCE_FILE = SK.SourceFile;

// Bitfield per SyntaxKind: 1 = declParent, 2 = closure, 4 = funcOrClass, 8 = funcBodyOwner
const NODE_KIND_FLAGS = new Uint8Array(SK.Count);
for (const kind of [
  SK.VariableDeclaration,
  SK.BindingElement,
  SK.Parameter,
  SK.FunctionDeclaration,
  SK.FunctionExpression,
  SK.ClassDeclaration,
  SK.ClassExpression,
  SK.ImportClause,
  SK.ImportSpecifier,
  SK.NamespaceImport,
  SK.ImportEqualsDeclaration,
]) {
  NODE_KIND_FLAGS[kind] |= 1;
}
for (const kind of [
  SK.FunctionDeclaration,
  SK.FunctionExpression,
  SK.ArrowFunction,
  SK.MethodDeclaration,
  SK.GetAccessor,
  SK.SetAccessor,
  SK.ClassDeclaration,
  SK.ClassExpression,
]) {
  NODE_KIND_FLAGS[kind] |= 2;
}
for (const kind of [
  SK.FunctionDeclaration,
  SK.MethodDeclaration,
  SK.GetAccessor,
  SK.SetAccessor,
  SK.Constructor,
  SK.FunctionExpression,
  SK.ArrowFunction,
  SK.MethodSignature,
  SK.CallSignature,
  SK.JSDocSignature,
  SK.ConstructSignature,
  SK.IndexSignature,
  SK.FunctionType,
  SK.JSDocFunctionType,
  SK.ConstructorType,
  SK.ClassDeclaration,
  SK.ClassExpression,
]) {
  NODE_KIND_FLAGS[kind] |= 4;
}
for (const kind of [
  SK.FunctionDeclaration,
  SK.FunctionExpression,
  SK.ArrowFunction,
  SK.MethodDeclaration,
  SK.GetAccessor,
  SK.SetAccessor,
  SK.Constructor,
]) {
  NODE_KIND_FLAGS[kind] |= 8;
}

interface Code {
  (state: Operand, context: Operand): CodeNode;
}

interface ElementsCode {
  (state: Operand, array: Operand, index: Operand): CodeNode;
}

interface Scope {
  isStrict: boolean;
  isAsyncGenerator: boolean;
  locals?: Locals;
}

interface NamedCode {
  (state: Operand, context: Operand, name: Operand): CodeNode;
}

interface BindingCode {
  (state: Operand, context: Operand, value: Operand, env: Operand): CodeNode;
}

interface PatternCode {
  (state: Operand, context: Operand, value: Operand): CodeNode;
}

interface Step {
  (rest: CodeNode): CodeNode;
}

interface FunctionLike {
  node: ts.Node;
  parameters: readonly ts.ParameterDeclaration[];
  body: ts.ConciseBody | undefined;
  kind: "normal" | "arrow" | "method" | "constructor" | "get" | "set" | "staticBlock";
}

interface LexicalDeclaration {
  names: string[];
  nodes: ts.Node[];
  isConst: boolean;
  fn: ts.FunctionDeclaration | undefined;
}

export type FileWarning =
  | { kind: "typeless"; manifest: string; stop: Error }
  | { kind: "commonjs"; stop: Error };

export interface ProgramFile {
  sourceFile: ts.SourceFile;
  path: string;
  kind: "script" | "module" | "commonjs" | "json" | "host";
  json?: string;
  targets: ReadonlyMap<string, number>;
  failures?: ReadonlyMap<string, ResolutionFailure>;
  missingRequires?: ReadonlySet<string>;
  // The names that Node's ModuleWrap of a CommonJS module exports, which its lexer finds.
  exportNames: readonly string[];
  facade?: number;
  // Whether the file has an early error, for which Node throws a SyntaxError where it loads it.
  isRejected?: boolean;
  // A warning that names Node's process id, which Node prints as it loads the file.
  warning?: FileWarning;
  names?: readonly string[];
  // Optional content-addressed metadata for immutable per-module compilation units.
  rawText?: string;
  rawTextHash?: string;
  transpiledTextLength?: number;
  cachedMeta?: ParsedFileMeta;
  ensureSourceFile?: () => ts.SourceFile;
}

export interface ProgramRegion {
  names: string[];
  definitions: string[];
}

interface SpecializedProgram {
  definitions: CodeDefinition[];
  definitionFiles: number[];
  evals: { entries: EvalEntry[]; functions: FunctionEntry[] } | undefined;
  agents: AgentEntry[];
  regions: ProgramRegion[];
  loopNames: string[];
  bases: string[];
  words: Set<string>;
  identifiers: Set<string>;
  isAsync: boolean;
}

const getStr = (text: string) => applyStatic1(TEXT_STR, codeUnits(text));

const NO_STATE = "NoState";

const isNaming = (node: CodeNode, names: ReadonlySet<string>): boolean => {
  const store = getCodeStore();
  const kind = store.kinds[node];
  if (
    (kind === CODE_KINDS.Identifier ||
      kind === CODE_KINDS.Apply ||
      kind === CODE_KINDS.FieldAccess ||
      kind === CODE_KINDS.Field) &&
    names.has(store.getName(node))
  ) {
    return true;
  }
  const count = store.counts[node];
  for (let position = 0; position < count; position++) {
    if (isNaming(store.getOperand(node, position), names)) return true;
  }
  return false;
};

const CONTEXT_NAMES = new Set([NO_STATE, "ctx"]);

const getConstant = (code: Code) => {
  const result = code(NO_STATE, "ctx");
  const store = getCodeStore();
  if (store.kinds[result] !== CODE_KINDS.Apply || store.getName(result) !== "Ok") return undefined;
  const state = store.getOperand(result, 0);
  const value = store.getOperand(result, 1);
  return store.kinds[state] === CODE_KINDS.Identifier &&
    store.getName(state) === NO_STATE &&
    !isNaming(value, CONTEXT_NAMES)
    ? value
    : undefined;
};

const getCompletion = (type: string, value: Operand, target: Operand) =>
  applyStatic3(TEXT_COMPLETION, string(type), value, target);

const checked = (name: string, result: Operand, rest: Operand, abrupt: Operand = name) =>
  letIn(
    [defineOperator(name, [], result)],
    ifThen(applyStatic1(TEXT_IS_ABRUPT, name), abrupt, rest),
  );

const letStep =
  (...named: (readonly [string, Operand])[]): Step =>
  (rest) =>
    letIn(
      named.map((entry) => defineOperator(entry[0], [], entry[1])),
      rest,
    );

const chain = (steps: readonly Step[], last: Operand, indent = 2) =>
  steps.reduceRight((rest, step) => step(onLine(rest, indent)), toCode(last));

const getUnreachable = (message: string) => applyStatic2(TEXT_ASSERT, "FALSE", string(message));

const BINARY_OPERATORS = new Map([
  [SK.PlusToken, "+"],
  [SK.MinusToken, "-"],
  [SK.AsteriskToken, "*"],
  [SK.SlashToken, "/"],
  [SK.PercentToken, "%"],
  [SK.AsteriskAsteriskToken, "**"],
  [SK.LessThanLessThanToken, "<<"],
  [SK.GreaterThanGreaterThanToken, ">>"],
  [SK.GreaterThanGreaterThanGreaterThanToken, ">>>"],
  [SK.AmpersandToken, "&"],
  [SK.CaretToken, "^"],
  [SK.BarToken, "|"],
]);

const COMPOUND_OPERATORS = new Map([
  [SK.PlusEqualsToken, "+"],
  [SK.MinusEqualsToken, "-"],
  [SK.AsteriskEqualsToken, "*"],
  [SK.SlashEqualsToken, "/"],
  [SK.PercentEqualsToken, "%"],
  [SK.AsteriskAsteriskEqualsToken, "**"],
  [SK.LessThanLessThanEqualsToken, "<<"],
  [SK.GreaterThanGreaterThanEqualsToken, ">>"],
  [SK.GreaterThanGreaterThanGreaterThanEqualsToken, ">>>"],
  [SK.AmpersandEqualsToken, "&"],
  [SK.CaretEqualsToken, "^"],
  [SK.BarEqualsToken, "|"],
]);

const RELATIONAL_OPERATORS = new Map([
  [SK.LessThanToken, "<"],
  [SK.GreaterThanToken, ">"],
  [SK.LessThanEqualsToken, "<="],
  [SK.GreaterThanEqualsToken, ">="],
  [SK.InstanceOfKeyword, "instanceof"],
  [SK.InKeyword, "in"],
]);

const EQUALITY_OPERATORS = new Map([
  [SK.EqualsEqualsEqualsToken, "==="],
  [SK.ExclamationEqualsEqualsToken, "!=="],
  [SK.EqualsEqualsToken, "=="],
  [SK.ExclamationEqualsToken, "!="],
]);

const isTruthy = (value: CodeNode) => applyStatic1(TEXT_TO_BOOLEAN, value);
const isFalsy = (value: CodeNode) => applyStatic1(TEXT_NOT, applyStatic1(TEXT_TO_BOOLEAN, value));
const isPresent = (value: CodeNode) => applyStatic1(TEXT_NOT, applyStatic1(TEXT_IS_NULLISH, value));

const LOGICAL_TESTS = new Map([
  [SK.AmpersandAmpersandToken, isFalsy],
  [SK.BarBarToken, isTruthy],
  [SK.QuestionQuestionToken, isPresent],
  [SK.AmpersandAmpersandEqualsToken, isFalsy],
  [SK.BarBarEqualsToken, isTruthy],
  [SK.QuestionQuestionEqualsToken, isPresent],
]);

const getBoundNames = (name: ts.BindingName): string[] =>
  isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        isOmittedExpression(element) ? [] : getBoundNames(element.name),
      );

const getBoundIdentifiers = (name: ts.BindingName): ts.Identifier[] =>
  isIdentifier(name)
    ? [name]
    : name.elements.flatMap((element) =>
        isOmittedExpression(element) ? [] : getBoundIdentifiers(element.name),
      );

const getDeclaredNames = (list: ts.VariableDeclarationList) =>
  list.declarations.flatMap((declaration) => getBoundNames(declaration.name));

const containsExpression = (node: ts.Node): boolean =>
  isBindingElement(node) &&
  (node.initializer !== undefined ||
    (node.propertyName !== undefined && isComputedPropertyName(node.propertyName)))
    ? true
    : (forEachChild(node, (child) => (containsExpression(child) ? true : undefined)) ?? false);

const isLexical = (list: ts.VariableDeclarationList) => (list.flags & NF.BlockScoped) !== 0;

export const isUsing = (list: ts.VariableDeclarationList) => {
  const kind = list.flags & NF.BlockScoped;
  return kind === NF.Using || kind === NF.AwaitUsing;
};

const isConst = (list: ts.VariableDeclarationList) =>
  (list.flags & NF.BlockScoped) === NF.Const || isUsing(list);

const getResourceKind = (list: ts.VariableDeclarationList) =>
  (list.flags & NF.BlockScoped) === NF.AwaitUsing
    ? "async-dispose"
    : isUsing(list)
      ? "sync-dispose"
      : "normal";

const hasUsing = (statements: readonly ts.Statement[]) =>
  statements.some(
    (statement) => isVariableStatement(statement) && isUsing(statement.declarationList),
  );

const getVarScoped = (statements: readonly ts.Statement[]) => {
  const names: string[] = [];
  const functions: ts.FunctionDeclaration[] = [];
  const visitStatement = (statement: ts.Statement, isTopLevel: boolean): void => {
    if (isFunctionDeclaration(statement)) {
      if (isTopLevel) {
        functions.push(statement);
        names.push(statement.name?.text ?? "*default*");
      }
      return;
    }
    if (isLabeledStatement(statement)) return visitStatement(statement.statement, isTopLevel);
    if (isVariableStatement(statement)) {
      if (!isLexical(statement.declarationList))
        names.push(...getDeclaredNames(statement.declarationList));
      return;
    }
    if (isForStatement(statement) || isForInStatement(statement) || isForOfStatement(statement)) {
      const initializer = statement.initializer;
      if (
        initializer !== undefined &&
        isVariableDeclarationList(initializer) &&
        !isLexical(initializer)
      ) {
        names.push(...getDeclaredNames(initializer));
      }
      visitStatement(statement.statement, false);
      return;
    }
    if (isClassDeclaration(statement)) return;
    forEachChild(statement, (child) => {
      if (
        isBlock(child) ||
        isCaseBlock(child) ||
        isCaseClause(child) ||
        isDefaultClause(child) ||
        isCatchClause(child)
      ) {
        forEachChild(child, (inner) => {
          if (isStatement(inner)) visitStatement(inner, false);
          else if (isCaseClause(inner) || isDefaultClause(inner) || isBlock(inner)) {
            inner.forEachChild((clauseChild) => {
              if (isStatement(clauseChild)) visitStatement(clauseChild, false);
            });
          }
        });
      } else if (isStatement(child)) visitStatement(child, false);
    });
  };
  for (const statement of statements) visitStatement(statement, true);
  return { names, functions };
};

const getLabeledItem = (statement: ts.Statement): ts.Statement =>
  isLabeledStatement(statement) ? getLabeledItem(statement.statement) : statement;

const isPlainFunction = (node: ts.Node | undefined): node is ts.FunctionDeclaration =>
  node !== undefined &&
  isFunctionDeclaration(node) &&
  node.asteriskToken === undefined &&
  !hasModifier(node, SK.AsyncKeyword);

const getLexicalDeclarations = (statements: readonly ts.Statement[], isBlock: boolean) =>
  statements.flatMap((statement): LexicalDeclaration[] => {
    const inner = getLabeledItem(statement);
    if (isVariableStatement(inner) && isLexical(inner.declarationList)) {
      return [
        {
          names: getDeclaredNames(inner.declarationList),
          nodes: inner.declarationList.declarations.flatMap((declaration) =>
            getBoundIdentifiers(declaration.name),
          ),
          isConst: isConst(inner.declarationList),
          fn: undefined,
        },
      ];
    }
    if (isClassDeclaration(inner) && inner.name !== undefined) {
      return [{ names: [inner.name.text], nodes: [inner.name], isConst: false, fn: undefined }];
    }
    if (isBlock && isFunctionDeclaration(inner)) {
      return [
        {
          names: [inner.name?.text ?? "*default*"],
          nodes: [inner.name ?? inner],
          isConst: false,
          fn: inner,
        },
      ];
    }
    return [];
  });

const getHoistableFunctions = (statements: readonly ts.Statement[]) => {
  const inList = (
    items: readonly ts.Statement[],
    blocked: ReadonlySet<string>,
  ): ts.FunctionDeclaration[] => {
    const around = new Set([
      ...blocked,
      ...getLexicalDeclarations(items, true).flatMap((declaration) =>
        isPlainFunction(declaration.fn) ? [] : declaration.names,
      ),
    ]);
    return items.flatMap((item) => {
      const inner = getLabeledItem(item);
      if (!isFunctionDeclaration(inner)) return inStatement(item, around);
      return isPlainFunction(inner) && !around.has(inner.name?.text ?? "*default*") ? [inner] : [];
    });
  };
  const inClause = (clause: ts.Statement, blocked: ReadonlySet<string>) =>
    isFunctionDeclaration(clause) ? inList([clause], blocked) : inStatement(clause, blocked);
  const inStatement = (
    node: ts.Statement,
    blocked: ReadonlySet<string>,
  ): ts.FunctionDeclaration[] => {
    if (isBlock(node)) return inList(node.statements, blocked);
    if (isIfStatement(node)) {
      return [
        ...inClause(node.thenStatement, blocked),
        ...(node.elseStatement === undefined ? [] : inClause(node.elseStatement, blocked)),
      ];
    }
    if (isWhileStatement(node) || isDoStatement(node) || isWithStatement(node)) {
      return inStatement(node.statement, blocked);
    }
    if (isLabeledStatement(node)) return inStatement(node.statement, blocked);
    if (isForStatement(node) || isForInStatement(node) || isForOfStatement(node)) {
      const initializer = node.initializer;
      const names =
        initializer !== undefined &&
        isVariableDeclarationList(initializer) &&
        isLexical(initializer)
          ? getDeclaredNames(initializer)
          : [];
      return inStatement(node.statement, new Set([...blocked, ...names]));
    }
    if (isSwitchStatement(node)) {
      return inList(
        node.caseBlock.clauses.flatMap((clause) => [...clause.statements]),
        blocked,
      );
    }
    if (isTryStatement(node)) {
      const parameter = node.catchClause?.variableDeclaration;
      const caught =
        parameter === undefined || isIdentifier(parameter.name)
          ? []
          : getBoundNames(parameter.name);
      return [
        ...inList(node.tryBlock.statements, blocked),
        ...(node.catchClause === undefined
          ? []
          : inList(node.catchClause.block.statements, new Set([...blocked, ...caught]))),
        ...(node.finallyBlock === undefined ? [] : inList(node.finallyBlock.statements, blocked)),
      ];
    }
    return [];
  };
  const blocked = new Set(
    getLexicalDeclarations(statements, false).flatMap((declaration) => declaration.names),
  );
  return statements.flatMap((statement) => inStatement(statement, blocked));
};

const isExported = (node: ts.Node) => hasModifier(node, SK.ExportKeyword);

const getDeclaredName = (node: ts.FunctionDeclaration | ts.ClassDeclaration) =>
  node.name?.text ?? "*default*";

const hasTopLevelAwait = (node: ts.Node): boolean => {
  if (
    isAwaitExpression(node) ||
    (isForOfStatement(node) && node.awaitModifier !== undefined) ||
    (isVariableDeclarationList(node) && (node.flags & NF.BlockScoped) === NF.AwaitUsing)
  )
    return true;
  if (isClassStaticBlockDeclaration(node)) return false;
  if (isFunctionLike(node) || isPropertyDeclaration(node)) {
    return (
      node.name !== undefined && isComputedPropertyName(node.name) && hasTopLevelAwait(node.name)
    );
  }
  return forEachChild(node, (child) => (hasTopLevelAwait(child) ? true : undefined)) ?? false;
};

const getFunctionsToInitialize = (functions: ts.FunctionDeclaration[]) => {
  const seen = new Set<string>();
  const picked: ts.FunctionDeclaration[] = [];
  for (let index = functions.length - 1; index >= 0; index--) {
    const name = functions[index].name?.text ?? "*default*";
    if (seen.has(name)) continue;
    seen.add(name);
    picked.unshift(functions[index]);
  }
  return picked;
};

const dedupe = (names: string[]) => [...new Set(names)];

interface FileNodePositions {
  closures: number[];
  argumentsOrEval: number[];
  thisNodes: number[];
  hasWith: boolean;
}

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

const getArgumentCountReads = (
  nodes: readonly ts.Node[],
  positionsByFile?: ReadonlyMap<ts.SourceFile, FileNodePositions>,
  currentPositions?: FileNodePositions,
) => {
  const reads = new Set<ts.PropertyAccessExpression>();
  const checkChild = (child: ts.Node): true | undefined => (isCounted(child) ? undefined : true);
  const isCounted = (node: ts.Node): boolean => {
    if (isIdentifier(node)) {
      if (node.text === "eval") return false;
      if (node.text !== "arguments") return true;
      const read = node.parent;
      if (
        !isPropertyAccessExpression(read) ||
        read.expression !== node ||
        read.name.text !== "length" ||
        read.questionDotToken !== undefined ||
        !isOperand(read)
      ) {
        return false;
      }
      reads.add(read);
      return true;
    }
    if (node.kind <= SK.LastToken) return true;
    const outer = getOuterParts(node);
    if (outer !== undefined) return outer.every(isCounted);
    return forEachChild(node, checkChild) === undefined;
  };
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node.pos >= 0 && (currentPositions !== undefined || positionsByFile !== undefined)) {
      const filePositions = currentPositions ?? positionsByFile?.get(node.getSourceFile());
      if (
        filePositions !== undefined &&
        !hasPositionInRange(filePositions.argumentsOrEval, node.pos, node.end)
      ) {
        continue;
      }
    }
    if (!isCounted(node)) return undefined;
  }
  return reads;
};

const isOperand = (node: ts.Expression) => {
  const parent = node.parent;
  if (isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    return operator < SK.FirstAssignment || operator > SK.LastAssignment;
  }
  return (
    ((isIfStatement(parent) || isSwitchStatement(parent)) && parent.expression === node) ||
    (isConditionalExpression(parent) && parent.condition === node)
  );
};

const findMayUseArgumentsChild = (child: ts.Node): true | undefined =>
  getMayUseArgumentsWalk(child) ? true : undefined;

const getMayUseArgumentsWalk = (node: ts.Node): boolean => {
  if (isIdentifier(node)) return node.text === "arguments" && isReference(node);
  if (node.kind <= SK.LastToken) return false;
  if (isDirectEval(node)) return true;
  const outer = getOuterParts(node);
  if (outer !== undefined) return outer.some(getMayUseArgumentsWalk);
  return forEachChild(node, findMayUseArgumentsChild) ?? false;
};

const getMayUseArguments = (
  node: ts.Node,
  positionsByFile?: ReadonlyMap<ts.SourceFile, FileNodePositions>,
  currentPositions?: FileNodePositions,
): boolean => {
  if (node.pos >= 0 && (currentPositions !== undefined || positionsByFile !== undefined)) {
    const filePositions = currentPositions ?? positionsByFile?.get(node.getSourceFile());
    if (
      filePositions !== undefined &&
      !hasPositionInRange(filePositions.argumentsOrEval, node.pos, node.end)
    ) {
      return false;
    }
  }
  return getMayUseArgumentsWalk(node);
};

const getLex = (context: Operand) => {
  const expression = typeof context === "string" ? ref(context) : context;
  return dot(
    typeof context === "string" || /^[\w.]+(?:\(.*\))?$/s.test(printCode(expression))
      ? context
      : parenthesized(expression),
    "lex",
  );
};

const hasWithAround = (node: ts.Node): boolean =>
  node.parent !== undefined && (isWithStatement(node.parent) || hasWithAround(node.parent));

const findReadsThisChild = (child: ts.Node): true | undefined =>
  readsThisWalk(child) ? true : undefined;

const readsThisWalk = (node: ts.Node): boolean => {
  const kind = node.kind;
  if (kind === SK.ThisKeyword || kind === SK.SuperKeyword) return true;
  if (kind <= SK.LastToken) return false;
  if (kind === SK.MetaProperty) return true;
  return forEachChild(node, findReadsThisChild) ?? false;
};

const readsThis = (
  node: ts.Node,
  positionsByFile?: ReadonlyMap<ts.SourceFile, FileNodePositions>,
  currentPositions?: FileNodePositions,
): boolean => {
  if (node.pos >= 0 && (currentPositions !== undefined || positionsByFile !== undefined)) {
    const filePositions = currentPositions ?? positionsByFile?.get(node.getSourceFile());
    if (
      filePositions !== undefined &&
      !hasPositionInRange(filePositions.thisNodes, node.pos, node.end)
    ) {
      return false;
    }
  }
  return readsThisWalk(node);
};

const isClosureKind = (kind: ts.SyntaxKind): boolean =>
  kind === SK.FunctionDeclaration ||
  kind === SK.FunctionExpression ||
  kind === SK.ArrowFunction ||
  kind === SK.MethodDeclaration ||
  kind === SK.GetAccessor ||
  kind === SK.SetAccessor ||
  kind === SK.ClassDeclaration ||
  kind === SK.ClassExpression;

const findClosureChild = (child: ts.Node): true | undefined =>
  hasClosureWalk(child) ? true : undefined;

const hasClosureWalk = (node: ts.Node): boolean => {
  const kind = node.kind;
  if (kind <= SK.LastToken) return false;
  if (isClosureKind(kind)) return true;
  return forEachChild(node, findClosureChild) ?? false;
};

const hasClosure = (
  node: ts.Node,
  positionsByFile?: ReadonlyMap<ts.SourceFile, FileNodePositions>,
  currentPositions?: FileNodePositions,
): boolean => {
  if (node.pos >= 0 && (currentPositions !== undefined || positionsByFile !== undefined)) {
    const filePositions = currentPositions ?? positionsByFile?.get(node.getSourceFile());
    if (
      filePositions !== undefined &&
      !hasPositionInRange(filePositions.closures, node.pos, node.end)
    ) {
      return false;
    }
  }
  return hasClosureWalk(node);
};

const isAnonymousFunction = (
  node: ts.Expression,
): node is ts.ArrowFunction | ts.ClassExpression | ts.FunctionExpression =>
  ((isFunctionExpression(node) || isClassExpression(node)) && node.name === undefined) ||
  isArrowFunction(node);

const isAnonymousFunctionDefinition = (node: ts.Expression): boolean =>
  isParenthesizedExpression(node)
    ? isAnonymousFunctionDefinition(node.expression)
    : isAnonymousFunction(node);

const getLiteralKey = (name: ts.PropertyName) => {
  if (isIdentifier(name) || isStringLiteral(name) || isNoSubstitutionTemplateLiteral(name))
    return name.text;
  if (isNumericLiteral(name)) return String(Number(name.text));
  if (isBigIntLiteral(name)) return BigInt(name.text.slice(0, -1)).toString();
  return undefined;
};

const getDispatch = (
  id: string,
  low: number,
  high: number,
  getArm: (id: number) => Operand,
  getArmId: (index: number) => number,
): Operand => {
  if (low === high) return getArm(low);
  const middle = Math.floor((low + high) / 2);
  return ifThen(
    apply("<=", [id, numeral(getArmId(middle))]),
    getDispatch(id, low, middle, getArm, getArmId),
    getDispatch(id, middle + 1, high, getArm, getArmId),
  );
};

const getIndex = (index: number) => index;

const isPassed = (object: ts.ObjectLiteralExpression) =>
  (isCallExpression(object.parent) || isNewExpression(object.parent)) &&
  (object.parent.arguments ?? []).some((argument) => argument === object);

const isReflected = (
  object: ts.ObjectLiteralExpression,
  escaping: ReadonlySet<string>,
  onCheckEscaping?: (name: string, result: boolean) => void,
) => {
  if (!(isVariableDeclaration(object.parent) && isIdentifier(object.parent.name))) return false;
  const name = object.parent.name.text;
  const result = escaping.has(name);
  onCheckEscaping?.(name, result);
  return result;
};

const getFunctionKey = (
  node: ts.Node,
  escaping: ReadonlySet<string>,
  onCheckEscaping?: (name: string, result: boolean) => void,
) => {
  if (
    isExported(node) ||
    (isVariableDeclaration(node.parent) && isExported(node.parent.parent.parent))
  ) {
    return undefined;
  }
  const named =
    isFunctionDeclaration(node) || isMethodDeclaration(node)
      ? node.name
      : (isFunctionExpression(node) || isArrowFunction(node)) &&
          ((isPropertyAssignment(node.parent) &&
            !isPassed(node.parent.parent) &&
            !isReflected(node.parent.parent, escaping, onCheckEscaping)) ||
            isVariableDeclaration(node.parent)) &&
          node.parent.initializer === node
        ? node.parent.name
        : undefined;
  return named !== undefined &&
    (isIdentifier(named) || isStringLiteral(named)) &&
    !/^\d/.test(named.text)
    ? named.text
    : undefined;
};

const RESERVED_WORDS = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
]);

const CONTEXTUAL_WORDS = new Set([
  "get",
  "set",
  "using",
  "of",
  "accessor",
  "async",
  "await",
  "yield",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
]);

const isCallableName = (node: ts.Node | undefined): node is ts.Identifier =>
  node !== undefined && isIdentifier(node) && !RESERVED_WORDS.has(node.text);

const getCallOffset = (
  node: ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression,
  sourceFile?: ts.SourceFile,
): number | undefined => {
  if (isNewExpression(node)) return node.getStart(sourceFile);
  if (isTaggedTemplateExpression(node)) {
    const hasCall = (expression: ts.Expression): boolean =>
      isPropertyAccessExpression(expression) || isElementAccessExpression(expression)
        ? hasCall(expression.expression)
        : !isIdentifier(expression) && expression.kind !== SK.ThisKeyword;
    if (hasCall(node.tag)) return undefined;
    const name = isPropertyAccessExpression(node.tag) ? node.tag.name : node.tag;
    return isCallableName(name) && !CONTEXTUAL_WORDS.has(name.text)
      ? name.getStart(sourceFile)
      : node.template.getStart(sourceFile);
  }
  const callee = node.expression;
  if (callee.kind === SK.SuperKeyword) return callee.getStart(sourceFile);
  const name =
    node.questionDotToken !== undefined
      ? undefined
      : isPropertyAccessExpression(callee)
        ? callee.name
        : callee;
  if (isCallableName(name)) return name.getStart(sourceFile);
  return node
    .getChildren(sourceFile)
    .find((child) => child.kind === SK.OpenParenToken && child.pos >= callee.end)
    ?.getStart(sourceFile);
};

const isPlainBinary = (node: ts.BinaryExpression) =>
  node.operatorToken.kind !== SK.CommaToken &&
  (node.operatorToken.kind < SK.FirstAssignment || node.operatorToken.kind > SK.LastAssignment);

const isEvaluatedFirst = (parent: ts.Node, child: ts.Node) =>
  ((isPropertyAccessExpression(parent) ||
    isElementAccessExpression(parent) ||
    isCallExpression(parent) ||
    isNewExpression(parent) ||
    isParenthesizedExpression(parent) ||
    isNonNullExpression(parent) ||
    isAsExpression(parent) ||
    isSatisfiesExpression(parent) ||
    isTypeAssertionExpression(parent) ||
    isVoidExpression(parent)) &&
    parent.expression === child) ||
  (isTaggedTemplateExpression(parent) && parent.tag === child) ||
  (isConditionalExpression(parent) && parent.condition === child) ||
  (isBinaryExpression(parent) && isPlainBinary(parent) && parent.left === child) ||
  (isPrefixUnaryExpression(parent) &&
    [SK.MinusToken, SK.PlusToken, SK.ExclamationToken, SK.TildeToken].includes(parent.operator));

const isEvaluatedAfterLoad = (parent: ts.Node, child: ts.Node) =>
  ((isCallExpression(parent) || isNewExpression(parent)) &&
    parent.arguments?.some((argument) => argument === child) === true) ||
  (isElementAccessExpression(parent) && parent.argumentExpression === child) ||
  (isBinaryExpression(parent) && isPlainBinary(parent) && parent.right === child) ||
  (isConditionalExpression(parent) && (parent.whenTrue === child || parent.whenFalse === child)) ||
  (isArrayLiteralExpression(parent) && parent.elements.some((element) => element === child));

// V8 gives a statement's position to its first bytecode, so a load that starts a statement throws there.
const getIdentifierOffset = (node: ts.Identifier, sourceFile?: ts.SourceFile) => {
  for (let child: ts.Node = node; ; child = child.parent) {
    const parent = child.parent;
    if (
      isExpressionStatement(parent) ||
      isReturnStatement(parent) ||
      isThrowStatement(parent) ||
      ((isIfStatement(parent) || isSwitchStatement(parent)) && parent.expression === child)
    ) {
      return parent.getStart(sourceFile);
    }
    if (
      (isVariableDeclaration(parent) &&
        isIdentifier(parent.name) &&
        parent.initializer === child) ||
      ((isWhileStatement(parent) || isDoStatement(parent) || isForOfStatement(parent)) &&
        parent.expression === child) ||
      (isForStatement(parent) && parent.condition === child)
    ) {
      return child.getStart(sourceFile);
    }
    if (isArrowFunction(parent) && parent.body === child) {
      let body = parent.body;
      while (isParenthesizedExpression(body)) body = body.expression;
      return body.getStart(sourceFile);
    }
    if (isEvaluatedAfterLoad(parent, child)) return node.getStart(sourceFile);
    if (!isEvaluatedFirst(parent, child)) return undefined;
  }
};

const hasNamingSyntax = (node: ts.Node): boolean =>
  isFunctionLike(node) ||
  isClassLike(node) ||
  isObjectLiteralExpression(node) ||
  (isBinaryExpression(node) &&
    node.operatorToken.kind >= SK.FirstAssignment &&
    node.operatorToken.kind <= SK.LastAssignment) ||
  forEachChild(node, hasNamingSyntax) === true;

const getTargetNames = (node: ts.Expression): string[] | undefined => {
  if (isIdentifier(node)) return [node.text];
  if (node.kind === SK.ThisKeyword) return [];
  if (isPropertyAccessExpression(node) && node.questionDotToken === undefined) {
    const names = getTargetNames(node.expression);
    return names === undefined || node.name.text === "prototype"
      ? names
      : [...names, node.name.text];
  }
  if (isElementAccessExpression(node) && node.questionDotToken === undefined) {
    const names = getTargetNames(node.expression);
    const key = node.argumentExpression;
    const isName =
      isStringLiteral(key) && !(/^(0|[1-9]\d*)$/.test(key.text) && Number(key.text) < 4294967295);
    return names === undefined ? undefined : [...names, isName ? key.text : "<computed>"];
  }
  return undefined;
};

const getInferredName = (node: ts.Node, wrappers: ReadonlySet<ts.Node>): string | undefined => {
  const value =
    ts.findAncestor(node, (ancestor) => !isParenthesizedExpression(ancestor.parent)) ?? node;
  const outer = value.parent;
  if (isCallExpression(outer)) {
    const index = outer.arguments.findIndex((argument) => argument === value);
    return outer.arguments.slice(index + 1).some(hasNamingSyntax) ? undefined : "";
  }
  if (
    !isBinaryExpression(outer) ||
    outer.right !== value ||
    !isExpressionStatement(outer.parent) ||
    ![
      SK.EqualsToken,
      SK.BarBarEqualsToken,
      SK.AmpersandAmpersandEqualsToken,
      SK.QuestionQuestionEqualsToken,
    ].includes(outer.operatorToken.kind)
  ) {
    return undefined;
  }
  const enclosing = ts.findAncestor(
    outer.parent,
    (ancestor) =>
      (isFunctionLike(ancestor) && !wrappers.has(ancestor)) ||
      isClassStaticBlockDeclaration(ancestor),
  );
  if (
    enclosing !== undefined &&
    (isClassStaticBlockDeclaration(enclosing) || isParenthesizedExpression(enclosing.parent))
  ) {
    return undefined;
  }
  return getTargetNames(outer.left)?.join(".");
};

interface LiteralName {
  name: string | undefined;
  isComputed: boolean;
}

const getKeyName = (name: ts.PropertyName): LiteralName => ({
  name: isComputedPropertyName(name)
    ? undefined
    : isPrivateIdentifier(name)
      ? name.text
      : getLiteralKey(name),
  isComputed: isComputedPropertyName(name),
});

const getContextName = (node: ts.Node): LiteralName => {
  const value =
    ts.findAncestor(node, (ancestor) => !isParenthesizedExpression(ancestor.parent)) ?? node;
  const outer = value.parent;
  const named = (name: string | undefined) => ({ name, isComputed: false });
  if (
    (isVariableDeclaration(outer) || isBindingElement(outer) || isParameter(outer)) &&
    outer.initializer === value &&
    isIdentifier(outer.name)
  ) {
    return named(outer.name.text);
  }
  if (
    isBinaryExpression(outer) &&
    outer.right === value &&
    isIdentifier(outer.left) &&
    [
      SK.EqualsToken,
      SK.BarBarEqualsToken,
      SK.AmpersandAmpersandEqualsToken,
      SK.QuestionQuestionEqualsToken,
    ].includes(outer.operatorToken.kind)
  ) {
    return named(outer.left.text);
  }
  if (isShorthandPropertyAssignment(outer) && outer.objectAssignmentInitializer === value) {
    return named(outer.name.text);
  }
  if (isPropertyAssignment(outer) && outer.initializer === value) {
    return !isComputedPropertyName(outer.name) && getLiteralKey(outer.name) === "__proto__"
      ? named(undefined)
      : getKeyName(outer.name);
  }
  if (isPropertyDeclaration(outer) && outer.initializer === value) return getKeyName(outer.name);
  return named(isExportAssignment(outer) ? "default" : undefined);
};

type Flavor = "normal" | "generator" | "async" | "asyncGenerator";

const getFlavor = (
  node: ts.Node & { asteriskToken?: ts.AsteriskToken; modifiers?: ts.NodeArray<ts.ModifierLike> },
): Flavor => {
  const isGenerator = node.asteriskToken !== undefined;
  const isAsync = node.modifiers?.some((modifier) => modifier.kind === SK.AsyncKeyword) === true;
  return isGenerator ? (isAsync ? "asyncGenerator" : "generator") : isAsync ? "async" : "normal";
};

const FUNCTION_PROTOTYPES = {
  normal: "FunctionPrototype",
  generator: "GeneratorFunctionPrototype",
  async: "AsyncFunctionPrototype",
  asyncGenerator: "AsyncGeneratorFunctionPrototype",
};

const FUNCTION_PRODUCTIONS = {
  normal: "Function",
  generator: "Generator",
  async: "AsyncFunction",
  asyncGenerator: "AsyncGenerator",
};

const METHOD_PRODUCTIONS = {
  normal: "MethodDefinition",
  generator: "GeneratorMethod",
  async: "AsyncMethod",
  asyncGenerator: "AsyncGeneratorMethod",
};

export const isHostProcess = (files: readonly ProgramFile[]) =>
  files[0].kind !== "script" &&
  !files.some((file) =>
    file.cachedMeta !== undefined
      ? file.cachedMeta.isProcessDeclared
      : isProcessDeclared(file.sourceFile),
  );

const getSourceRange = (node: ts.Node, sourceFile?: ts.SourceFile) => {
  const modifiers = ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : [];
  const async = modifiers.find((modifier) => modifier.kind === SK.AsyncKeyword);
  const last = modifiers.at(-1);
  const start =
    async?.getStart(sourceFile) ??
    (last === undefined
      ? node.getStart(sourceFile)
      : (node
          .getChildren(sourceFile)
          .find((child) => child.pos >= last.end)
          ?.getStart(sourceFile) ?? node.getStart(sourceFile)));
  return { start, end: node.getEnd() };
};

interface SpecializeOptions {
  hasFrameLocals: boolean;
}

export const specialize = (
  files: readonly ProgramFile[],
  moduleKeys: readonly string[],
  evals: EvalSources,
  internalKeys: ReadonlySet<string>,
  getEnvironmentVariable: (name: string) => string | undefined,
  globals: ReadonlySet<string>,
  options: SpecializeOptions,
): SpecializedProgram => {
  installCodeStore();
  const keptByWrapper = new Map<ts.Node, ReadonlySet<string>>();
  const commonJsWrappers = new Set<ts.Node>();
  const occurrences = new Map<string, number>();
  const declaredNames = new Set<string>();
  const escaping = new Set<string>();
  const evalFiles = [
    ...evals.sources.flatMap((source) => (source.kind === "parsed" ? [source.sourceFile] : [])),
    ...evals.functions.flatMap((source) =>
      source.kind === "parsed" ? [source.node.getSourceFile()] : [],
    ),
    ...evals.agents.flatMap((source) => (source.kind === "parsed" ? [source.sourceFile] : [])),
  ];
  const isProcessNode = isHostProcess(files);
  const hasHostFile = files.some((file) => file.kind === "host");
  if (evalFiles.length >= MODULE_ID_BASE) {
    throw new TlaTypeScriptError(
      `tla-ts can't number ${evalFiles.length} eval sources, as module ids start at ${MODULE_ID_BASE}`,
    );
  }
  const fileIds = [
    ...moduleKeys.map(getModuleId),
    ...evalFiles.map((_sourceFile, index) => index + 1),
  ];
  const sourceRanks = fileIds
    .map((_id, index) => index)
    .toSorted((left, right) => fileIds[left] - fileIds[right]);
  const unitsEnabled = areModuleUnitsEnabled();
  const globalsHash = unitsEnabled ? getGlobalsHash(globals) : "";
  const nodeEnv = unitsEnabled ? (getEnvironmentVariable("NODE_ENV") ?? "") : "";
  const unitKeys: (string | undefined)[] = new Array(files.length).fill(undefined);
  const candidateUnits: (CompiledFileUnit | undefined)[] = new Array(files.length).fill(undefined);
  if (unitsEnabled) {
    for (let index = 1; index < files.length; index++) {
      const file = files[index];
      if (file.kind !== "commonjs" && file.kind !== "module" && file.kind !== "json") continue;
      const rawHash = file.rawTextHash ?? hashString(file.rawText ?? file.sourceFile.text);
      const sortedTargets = [...file.targets]
        .map(([spec, target]) => [spec, target === 0 ? 0 : fileIds[target - 1]] as const)
        .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const sortedNames = file.names === undefined ? [] : [...file.names].toSorted();
      const sortedFailures =
        file.failures === undefined
          ? []
          : [...file.failures]
              .filter(([spec]) => file.targets.get(spec) === 0)
              .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const sortedMissing =
        file.missingRequires === undefined ? [] : [...file.missingRequires].toSorted();
      const key = computeUnitKey({
        moduleKey: moduleKeys[index],
        kind: file.kind,
        path: file.path,
        rawTextHash: rawHash,
        isRejected: file.isRejected === true,
        hasFrameLocals: options.hasFrameLocals,
        isProcessNode,
        nodeEnv,
        globalsHash,
        targets: sortedTargets,
        facadeModuleId: file.facade === undefined ? 0 : fileIds[file.facade - 1],
        names: sortedNames,
        failures: sortedFailures,
        exportNames: file.exportNames,
        missingRequires: sortedMissing,
        jsonValid: file.kind === "json" ? file.json !== undefined : false,
      });
      unitKeys[index] = key;
      candidateUnits[index] = loadCompiledFileUnit(key);
    }
  }
  const sourceFiles = [...files.map((file) => file.sourceFile), ...evalFiles];
  const sourceSegments = new Map<ts.SourceFile, { start: number; end: number; at: number }[]>();
  const filePositions = new Map<ts.SourceFile, FileNodePositions>();
  const fileLocalsAnalysis = new Map<ts.SourceFile, FileLocalsAnalysis>();
  const throwIndexes = new Map<ts.Node, number>();
  const fileScanSummaries: (
    | {
        refNames: string[];
        localOcc: Int32Array;
        localFlags: Uint8Array;
        refNameIds: Map<string, number>;
      }
    | undefined
  )[] = new Array(files.length).fill(undefined);
  const pushSorted = (list: number[], value: number) => {
    if (value >= 0) list.push(value);
  };
  const scanSourceFile = (
    sourceFile: ts.SourceFile,
    fileIndex: number,
    mergeProgramCounts: boolean,
  ) => {
    const ranges: { start: number; end: number }[] = [];
    const closures: number[] = [];
    const argumentsOrEval: number[] = [];
    const thisNodes: number[] = [];
    let hasWith = false;
    let throwCount = 0;
    const refNameIds = new Map<string, number>();
    const refNames: string[] = [];
    let localOcc = new Int32Array(256);
    let localFlags = new Uint8Array(256);
    const capturedPool: number[] = [];
    const capturedByNode = new Map<ts.Node, readonly number[]>();
    const bodiesByNode = new Map<ts.Node, FunctionLocalsInfo>();
    let seenRefGen = new Int32Array(256);
    let refGen = 0;
    let nestedDepth = 0;
    let rangeDepth = 0;
    let typeDepth = 0;
    const isJsFile = /\.[cm]?js$/.test(sourceFile.fileName);
    let activeBody: FunctionLocalsInfo | undefined;
    let pendingBodyNode: ts.Node | undefined;
    let pendingBodyInfo: FunctionLocalsInfo | undefined;
    const internName = (name: string) => {
      let id = refNameIds.get(name);
      if (id === undefined) {
        id = refNames.length;
        refNames.push(name);
        refNameIds.set(name, id);
        if (id >= localOcc.length) {
          const nextLength = localOcc.length * 2;
          const nextOcc = new Int32Array(nextLength);
          nextOcc.set(localOcc);
          localOcc = nextOcc;
          const nextFlags = new Uint8Array(nextLength);
          nextFlags.set(localFlags);
          localFlags = nextFlags;
        }
      }
      return id;
    };
    const compactCaptured = (poolStart: number): readonly number[] => {
      const poolEnd = capturedPool.length;
      if (poolStart === poolEnd) return [];
      if (seenRefGen.length < refNames.length) {
        let nextLength = seenRefGen.length;
        while (nextLength < refNames.length) nextLength *= 2;
        seenRefGen = new Int32Array(nextLength);
      }
      refGen++;
      const unique: number[] = [];
      let writePos = poolStart;
      for (let index = poolStart; index < poolEnd; index++) {
        const id = capturedPool[index];
        if (seenRefGen[id] !== refGen) {
          seenRefGen[id] = refGen;
          capturedPool[writePos++] = id;
          unique.push(id);
        }
      }
      capturedPool.length = writePos;
      return unique;
    };
    const visitScanChildren = (node: ts.Node, kind: ts.SyntaxKind): void => {
      switch (kind) {
        case SK_PROPERTY_ACCESS: {
          const prop = node as ts.PropertyAccessExpression;
          scanFile(prop.expression);
          scanFile(prop.name);
          return;
        }
        case SK_BINARY_EXPR: {
          const bin = node as ts.BinaryExpression;
          scanFile(bin.left);
          scanFile(bin.right);
          return;
        }
        case SK_CALL_EXPR: {
          const call = node as ts.CallExpression;
          scanFile(call.expression);
          if (!isJsFile && call.typeArguments !== undefined) {
            const typeArgs = call.typeArguments;
            for (let i = 0; i < typeArgs.length; i++) scanFile(typeArgs[i]);
          }
          const args = call.arguments;
          for (let i = 0; i < args.length; i++) scanFile(args[i]);
          return;
        }
        case SK_EXPR_STMT:
          scanFile((node as ts.ExpressionStatement).expression);
          return;
        case SK_RETURN_STMT: {
          const expr = (node as ts.ReturnStatement).expression;
          if (expr !== undefined) scanFile(expr);
          return;
        }
        case SK_IF_STMT: {
          const stmt = node as ts.IfStatement;
          scanFile(stmt.expression);
          scanFile(stmt.thenStatement);
          if (stmt.elseStatement !== undefined) scanFile(stmt.elseStatement);
          return;
        }
        case SK_PAREN_EXPR:
          scanFile((node as ts.ParenthesizedExpression).expression);
          return;
        case SK_PREFIX_UNARY:
        case SK_POSTFIX_UNARY:
          scanFile((node as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression).operand);
          return;
        case SK_CONDITIONAL: {
          const cond = node as ts.ConditionalExpression;
          scanFile(cond.condition);
          scanFile(cond.whenTrue);
          scanFile(cond.whenFalse);
          return;
        }
        case SK_ELEMENT_ACCESS: {
          const elem = node as ts.ElementAccessExpression;
          scanFile(elem.expression);
          scanFile(elem.argumentExpression);
          return;
        }
        case SK_VAR_STMT: {
          const stmt = node as ts.VariableStatement;
          if (stmt.modifiers !== undefined) {
            const mods = stmt.modifiers;
            for (let i = 0; i < mods.length; i++) scanFile(mods[i]);
          }
          scanFile(stmt.declarationList);
          return;
        }
        case SK_VAR_DECL_LIST: {
          const decls = (node as ts.VariableDeclarationList).declarations;
          for (let i = 0; i < decls.length; i++) scanFile(decls[i]);
          return;
        }
        case SK_VAR_DECL: {
          const decl = node as ts.VariableDeclaration;
          scanFile(decl.name);
          if (!isJsFile && decl.type !== undefined) scanFile(decl.type);
          if (decl.initializer !== undefined) scanFile(decl.initializer);
          return;
        }
        case SK_OBJECT_LITERAL: {
          const props = (node as ts.ObjectLiteralExpression).properties;
          for (let i = 0; i < props.length; i++) scanFile(props[i]);
          return;
        }
        case SK_PROP_ASSIGNMENT: {
          const prop = node as ts.PropertyAssignment;
          scanFile(prop.name);
          scanFile(prop.initializer);
          return;
        }
        case SK_ARRAY_LITERAL: {
          const elems = (node as ts.ArrayLiteralExpression).elements;
          for (let i = 0; i < elems.length; i++) scanFile(elems[i]);
          return;
        }
        case SK_NEW_EXPR: {
          const expr = node as ts.NewExpression;
          scanFile(expr.expression);
          if (!isJsFile && expr.typeArguments !== undefined) {
            const typeArgs = expr.typeArguments;
            for (let i = 0; i < typeArgs.length; i++) scanFile(typeArgs[i]);
          }
          const args = expr.arguments;
          if (args !== undefined) {
            for (let i = 0; i < args.length; i++) scanFile(args[i]);
          }
          return;
        }
        case SK_BLOCK:
        case SK_SOURCE_FILE: {
          const stmts = (node as ts.Block | ts.SourceFile).statements;
          for (let i = 0; i < stmts.length; i++) scanFile(stmts[i]);
          return;
        }
        default:
          forEachChild(node, scanFile);
      }
    };
    const scanFile = (node: ts.Node): void => {
      const kind = node.kind;
      if (kind === SK_IDENTIFIER) {
        const idNode = node as ts.Identifier;
        const name = idNode.text;
        const id = internName(name);
        localOcc[id] += 1;
        const parent = idNode.parent;
        if (parent !== undefined) {
          const parentKind = parent.kind;
          if (
            (NODE_KIND_FLAGS[parentKind] & 1) !== 0 &&
            (parent as ts.NamedDeclaration).name === idNode
          ) {
            localFlags[id] |= 1;
          }
          if (!(
            (parentKind === SK_PROPERTY_ACCESS &&
              ((parent as ts.PropertyAccessExpression).expression === idNode ||
                (parent as ts.PropertyAccessExpression).name === idNode)) ||
            (parentKind === SK_VAR_DECL && (parent as ts.VariableDeclaration).name === idNode)
          )) {
            localFlags[id] |= 2;
          }
        } else {
          localFlags[id] |= 2;
        }
        if (name === "arguments" || name === "eval") pushSorted(argumentsOrEval, idNode.pos);
        const bodyTarget = idNode === pendingBodyNode ? pendingBodyInfo : activeBody;
        if (
          typeDepth === 0 &&
          (nestedDepth > 0 || bodyTarget !== undefined) &&
          isReference(idNode)
        ) {
          if (nestedDepth > 0) capturedPool.push(id);
          if (bodyTarget !== undefined && name === "arguments") bodyTarget.hasArguments = true;
        }
        return;
      }
      if (
        kind === SK_PRIVATE_IDENTIFIER ||
        kind === SK_STRING_LITERAL ||
        kind === SK_NO_SUBSTITUTION_TEMPLATE_LITERAL
      ) {
        const id = internName((node as ts.StringLiteralLike | ts.PrivateIdentifier).text);
        localOcc[id] += 1;
        return;
      }
      if (kind === SK_THIS_KEYWORD || kind === SK_SUPER_KEYWORD) {
        pushSorted(thisNodes, node.pos);
        return;
      }
      if (kind <= SK_LAST_TOKEN) return;
      if (kind === SK_META_PROPERTY) {
        pushSorted(thisNodes, node.pos);
      } else if (kind === SK_THROW_STATEMENT) {
        throwCount++;
        throwIndexes.set(node, throwCount);
      } else if (kind === SK_WITH_STATEMENT) {
        hasWith = true;
      }
      const kindFlags = NODE_KIND_FLAGS[kind];
      if ((kindFlags & 2) !== 0) pushSorted(closures, node.pos);
      const isEnteringBody = node === pendingBodyNode;
      const savedActiveBody = activeBody;
      const savedPendingNode = pendingBodyNode;
      const savedPendingInfo = pendingBodyInfo;
      if (isEnteringBody) {
        activeBody = pendingBodyInfo;
        pendingBodyNode = undefined;
        pendingBodyInfo = undefined;
      }
      if ((kindFlags & 4) !== 0) {
        if (rangeDepth === 0) ranges.push(getSourceRange(node, sourceFile));
        rangeDepth++;
        if (typeDepth === 0) {
          if (activeBody !== undefined) activeBody.directNested.push(node);
          const poolStart = capturedPool.length;
          const fnBody =
            (kindFlags & 8) !== 0 ? (node as ts.FunctionLikeDeclaration).body : undefined;
          let fnBodyInfo: FunctionLocalsInfo | undefined;
          if (fnBody !== undefined) {
            fnBodyInfo = { hasBarrier: false, hasArguments: false, directNested: [] };
            bodiesByNode.set(node, fnBodyInfo);
          }
          const previousActive = activeBody;
          activeBody = undefined;
          pendingBodyNode = fnBody;
          pendingBodyInfo = fnBodyInfo;
          nestedDepth++;
          forEachChild(node, scanFile);
          nestedDepth--;
          rangeDepth--;
          capturedByNode.set(node, compactCaptured(poolStart));
          activeBody = isEnteringBody ? savedActiveBody : previousActive;
          pendingBodyNode = savedPendingNode;
          pendingBodyInfo = savedPendingInfo;
          return;
        }
        forEachChild(node, scanFile);
        rangeDepth--;
        if (isEnteringBody) {
          activeBody = savedActiveBody;
          pendingBodyNode = savedPendingNode;
          pendingBodyInfo = savedPendingInfo;
        }
        return;
      }
      if (!isJsFile && typeDepth === 0 && isLocalsTypeNode(node)) {
        typeDepth++;
        forEachChild(node, scanFile);
        typeDepth--;
        if (isEnteringBody) {
          activeBody = savedActiveBody;
          pendingBodyNode = savedPendingNode;
          pendingBodyInfo = savedPendingInfo;
        }
        return;
      }
      if (typeDepth === 0 && activeBody !== undefined && !activeBody.hasBarrier) {
        if (isLocalsBarrierNode(node)) activeBody.hasBarrier = true;
      }
      visitScanChildren(node, kind);
      if (isEnteringBody) {
        activeBody = savedActiveBody;
        pendingBodyNode = savedPendingNode;
        pendingBodyInfo = savedPendingInfo;
      }
    };
    scanFile(sourceFile);
    if (mergeProgramCounts) {
      for (let id = 0; id < refNames.length; id++) {
        const name = refNames[id];
        const count = localOcc[id];
        if (count > 0) occurrences.set(name, (occurrences.get(name) ?? 0) + count);
        const flags = localFlags[id];
        if ((flags & 1) !== 0) declaredNames.add(name);
        if ((flags & 2) !== 0) escaping.add(name);
      }
    }
    if (fileIndex >= 1 && fileIndex < files.length && unitKeys[fileIndex] !== undefined) {
      fileScanSummaries[fileIndex] = {
        refNames,
        localOcc: localOcc.subarray(0, refNames.length),
        localFlags: localFlags.subarray(0, refNames.length),
        refNameIds,
      };
    }
    fileLocalsAnalysis.set(sourceFile, {
      refNames,
      captured: capturedByNode,
      bodies: bodiesByNode,
    });
    const sortIfNeeded = (list: number[]) => {
      for (let index = 1; index < list.length; index++) {
        if (list[index] < list[index - 1]) {
          list.sort((left, right) => left - right);
          break;
        }
      }
    };
    sortIfNeeded(closures);
    sortIfNeeded(argumentsOrEval);
    sortIfNeeded(thisNodes);
    filePositions.set(sourceFile, { closures, argumentsOrEval, thisNodes, hasWith });
    ranges.sort((left, right) => left.start - right.start);
    const segments: { start: number; end: number; at: number }[] = [];
    for (let rangeIndex = 0; rangeIndex < ranges.length; rangeIndex++) {
      const range = ranges[rangeIndex];
      const last = segments.length > 0 ? segments[segments.length - 1] : undefined;
      if (last !== undefined && range.start <= last.end) last.end = Math.max(last.end, range.end);
      else
        segments.push({ ...range, at: last === undefined ? 0 : last.at + last.end - last.start });
    }
    sourceSegments.set(sourceFile, segments);
  };
  for (let fileIndex = 0; fileIndex < sourceFiles.length; fileIndex++) {
    const cached = fileIndex < files.length ? candidateUnits[fileIndex] : undefined;
    if (cached !== undefined) {
      const names = cached.scanNames;
      const occ = cached.scanOcc;
      const flags = cached.scanFlags;
      for (let id = 0; id < names.length; id++) {
        const name = names[id];
        const count = occ[id];
        if (count > 0) occurrences.set(name, (occurrences.get(name) ?? 0) + count);
        const flag = flags[id];
        if ((flag & 1) !== 0) declaredNames.add(name);
        if ((flag & 2) !== 0) escaping.add(name);
      }
      continue;
    }
    if (fileIndex < files.length && files[fileIndex].ensureSourceFile !== undefined) {
      const realSf = files[fileIndex].ensureSourceFile!();
      files[fileIndex].sourceFile = realSf;
      files[fileIndex].ensureSourceFile = undefined;
      sourceFiles[fileIndex] = realSf;
    }
    scanSourceFile(sourceFiles[fileIndex], fileIndex, true);
  }
  const verifyUnit = (unit: CompiledFileUnit): boolean => {
    if (unit.usesDynamicImport && !hasHostFile) return false;
    for (let i = 0; i < unit.envReads.length; i++) {
      if (getEnvironmentVariable(unit.envReads[i][0]) !== unit.envReads[i][1]) return false;
    }
    for (let i = 0; i < unit.usedDeclaredNames.length; i++) {
      if (!declaredNames.has(unit.usedDeclaredNames[i])) return false;
    }
    for (let i = 0; i < unit.usedUndeclaredNames.length; i++) {
      if (declaredNames.has(unit.usedUndeclaredNames[i])) return false;
    }
    for (let i = 0; i < unit.checkedEscapingTrue.length; i++) {
      if (!escaping.has(unit.checkedEscapingTrue[i])) return false;
    }
    for (let i = 0; i < unit.checkedEscapingFalse.length; i++) {
      if (escaping.has(unit.checkedEscapingFalse[i])) return false;
    }
    for (let i = 0; i < unit.checkedOccSingle.length; i++) {
      const key = unit.checkedOccSingle[i];
      if ((occurrences.get(key) ?? 0) > 1 || internalKeys.has(key)) return false;
    }
    for (let i = 0; i < unit.checkedOccMulti.length; i++) {
      const key = unit.checkedOccMulti[i];
      if ((occurrences.get(key) ?? 0) <= 1 && !internalKeys.has(key)) return false;
    }
    return true;
  };
  for (let fileIndex = 1; fileIndex < files.length; fileIndex++) {
    const candidate = candidateUnits[fileIndex];
    if (candidate === undefined) continue;
    if (!verifyUnit(candidate)) {
      candidateUnits[fileIndex] = undefined;
      const file = files[fileIndex];
      const realSf =
        file.ensureSourceFile !== undefined ? file.ensureSourceFile() : file.sourceFile;
      file.sourceFile = realSf;
      file.ensureSourceFile = undefined;
      sourceFiles[fileIndex] = realSf;
      scanSourceFile(realSf, fileIndex, false);
    }
  }
  const fileNumbers = new Map(sourceFiles.map((sourceFile, index) => [sourceFile, index + 1]));
  const getFileId = (sourceFile: ts.SourceFile) => {
    const file = fileNumbers.get(sourceFile) ?? 0;
    return file === 0 ? 0 : fileIds[file - 1];
  };
  const fileStarts = new Map<ts.SourceFile, number>();
  const fileStartOffsets = new Int32Array(files.length);
  let totalFileLength = 0;
  for (let fileIndex = 0; fileIndex < sourceFiles.length; fileIndex++) {
    fileStarts.set(sourceFiles[fileIndex], totalFileLength);
    if (fileIndex < files.length) {
      fileStartOffsets[fileIndex] = totalFileLength;
      totalFileLength +=
        files[fileIndex].transpiledTextLength ?? sourceFiles[fileIndex].text.length;
    } else {
      totalFileLength += sourceFiles[fileIndex].text.length;
    }
  }
  const definitions: CodeNode[] = [];
  const definitionFiles: number[] = [];
  let currentFile = 0;
  let currentSourceFile: ts.SourceFile | undefined;
  let currentSourceFileNumber = 0;
  let currentFilePositions: FileNodePositions | undefined;
  let currentFileLocalsAnalysis: FileLocalsAnalysis | undefined;
  let currentFileSourceSegments: readonly { start: number; end: number; at: number }[] | undefined;
  let currentCommonJsWrapperOffset = 0;
  const setCurrentSourceFile = (sourceFile: ts.SourceFile | undefined) => {
    currentSourceFile = sourceFile;
    if (sourceFile === undefined) {
      currentSourceFileNumber = 0;
      currentFilePositions = undefined;
      currentFileLocalsAnalysis = undefined;
      currentFileSourceSegments = undefined;
      currentCommonJsWrapperOffset = 0;
      return;
    }
    const fileNumber = fileNumbers.get(sourceFile) ?? 0;
    currentSourceFileNumber = fileNumber;
    currentFilePositions = filePositions.get(sourceFile);
    currentFileLocalsAnalysis = fileLocalsAnalysis.get(sourceFile);
    currentFileSourceSegments = sourceSegments.get(sourceFile);
    currentCommonJsWrapperOffset =
      fileNumber >= 1 && fileNumber <= files.length && files[fileNumber - 1].kind === "commonjs"
        ? sourceFile.text.indexOf("{ ") + 2
        : 0;
  };
  const isEvalCode = (node: ts.Node) =>
    (currentSourceFile !== undefined
      ? currentSourceFileNumber
      : (fileNumbers.get(node.getSourceFile()) ?? 0)) > files.length;
  const allWords = new Set<string>();
  let words = allWords;
  const argumentCounts = new Set<ts.PropertyAccessExpression>();
  const allIdentifiers = new Set<string>();
  let identifiers = allIdentifiers;
  interface UnitAssumptionRecorder {
    readonly recordDeclared: (name: string, result: boolean) => void;
    readonly recordEscaping: (name: string, result: boolean) => void;
    readonly recordOccurrence: (key: string, isUnnamed: boolean) => void;
    readonly recordEnv: (name: string, value: string | undefined) => void;
    readonly usedDeclaredNames: Set<string>;
    readonly usedUndeclaredNames: Set<string>;
    readonly checkedEscapingTrue: Set<string>;
    readonly checkedEscapingFalse: Set<string>;
    readonly checkedOccSingle: Set<string>;
    readonly checkedOccMulti: Set<string>;
    readonly envReads: Map<string, string | undefined>;
    usesDynamicImport: boolean;
  }
  let activeRecorder: UnitAssumptionRecorder | undefined;
  const codes: {
    id: number;
    file: number;
    number: number;
    suffix: string;
    definition?: CodeNode;
  }[] = [];
  const emptyFunctionCodes: number[] = [];
  const runtimeNamedClasses: CodeNode[] = [];
  const bodies: Code[] = [];
  const bodyOrigins: { id: number; file: number; number: number }[] = [];
  let isAsync = false;
  const loops: { id: number; file: number; number: number; suffix: string; body?: CodeNode }[] = [];
  const counts = new Int32Array(files.length + 1);
  const codeCounts = new Int32Array(files.length + 1);
  const loopCounts = new Int32Array(files.length + 1);
  const bodyCounts = new Int32Array(files.length + 1);
  const getSuffix = (file: number, number: number) =>
    file === 0 ? `${number}` : `${moduleKeys[file - 1]}_${number}`;
  const templates: { id: number; file: number; number: number }[] = [];
  const templateCounts = new Int32Array(files.length + 1);
  const siteFiles = new Uint8Array(files.length + 1);
  const regions: ProgramRegion[] = [];
  let isInRegion = false;
  const entrySourceFile = files[0]?.sourceFile;
  const inRegion = <Compiled>(node: ts.Node, compile: () => Compiled): Compiled => {
    if (isInRegion || node.parent !== entrySourceFile) return compile();
    const names = isVariableStatement(node)
      ? getDeclaredNames(node.declarationList)
      : (isFunctionDeclaration(node) || isClassDeclaration(node)) && node.name !== undefined
        ? [node.name.text]
        : [];
    if (names.length === 0) return compile();
    isInRegion = true;
    const first = { definition: definitions.length, code: codes.length, loop: loops.length };
    const compiled = compile();
    isInRegion = false;
    const added = [
      ...definitions.slice(first.definition).map(getDefinitionName),
      ...codes.slice(first.code).map((code) => `Code${code.suffix}`),
      ...loops.slice(first.loop).map((loop) => `Loop${loop.suffix}`),
    ];
    if (added.length > 0) regions.push({ names, definitions: added });
    return compiled;
  };
  let moduleNames: ReadonlySet<string> = new Set();

  const getBasedNumber = (kind: string, file: number, id: number, number: number) =>
    file === 0 ? numeral(id) : apply("+", [`${kind}Base${moduleKeys[file - 1]}`, numeral(number)]);

  const defineBasedId = (kind: string, file: number, id: number, number: number) => {
    if (file === 0) return numeral(id);
    const name = `${kind}Id${getSuffix(file, number)}`;
    addDefinition(defineOperator(name, [], getBasedNumber(kind, file, id, number)), file);
    return name;
  };

  const getBaseLines = (
    kind: string,
    entries: readonly { id: number; file: number; number: number }[],
  ) => {
    const bases = new Map<number, number>();
    for (const entry of entries) {
      if (entry.file !== 0 && !bases.has(entry.file))
        bases.set(entry.file, entry.id - entry.number);
    }
    return [...bases].map((base) => `${kind}Base${moduleKeys[base[0] - 1]} == ${base[1]}`);
  };

  const addBody = (body: Code) => {
    bodies.push(body);
    bodyCounts[currentFile] += 1;
    bodyOrigins.push({ id: bodies.length, file: currentFile, number: bodyCounts[currentFile] });
    return bodyOrigins[bodyOrigins.length - 1];
  };

  const getSite = (node: ts.Node) => {
    const sourceFile = currentSourceFile ?? node.getSourceFile();
    const file =
      currentSourceFile !== undefined
        ? currentSourceFileNumber
        : (fileNumbers.get(sourceFile) ?? 0);
    if (file === 0 || file > files.length) {
      return numeral((fileStarts.get(sourceFile) ?? 0) + node.getStart(sourceFile));
    }
    siteFiles[file] = 1;
    return apply("+", [`SiteBase${moduleKeys[file - 1]}`, numeral(node.getStart(sourceFile))]);
  };

  const getCallSite = (
    node: ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression,
  ) => {
    const offset = getCallOffset(node, currentSourceFile);
    return offset === undefined ? tuple([]) : getPosition(node, offset);
  };

  const getPosition = (node: ts.Node, offset: number) => {
    const sourceFile = currentSourceFile ?? node.getSourceFile();
    const file =
      currentSourceFile !== undefined
        ? currentSourceFileNumber || 1
        : (fileNumbers.get(sourceFile) ?? 1);
    if (file > files.length) return tuple([]);
    const position = sourceFile.getLineAndCharacterOfPosition(offset);
    const wrapper =
      position.line === 0
        ? currentSourceFile !== undefined
          ? currentCommonJsWrapperOffset
          : files[file - 1].kind === "commonjs"
            ? sourceFile.text.indexOf("{ ") + 2
            : 0
        : 0;
    const id = fileIds[file - 1];
    const hi = id >> 16;
    const lo = id & 0xffff;
    const line = position.line + 1;
    const col = position.character + 1 - wrapper;
    return hi >= 0 &&
      hi <= 0xffff &&
      lo >= 0 &&
      lo <= 0xffff &&
      line >= 0 &&
      line <= 0xffff &&
      col >= 0 &&
      col <= 0xffff
      ? codeUnits(String.fromCharCode(hi, lo, line, col))
      : tuple([numeral(hi), numeral(lo), numeral(line), numeral(col)]);
  };

  const getIdentifierPosition = (node: ts.Identifier) => {
    let isKnown = globals.has(node.text);
    if (!isKnown) {
      isKnown = declaredNames.has(node.text);
      activeRecorder?.recordDeclared(node.text, isKnown);
    }
    const offset = isKnown ? undefined : getIdentifierOffset(node, currentSourceFile);
    return offset === undefined ? tuple([]) : getPosition(node, offset);
  };

  const PRINTED_NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
  const getPrintedText = (node: ts.Expression) => {
    const text =
      isIdentifier(node) && node.end - node.pos === node.text.length
        ? node.text
        : node.getText(currentSourceFile);
    return PRINTED_NAME.test(text) && !/^super\b/.test(text) ? text : undefined;
  };
  const getNamedCall = (callee: ts.Expression, call: string, args: readonly Operand[]) => {
    const text = getPrintedText(callee);
    return text !== undefined
      ? apply(call === "CallArgumentsAt" ? "CallNamedAt" : "NewNamedAt", [...args, codeUnits(text)])
      : apply(call, args);
  };

  const getSourceText = (node: ts.Node) => {
    const sourceFile = currentSourceFile ?? node.getSourceFile();
    const range = getSourceRange(node, sourceFile);
    const segments =
      sourceFile === currentSourceFile ? currentFileSourceSegments : sourceSegments.get(sourceFile);
    let segment: { start: number; end: number; at: number } | undefined;
    if (segments !== undefined) {
      for (let index = 0; index < segments.length; index++) {
        const candidate = segments[index];
        if (candidate.start <= range.start && range.end <= candidate.end) {
          segment = candidate;
          break;
        }
      }
    }
    if (segment === undefined) {
      throw new TlaTypeScriptError("tla-ts can't find the source text of this code", node);
    }
    return tuple([
      numeral(getFileId(sourceFile)),
      numeral(segment.at + range.start - segment.start + 1),
      numeral(segment.at + range.end - segment.start),
    ]);
  };

  const defineRecord = (
    id: number,
    isStrict: boolean,
    length: number,
    sourceText: CodeNode,
    naming: CodeNode,
    flavor: Flavor = "normal",
    isBare = false,
  ) => {
    addDefinition(
      defineOperator(
        `CodeRecord${codes[id - 1].suffix}`,
        [],
        recordOf([
          ["id", getBasedNumber("Code", codes[id - 1].file, id, codes[id - 1].number)],
          ["strict", getBool(isStrict)],
          ["kind", string(flavor)],
          ["length", numeral(length)],
          ["sourceText", sourceText],
          ["naming", naming],
          ["bare", getBool(isBare)],
        ]),
      ),
    );
    return `CodeRecord${codes[id - 1].suffix}`;
  };

  const getNaming = (node: ts.Node, kind: string, literal: LiteralName) => {
    if (literal.isComputed) {
      return recordOf([
        ["naming", string("runtime")],
        ["sfi", tuple([])],
        ["inferred", "Empty"],
      ]);
    }
    if (literal.name !== undefined && literal.name !== "") {
      return recordOf([
        ["naming", string(kind)],
        ["sfi", codeUnits(literal.name)],
        ["inferred", "Empty"],
      ]);
    }
    const inferred = getInferredName(node, commonJsWrappers);
    return recordOf([
      ["naming", string("anonymous")],
      ["sfi", tuple([])],
      ["inferred", inferred === undefined ? "Empty" : codeUnits(inferred)],
    ]);
  };

  const getFunctionNaming = (functionNode: FunctionLike) => {
    const node = functionNode.node;
    if (functionNode.kind === "staticBlock") {
      return getNaming(node, "staticInit", { name: "<static_initializer>", isComputed: false });
    }
    if (
      (functionNode.kind === "method" ||
        functionNode.kind === "get" ||
        functionNode.kind === "set") &&
      (isMethodDeclaration(node) || isAccessor(node) || isConstructorDeclaration(node))
    ) {
      const key = isConstructorDeclaration(node)
        ? { name: "constructor", isComputed: false }
        : getKeyName(node.name);
      return getNaming(node, "static", {
        name: functionNode.kind === "method" ? key.name : `${functionNode.kind} ${key.name ?? ""}`,
        isComputed: key.isComputed,
      });
    }
    if (functionNode.kind === "constructor" && isClassLike(node.parent)) {
      const name = node.parent.name?.text;
      return getNaming(
        node.parent,
        "static",
        name !== undefined || isClassDeclaration(node.parent)
          ? { name: name ?? "default", isComputed: false }
          : getContextName(node.parent),
      );
    }
    return getNaming(
      node,
      "static",
      isFunctionDeclaration(node) || (isFunctionExpression(node) && node.name !== undefined)
        ? { name: node.name?.text ?? "default", isComputed: false }
        : getContextName(node),
    );
  };

  const addDefinition = (definition: CodeNode, file = currentFile) => {
    definitions.push(definition);
    definitionFiles.push(file);
  };
  const define = (prefix: string, parameters: string[], body: Operand) => {
    counts[currentFile] += 1;
    const name = `${prefix}${getSuffix(currentFile, counts[currentFile])}`;
    addDefinition(defineOperator(name, parameters, onLine(toCode(body), 2)));
    return name;
  };
  const defineCode = (prefix: string, body: Operand): Code => {
    counts[currentFile] += 1;
    const name = `${prefix}${getSuffix(currentFile, counts[currentFile])}`;
    const nameId = addUniqueTextId(name);
    addDefinition(defineOperator2Ids(nameId, TEXT_S, TEXT_CTX, onLine(toCode(body), 2)));
    return (state, context) => applyStatic2(nameId, state, context);
  };

  const createLexicalDeclarations = (
    declarations: readonly { names: readonly string[]; isConst: boolean }[],
    state: Operand,
    environment: Operand,
  ) =>
    declarations.length === 0
      ? state
      : apply("CreateLexicalDeclarations", [
          state,
          environment,
          tuple(
            declarations.map((declaration) =>
              recordOf([
                ["names", tuple(declaration.names.map(codeUnits))],
                ["isConst", getBool(declaration.isConst)],
              ]),
            ),
          ),
          numeral(1),
        ]);

  const instantiations: Code[] = [];
  const instCounts = new Int32Array(files.length + 1);
  const instOrigins: { id: number; file: number; number: number }[] = [];
  const instantiateDeclarations = (
    entries: readonly {
      instantiate: Code;
      mode: "local" | "mutable" | "initialize";
      name: string;
      slot: number;
    }[],
    state: Operand,
    context: Operand,
    environment: Operand,
  ) => {
    if (entries.length === 0) return state;
    const records = entries.map((entry) => {
      instantiations.push(entry.instantiate);
      instCounts[currentFile] += 1;
      const origin = {
        id: instantiations.length,
        file: currentFile,
        number: instCounts[currentFile],
      };
      instOrigins.push(origin);
      return recordOf([
        ["code", getBasedNumber("Instantiate", origin.file, origin.id, origin.number)],
        ["mode", string(entry.mode)],
        ["name", codeUnits(entry.name)],
        ["slot", numeral(entry.slot)],
      ]);
    });
    return apply("InstantiateDeclarations", [
      state,
      context,
      environment,
      tuple(records),
      numeral(1),
    ]);
  };

  const reference = (node: ts.Expression, scope: Scope): Code => {
    if (isIdentifier(node)) {
      words.add(node.text);
      if (!moduleNames.has(node.text)) identifiers.add(node.text);
      return nameReference(node, scope);
    }
    if (isParenthesizedExpression(node)) return reference(node.expression, scope);
    if (isPropertyAccessExpression(node) || isElementAccessExpression(node)) {
      return chainRoot(node, member(node, scope));
    }
    if (isCallExpression(node)) return chainRoot(node, call(node, scope));
    return value(node, scope);
  };

  const nameReference = (node: ts.Identifier, scope: Scope): Code => {
    const slot = scope.locals?.slots.get(node);
    return slot === undefined
      ? (state, context) =>
          apply("ResolveBinding", [state, context, codeUnits(node.text), getBool(scope.isStrict)])
      : (state) =>
          applyStatic2(
            TEXT_OK,
            state,
            apply("LocalReference", [
              numeral(slot),
              getBool(scope.locals?.constant[slot - 1] ?? false),
              codeUnits(node.text),
              getBool(scope.isStrict),
            ]),
          );
  };

  const getBound = (names: readonly string[], nodes: readonly ts.Node[], scope: Scope) =>
    names.filter((_value, index) => scope.locals?.slots.get(nodes[index]) === undefined);

  const resetSlots = (state: Operand, slots: readonly number[]) =>
    slots.length === 0
      ? state
      : except(
          state,
          slots.map((slot) => [[pathTo("frame"), pathTo([numeral(slot)])], "Empty"] as const),
        );

  const getSlots = (nodes: readonly ts.Node[], scope: Scope) =>
    nodes.flatMap((node) => {
      const slot = scope.locals?.slots.get(node);
      return slot === undefined ? [] : [slot];
    });

  const chainRoot = (node: ts.Expression, code: Code): Code => {
    const isChain = (node.flags & NF.OptionalChain) !== 0;
    const parent = node.parent;
    const isInner =
      isChain &&
      (isPropertyAccessExpression(parent) ||
        isElementAccessExpression(parent) ||
        isCallExpression(parent)) &&
      (parent.flags & NF.OptionalChain) !== 0 &&
      (isCallExpression(parent) ? parent.expression === node : parent.expression === node);
    if (!isChain || isInner) return code;
    return defineCode(
      "Chain",
      letIn(
        [defineOperator("r", [], code("s", "ctx"))],
        ifThen(
          apply("=", ["r.c.type", string("nullish")]),
          applyStatic2(TEXT_OK, "r.s", "Undefined"),
          "r",
        ),
      ),
    );
  };

  const chainBase = (node: ts.Expression, isOptional: boolean, scope: Scope): Code => {
    const base = value(node, scope);
    if (!isOptional) return base;
    return defineCode(
      "Optional",
      checked(
        "r",
        base("s", "ctx"),
        ifThen(
          apply("IsNullish", [applyStatic1(TEXT_VAL, "r")]),
          apply("Abrupt", ["r.s", getCompletion("nullish", "Undefined", "Empty")]),
          "r",
        ),
      ),
    );
  };

  const member = (
    node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    scope: Scope,
  ): Code => {
    const strict = scope.isStrict;
    if (isPropertyAccessExpression(node) && isPrivateIdentifier(node.name)) {
      const base = chainBase(node.expression, node.questionDotToken !== undefined, scope);
      const name = node.name;
      return defineCode(
        "Member",
        checked(
          "r",
          base("s", "ctx"),
          applyStatic2(
            TEXT_OK,
            "r.s",
            apply("Reference", [
              applyStatic1(TEXT_VAL, "r"),
              getPrivateName(name, "r.s", "ctx"),
              "TRUE",
              "Empty",
            ]),
          ),
        ),
      );
    }
    const key = isPropertyAccessExpression(node)
      ? (() => {
          words.add(node.name.text);
          return undefined;
        })()
      : value(node.argumentExpression, scope);
    if (node.expression.kind === SK.SuperKeyword) {
      const propertyName = isPropertyAccessExpression(node) ? node.name.text : "";
      const keyCode: Code =
        key === undefined ? (state) => applyStatic2(TEXT_OK, state, getStr(propertyName)) : key;
      return defineCode(
        "Super",
        letIn(
          [
            defineOperator("env", [], apply("GetThisEnvironment", ["s", "ctx.lex"])),
            defineOperator("actualThis", [], apply("GetThisBinding", ["s", "env"])),
          ],
          ifThen(
            apply("IsAbrupt", ["actualThis"]),
            "actualThis",
            apply("SuperKeyThen", [
              "env",
              applyStatic1(TEXT_VAL, "actualThis"),
              getBool(strict),
              keyCode("actualThis.s", "ctx"),
            ]),
          ),
        ),
      );
    }
    const base = chainBase(node.expression, node.questionDotToken !== undefined, scope);
    if (isPropertyAccessExpression(node)) {
      return defineCode(
        "Member",
        checked(
          "r",
          base("s", "ctx"),
          applyStatic2(
            TEXT_OK,
            "r.s",
            apply("Reference", [
              applyStatic1(TEXT_VAL, "r"),
              getStr(node.name.text),
              getBool(strict),
              "Empty",
            ]),
          ),
        ),
      );
    }
    if (key === undefined)
      throw new TlaTypeScriptError("tla-ts can't compile this member access", node);
    return defineCode(
      "Member",
      checked(
        "r",
        base("s", "ctx"),
        apply("MemberKeyThen", [applyStatic1(TEXT_VAL, "r"), getBool(strict), key("r.s", "ctx")]),
      ),
    );
  };

  const argumentList = (args: readonly ts.Expression[], scope: Scope): Code => {
    if (args.length === 0) return (state) => applyStatic2(TEXT_OK, state, tuple([]));
    const steps: Step[] = [];
    let state = "s";
    const parts: (CodeNode[] | string)[] = [];
    const addValue = (item: CodeNode) => {
      const last = parts.at(-1);
      if (last === undefined || typeof last === "string") parts.push([item]);
      else last.push(item);
    };
    for (let index = 0; index < args.length; index++) {
      const argument = args[index];

      const name = `a${index + 1}`;
      if (isSpreadElement(argument)) {
        const spread = value(argument.expression, scope)(state, "ctx");
        steps.push(
          (rest) => checked(name, spread, rest),
          (rest) =>
            checked(
              `${name}i`,
              apply("GetIteratorSpread", [`${name}.s`, applyStatic1(TEXT_VAL, name)]),
              rest,
            ),
          (rest) =>
            checked(
              `${name}l`,
              apply("IteratorToList", [
                `${name}i.s`,
                applyStatic1(TEXT_VAL, `${name}i`),
                tuple([]),
              ]),
              rest,
            ),
        );
        parts.push(`${name}l`);
        state = `${name}l.s`;
        continue;
      }
      const code = value(argument, scope);
      const constant = getConstant(code);
      if (constant !== undefined) {
        addValue(constant);
        continue;
      }
      const evaluated = code(state, "ctx");
      steps.push((rest) => checked(name, evaluated, rest));
      addValue(applyStatic1(TEXT_VAL, name));
      state = `${name}.s`;
    }
    const getList = () =>
      parts
        .map((part) => (typeof part === "string" ? applyStatic1(TEXT_VAL, part) : tuple(part)))
        .reduce((left, right) => apply("\\o", [left, right]));
    if (steps.length === 0) return (current) => applyStatic2(TEXT_OK, current, getList());
    return defineCode("Arguments", chain(steps, applyStatic2(TEXT_OK, state, getList())));
  };

  const call = (node: ts.CallExpression, scope: Scope): Code => {
    const args = argumentList(node.arguments, scope);
    if (node.expression.kind === SK.SuperKeyword) {
      return defineCode(
        "SuperCall",
        letIn(
          [defineOperator("thisEnv", [], apply("GetThisEnvironment", ["s", "ctx.lex"]))],
          apply("SuperCallAt", [
            getCallSite(node),
            "thisEnv",
            dot(apply("O", ["s", dot(apply("E", ["s", "thisEnv"]), "fn")]), "proto"),
            dot(apply("E", ["s", "thisEnv"]), "newTarget"),
            args("s", "ctx"),
          ]),
        ),
      );
    }
    if (node.expression.kind === SK.ImportKeyword) {
      if (!hasHostFile) {
        throw new TlaTypeScriptError("tla-ts can't compile import() outside a module", node);
      }
      if (activeRecorder !== undefined) activeRecorder.usesDynamicImport = true;
      const specifier = value(node.arguments[0], scope);
      const options: Code =
        node.arguments.length > 1
          ? value(node.arguments[1], scope)
          : (state) => applyStatic2(TEXT_OK, state, "Undefined");
      return defineCode(
        "ImportCall",
        checked(
          "r",
          specifier("s", "ctx"),
          checked(
            "o",
            options("r.s", "ctx"),
            apply("HostImportCall", [
              "o.s",
              numeral(
                isEvalCode(node)
                  ? fileIds[files.length - 1]
                  : getFileId(currentSourceFile ?? node.getSourceFile()),
              ),
              applyStatic1(TEXT_VAL, "r"),
              applyStatic1(TEXT_VAL, "o"),
            ]),
          ),
        ),
      );
    }
    if (
      isMetaProperty(node.expression) &&
      node.expression.keywordToken === SK.ImportKeyword &&
      node.expression.name.text === "source"
    ) {
      const specifier = value(node.arguments[0], scope);
      return defineCode(
        "ImportSourceCall",
        checked(
          "r",
          specifier("s", "ctx"),
          apply("HostImportSourceCall", ["r.s", applyStatic1(TEXT_VAL, "r")]),
        ),
      );
    }
    const callee = isParenthesizedExpression(node.expression)
      ? node.expression.expression
      : node.expression;
    if (isDirectEval(node)) {
      const evaluated = apply("CalleeThen", [reference(callee, scope)("s", "ctx")]);
      const site = getCallSite(node);
      return defineCode(
        "Call",
        checked(
          "c",
          evaluated,
          letIn(
            [defineOperator("a", [], args("c.s", "ctx"))],
            ifThen(
              apply("IsDirectEval", ["a", dot(applyStatic1(TEXT_VAL, "c"), "f")]),
              apply("DirectEval", ["a", "ctx", getBool(scope.isStrict)]),
              getNamedCall(node.expression, "CallArgumentsAt", [
                site,
                dot(applyStatic1(TEXT_VAL, "c"), "f"),
                dot(applyStatic1(TEXT_VAL, "c"), "this"),
                "a",
              ]),
            ),
          ),
        ),
      );
    }
    const getShortCircuit = (calleeValue: CodeNode, rest: CodeNode) =>
      node.questionDotToken === undefined
        ? rest
        : ifThen(
            apply("IsNullish", [calleeValue]),
            apply("Abrupt", ["c.s", getCompletion("nullish", "Undefined", "Empty")]),
            rest,
          );
    if (
      isIdentifier(callee) &&
      !(currentFilePositions?.hasWith !== false && hasWithAround(node)) &&
      !isEvalCode(node)
    ) {
      const functionNode = value(callee, scope);
      const evaluated = functionNode("s", "ctx");
      const site = getCallSite(node);
      const list = args("c.s", "ctx");
      return defineCode(
        "Call",
        checked(
          "c",
          evaluated,
          getShortCircuit(
            applyStatic1(TEXT_VAL, "c"),
            getNamedCall(node.expression, "CallArgumentsAt", [
              site,
              applyStatic1(TEXT_VAL, "c"),
              "Undefined",
              list,
            ]),
          ),
        ),
      );
    }
    const base = reference(node.expression, scope);
    const evaluated = apply("CalleeThen", [base("s", "ctx")]);
    const site = getCallSite(node);
    const list = args("c.s", "ctx");
    return defineCode(
      "Call",
      checked(
        "c",
        evaluated,
        getShortCircuit(
          dot(applyStatic1(TEXT_VAL, "c"), "f"),
          getNamedCall(node.expression, "CallArgumentsAt", [
            site,
            dot(applyStatic1(TEXT_VAL, "c"), "f"),
            dot(applyStatic1(TEXT_VAL, "c"), "this"),
            list,
          ]),
        ),
      ),
    );
  };

  const named = (node: ts.Expression, scope: Scope, name: Operand): Code => {
    if (isParenthesizedExpression(node)) return named(node.expression, scope, name);
    if (!isAnonymousFunction(node)) return value(node, scope);
    const make = isClassExpression(node)
      ? classDefinition(node, undefined)
      : functionExpression(node, scope);
    return (state, context) => make(state, context, name);
  };

  const initialized = (
    initializer: ts.Expression | undefined,
    target: ts.Node,
    scope: Scope,
    result: string,
  ): Operand => {
    if (initializer === undefined) return result;
    const code = isIdentifier(target)
      ? named(initializer, scope, getStr(target.text))
      : value(initializer, scope);
    return ifThen(
      apply("=", [applyStatic1(TEXT_VAL, result), "Undefined"]),
      code(`${result}.s`, "ctx"),
      result,
    );
  };

  const binding = (name: ts.BindingName, scope: Scope): BindingCode => {
    const strict = scope.isStrict;
    if (isIdentifier(name)) {
      words.add(name.text);
      const slot = scope.locals?.slots.get(name);
      return slot === undefined
        ? (state, context, bound, environment) =>
            apply("InitializeBoundName", [
              state,
              context,
              codeUnits(name.text),
              bound,
              environment,
              getBool(strict),
            ])
        : (state, _context, bound) => apply("LocalInitialize", [state, numeral(slot), bound]);
    }
    const steps: Step[] = [];
    let last: Operand;
    if (isObjectBindingPattern(name)) {
      steps.push((rest) => checked("c", apply("RequireObjectCoercible", ["s", "value"]), rest));
      let state = "c.s";
      const keys: CodeNode[] = [];
      for (const [index, element] of name.elements.entries()) {
        const id = index + 1;
        const push = (result: string, step: Operand) => {
          steps.push((rest) => checked(result, step, rest));
          state = `${result}.s`;
        };
        if (element.dotDotDotToken !== undefined) {
          const units = getBoundNames(element.name)[0];
          push(
            `l${id}`,
            apply("ResolveBindingIn", [state, "ctx", codeUnits(units), "env", getBool(strict)]),
          );
          const objectState = state;
          steps.push(
            letStep([
              `o${id}`,
              apply("OrdinaryObjectCreate", [
                objectState,
                apply("Intrinsic", [objectState, string("ObjectPrototype")]),
              ]),
            ]),
          );
          push(
            `r${id}`,
            apply("CopyDataProperties", [
              `o${id}.s`,
              applyStatic1(TEXT_VAL, `o${id}`),
              "value",
              tuple([...keys]),
            ]),
          );
          push(
            `b${id}`,
            apply("BindReference", [
              state,
              applyStatic1(TEXT_VAL, `l${id}`),
              applyStatic1(TEXT_VAL, `o${id}`),
              "env",
            ]),
          );
          continue;
        }
        const key: Code =
          element.propertyName === undefined
            ? (current) => applyStatic2(TEXT_OK, current, getStr(getBoundNames(element.name)[0]))
            : propertyKey(element.propertyName, scope);
        push(`k${id}`, key(state, "ctx"));
        keys.push(applyStatic1(TEXT_VAL, `k${id}`));
        if (isIdentifier(element.name)) {
          words.add(element.name.text);
          push(
            `l${id}`,
            apply("ResolveBindingIn", [
              state,
              "ctx",
              codeUnits(element.name.text),
              "env",
              getBool(strict),
            ]),
          );
          push(
            `v${id}`,
            apply("GetValueProperty", [state, "value", applyStatic1(TEXT_VAL, `k${id}`)]),
          );
          push(`w${id}`, initialized(element.initializer, element.name, scope, `v${id}`));
          push(
            `b${id}`,
            apply("BindReference", [
              state,
              applyStatic1(TEXT_VAL, `l${id}`),
              applyStatic1(TEXT_VAL, `w${id}`),
              "env",
            ]),
          );
          continue;
        }
        const nested = binding(element.name, scope);
        push(
          `v${id}`,
          apply("GetValueProperty", [state, "value", applyStatic1(TEXT_VAL, `k${id}`)]),
        );
        push(`w${id}`, initialized(element.initializer, element.name, scope, `v${id}`));
        push(`b${id}`, nested(state, "ctx", applyStatic1(TEXT_VAL, `w${id}`), "env"));
      }
      last = applyStatic2(TEXT_OK, state, "Empty");
    } else {
      steps.push(
        (rest) => checked("it", apply("GetIterator", ["s", "value", string("sync")]), rest),
        letStep([
          "e0",
          recordOf([
            ["s", "it.s"],
            ["c", apply("NormalCompletion", ["Empty"])],
            ["it", applyStatic1(TEXT_VAL, "it")],
          ]),
        ]),
      );
      let previous = "e0";
      for (const [index, element] of name.elements.entries()) {
        const id = index + 1;
        const withIt = (result: Operand, iteratorRecord: Operand) =>
          apply("WithIt", [result, iteratorRecord]);
        const step = ((): CodeNode => {
          if (isOmittedExpression(element)) {
            return checked(
              `n${id}`,
              apply("IteratorNextForBinding", [`${previous}.s`, `${previous}.it`]),
              withIt(applyStatic2(TEXT_OK, `n${id}.s`, "Empty"), `n${id}.it`),
            );
          }
          if (element.dotDotDotToken !== undefined) {
            const collect = (current: string, rest: CodeNode) =>
              letIn(
                [
                  defineOperator(
                    `a${id}`,
                    [],
                    apply("ArrayCreate", [
                      current,
                      numeral(0),
                      apply("Intrinsic", [current, string("ArrayPrototype")]),
                    ]),
                  ),
                  defineOperator(
                    `rest${id}`,
                    [],
                    apply("CollectRest", [
                      `a${id}.s`,
                      applyStatic1(TEXT_VAL, `a${id}`),
                      `${previous}.it`,
                      numeral(0),
                    ]),
                  ),
                ],
                ifThen(apply("IsAbrupt", [`rest${id}`]), `rest${id}`, rest),
              );
            if (isIdentifier(element.name)) {
              return checked(
                `l${id}`,
                apply("ResolveBindingIn", [
                  `${previous}.s`,
                  "ctx",
                  codeUnits(element.name.text),
                  "env",
                  getBool(strict),
                ]),
                collect(
                  `l${id}.s`,
                  withIt(
                    apply("BindReference", [
                      `rest${id}.s`,
                      applyStatic1(TEXT_VAL, `l${id}`),
                      applyStatic1(TEXT_VAL, `a${id}`),
                      "env",
                    ]),
                    `rest${id}.it`,
                  ),
                ),
                withIt(`l${id}`, `${previous}.it`),
              );
            }
            return collect(
              `${previous}.s`,
              withIt(
                binding(element.name, scope)(
                  `rest${id}.s`,
                  "ctx",
                  applyStatic1(TEXT_VAL, `a${id}`),
                  "env",
                ),
                `rest${id}.it`,
              ),
            );
          }
          if (isIdentifier(element.name)) {
            words.add(element.name.text);
            const resolved = apply("ResolveBindingIn", [
              `${previous}.s`,
              "ctx",
              codeUnits(element.name.text),
              "env",
              getBool(strict),
            ]);
            const next = apply("IteratorNextForBinding", [`l${id}.s`, `${previous}.it`]);
            const bound = initialized(element.initializer, element.name, scope, `n${id}`);
            return checked(
              `l${id}`,
              resolved,
              checked(
                `n${id}`,
                next,
                apply("IteratorBindThen", [
                  applyStatic1(TEXT_VAL, `l${id}`),
                  "env",
                  `n${id}.it`,
                  bound,
                ]),
              ),
              withIt(`l${id}`, `${previous}.it`),
            );
          }
          const next = apply("IteratorNextForBinding", [`${previous}.s`, `${previous}.it`]);
          const bound = initialized(element.initializer, element.name, scope, `n${id}`);
          const nested = binding(element.name, scope)(
            `w${id}.s`,
            "ctx",
            applyStatic1(TEXT_VAL, `w${id}`),
            "env",
          );
          return checked(
            `n${id}`,
            next,
            checked(`w${id}`, bound, withIt(nested, `n${id}.it`), withIt(`w${id}`, `n${id}.it`)),
          );
        })();
        steps.push((rest) => checked(`e${id}`, step, rest, apply("IteratorEndThen", [`e${id}`])));
        previous = `e${id}`;
      }
      last = apply("IteratorEndThen", [previous]);
    }
    const operator = define("Pattern", ["s", "ctx", "value", "env"], chain(steps, last));
    return (state, context, bound, environment) =>
      apply(operator, [state, context, bound, environment]);
  };

  const getTarget = (node: ts.Expression) => {
    const assignment =
      isBinaryExpression(node) && node.operatorToken.kind === SK.EqualsToken ? node : undefined;
    const target = assignment === undefined ? node : assignment.left;
    const inner = isParenthesizedExpression(target) ? target.expression : target;
    return {
      target,
      initializer: assignment?.right,
      pattern:
        isObjectLiteralExpression(inner) || isArrayLiteralExpression(inner) ? inner : undefined,
      inner,
    };
  };

  const destructuring = (
    node: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
    scope: Scope,
  ): PatternCode => {
    const strict = scope.isStrict;
    const evaluateTarget = (target: ReturnType<typeof getTarget>): Code =>
      target.pattern !== undefined
        ? (current) => applyStatic2(TEXT_OK, current, "Empty")
        : reference(target.target, scope);
    const assign = (
      target: ReturnType<typeof getTarget>,
      state: string,
      innerRef: Operand,
      assigned: Operand,
    ) =>
      target.pattern !== undefined
        ? destructuring(target.pattern, scope)(state, "ctx", assigned)
        : apply("PutValue", [state, innerRef, assigned]);
    const steps: Step[] = [];
    let last: Operand;
    if (isObjectLiteralExpression(node)) {
      steps.push((rest) => checked("c", apply("RequireObjectCoercible", ["s", "value"]), rest));
      let state = "c.s";
      const keys: CodeNode[] = [];
      for (const [index, property] of node.properties.entries()) {
        const id = index + 1;
        const push = (result: string, step: Operand) => {
          steps.push((rest) => checked(result, step, rest));
          state = `${result}.s`;
        };
        if (isShorthandPropertyAssignment(property)) {
          const name = property.name.text;
          words.add(name);
          push(`l${id}`, apply("ResolveBinding", [state, "ctx", codeUnits(name), getBool(strict)]));
          push(`v${id}`, apply("GetValueProperty", [state, "value", getStr(name)]));
          push(
            `p${id}`,
            applyStatic2(
              TEXT_PUT_VALUE_THEN,
              applyStatic1(TEXT_VAL, `l${id}`),
              initialized(property.objectAssignmentInitializer, property.name, scope, `v${id}`),
            ),
          );
          keys.push(getStr(name));
          continue;
        }
        if (isSpreadAssignment(property)) {
          const target = getTarget(property.expression);
          push(`r${id}`, evaluateTarget(target)(state, "ctx"));
          const objectState = state;
          steps.push(
            letStep([
              `o${id}`,
              apply("OrdinaryObjectCreate", [
                objectState,
                apply("Intrinsic", [objectState, string("ObjectPrototype")]),
              ]),
            ]),
          );
          push(
            `y${id}`,
            apply("CopyDataProperties", [
              `o${id}.s`,
              applyStatic1(TEXT_VAL, `o${id}`),
              "value",
              tuple([...keys]),
            ]),
          );
          push(
            `p${id}`,
            apply("PutValue", [
              state,
              applyStatic1(TEXT_VAL, `r${id}`),
              applyStatic1(TEXT_VAL, `o${id}`),
            ]),
          );
          continue;
        }
        if (!isPropertyAssignment(property)) {
          throw new TlaTypeScriptError(
            "tla-ts can't compile this destructuring target to JS.tla yet",
            property,
          );
        }
        push(`k${id}`, propertyKey(property.name, scope)(state, "ctx"));
        keys.push(applyStatic1(TEXT_VAL, `k${id}`));
        const target = getTarget(property.initializer);
        push(`r${id}`, evaluateTarget(target)(state, "ctx"));
        push(
          `v${id}`,
          apply("GetValueProperty", [state, "value", applyStatic1(TEXT_VAL, `k${id}`)]),
        );
        push(`w${id}`, initialized(target.initializer, target.inner, scope, `v${id}`));
        push(
          `p${id}`,
          assign(target, state, applyStatic1(TEXT_VAL, `r${id}`), applyStatic1(TEXT_VAL, `w${id}`)),
        );
      }
      last = applyStatic2(TEXT_OK, state, "Empty");
    } else {
      steps.push(
        (rest) => checked("it", apply("GetIterator", ["s", "value", string("sync")]), rest),
        letStep([
          "e0",
          recordOf([
            ["s", "it.s"],
            ["c", apply("NormalCompletion", ["Empty"])],
            ["it", applyStatic1(TEXT_VAL, "it")],
          ]),
        ]),
      );
      let previous = "e0";
      for (const [index, element] of node.elements.entries()) {
        const id = index + 1;
        const withIt = (result: Operand, iteratorRecord: Operand) =>
          apply("WithIt", [result, iteratorRecord]);
        const step = ((): CodeNode => {
          if (isOmittedExpression(element)) {
            return checked(
              `n${id}`,
              apply("IteratorNextForBinding", [`${previous}.s`, `${previous}.it`]),
              withIt(applyStatic2(TEXT_OK, `n${id}.s`, "Empty"), `n${id}.it`),
            );
          }
          if (isSpreadElement(element)) {
            const target = getTarget(element.expression);
            const evaluated = evaluateTarget(target)(`${previous}.s`, "ctx");
            const assigned = assign(
              target,
              `rest${id}.s`,
              applyStatic1(TEXT_VAL, `r${id}`),
              applyStatic1(TEXT_VAL, `a${id}`),
            );
            return checked(
              `r${id}`,
              evaluated,
              letIn(
                [
                  defineOperator(
                    `a${id}`,
                    [],
                    apply("ArrayCreate", [
                      `r${id}.s`,
                      numeral(0),
                      apply("Intrinsic", [`r${id}.s`, string("ArrayPrototype")]),
                    ]),
                  ),
                  defineOperator(
                    `rest${id}`,
                    [],
                    apply("CollectRest", [
                      `a${id}.s`,
                      applyStatic1(TEXT_VAL, `a${id}`),
                      `${previous}.it`,
                      numeral(0),
                    ]),
                  ),
                ],
                ifThen(
                  apply("IsAbrupt", [`rest${id}`]),
                  `rest${id}`,
                  withIt(assigned, `rest${id}.it`),
                ),
              ),
              withIt(`r${id}`, `${previous}.it`),
            );
          }
          const target = getTarget(element);
          const evaluated = evaluateTarget(target)(`${previous}.s`, "ctx");
          const bound = initialized(target.initializer, target.inner, scope, `n${id}`);
          const assigned = assign(
            target,
            `w${id}.s`,
            applyStatic1(TEXT_VAL, `r${id}`),
            applyStatic1(TEXT_VAL, `w${id}`),
          );
          return checked(
            `r${id}`,
            evaluated,
            checked(
              `n${id}`,
              apply("IteratorNextForBinding", [`r${id}.s`, `${previous}.it`]),
              checked(
                `w${id}`,
                bound,
                withIt(assigned, `n${id}.it`),
                withIt(`w${id}`, `n${id}.it`),
              ),
            ),
            withIt(`r${id}`, `${previous}.it`),
          );
        })();
        steps.push((rest) => checked(`e${id}`, step, rest, apply("IteratorEndThen", [`e${id}`])));
        previous = `e${id}`;
      }
      last = apply("IteratorEndThen", [previous]);
    }
    const operator = define("Destructure", ["s", "ctx", "value"], chain(steps, last));
    return (state, context, assigned) => apply(operator, [state, context, assigned]);
  };

  const value = (node: ts.Expression, scope: Scope): Code => {
    switch (node.kind) {
      case SK.Identifier: {
        const idNode = node as ts.Identifier;
        reference(idNode, scope);
        const slot = scope.locals?.slots.get(idNode);
        return slot === undefined
          ? (state, context) =>
              apply("IdentifierValue", [
                state,
                getLex(context),
                codeUnits(idNode.text),
                getBool(scope.isStrict),
                getIdentifierPosition(idNode),
              ])
          : (state) => applyStatic3(TEXT_LOCAL_VALUE, state, numeral(slot), codeUnits(idNode.text));
      }
      case SK.PropertyAccessExpression: {
        const propNode = node as ts.PropertyAccessExpression;
        if (
          isProcessNode &&
          propNode.expression.kind === SK.PropertyAccessExpression &&
          (propNode.expression as ts.PropertyAccessExpression).name.text === "env" &&
          (propNode.expression as ts.PropertyAccessExpression).expression.kind === SK.Identifier &&
          ((propNode.expression as ts.PropertyAccessExpression).expression as ts.Identifier)
            .text === "process"
        ) {
          const envName = propNode.name.text;
          const variable = getEnvironmentVariable(envName);
          activeRecorder?.recordEnv(envName, variable);
          return (state) =>
            applyStatic2(TEXT_OK, state, variable === undefined ? "Undefined" : getStr(variable));
        }
        if (argumentCounts.has(propNode)) return value(propNode.expression, scope);
        if (
          propNode.name.kind !== SK.PrivateIdentifier &&
          propNode.expression.kind !== SK.SuperKeyword
        ) {
          words.add(propNode.name.text);
          const base = chainBase(
            propNode.expression,
            propNode.questionDotToken !== undefined,
            scope,
          );
          const memberValue = define(
            "MemberValue",
            ["s", "ctx", "pos"],
            checked(
              "r",
              base("s", "ctx"),
              apply("PropertyValue", [
                "r.s",
                applyStatic1(TEXT_VAL, "r"),
                getStr(propNode.name.text),
                "pos",
              ]),
            ),
          );
          return chainRoot(propNode, (state, context) =>
            apply(memberValue, [
              state,
              context,
              getPosition(propNode.name, propNode.name.getStart(currentSourceFile)),
            ]),
          );
        }
        const referenced = reference(propNode, scope);
        return (state, context) => applyStatic1(TEXT_GET_VALUE_THEN, referenced(state, context));
      }
      case SK.BinaryExpression:
        return binary(node as ts.BinaryExpression, scope);
      case SK.CallExpression:
      case SK.ElementAccessExpression: {
        const referenced = reference(node, scope);
        return (state, context) => applyStatic1(TEXT_GET_VALUE_THEN, referenced(state, context));
      }
      case SK.NumericLiteral: {
        const numNode = node as ts.NumericLiteral;
        return (state) =>
          applyStatic2(TEXT_OK, state, apply("Num", [getNumber(Number(numNode.text))]));
      }
      case SK.StringLiteral:
      case SK.NoSubstitutionTemplateLiteral: {
        const strNode = node as ts.StringLiteralLike;
        words.add(strNode.text);
        return (state) => applyStatic2(TEXT_OK, state, getStr(strNode.text));
      }
      case SK.NullKeyword:
        return (state) => applyStatic2(TEXT_OK, state, "Null");
      case SK.TrueKeyword:
        return (state) => applyStatic2(TEXT_OK, state, "True");
      case SK.FalseKeyword:
        return (state) => applyStatic2(TEXT_OK, state, "False");
      case SK.ParenthesizedExpression:
        return value((node as ts.ParenthesizedExpression).expression, scope);
      case SK.ConditionalExpression: {
        const condNode = node as ts.ConditionalExpression;
        const test = value(condNode.condition, scope);
        const whenTrue = value(condNode.whenTrue, scope);
        const whenFalse = value(condNode.whenFalse, scope);
        const tested = test("s", "ctx");
        const trueValue = whenTrue("r.s", "ctx");
        const falseValue = whenFalse("r.s", "ctx");
        return defineCode(
          "Conditional",
          checked(
            "r",
            tested,
            ifThen(apply("ToBooleanValue", [applyStatic1(TEXT_VAL, "r")]), trueValue, falseValue),
          ),
        );
      }
      case SK.PrefixUnaryExpression:
      case SK.PostfixUnaryExpression: {
        const unaryNode = node as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression;
        const operator = unaryNode.operator;
        if (operator === SK.PlusPlusToken || operator === SK.MinusMinusToken) {
          const target = reference(unaryNode.operand, scope);
          return defineCode(
            "Update",
            apply("UpdateValueThen", [
              getBool(operator === SK.PlusPlusToken),
              getBool(node.kind === SK.PostfixUnaryExpression),
              target("s", "ctx"),
            ]),
          );
        }
        const name =
          operator === SK.ExclamationToken
            ? "!"
            : operator === SK.MinusToken
              ? "-"
              : operator === SK.PlusToken
                ? "+"
                : "~";
        const operand = value(unaryNode.operand, scope);
        return defineCode("Unary", apply("UnaryThen", [string(name), operand("s", "ctx")]));
      }
      case SK.ObjectLiteralExpression:
        return objectLiteral(node as ts.ObjectLiteralExpression, scope);
      case SK.ArrayLiteralExpression:
        return arrayLiteral(node as ts.ArrayLiteralExpression, scope);
      case SK.FunctionExpression:
      case SK.ArrowFunction: {
        const make = functionExpression(node as ts.FunctionExpression | ts.ArrowFunction, scope);
        return (state, context) => make(state, context, "EmptyStr");
      }
      case SK.NewExpression: {
        const newNode = node as ts.NewExpression;
        const callee = value(newNode.expression, scope);
        const args = argumentList(newNode.arguments ?? [], scope);
        const evaluated = callee("s", "ctx");
        const site = getCallSite(newNode);
        const list = args("r.s", "ctx");
        return defineCode(
          "New",
          checked(
            "r",
            evaluated,
            getNamedCall(newNode.expression, "NewArgumentsAt", [
              site,
              applyStatic1(TEXT_VAL, "r"),
              list,
            ]),
          ),
        );
      }
      case SK.ThisKeyword:
        return (state, context) => apply("ResolveThisBinding", [state, context]);
      case SK.TypeOfExpression: {
        const operand = reference((node as ts.TypeOfExpression).expression, scope);
        return defineCode("Typeof", apply("TypeofThen", [operand("s", "ctx")]));
      }
      case SK.VoidExpression: {
        const operand = value((node as ts.VoidExpression).expression, scope);
        return defineCode("Void", apply("UnaryThen", [string("void"), operand("s", "ctx")]));
      }
      case SK.DeleteExpression: {
        const operand = reference((node as ts.DeleteExpression).expression, scope);
        return defineCode("Delete", apply("DeleteThen", [operand("s", "ctx")]));
      }
      case SK.TemplateExpression:
        return template(node as ts.TemplateExpression, scope);
      case SK.ClassExpression: {
        const classNode = node as ts.ClassExpression;
        const make = classDefinition(classNode, classNode.name?.text);
        return (state, context) => make(state, context, "EmptyStr");
      }
      case SK.BigIntLiteral: {
        const big = BigInt((node as ts.BigIntLiteral).text.slice(0, -1).replaceAll("_", ""));
        return (state) =>
          applyStatic2(
            TEXT_OK,
            state,
            apply("BigInt", [
              recordOf([
                ["neg", "FALSE"],
                ["mag", getLimbs(big)],
              ]),
            ]),
          );
      }
      case SK.MetaProperty: {
        const metaNode = node as ts.MetaProperty;
        if (metaNode.keywordToken === SK.NewKeyword)
          return (state, context) =>
            applyStatic2(TEXT_OK, state, apply("GetNewTarget", [state, context]));
        if (
          files[
            (currentSourceFile !== undefined
              ? currentSourceFileNumber || 1
              : (fileNumbers.get(node.getSourceFile()) ?? 1)) - 1
          ].kind !== "module"
        ) {
          throw new TlaTypeScriptError("tla-ts can't compile import.meta outside a module", node);
        }
        return (state, context) => apply("EvaluateImportMeta", [state, context, "Empty"]);
      }
      case SK.SpreadElement:
        throw new TlaTypeScriptError("tla-ts can't compile a spread here", node);
      case SK.YieldExpression: {
        const yieldNode = node as ts.YieldExpression;
        const operand =
          yieldNode.expression === undefined ? undefined : value(yieldNode.expression, scope);
        return defineCode(
          "Yield",
          apply(yieldNode.asteriskToken === undefined ? "YieldThen" : "YieldStarThen", [
            "ctx",
            operand === undefined ? applyStatic2(TEXT_OK, "s", "Undefined") : operand("s", "ctx"),
          ]),
        );
      }
      case SK.AwaitExpression:
        return defineCode(
          "Await",
          apply("AwaitThen", [value((node as ts.AwaitExpression).expression, scope)("s", "ctx")]),
        );
      case SK.TaggedTemplateExpression:
        return taggedTemplate(node as ts.TaggedTemplateExpression, scope);
      case SK.RegularExpressionLiteral: {
        const text = (node as ts.RegularExpressionLiteral).text;
        const end = text.lastIndexOf("/");
        words.add("RegExp");
        return (state) =>
          apply("RegExpCreate", [state, getStr(text.slice(1, end)), getStr(text.slice(end + 1))]);
      }
      default:
        throw new TlaTypeScriptError(
          `tla-ts can't compile ${ts.SyntaxKind[node.kind]} to JS.tla yet`,
          node,
        );
    }
  };

  const binary = (node: ts.BinaryExpression, scope: Scope): Code => {
    const operator = node.operatorToken.kind;
    if (
      operator === SK.EqualsToken ||
      COMPOUND_OPERATORS.has(operator) ||
      (LOGICAL_TESTS.has(operator) && operator >= SK.FirstAssignment)
    ) {
      return assignment(node, scope);
    }
    if (isPrivateIdentifier(node.left)) {
      const right = value(node.right, scope);
      const name = node.left;
      return defineCode(
        "PrivateIn",
        checked(
          "r",
          right("s", "ctx"),
          ifThen(
            apply("~", [apply("IsObject", [applyStatic1(TEXT_VAL, "r")])]),
            apply("InOperatorError", ["r.s", codeUnits(name.text), applyStatic1(TEXT_VAL, "r")]),
            applyStatic2(
              TEXT_OK,
              "r.s",
              apply("Bool", [
                apply("#", [
                  apply("PrivateElementFind", [
                    "r.s",
                    applyStatic1(TEXT_VAL, "r"),
                    getPrivateName(name, "r.s", "ctx"),
                  ]),
                  "Empty",
                ]),
              ]),
            ),
          ),
        ),
      );
    }
    const left = value(node.left, scope);
    const right = value(node.right, scope);
    const test = LOGICAL_TESTS.get(operator);
    if (test !== undefined) {
      const evaluated = left("s", "ctx");
      return defineCode(
        "Logical",
        checked(
          "r",
          evaluated,
          ifThen(test(applyStatic1(TEXT_VAL, "r")), "r", right("r.s", "ctx")),
        ),
      );
    }
    if (operator === SK.CommaToken) {
      const evaluated = left("s", "ctx");
      return defineCode("Comma", checked("r", evaluated, right("r.s", "ctx")));
    }
    const arithmetic = BINARY_OPERATORS.get(operator);
    const relational = RELATIONAL_OPERATORS.get(operator);
    const equality = EQUALITY_OPERATORS.get(operator);
    const then =
      arithmetic !== undefined
        ? ["BinaryRightThen", arithmetic]
        : relational !== undefined
          ? ["RelationalRightThen", relational]
          : equality !== undefined
            ? ["EqualityRightThen", equality]
            : undefined;
    if (then === undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't compile the operator ${node.operatorToken.getText()} to JS.tla yet`,
        node,
      );
    }
    const evaluated = left("s", "ctx");
    return defineCode(
      "Binary",
      checked(
        "r",
        evaluated,
        apply(then[0], [applyStatic1(TEXT_VAL, "r"), string(then[1]), right("r.s", "ctx")]),
      ),
    );
  };

  const assignment = (node: ts.BinaryExpression, scope: Scope): Code => {
    const operator = node.operatorToken.kind;
    const target = node.left;
    if (
      operator === SK.EqualsToken &&
      (isObjectLiteralExpression(target) || isArrayLiteralExpression(target))
    ) {
      const pattern = destructuring(target, scope);
      const evaluated = value(node.right, scope)("s", "ctx");
      return defineCode(
        "Assign",
        checked(
          "r",
          evaluated,
          apply("ResultThen", [
            applyStatic1(TEXT_VAL, "r"),
            pattern("r.s", "ctx", applyStatic1(TEXT_VAL, "r")),
          ]),
        ),
      );
    }
    const left = reference(target, scope);
    const assigned =
      isIdentifier(target) && isAnonymousFunctionDefinition(node.right)
        ? named(node.right, scope, getStr(target.text))
        : value(node.right, scope);
    const evaluated = left("s", "ctx");
    const head = (rest: CodeNode) =>
      checked(
        "t",
        evaluated,
        ifThen(
          apply("#", [dot(applyStatic1(TEXT_VAL, "t"), "type"), string("reference")]),
          apply("ThrowError", ["t.s", string("ReferenceError")]),
          rest,
        ),
      );
    if (operator === SK.EqualsToken) {
      return defineCode(
        "Assign",
        head(
          applyStatic2(TEXT_PUT_VALUE_THEN, applyStatic1(TEXT_VAL, "t"), assigned("t.s", "ctx")),
        ),
      );
    }
    // GetValue and PutValue each convert the key, as V8 does (§13.15.2).
    const old = (rest: CodeNode) =>
      checked("old", apply("GetValue", ["t.s", applyStatic1(TEXT_VAL, "t")]), rest);
    const test = LOGICAL_TESTS.get(operator);
    if (test !== undefined) {
      return defineCode(
        "Assign",
        head(
          old(
            ifThen(
              test(applyStatic1(TEXT_VAL, "old")),
              "old",
              applyStatic2(
                TEXT_PUT_VALUE_THEN,
                applyStatic1(TEXT_VAL, "t"),
                assigned("old.s", "ctx"),
              ),
            ),
          ),
        ),
      );
    }
    const right = value(node.right, scope);
    return defineCode(
      "Assign",
      head(
        old(
          apply("CompoundThen", [
            applyStatic1(TEXT_VAL, "t"),
            applyStatic1(TEXT_VAL, "old"),
            string(COMPOUND_OPERATORS.get(operator) ?? ""),
            right("old.s", "ctx"),
          ]),
        ),
      ),
    );
  };

  const taggedTemplate = (node: ts.TaggedTemplateExpression, scope: Scope): Code => {
    const tag = reference(node.tag, scope);
    const template = node.template;
    const parts = isNoSubstitutionTemplateLiteral(template)
      ? [template]
      : [template.head, ...template.templateSpans.map((span) => span.literal)];
    const cooked = parts.map((part) => {
      const flags: unknown = Reflect.get(part, "templateFlags");
      return typeof flags === "number" && (flags & 2048) !== 0 ? ref("None") : codeUnits(part.text);
    });
    const raw = parts.map((part) => {
      const text = part.getText();
      const end = text.endsWith("${") ? text.length - 2 : text.length - 1;
      return codeUnits(text.slice(1, end).replace(/\r\n?/g, "\n"));
    });
    templateCounts[currentFile] += 1;
    templates.push({
      id: templates.length + 1,
      file: currentFile,
      number: templateCounts[currentFile],
    });
    const site = templates[templates.length - 1];
    const args = argumentList(
      isNoSubstitutionTemplateLiteral(template)
        ? []
        : template.templateSpans.map((span) => span.expression),
      scope,
    );
    const evaluated = tag("s", "ctx");
    const list = args("object.s", "ctx");
    return defineCode(
      "Tagged",
      chain(
        [
          (rest) => checked("r", evaluated, rest),
          (rest) => checked("f", apply("GetValue", ["r.s", applyStatic1(TEXT_VAL, "r")]), rest),
          letStep([
            "object",
            apply("GetTemplateObject", [
              "f.s",
              tuple([
                isEvalCode(node) ? apply("TemplateParse", ["f.s", "ctx.lex"]) : numeral(0),
                getBasedNumber("Template", site.file, site.id, site.number),
              ]),
              recordOf([
                ["TemplateCookedList", tuple(cooked)],
                ["TemplateRawList", tuple(raw)],
              ]),
            ]),
          ]),
          (rest) => checked("a", list, rest),
        ],
        apply("CallArgumentsAt", [
          getCallSite(node),
          applyStatic1(TEXT_VAL, "f"),
          apply("CallThisValue", ["object.s", applyStatic1(TEXT_VAL, "r")]),
          applyStatic2(
            TEXT_OK,
            "a.s",
            apply("\\o", [tuple([applyStatic1(TEXT_VAL, "object")]), applyStatic1(TEXT_VAL, "a")]),
          ),
        ]),
      ),
    );
  };

  const template = (node: ts.TemplateExpression, scope: Scope): Code => {
    const steps: Step[] = [];
    let state = "s";
    let text = codeUnits(node.head.text);
    for (const [index, span] of node.templateSpans.entries()) {
      const name = `t${index + 1}`;
      const evaluated = value(span.expression, scope)(state, "ctx");
      steps.push(
        (rest) => checked(`${name}v`, evaluated, rest),
        (rest) =>
          checked(name, apply("ToStr", [`${name}v.s`, applyStatic1(TEXT_VAL, `${name}v`)]), rest),
      );
      text = apply("\\o", [
        apply("\\o", [text, dot(applyStatic1(TEXT_VAL, name), "value")]),
        codeUnits(span.literal.text),
      ]);
      state = `${name}.s`;
    }
    return defineCode("Template", chain(steps, applyStatic2(TEXT_OK, state, apply("Str", [text]))));
  };

  const arrayLiteral = (node: ts.ArrayLiteralExpression, scope: Scope): Code =>
    defineCode(
      "Array",
      letIn(
        [
          defineOperator(
            "a",
            [],
            apply("ArrayCreate", [
              "s",
              numeral(0),
              apply("Intrinsic", ["s", string("ArrayPrototype")]),
            ]),
          ),
        ],
        onLine(
          apply("ArrayLiteralThen", [
            applyStatic1(TEXT_VAL, "a"),
            arrayElements(node.elements, scope, 0)("a.s", applyStatic1(TEXT_VAL, "a"), numeral(0)),
          ]),
          2,
        ),
      ),
    );

  const arrayElements = (
    elements: readonly ts.Expression[],
    scope: Scope,
    start: number | undefined,
  ): ElementsCode => {
    if (elements.length > 64) {
      const middle = Math.ceil(elements.length / 2);
      const first = arrayElements(elements.slice(0, middle), scope, start);
      const rest = arrayElements(
        elements.slice(middle),
        scope,
        start === undefined || elements.slice(0, middle).some(isSpreadElement)
          ? undefined
          : start + middle,
      );
      const name = define(
        "Elements",
        ["s", "ctx", "array", "i"],
        checked("q", first("s", "array", "i"), rest("q.s", "array", applyStatic1(TEXT_VAL, "q"))),
      );
      return (state, array, index) => apply(name, [state, "ctx", array, index]);
    }
    return (initialState, array, initialIndex) => {
      const steps: Step[] = [];
      let state = initialState;
      let staticIndex = start;
      let index: Operand = start === undefined ? initialIndex : numeral(start);
      const getNext = (before: Operand) =>
        staticIndex === undefined ? apply("+", [before, numeral(1)]) : numeral(staticIndex + 1);
      for (let position = 0; position < elements.length; position++) {
        const element = elements[position];

        const name = `e${position + 1}`;
        if (isOmittedExpression(element)) {
          index = getNext(index);
          staticIndex = staticIndex === undefined ? undefined : staticIndex + 1;
          continue;
        }
        if (isSpreadElement(element)) {
          const evaluated = value(element.expression, scope)(state, "ctx");
          const printed = getPrintedText(element.expression);
          const spreadIndex = index;
          steps.push(
            (rest) => checked(name, evaluated, rest),
            (rest) =>
              checked(
                `${name}i`,
                printed === undefined
                  ? apply("GetIterator", [
                      `${name}.s`,
                      applyStatic1(TEXT_VAL, name),
                      string("sync"),
                    ])
                  : apply("GetIteratorNamed", [
                      `${name}.s`,
                      applyStatic1(TEXT_VAL, name),
                      codeUnits(printed),
                    ]),
                rest,
              ),
            (rest) =>
              checked(
                `${name}p`,
                apply("SpreadIntoArray", [
                  `${name}i.s`,
                  array,
                  applyStatic1(TEXT_VAL, `${name}i`),
                  spreadIndex,
                ]),
                rest,
              ),
          );
          state = `${name}p.s`;
          index = applyStatic1(TEXT_VAL, `${name}p`);
          staticIndex = undefined;
          continue;
        }
        const key =
          staticIndex === undefined
            ? apply("Str", [apply("NumToString", [apply("NumFromInt", [index])])])
            : getStr(String(staticIndex));
        const evaluated = value(element, scope)(state, "ctx");
        steps.push((rest) =>
          checked(name, apply("ArrayElementResult", [array, key, evaluated]), rest),
        );
        state = `${name}.s`;
        index = getNext(index);
        staticIndex = staticIndex === undefined ? undefined : staticIndex + 1;
      }
      return chain(steps, applyStatic2(TEXT_OK, state, index));
    };
  };

  const objectLiteral = (node: ts.ObjectLiteralExpression, scope: Scope): Code => {
    const steps: Step[] = [
      letStep([
        "o",
        apply("OrdinaryObjectCreate", ["s", apply("Intrinsic", ["s", string("ObjectPrototype")])]),
      ]),
    ];
    let state = "o.s";
    for (const [position, property] of node.properties.entries()) {
      const name = `p${position + 1}`;
      const push = (result: CodeNode) => {
        steps.push((rest) => checked(name, result, rest));
        state = `${name}.s`;
      };
      if (isShorthandPropertyAssignment(property)) {
        if (property.objectAssignmentInitializer !== undefined) {
          push(apply("ThrowError", [state, string("SyntaxError")]));
          continue;
        }
        push(
          apply("CreateDataThen", [
            applyStatic1(TEXT_VAL, "o"),
            getStr(property.name.text),
            value(property.name, scope)(state, "ctx"),
          ]),
        );
        continue;
      }
      if (isSpreadAssignment(property)) {
        push(
          apply("CopyDataThen", [
            applyStatic1(TEXT_VAL, "o"),
            value(property.expression, scope)(state, "ctx"),
          ]),
        );
        continue;
      }
      if (isPropertyAssignment(property)) {
        const literal = getLiteralKey(property.name);
        if (literal !== undefined) {
          words.add(literal);
          if (literal === "__proto__" && !isNumericLiteral(property.name)) {
            push(
              apply("ProtoSetterThen", [
                applyStatic1(TEXT_VAL, "o"),
                value(property.initializer, scope)(state, "ctx"),
              ]),
            );
            continue;
          }
          push(
            apply("CreateDataThen", [
              applyStatic1(TEXT_VAL, "o"),
              getStr(literal),
              named(property.initializer, scope, getStr(literal))(state, "ctx"),
            ]),
          );
          continue;
        }
        if (!isComputedPropertyName(property.name)) {
          throw new TlaTypeScriptError(
            "tla-ts can't compile a private name to JS.tla yet",
            property,
          );
        }
        const key = apply("ToPropertyKeyThen", [
          value(property.name.expression, scope)(state, "ctx"),
        ]);
        steps.push((rest) => checked(`${name}k`, key, rest));
        state = `${name}k.s`;
        push(
          apply("CreateDataThen", [
            applyStatic1(TEXT_VAL, "o"),
            applyStatic1(TEXT_VAL, `${name}k`),
            named(property.initializer, scope, applyStatic1(TEXT_VAL, `${name}k`))(state, "ctx"),
          ]),
        );
        continue;
      }
      if (
        isMethodDeclaration(property) ||
        isGetAccessorDeclaration(property) ||
        isSetAccessorDeclaration(property)
      ) {
        push(
          apply("DefineElementOn", [
            applyStatic1(TEXT_VAL, "o"),
            classElement(property, scope)(state, "ctx", applyStatic1(TEXT_VAL, "o")),
            "TRUE",
          ]),
        );
        continue;
      }
      throw new TlaTypeScriptError("tla-ts can't compile this property", property);
    }
    return defineCode(
      "Object",
      chain(steps, applyStatic2(TEXT_OK, state, applyStatic1(TEXT_VAL, "o"))),
    );
  };

  const propertyKey = (name: ts.PropertyName, scope: Scope): Code => {
    const literal = getLiteralKey(name);
    if (literal !== undefined) {
      words.add(literal);
      return (state) => applyStatic2(TEXT_OK, state, getStr(literal));
    }
    if (isComputedPropertyName(name)) {
      const key = value(name.expression, scope);
      return (state, context) => apply("ToPropertyKeyThen", [key(state, context)]);
    }
    if (isPrivateIdentifier(name)) {
      return (state, context) => applyStatic2(TEXT_OK, state, getPrivateName(name, state, context));
    }
    throw new TlaTypeScriptError("tla-ts can't compile this property name to JS.tla yet", name);
  };

  const getPrivateName = (name: ts.PrivateIdentifier, state: Operand, context: Operand) =>
    apply("ResolvePrivateIdentifier", [state, context, codeUnits(name.text.slice(1))]);

  const classElement = (
    node:
      | ts.MethodDeclaration
      | ts.GetAccessorDeclaration
      | ts.SetAccessorDeclaration
      | ts.ConstructorDeclaration,
    scope: Scope,
  ) => {
    const flavor = getFlavor(node);
    const key: Code = isConstructorDeclaration(node)
      ? (state) => applyStatic2(TEXT_OK, state, getStr("constructor"))
      : propertyKey(node.name, scope);
    const kind = isGetAccessorDeclaration(node)
      ? "get"
      : isSetAccessorDeclaration(node)
        ? "set"
        : "method";
    const code = functionCode({ node, parameters: node.parameters, body: node.body, kind }, scope);
    const record = except(
      apply("ElementRecord", [
        string(kind === "method" ? "method" : kind === "get" ? "getter" : "setter"),
        applyStatic1(TEXT_VAL, "k"),
      ]),
      [[[pathTo(kind === "method" ? "value" : kind)], "f.v"]],
    );
    const prefix = kind === "method" ? tuple([]) : apply("N", [string(kind)]);
    const withName = apply("SetFunctionName", [
      apply("MakeMethod", ["f.s", "f.v", "home"]),
      "f.v",
      applyStatic1(TEXT_VAL, "k"),
      prefix,
    ]);
    const evaluated = key("s", "ctx");
    const name = define(
      "Element",
      ["s", "ctx", "home"],
      checked(
        "k",
        evaluated,
        letIn(
          [
            defineOperator(
              "f",
              [],
              apply("CodeFunctionCreate", [
                "k.s",
                apply("Intrinsic", ["k.s", string(FUNCTION_PROTOTYPES[flavor])]),
                code,
                "FALSE",
                "ctx.lex",
                "ctx.priv",
              ]),
            ),
          ],
          applyStatic2(
            TEXT_OK,
            flavor === "generator" || flavor === "asyncGenerator"
              ? apply("GiveFunctionPrototype", [
                  withName,
                  string(METHOD_PRODUCTIONS[flavor]),
                  "f.v",
                ])
              : withName,
            record,
          ),
        ),
      ),
    );
    return (state: Operand, context: Operand, home: Operand) => apply(name, [state, context, home]);
  };

  const classField = (node: ts.PropertyDeclaration, scope: Scope) => {
    if (node.modifiers?.some((modifier) => modifier.kind === SK.AccessorKeyword)) {
      throw new TlaTypeScriptError("tla-ts can't compile an auto-accessor to JS.tla yet", node);
    }
    const key = propertyKey(node.name, scope);
    const initializer = node.initializer;
    const evaluated = key("s", "ctx");
    const name = define(
      "Field",
      ["s", "ctx", "home"],
      checked(
        "k",
        evaluated,
        initializer === undefined
          ? applyStatic2(
              TEXT_OK,
              "k.s",
              apply("ElementRecord", [string("field"), applyStatic1(TEXT_VAL, "k")]),
            )
          : letIn(
              [
                defineOperator(
                  "f",
                  [],
                  apply("CodeFunctionCreate", [
                    "k.s",
                    apply("Intrinsic", ["k.s", string("FunctionPrototype")]),
                    fieldCode(node, initializer),
                    "FALSE",
                    "ctx.lex",
                    "ctx.priv",
                  ]),
                ),
                defineOperator("s1", [], apply("MakeMethod", ["f.s", "f.v", "home"])),
              ],
              applyStatic2(
                TEXT_OK,
                apply("SetO", [
                  "s1",
                  "f.v",
                  except(apply("O", ["s1", "f.v"]), [
                    [[pathTo("slots"), pathTo("initializerName")], applyStatic1(TEXT_VAL, "k")],
                  ]),
                ]),
                except(apply("ElementRecord", [string("field"), applyStatic1(TEXT_VAL, "k")]), [
                  [[pathTo("init")], "f.v"],
                ]),
              ),
            ),
      ),
    );
    return (state: Operand, context: Operand, home: Operand) => apply(name, [state, context, home]);
  };

  const fieldCode = (node: ts.PropertyDeclaration, initializer: ts.Expression) => {
    const id = codes.length + 1;
    codeCounts[currentFile] += 1;
    const suffix = getSuffix(currentFile, codeCounts[currentFile]);
    codes.push({ id, file: currentFile, number: codeCounts[currentFile], suffix });
    const evaluation = named(
      initializer,
      { isStrict: true, isAsyncGenerator: false },
      dot(dot(apply("O", ["s", "f"]), "slots"), "initializerName"),
    );
    codes[id - 1] = {
      id,
      file: codes[id - 1].file,
      number: codes[id - 1].number,
      suffix,
      definition: defineOperator(
        `Code${suffix}`,
        ["s", "f", "ctx", "args"],
        onLine(
          checked(
            "v",
            evaluation("s", "ctx"),
            apply("Abrupt", ["v.s", getCompletion("return", applyStatic1(TEXT_VAL, "v"), "Empty")]),
          ),
          2,
        ),
      ),
    };
    const isStatic = hasModifier(node, SK.StaticKeyword);
    return defineRecord(
      id,
      true,
      0,
      getSourceText(node),
      isStatic
        ? getNaming(node, "staticInit", { name: "<static_initializer>", isComputed: false })
        : getNaming(node, "instanceInit", {
            name: "<instance_members_initializer>",
            isComputed: false,
          }),
    );
  };

  const functionExpression = (
    node: ts.FunctionExpression | ts.ArrowFunction,
    scope: Scope,
  ): NamedCode => {
    const flavor = getFlavor(node);
    const prototype = FUNCTION_PROTOTYPES[flavor];
    const production = `${FUNCTION_PRODUCTIONS[flavor]}Expression`;
    const code = functionCode(
      {
        node,
        parameters: node.parameters,
        body: node.body,
        kind: isArrowFunction(node) ? "arrow" : "normal",
      },
      scope,
    );
    const create = (state: string, isArrow: boolean, environment: string) =>
      apply("CodeFunctionCreate", [
        state,
        apply("Intrinsic", [state, string(prototype)]),
        code,
        getBool(isArrow),
        environment,
        "ctx.priv",
      ]);
    const name = isArrowFunction(node)
      ? define(
          "Arrow",
          ["s", "ctx", "name"],
          letIn(
            [defineOperator("f", [], create("s", true, "ctx.lex"))],
            applyStatic2(
              TEXT_OK,
              apply("SetFunctionName", ["f.s", "f.v", "name", tuple([])]),
              "f.v",
            ),
          ),
        )
      : node.name !== undefined
        ? define(
            "Closure",
            ["s", "ctx", "name"],
            letIn(
              [
                defineOperator("env", [], apply("NewDeclarativeEnvironment", ["s", "ctx.lex"])),
                defineOperator(
                  "s1",
                  [],
                  dot(
                    apply("CreateImmutableBinding", [
                      "env.s",
                      "env.e",
                      codeUnits(node.name.text),
                      "FALSE",
                    ]),
                    "s",
                  ),
                ),
                defineOperator("f", [], create("s1", false, "env.e")),
                defineOperator(
                  "s2",
                  [],
                  apply("GiveFunctionPrototype", [
                    apply("SetFunctionName", ["f.s", "f.v", getStr(node.name.text), tuple([])]),
                    string(production),
                    "f.v",
                  ]),
                ),
              ],
              applyStatic2(
                TEXT_OK,
                dot(
                  apply("InitializeBinding", ["s2", "env.e", codeUnits(node.name.text), "f.v"]),
                  "s",
                ),
                "f.v",
              ),
            ),
          )
        : define(
            "Closure",
            ["s", "ctx", "name"],
            letIn(
              [defineOperator("f", [], create("s", false, "ctx.lex"))],
              applyStatic2(
                TEXT_OK,
                apply("GiveFunctionPrototype", [
                  apply("SetFunctionName", ["f.s", "f.v", "name", tuple([])]),
                  string(production),
                  "f.v",
                ]),
                "f.v",
              ),
            ),
          );
    return (state, context, functionName) => apply(name, [state, context, functionName]);
  };

  const instantiateFunction = (node: ts.FunctionDeclaration, scope: Scope): Code =>
    inRegion(node, () => {
      const flavor = getFlavor(node);
      const code = functionCode(
        { node, parameters: node.parameters, body: node.body, kind: "normal" },
        scope,
      );
      return defineCode(
        "Instantiate",
        letIn(
          [
            defineOperator(
              "f",
              [],
              apply("CodeFunctionCreate", [
                "s",
                apply("Intrinsic", ["s", string(FUNCTION_PROTOTYPES[flavor])]),
                code,
                "FALSE",
                "ctx.lex",
                "ctx.priv",
              ]),
            ),
          ],
          applyStatic2(
            TEXT_OK,
            apply("GiveFunctionPrototype", [
              apply("SetFunctionName", [
                "f.s",
                "f.v",
                getStr(node.name?.text ?? "default"),
                tuple([]),
              ]),
              string(`${FUNCTION_PRODUCTIONS[flavor]}Declaration`),
              "f.v",
            ]),
            "f.v",
          ),
        ),
      );
    });

  const functionCode = (functionNode: FunctionLike, outer: Scope): string => {
    const node = functionNode.node;
    const flavor = getFlavor(node);
    if (flavor === "async" || flavor === "asyncGenerator") isAsync = true;
    if (flavor !== "normal") words.add("Promise");
    const body = functionNode.body;
    const statements = body !== undefined && isBlock(body) ? body.statements : [];
    const isStrict = outer.isStrict || hasUseStrict(statements);
    const parameters = functionNode.parameters;
    const parameterNames = parameters.flatMap((parameter) => getBoundNames(parameter.name));
    const hasDuplicates = new Set(parameterNames).size < parameterNames.length;
    const isSimple = parameters.every(
      (parameter) =>
        parameter.initializer === undefined &&
        parameter.dotDotDotToken === undefined &&
        isIdentifier(parameter.name),
    );
    const hasExpressions = parameters.some(
      (parameter) => parameter.initializer !== undefined || containsExpression(parameter.name),
    );
    const varScoped = getVarScoped(statements);
    const lexical = getLexicalDeclarations(statements, false);
    const lexicalNames = lexical.flatMap((declaration) => declaration.names);
    const functions = getFunctionsToInitialize(varScoped.functions);
    const functionNames = functions.map((declaration) => declaration.name?.text ?? "*default*");
    const argumentsNeeded =
      functionNode.kind !== "arrow" &&
      functionNode.kind !== "staticBlock" &&
      ((body !== undefined && getMayUseArguments(body, filePositions, currentFilePositions)) ||
        parameters.some((parameter) =>
          getMayUseArguments(parameter, filePositions, currentFilePositions),
        )) &&
      !parameterNames.includes("arguments") &&
      (hasExpressions ||
        (!functionNames.includes("arguments") && !lexicalNames.includes("arguments")));
    const isFrameable =
      options.hasFrameLocals &&
      flavor === "normal" &&
      ["normal", "arrow", "method", "get", "set"].includes(functionNode.kind) &&
      body !== undefined &&
      isSimple &&
      !hasDuplicates &&
      !evals.ancestors.has(node) &&
      (isStrict || getHoistableFunctions(statements).length === 0);
    const getFrameLocals = (isCounting: boolean) =>
      body === undefined
        ? undefined
        : getLocals(
            node,
            parameters,
            body,
            [
              { names: dedupe([...parameterNames, ...varScoped.names]), isConst: false },
              ...(isCounting ? [{ names: ["arguments"], isConst: true }] : []),
              ...lexical,
            ],
            (items) => getLexicalDeclarations(items, true),
            keptByWrapper.get(node),
            currentFileLocalsAnalysis ?? fileLocalsAnalysis.get(node.getSourceFile()),
          );
    const countReads =
      argumentsNeeded && isFrameable && body !== undefined
        ? getArgumentCountReads([...parameters, body], filePositions, currentFilePositions)
        : undefined;
    const countedLocals = countReads === undefined ? undefined : getFrameLocals(true);
    const isCounted = (countedLocals?.top.get("arguments") ?? 0) !== 0;
    if (isCounted) for (const read of countReads ?? []) argumentCounts.add(read);
    const isArgumentsMade = argumentsNeeded && !isCounted;
    const parameterBindings = isArgumentsMade ? [...parameterNames, "arguments"] : parameterNames;
    const locals = isCounted
      ? countedLocals
      : isFrameable && !argumentsNeeded
        ? getFrameLocals(false)
        : undefined;
    const isLocal = (name: string) => (locals?.top.get(name) ?? 0) !== 0;
    const scope: Scope = {
      isStrict,
      isAsyncGenerator: flavor === "asyncGenerator",
      locals,
    };
    const id = codes.length + 1;
    codeCounts[currentFile] += 1;
    const suffix = getSuffix(currentFile, codeCounts[currentFile]);
    codes.push({ id, file: currentFile, number: codeCounts[currentFile], suffix });
    const isPlain =
      isSimple &&
      !hasDuplicates &&
      !isArgumentsMade &&
      varScoped.names.every((name) => parameterNames.includes(name)) &&
      lexical.length === 0 &&
      functions.length === 0 &&
      (isStrict || getHoistableFunctions(statements).length === 0);
    const getSteps = () => {
      const steps: Step[] = [];
      steps.push(
        !isStrict && hasExpressions
          ? letStep(
              ["pe", apply("NewDeclarativeEnvironment", ["s", "ctx.lex"])],
              ["env", "pe.e"],
              [
                "s1",
                apply("CreateBindings", [
                  "pe.s",
                  "env",
                  tuple(parameterNames.map(codeUnits)),
                  getBool(isStrict),
                  getBool(hasDuplicates),
                ]),
              ],
            )
          : letStep(
              ["env", "ctx.lex"],
              [
                "s1",
                apply("CreateBindings", [
                  "s",
                  "env",
                  tuple(parameterNames.filter((name) => !isLocal(name)).map(codeUnits)),
                  getBool(isStrict),
                  getBool(hasDuplicates),
                ]),
              ],
            ),
      );
      if (isArgumentsMade) {
        steps.push(
          letStep([
            "ao",
            isStrict || !isSimple
              ? apply("CreateUnmappedArgumentsObject", ["s1", "args"])
              : apply("CreateMappedArgumentsObjectOf", [
                  "s1",
                  "f",
                  tuple(parameterNames.map(codeUnits)),
                  "args",
                  "env",
                ]),
          ]),
          letStep([
            "ab",
            apply(isStrict ? "CreateImmutableBinding" : "CreateMutableBinding", [
              "ao.s",
              "env",
              apply("N", [string("arguments")]),
              "FALSE",
            ]),
          ]),
          letStep([
            "s2",
            dot(
              apply("InitializeBinding", [
                "ab.s",
                "env",
                apply("N", [string("arguments")]),
                "ao.v",
              ]),
              "s",
            ),
          ]),
        );
      }
      const paramContext = () => except("ctx", [[[pathTo("lex")], "env"]]);
      let state = isArgumentsMade ? "s2" : "s1";
      for (let index = 0; index < parameters.length; index++) {
        const parameter = parameters[index];

        if (
          isIdentifier(parameter.name) &&
          parameter.initializer === undefined &&
          parameter.dotDotDotToken === undefined
        ) {
          const bound = binding(parameter.name, scope)(
            state,
            paramContext(),
            apply("Arg", ["args", numeral(index + 1)]),
            hasDuplicates ? "NoEnv" : "env",
          );
          steps.push((rest) => checked(`b${index + 1}`, bound, rest));
          state = `b${index + 1}.s`;
          continue;
        }
        const argument =
          parameter.dotDotDotToken !== undefined
            ? apply("CreateArrayFromList", [
                state,
                ifThen(
                  apply(">", [numeral(index + 1), apply("Len", ["args"])]),
                  tuple([]),
                  apply("SubSeq", ["args", numeral(index + 1), apply("Len", ["args"])]),
                ),
              ])
            : applyStatic2(
                TEXT_OK,
                state,
                ifThen(
                  apply("<=", [numeral(index + 1), apply("Len", ["args"])]),
                  subscript("args", [numeral(index + 1)]),
                  "Undefined",
                ),
              );
        steps.push(letStep([`v${index + 1}`, argument]));
        const initializer = parameter.initializer;
        const bound: Operand =
          initializer === undefined
            ? `v${index + 1}`
            : ifThen(
                apply("#", [applyStatic1(TEXT_VAL, `v${index + 1}`), "Undefined"]),
                `v${index + 1}`,
                isIdentifier(parameter.name)
                  ? named(
                      initializer,
                      scope,
                      getStr(parameter.name.text),
                    )(`v${index + 1}.s`, paramContext())
                  : value(initializer, scope)(`v${index + 1}.s`, paramContext()),
              );
        const bindingCode = binding(parameter.name, scope)(
          `w${index + 1}.s`,
          paramContext(),
          applyStatic1(TEXT_VAL, `w${index + 1}`),
          hasDuplicates ? "NoEnv" : "env",
        );
        steps.push(
          (rest) => checked(`w${index + 1}`, bound, rest),
          (rest) => checked(`b${index + 1}`, bindingCode, rest),
        );
        state = `b${index + 1}.s`;
      }
      const varNames = dedupe(varScoped.names);
      if (!hasExpressions) {
        steps.push(
          letStep(
            ["varEnv", "env"],
            [
              "s4",
              apply("CreateVarBindings", [
                state,
                "env",
                tuple(
                  varNames
                    .filter((name) => !parameterBindings.includes(name) && !isLocal(name))
                    .map(codeUnits),
                ),
                "env",
                "FALSE",
                setOf([]),
              ]),
            ],
          ),
        );
      } else {
        steps.push(
          letStep(
            ["ve", apply("NewDeclarativeEnvironment", [state, "env"])],
            ["varEnv", "ve.e"],
            [
              "s4",
              apply("CreateVarBindings", [
                "ve.s",
                "ve.e",
                tuple(varNames.map(codeUnits)),
                "env",
                "TRUE",
                setOf(
                  parameterBindings.filter((name) => !functionNames.includes(name)).map(codeUnits),
                ),
              ]),
            ],
          ),
        );
      }
      const hoisted = (isStrict ? [] : getHoistableFunctions(statements)).filter(
        (declaration) => !parameterNames.includes(declaration.name?.text ?? "*default*"),
      );
      if (
        isArgumentsMade &&
        hasExpressions &&
        hoisted.some((declaration) => declaration.name?.text === "arguments")
      ) {
        throw new TlaTypeScriptError(
          "tla-ts can't tell which arguments binding a block function named arguments sets where a parameter has an expression",
          node,
        );
      }
      if (hoisted.length > 0) {
        const hoistedNames = dedupe(
          hoisted.map((declaration) => declaration.name?.text ?? "*default*"),
        ).filter(
          (name) =>
            !varNames.includes(name) && !parameterBindings.includes(name) && name !== "arguments",
        );
        steps.push(
          letStep([
            "s4h",
            apply("CreateVarBindings", [
              "s4",
              "varEnv",
              tuple(hoistedNames.map(codeUnits)),
              "varEnv",
              "FALSE",
              setOf([]),
            ]),
          ]),
          letStep([
            "s4a",
            apply("HoldEnvs", [
              except("s4h", [
                [
                  [pathTo("hoisted")],
                  apply("\\cup", [
                    exceptAt(),
                    setOf(hoisted.map((declaration) => tuple(["varEnv", getSite(declaration)]))),
                  ]),
                ],
              ]),
            ]),
          ]),
        );
      }
      const varState = hoisted.length > 0 ? "s4a" : "s4";
      if (!isStrict) {
        steps.push(letStep(["le", apply("NewDeclarativeEnvironment", [varState, "varEnv"])]));
      }
      const lexEnv = isStrict ? "varEnv" : "le.e";
      steps.push(
        letStep([
          "bodyCtx",
          except("ctx", [
            [[pathTo("lex")], lexEnv],
            [[pathTo("var")], "varEnv"],
          ]),
        ]),
      );
      if (lexical.length > 0) {
        steps.push(
          letStep([
            "s6",
            createLexicalDeclarations(
              lexical.map((declaration) => ({
                names: getBound(declaration.names, declaration.nodes, scope),
                isConst: declaration.isConst,
              })),
              isStrict ? varState : "le.s",
              lexEnv,
            ),
          ]),
        );
      }
      const functionState = lexical.length > 0 ? "s6" : isStrict ? varState : "le.s";
      const instantiated = instantiateDeclarations(
        functions.map((declaration) => {
          const name = declaration.name?.text ?? "*default*";
          return {
            instantiate: instantiateFunction(declaration, scope),
            mode: isLocal(name) ? ("local" as const) : ("mutable" as const),
            name,
            slot: locals?.top.get(name) ?? 0,
          };
        }),
        functionState,
        "bodyCtx",
        "varEnv",
      );
      if (functions.length > 0) steps.push(letStep(["fs", instantiated]));
      return chain(steps, getEvaluation(functions.length > 0 ? "fs" : functionState, "bodyCtx"));
    };
    const key = getFunctionKey(node, escaping, activeRecorder?.recordEscaping);
    const isUnnamed =
      key !== undefined && (occurrences.get(key) ?? 0) <= 1 && !internalKeys.has(key);
    if (key !== undefined && activeRecorder !== undefined) {
      activeRecorder.recordOccurrence(key, isUnnamed);
    }
    const isGenerator = flavor === "generator" || flavor === "asyncGenerator";
    const bodyOrigin =
      isGenerator && !isUnnamed ? addBody(statementList(statements, scope)) : undefined;
    const bodyCode =
      bodyOrigin === undefined
        ? numeral(bodies.length)
        : defineBasedId("Body", bodyOrigin.file, bodyOrigin.id, bodyOrigin.number);
    const getEvaluation = (state: string, context: string): CodeNode =>
      isGenerator
        ? checked(
            "g",
            apply("OrdinaryCreateFromConstructor", [
              state,
              "f",
              string(flavor === "generator" ? "GeneratorPrototype" : "AsyncGeneratorPrototype"),
              string(flavor),
              apply("GeneratorSlots", [context, recordOf([["code", bodyCode]])]),
            ]),
            apply("Abrupt", ["g.s", getCompletion("return", applyStatic1(TEXT_VAL, "g"), "Empty")]),
          )
        : body === undefined
          ? applyStatic2(TEXT_OK, state, "Empty")
          : isBlock(body)
            ? statementList(body.statements, scope)(state, context)
            : checked(
                "e",
                value(body, scope)(state, context),
                apply("Abrupt", [
                  "e.s",
                  getCompletion("return", applyStatic1(TEXT_VAL, "e"), "Empty"),
                ]),
              );
    const slotCount = locals?.constant.length ?? 0;
    const isFramed =
      slotCount > 0 &&
      [...parameterNames, ...varScoped.names, ...lexicalNames].every((name) => isLocal(name));
    const getFrame = () => {
      const slotNames: (string | undefined)[] = [];
      slotNames.length = slotCount;
      if (locals !== undefined) {
        for (const [entryName, slot] of locals.top) {
          if (slot >= 1 && slot <= slotCount && slotNames[slot - 1] === undefined) {
            slotNames[slot - 1] = entryName;
          }
        }
      }
      let paramIndexes: Map<string, number> | undefined;
      if (parameterNames.length > 4) {
        paramIndexes = new Map();
        for (let idx = 0; idx < parameterNames.length; idx++) {
          const paramName = parameterNames[idx];
          if (!paramIndexes.has(paramName)) paramIndexes.set(paramName, idx);
        }
      }
      const varScopedSet = varScoped.names.length > 4 ? new Set(varScoped.names) : undefined;
      const items: Operand[] = [];
      items.length = slotCount;
      for (let index = 0; index < slotCount; index++) {
        const name = slotNames[index];
        const parameter =
          name === undefined
            ? -1
            : paramIndexes !== undefined
              ? (paramIndexes.get(name) ?? -1)
              : parameterNames.indexOf(name);
        if (isFramed && parameter !== -1) {
          items[index] = apply("Arg", ["args", numeral(parameter + 1)]);
        } else if (isCounted && name === "arguments") {
          items[index] = apply("IntV", [apply("Len", ["args"])]);
        } else {
          const isVar =
            name !== undefined &&
            parameter === -1 &&
            (varScopedSet !== undefined ? varScopedSet.has(name) : varScoped.names.includes(name));
          items[index] = isVar ? "Undefined" : "Empty";
        }
      }
      return tuple(items);
    };
    const getFramedSteps = () => {
      const steps: Step[] = [letStep(["bodyCtx", except("ctx", [[[pathTo("var")], "ctx.lex"]])])];
      if (functions.length > 0) {
        steps.push(
          letStep([
            "fs",
            instantiateDeclarations(
              functions.map((declaration) => {
                const name = declaration.name?.text ?? "*default*";
                return {
                  instantiate: instantiateFunction(declaration, scope),
                  mode: "local" as const,
                  name,
                  slot: locals?.top.get(name) ?? 0,
                };
              }),
              "s",
              "bodyCtx",
              "ctx.lex",
            ),
          ]),
        );
      }
      return chain(steps, getEvaluation(functions.length === 0 ? "s" : "fs", "bodyCtx"));
    };
    const run = isUnnamed
      ? getUnreachable("tla-ts can't call a function that its script names nowhere else")
      : isFramed
        ? getFramedSteps()
        : isPlain && slotCount === 0
          ? letIn(
              [
                defineOperator(
                  "i",
                  [],
                  apply("PlainInstantiation", [
                    "s",
                    "ctx",
                    tuple(parameterNames.map(codeUnits)),
                    "args",
                    getBool(isStrict),
                  ]),
                ),
              ],
              onLine(getEvaluation("i.s", "i.ctx"), 2),
            )
          : getSteps();
    const parameterList = ["s", "f", "ctx", "args"];
    if (slotCount > 0 && !isUnnamed) {
      addDefinition(defineOperator(`Body${suffix}`, parameterList, onLine(run, 2)));
    }
    if (flavor === "async" && !isUnnamed) {
      addDefinition(defineOperator(`AsyncBody${suffix}`, parameterList, onLine(run, 2)));
    }
    codes[id - 1] = {
      id,
      file: codes[id - 1].file,
      number: codes[id - 1].number,
      suffix,
      definition: defineOperator(
        `Code${suffix}`,
        parameterList,
        onLine(
          flavor === "async" && !isUnnamed
            ? chain(
                [
                  letStep([
                    "cap",
                    apply("NewPromiseCapability", [
                      "s",
                      apply("Intrinsic", ["s", string("Promise")]),
                    ]),
                  ]),
                  letStep([
                    "started",
                    apply("AsyncFunctionStep", [
                      applyStatic1(TEXT_VAL, "cap"),
                      apply(`AsyncBody${suffix}`, ["cap.s", "f", "ctx", "args"]),
                    ]),
                  ]),
                ],
                apply("Abrupt", [
                  "started.s",
                  getCompletion("return", dot(applyStatic1(TEXT_VAL, "cap"), "promise"), "Empty"),
                ]),
              )
            : slotCount > 0 && !isUnnamed
              ? letIn(
                  [
                    defineOperator(
                      "r",
                      [],
                      apply(`Body${suffix}`, [
                        except("s", [[[pathTo("frame")], getFrame()]]),
                        "f",
                        "ctx",
                        "args",
                      ]),
                    ),
                  ],
                  except("r", [[[pathTo("s"), pathTo("frame")], "s.frame"]]),
                )
              : run,
          2,
        ),
      ),
    };
    const length = parameters.findIndex(
      (parameter) => parameter.initializer !== undefined || parameter.dotDotDotToken !== undefined,
    );
    const isBare =
      isFramed &&
      !isUnnamed &&
      body !== undefined &&
      !hasClosure(body, filePositions, currentFilePositions) &&
      (functionNode.kind === "arrow" || !readsThis(body, filePositions, currentFilePositions));
    if (
      (functionNode.kind === "normal" || functionNode.kind === "arrow") &&
      flavor === "normal" &&
      parameters.length === 0 &&
      body !== undefined &&
      isBlock(body) &&
      body.statements.length === 0
    ) {
      emptyFunctionCodes.push(id);
    }
    return defineRecord(
      id,
      isStrict,
      length === -1 ? parameters.length : length,
      functionNode.kind === "staticBlock" ? tuple([]) : getSourceText(node),
      getFunctionNaming(functionNode),
      flavor,
      isBare,
    );
  };

  const classDefinition = (
    node: ts.ClassLikeDeclaration,
    innerBinding: string | undefined,
  ): NamedCode => {
    const scope: Scope = { isStrict: true, isAsyncGenerator: false };
    const heritage = node.heritageClauses?.find((clause) => clause.token === SK.ExtendsKeyword)
      ?.types[0]?.expression;
    const isConstructor = (
      innerMember: ts.ClassElement,
    ): innerMember is ts.ConstructorDeclaration =>
      isConstructorDeclaration(innerMember) && !hasModifier(innerMember, SK.StaticKeyword);
    const constructor = node.members.find(isConstructor);
    const elements = node.members.filter(
      (innerMember) => !isConstructor(innerMember) && !isSemicolonClassElement(innerMember),
    );
    for (const element of elements) {
      if (ts.canHaveDecorators(element) && ts.getDecorators(element)?.length)
        throw new TlaTypeScriptError("tla-ts can't compile a decorator to JS.tla yet", element);
    }
    if (ts.getDecorators(node)?.length)
      throw new TlaTypeScriptError("tla-ts can't compile a decorator to JS.tla yet", node);
    const getClassName = () => (innerBinding === undefined ? ref("name") : getStr(innerBinding));
    const privateNames = dedupe(
      elements.flatMap((element) =>
        element.name !== undefined && isPrivateIdentifier(element.name)
          ? [element.name.text.slice(1)]
          : [],
      ),
    );
    const heritageValue =
      heritage === undefined
        ? applyStatic2(TEXT_OK, "s1", "Empty")
        : value(heritage, scope)("s1", apply("WithLex", ["ctx", "env.e"]));
    if (
      constructor === undefined &&
      innerBinding === undefined &&
      getContextName(node).isComputed
    ) {
      runtimeNamedClasses.push(getPosition(node, node.getStart(currentSourceFile)));
    }
    const made =
      constructor === undefined
        ? letIn(
            [
              defineOperator(
                "a",
                [],
                apply("Alloc", [
                  "proto.s",
                  apply("BuiltinObject", [
                    dot(applyStatic1(TEXT_VAL, "parents"), "ctor"),
                    tuple([string("Class"), string("default")]),
                    numeral(0),
                    apply("FunctionNameUnits", ["proto.s", getClassName()]),
                    "TRUE",
                    getPosition(node, node.getStart(currentSourceFile)),
                    "proto.s.realmId",
                  ]),
                ]),
              ),
            ],
            applyStatic2(TEXT_OK, "a.s", "a.v"),
          )
        : letIn(
            [
              defineOperator(
                "m",
                [],
                apply("CodeFunctionCreate", [
                  "proto.s",
                  dot(applyStatic1(TEXT_VAL, "parents"), "ctor"),
                  functionCode(
                    {
                      node: constructor,
                      parameters: constructor.parameters,
                      body: constructor.body,
                      kind: "constructor",
                    },
                    scope,
                  ),
                  "FALSE",
                  "cctx.lex",
                  "cctx.priv",
                ]),
              ),
            ],
            applyStatic2(
              TEXT_OK,
              apply("SetFunctionName", [
                apply("MakeClassConstructor", [
                  apply("MakeMethod", ["m.s", "m.v", applyStatic1(TEXT_VAL, "proto")]),
                  "m.v",
                ]),
                "m.v",
                getClassName(),
                tuple([]),
              ]),
              "m.v",
            ),
          );
    const sourceText = getSourceText(node);
    const steps: Step[] = [
      (rest) =>
        letIn(
          [
            defineOperator("env", [], apply("NewDeclarativeEnvironment", ["s", "ctx.lex"])),
            onLine(
              defineOperator(
                "s0",
                [],
                innerBinding === undefined
                  ? "env.s"
                  : dot(
                      apply("CreateImmutableBinding", [
                        "env.s",
                        "env.e",
                        codeUnits(innerBinding),
                        "TRUE",
                      ]),
                      "s",
                    ),
              ),
              6,
            ),
            onLine(
              defineOperator(
                "priv",
                [],
                apply("NewPrivateEnvironment", [
                  "s0",
                  "ctx.priv",
                  tuple(privateNames.map(codeUnits)),
                ]),
              ),
              6,
            ),
            onLine(defineOperator("s1", [], "priv.s"), 6),
            onLine(
              defineOperator(
                "cctx",
                [],
                except("ctx", [
                  [[pathTo("lex")], "env.e"],
                  [[pathTo("priv")], "priv.env"],
                ]),
              ),
              6,
            ),
          ],
          rest,
        ),
      (rest) => checked("h", heritageValue, rest),
      (rest) =>
        checked(
          "parents",
          heritage === undefined
            ? applyStatic2(
                TEXT_OK,
                "h.s",
                recordOf([
                  ["proto", apply("Intrinsic", ["h.s", string("ObjectPrototype")])],
                  ["ctor", apply("Intrinsic", ["h.s", string("FunctionPrototype")])],
                ]),
              )
            : apply("ClassParents", ["h.s", applyStatic1(TEXT_VAL, "h")]),
          rest,
        ),
      letStep([
        "proto",
        apply("OrdinaryObjectCreate", [
          "parents.s",
          dot(applyStatic1(TEXT_VAL, "parents"), "proto"),
        ]),
      ]),
      letStep(["made", made]),
      (rest) =>
        letIn(
          [
            defineOperator("F", [], applyStatic1(TEXT_VAL, "made")),
            onLine(
              defineOperator(
                "s2",
                [],
                apply("MakeConstructor", ["made.s", "F", "FALSE", applyStatic1(TEXT_VAL, "proto")]),
              ),
              6,
            ),
            onLine(
              defineOperator(
                "s3",
                [],
                apply("SetO", [
                  "s2",
                  "F",
                  except(apply("O", ["s2", "F"]), [
                    [
                      [pathTo("slots")],
                      apply("@@", [
                        recordOf([
                          ["ctorKind", string(heritage === undefined ? "base" : "derived")],
                          ["sourceText", sourceText],
                        ]),
                        exceptAt(),
                      ]),
                    ],
                  ]),
                ]),
              ),
              6,
            ),
            onLine(
              defineOperator(
                "s4",
                [],
                dot(
                  apply("CreateMethodProperty", [
                    "s3",
                    applyStatic1(TEXT_VAL, "proto"),
                    apply("SV", [string("constructor")]),
                    "F",
                  ]),
                  "s",
                ),
              ),
              6,
            ),
          ],
          rest,
        ),
    ];
    const records = elements.map((element, index) => {
      const isStatic =
        isClassStaticBlockDeclaration(element) || hasModifier(element, SK.StaticKeyword);
      const home = isStatic ? "F" : applyStatic1(TEXT_VAL, "proto");
      const name = subscript(applyStatic1(TEXT_VAL, "els"), [numeral(index + 1)]);
      if (
        isMethodDeclaration(element) ||
        isGetAccessorDeclaration(element) ||
        isSetAccessorDeclaration(element) ||
        isConstructorDeclaration(element)
      ) {
        const code = classElement(element, scope);
        return {
          name,
          isStatic,
          kind: "method",
          getCode: (state: string) => code(state, "cctx", home),
        };
      }
      if (isPropertyDeclaration(element)) {
        const code = classField(element, scope);
        return {
          name,
          isStatic,
          kind: "field",
          getCode: (state: string) => code(state, "cctx", home),
        };
      }
      if (isClassStaticBlockDeclaration(element)) {
        const code = functionCode(
          { node: element, parameters: [], body: element.body, kind: "staticBlock" },
          scope,
        );
        return {
          name,
          isStatic,
          kind: "staticBlock",
          getCode: (state: string) =>
            letIn(
              [
                defineOperator(
                  "f",
                  [],
                  apply("CodeFunctionCreate", [
                    state,
                    apply("Intrinsic", [state, string("FunctionPrototype")]),
                    code,
                    "FALSE",
                    "cctx.lex",
                    "cctx.priv",
                  ]),
                ),
              ],
              applyStatic2(
                TEXT_OK,
                apply("MakeMethod", ["f.s", "f.v", "F"]),
                recordOf([
                  ["kind", string("staticBlock")],
                  ["body", "f.v"],
                ]),
              ),
            ),
        };
      }
      throw new TlaTypeScriptError(
        "tla-ts can't compile this class element to JS.tla yet",
        element,
      );
    });
    const getRecords = (list: typeof records) => tuple(list.map((record) => record.name));
    const methods = records.filter((record) => record.kind === "method");
    const elementList = classElements(records.map((record) => record.getCode))("s4");
    steps.push(
      (rest) => checked("els", elementList, rest),
      (rest) =>
        checked(
          "ds",
          apply("DefineElementsOn", [
            "els.s",
            "F",
            getRecords(methods.filter((record) => record.isStatic)),
          ]),
          rest,
        ),
      (rest) =>
        checked(
          "di",
          apply("DefineElementsOn", [
            "ds.s",
            applyStatic1(TEXT_VAL, "proto"),
            getRecords(methods.filter((record) => !record.isStatic)),
          ]),
          rest,
        ),
    );
    const state = "di.s";
    const instanceFields = records.filter((record) => record.kind === "field" && !record.isStatic);
    const statics = records.filter((record) => record.kind !== "method" && record.isStatic);
    steps.push(
      letStep([
        "sf",
        apply("SetO", [
          state,
          "F",
          except(apply("O", [state, "F"]), [
            [
              [pathTo("slots")],
              apply("@@", [
                recordOf([
                  [
                    "privateMethods",
                    apply("PrivateMethodsOf", [
                      getRecords(methods.filter((record) => !record.isStatic)),
                      tuple([]),
                    ]),
                  ],
                  ["fields", getRecords(instanceFields)],
                  ["initializers", "Empty"],
                ]),
                exceptAt(),
              ]),
            ],
          ]),
        ]),
      ]),
      (rest) =>
        checked(
          "sm",
          apply("AddPrivateMethods", [
            "sf",
            "F",
            apply("PrivateMethodsOf", [
              getRecords(methods.filter((record) => record.isStatic)),
              tuple([]),
            ]),
          ]),
          rest,
        ),
      letStep([
        "sb",
        innerBinding === undefined
          ? "sm.s"
          : dot(apply("InitializeBinding", ["sm.s", "env.e", codeUnits(innerBinding), "F"]), "s"),
      ]),
    );
    const name = define(
      "Class",
      ["s", "ctx", "name"],
      chain(
        steps,
        checked(
          "st",
          apply("StaticElementsEvaluation", ["sb", "F", getRecords(statics)]),
          applyStatic2(TEXT_OK, "st.s", "F"),
        ),
      ),
    );
    return (current, context, className) => apply(name, [current, context, className]);
  };

  const classElements = (
    elements: ((state: string) => CodeNode)[],
  ): ((state: string) => CodeNode) => {
    if (elements.length > 64) {
      const middle = Math.ceil(elements.length / 2);
      const first = classElements(elements.slice(0, middle));
      const rest = classElements(elements.slice(middle));
      const name = define(
        "ClassElements",
        ["s", "cctx", "F", "proto"],
        checked(
          "q",
          first("s"),
          checked(
            "r",
            rest("q.s"),
            applyStatic2(
              TEXT_OK,
              "r.s",
              apply("\\o", [applyStatic1(TEXT_VAL, "q"), applyStatic1(TEXT_VAL, "r")]),
            ),
          ),
        ),
      );
      return (state) => apply(name, [state, "cctx", "F", "proto"]);
    }
    return (initial) => {
      const steps = elements.map((getCode, index) => {
        const evaluated = getCode(index === 0 ? initial : `c${index}.s`);
        return (rest: CodeNode) => checked(`c${index + 1}`, evaluated, rest);
      });
      const state = elements.length === 0 ? initial : `c${elements.length}.s`;
      return chain(
        steps,
        applyStatic2(
          TEXT_OK,
          state,
          tuple(elements.map((_value, index) => applyStatic1(TEXT_VAL, `c${index + 1}`))),
        ),
      );
    };
  };

  const statement = (node: ts.Statement, scope: Scope, labels: string[]): Code =>
    isInRegion || node.parent !== entrySourceFile
      ? declaredStatement(node, scope, labels)
      : inRegion(node, () => declaredStatement(node, scope, labels));
  const declaredStatement = (node: ts.Statement, scope: Scope, labels: string[]): Code => {
    if (isExpressionStatement(node)) return value(node.expression, scope);
    if (isVariableStatement(node)) return declarationList(node.declarationList, scope);
    if (isFunctionDeclaration(node)) {
      if (scope.isStrict) return (state) => applyStatic2(TEXT_OK, state, "Empty");
      return (state, context) =>
        ifThen(
          apply("\\in", [tuple([dot(context, "var"), getSite(node)]), dot(state, "hoisted")]),
          apply("HoistedFunctionEvaluation", [
            state,
            context,
            codeUnits(node.name?.text ?? "*default*"),
          ]),
          applyStatic2(TEXT_OK, state, "Empty"),
        );
    }
    if (isClassDeclaration(node)) {
      const definition = classDefinition(node, node.name?.text);
      const evaluated = definition(
        "s",
        "ctx",
        node.name === undefined ? getStr("default") : "EmptyStr",
      );
      return defineCode(
        "ClassDeclaration",
        checked(
          "r",
          evaluated,
          checked(
            "b",
            node.name !== undefined && scope.locals?.slots.has(node.name)
              ? apply("LocalInitialize", [
                  "r.s",
                  numeral(scope.locals.slots.get(node.name) ?? 0),
                  applyStatic1(TEXT_VAL, "r"),
                ])
              : apply("InitializeBinding", [
                  "r.s",
                  "ctx.lex",
                  codeUnits(getDeclaredName(node)),
                  applyStatic1(TEXT_VAL, "r"),
                ]),
            applyStatic2(TEXT_OK, "b.s", "Empty"),
          ),
        ),
      );
    }
    if (isImportDeclaration(node) || isExportDeclaration(node))
      return (state) => applyStatic2(TEXT_OK, state, "Empty");
    if (isExportAssignment(node) && node.isExportEquals !== true) {
      const exported = named(node.expression, scope, getStr("default"));
      return defineCode(
        "ExportDefault",
        apply("ExportDefaultThen", ["ctx", "FALSE", exported("s", "ctx")]),
      );
    }
    if (isEmptyStatement(node) || isDebuggerStatement(node))
      return (state) => applyStatic2(TEXT_OK, state, "Empty");
    if (isBlock(node)) return block(node.statements, scope);
    if (isIfStatement(node)) {
      const test = value(node.expression, scope);
      const getClause = (clause: ts.Statement) =>
        isFunctionDeclaration(clause) ? block([clause], scope) : statement(clause, scope, []);
      const whenTrue = getClause(node.thenStatement);
      const whenFalse =
        node.elseStatement === undefined ? undefined : getClause(node.elseStatement);
      const tested = test("s", "ctx");
      const trueValue = apply("UpdateEmptyThen", ["Undefined", whenTrue("r.s", "ctx")]);
      const falseValue =
        whenFalse === undefined
          ? applyStatic2(TEXT_OK, "r.s", "Undefined")
          : apply("UpdateEmptyThen", ["Undefined", whenFalse("r.s", "ctx")]);
      return defineCode(
        "If",
        checked(
          "r",
          tested,
          ifThen(apply("ToBooleanValue", [applyStatic1(TEXT_VAL, "r")]), trueValue, falseValue),
        ),
      );
    }
    if (isReturnStatement(node)) {
      if (node.expression === undefined)
        return (state) => apply("Abrupt", [state, getCompletion("return", "Undefined", "Empty")]);
      const result = value(node.expression, scope);
      return (state, context) =>
        scope.isAsyncGenerator
          ? apply("ReturnThen", [context, result(state, context)])
          : apply("ReturnValueThen", [result(state, context)]);
    }
    if (isThrowStatement(node)) {
      const thrown = value(node.expression, scope);
      const site = [
        getFileId(currentSourceFile ?? node.getSourceFile()),
        throwIndexes.get(node) ?? 0,
      ];
      return (state, context) =>
        apply("ThrowAtThen", [tuple(site.map(numeral)), thrown(state, context)]);
    }
    if (isBreakStatement(node) || isContinueStatement(node)) {
      const type = isBreakStatement(node) ? "break" : "continue";
      const label = node.label;
      return (state) =>
        apply("Abrupt", [
          state,
          getCompletion(type, "Empty", label === undefined ? "Empty" : codeUnits(label.text)),
        ]);
    }
    if (isLabeledStatement(node)) {
      const label = node.label.text;
      const inner = node.statement;
      const isBreakable =
        isIterationStatement(inner, false) || isSwitchStatement(inner) || isLabeledStatement(inner);
      const code = isBreakable
        ? statement(inner, scope, [...labels, label])
        : statement(inner, scope, []);
      return (state, context) => apply("LabelThen", [codeUnits(label), code(state, context)]);
    }
    if (isWhileStatement(node) || isDoStatement(node) || isForStatement(node))
      return loop(node, scope, labels);
    if (isForOfStatement(node) || isForInStatement(node)) return forInOf(node, scope, labels);
    if (isSwitchStatement(node)) return switchStatement(node, scope);
    if (isTryStatement(node)) return tryStatement(node, scope);
    if (isWithStatement(node)) {
      const object = value(node.expression, scope);
      const body = statement(node.statement, scope, []);
      const evaluated = object("s", "ctx");
      return defineCode(
        "With",
        checked(
          "r",
          evaluated,
          checked(
            "o",
            apply("ToObject", ["r.s", applyStatic1(TEXT_VAL, "r")]),
            letIn(
              [
                defineOperator(
                  "env",
                  [],
                  apply("NewObjectEnvironment", [
                    "o.s",
                    applyStatic1(TEXT_VAL, "o"),
                    "TRUE",
                    "ctx.lex",
                  ]),
                ),
              ],
              apply("UpdateEmptyThen", [
                "Undefined",
                body("env.s", apply("WithLex", ["ctx", "env.e"])),
              ]),
            ),
          ),
        ),
      );
    }
    throw new TlaTypeScriptError(
      `tla-ts can't compile ${ts.SyntaxKind[node.kind]} to JS.tla yet`,
      node,
    );
  };

  const declarationList = (list: ts.VariableDeclarationList, scope: Scope): Code => {
    const isLet = isLexical(list);
    const kind = getResourceKind(list);
    if (kind !== "normal") words.add(kind === "sync-dispose" ? "dispose" : "asyncDispose");
    const steps: Step[] = [];
    let state = "s";
    for (const [index, declaration] of list.declarations.entries()) {
      const initializer = declaration.initializer;
      const result = `d${index + 1}`;
      if (!isIdentifier(declaration.name)) {
        if (initializer === undefined) continue;
        const pattern = binding(declaration.name, scope);
        const evaluated = value(initializer, scope)(state, "ctx");
        const bound = pattern(
          `v${index + 1}.s`,
          "ctx",
          applyStatic1(TEXT_VAL, `v${index + 1}`),
          isLet ? "ctx.lex" : "NoEnv",
        );
        steps.push(
          (rest) => checked(`v${index + 1}`, evaluated, rest),
          (rest) => checked(result, bound, rest),
        );
        state = `${result}.s`;
        continue;
      }
      const name = declaration.name.text;
      words.add(name);
      if (initializer === undefined && !isLet) continue;
      const lhs = `l${index + 1}`;
      const referenced = nameReference(declaration.name, scope)(state, "ctx");
      steps.push((rest) => checked(lhs, referenced, rest));
      const assigned =
        initializer === undefined
          ? undefined
          : named(initializer, scope, getStr(name))(`${lhs}.s`, "ctx");
      const initialization = isLet
        ? assigned === undefined
          ? apply("InitializeReferencedBinding", [
              `${lhs}.s`,
              applyStatic1(TEXT_VAL, lhs),
              "Undefined",
            ])
          : kind === "normal"
            ? apply("InitializeReferencedThen", [applyStatic1(TEXT_VAL, lhs), assigned])
            : apply("InitializeThen", [string(kind), applyStatic1(TEXT_VAL, lhs), assigned])
        : applyStatic2(TEXT_PUT_VALUE_THEN, applyStatic1(TEXT_VAL, lhs), assigned ?? "Undefined");
      steps.push((rest) => checked(result, initialization, rest));
      state = `${result}.s`;
    }
    if (steps.length === 0) return (current) => applyStatic2(TEXT_OK, current, "Empty");
    return defineCode("Declare", chain(steps, applyStatic2(TEXT_OK, state, "Empty")));
  };

  const statementList = (statements: readonly ts.Statement[], scope: Scope): Code => {
    const list = statementSequence(statements, scope);
    return hasUsing(statements)
      ? (state, context) => apply("DisposeThen", [dot(context, "lex"), list(state, context)])
      : list;
  };

  const statementSequence = (statements: readonly ts.Statement[], scope: Scope): Code => {
    if (statements.length === 0) return (state) => applyStatic2(TEXT_OK, state, "Empty");
    if (statements.length > 64) {
      const middle = Math.ceil(statements.length / 2);
      const first = statementSequence(statements.slice(0, middle), scope);
      const rest = statementSequence(statements.slice(middle), scope);
      const evaluated = first("s", "ctx");
      return defineCode(
        "Statements",
        checked(
          "q",
          evaluated,
          applyStatic2(TEXT_STATEMENT_RESULT, rest("q.s", "ctx"), applyStatic1(TEXT_VAL, "q")),
        ),
      );
    }
    const statementCodes = statements.map((current) => statement(current, scope, []));
    const results = statementCodes.map((code, index) =>
      applyStatic2(
        TEXT_STATEMENT_RESULT,
        code(index === 0 ? "s" : `q${index}.s`, "ctx"),
        index === 0 ? "Empty" : applyStatic1(TEXT_VAL, `q${index}`),
      ),
    );
    const name = define(
      "Statements",
      ["s", "ctx"],
      chain(
        results
          .slice(0, -1)
          .map((result, index) => (rest: CodeNode) => checked(`q${index + 1}`, result, rest)),
        results[results.length - 1],
      ),
    );
    return (state, context) => apply(name, [state, context]);
  };

  const block = (statements: readonly ts.Statement[], scope: Scope): Code => {
    const declarations = getLexicalDeclarations(statements, true);
    const list = statementList(statements, scope);
    if (declarations.length === 0) return list;
    const declared = blockDeclarations(declarations, scope);
    if (!hasBound(declarations, scope)) {
      return defineCode("Block", list(declared("s", "ctx"), "ctx"));
    }
    return defineCode(
      "Block",
      letIn(
        [
          defineOperator("env", [], apply("NewDeclarativeEnvironment", ["s", "ctx.lex"])),
          defineOperator("bctx", [], apply("WithLex", ["ctx", "env.e"])),
        ],
        list(declared("env.s", "bctx"), "bctx"),
      ),
    );
  };

  const hasBound = (declarations: readonly LexicalDeclaration[], scope: Scope) =>
    declarations.some(
      (declaration) => getBound(declaration.names, declaration.nodes, scope).length > 0,
    );

  const blockDeclarations = (declarations: LexicalDeclaration[], scope: Scope): Code => {
    const steps: Step[] = [];
    let state = "s";
    for (let index = 0; index < declarations.length; index++) {
      const declaration = declarations[index];

      const bound = getBound(declaration.names, declaration.nodes, scope);
      steps.push(
        letStep([
          `b${index + 1}`,
          resetSlots(
            bound.length === 0
              ? state
              : apply("BlockBindNames", [
                  state,
                  "ctx.lex",
                  tuple(bound.map(codeUnits)),
                  getBool(declaration.isConst),
                ]),
            getSlots(declaration.nodes, scope),
          ),
        ]),
      );
      state = `b${index + 1}`;
      if (declaration.fn !== undefined) {
        const instantiate = instantiateFunction(declaration.fn, scope);
        const units = declaration.names[0];
        const slot = scope.locals?.slots.get(declaration.nodes[0]);
        const object = `fo${index + 1}`;
        steps.push(
          letStep([object, instantiate(state, "ctx")]),
          letStep([
            `fb${index + 1}`,
            slot === undefined
              ? ifThen(
                  dot(
                    subscript(dot(apply("E", [`${object}.s`, "ctx.lex"]), "b"), [codeUnits(units)]),
                    "init",
                  ),
                  dot(
                    apply("SetMutableBinding", [
                      `${object}.s`,
                      "ctx.lex",
                      codeUnits(units),
                      applyStatic1(TEXT_VAL, object),
                      "FALSE",
                    ]),
                    "s",
                  ),
                  dot(
                    apply("InitializeBinding", [
                      `${object}.s`,
                      "ctx.lex",
                      codeUnits(units),
                      applyStatic1(TEXT_VAL, object),
                    ]),
                    "s",
                  ),
                )
              : dot(
                  apply("LocalInitialize", [
                    `${object}.s`,
                    numeral(slot),
                    applyStatic1(TEXT_VAL, object),
                  ]),
                  "s",
                ),
          ]),
        );
        state = `fb${index + 1}`;
      }
    }
    const operator = define(
      "Declarations",
      ["s", "ctx"],
      steps.length === 0 ? afterBlankLine(state, 2) : chain(steps, state),
    );
    return (current, context) => apply(operator, [current, context]);
  };

  const loop = (
    node: ts.WhileStatement | ts.DoStatement | ts.ForStatement,
    scope: Scope,
    labels: string[],
  ): Code => {
    const id = loops.length + 1;
    loopCounts[currentFile] += 1;
    loops.push({
      id,
      file: currentFile,
      number: loopCounts[currentFile],
      suffix: getSuffix(currentFile, loopCounts[currentFile]),
    });
    const loopId = defineBasedId("Loop", currentFile, id, loopCounts[currentFile]);
    const getLabels = () => setOf(labels.map(codeUnits));
    const getLoop = (lets: Operand) =>
      recordOf([
        ["id", loopId],
        ["labels", getLabels()],
        ["lets", lets],
      ]);
    const body = statement(node.statement, scope, []);
    const getIterationEnd = (rest: CodeNode) =>
      ifThen(
        apply("#", [apply("IterationEnd", ["b", "loop.labels", "v"]), "Empty"]),
        apply("IterationEnd", ["b", "loop.labels", "v"]),
        rest,
      );
    const getLoopFrom = (): Code => (state, context) =>
      apply("BreakTargetThen", [
        apply("LoopFrom", [state, context, getLoop(tuple([])), "Undefined", numeral(0)]),
      ]);
    if (isWhileStatement(node)) {
      const test = value(node.expression, scope);
      const tested = test("s", "ctx");
      const iterated = body("r.s", "ctx");
      loops[id - 1].body = checked(
        "r",
        tested,
        ifThen(
          apply("~", [apply("ToBooleanValue", [applyStatic1(TEXT_VAL, "r")])]),
          applyStatic2(TEXT_OK, "r.s", "v"),
          letIn(
            [defineOperator("b", [], iterated)],
            getIterationEnd(
              apply("Iterate", ["b.s", "ctx", apply("NextIterationValue", ["b.c", "v"])]),
            ),
          ),
        ),
      );
      return getLoopFrom();
    }
    if (isDoStatement(node)) {
      const test = value(node.expression, scope);
      const iterated = body("s", "ctx");
      const tested = test("b.s", "ctx");
      loops[id - 1].body = letIn(
        [defineOperator("b", [], iterated)],
        getIterationEnd(
          letIn(
            [
              defineOperator("w", [], apply("NextIterationValue", ["b.c", "v"])),
              defineOperator("r", [], tested),
            ],
            ifThen(
              apply("IsAbrupt", ["r"]),
              "r",
              ifThen(
                apply("~", [apply("ToBooleanValue", [applyStatic1(TEXT_VAL, "r")])]),
                applyStatic2(TEXT_OK, "r.s", "w"),
                apply("Iterate", ["r.s", "ctx", "w"]),
              ),
            ),
          ),
        ),
      );
      return getLoopFrom();
    }
    const test: Code =
      node.condition === undefined
        ? (state) => applyStatic2(TEXT_OK, state, "True")
        : value(node.condition, scope);
    const increment = node.incrementor === undefined ? undefined : value(node.incrementor, scope);
    const tested = test("s", "ctx");
    const iterated = body("r.s", "ctx");
    const incremented =
      increment === undefined
        ? applyStatic2(TEXT_OK, "p.s", "Empty")
        : increment("p.s", applyStatic1(TEXT_VAL, "p"));
    loops[id - 1].body = checked(
      "r",
      tested,
      ifThen(
        apply("~", [apply("ToBooleanValue", [applyStatic1(TEXT_VAL, "r")])]),
        applyStatic2(TEXT_OK, "r.s", "v"),
        letIn(
          [defineOperator("b", [], iterated)],
          getIterationEnd(
            checked(
              "p",
              apply("CreatePerIterationEnvironment", ["b.s", "ctx", "loop.lets"]),
              apply("ForIncrementThen", [
                applyStatic1(TEXT_VAL, "p"),
                "loop",
                apply("NextIterationValue", ["b.c", "v"]),
                incremented,
              ]),
            ),
          ),
        ),
      ),
    );
    const initializer = node.initializer;
    if (
      initializer !== undefined &&
      isVariableDeclarationList(initializer) &&
      isLexical(initializer)
    ) {
      const nodes = initializer.declarations.flatMap((item) => getBoundIdentifiers(item.name));
      const names = getBound(getDeclaredNames(initializer), nodes, scope);
      const slots = getSlots(nodes, scope);
      const lets =
        isConst(initializer) ||
        (!hasClosure(node, filePositions, currentFilePositions) && !evals.ancestors.has(node))
          ? tuple([])
          : tuple(names.map(codeUnits));
      const declaration = declarationList(initializer, scope);
      if (names.length === 0) {
        return defineCode(
          "For",
          apply("BreakTargetThen", [
            apply("ForDeclarationThen", [
              "ctx",
              getLoop(tuple([])),
              declaration(resetSlots("s", slots), "ctx"),
            ]),
          ]),
        );
      }
      const declared = apply("ForDeclarationThen", [
        "loopCtx",
        getLoop(lets),
        declaration(
          resetSlots(
            apply("BlockBindNames", [
              "env.s",
              "env.e",
              tuple(names.map(codeUnits)),
              getBool(isConst(initializer)),
            ]),
            slots,
          ),
          "loopCtx",
        ),
      ]);
      return defineCode(
        "For",
        letIn(
          [
            defineOperator("env", [], apply("NewDeclarativeEnvironment", ["s", "ctx.lex"])),
            defineOperator("loopCtx", [], apply("WithLex", ["ctx", "env.e"])),
          ],
          apply("BreakTargetThen", [
            isUsing(initializer)
              ? apply("DisposeThen", ["env.e", declared])
              : parenthesized(declared),
          ]),
        ),
      );
    }
    const init: Code =
      initializer === undefined
        ? (state) => applyStatic2(TEXT_OK, state, "Empty")
        : isVariableDeclarationList(initializer)
          ? declarationList(initializer, scope)
          : value(initializer, scope);
    return defineCode(
      "For",
      apply("BreakTargetThen", [
        apply("ForDeclarationThen", ["ctx", getLoop(tuple([])), init("s", "ctx")]),
      ]),
    );
  };

  const forInOf = (
    node: ts.ForInStatement | ts.ForOfStatement,
    scope: Scope,
    labels: string[],
  ): Code => {
    const isEnumerate = isForInStatement(node);
    const isAwait = isForOfStatement(node) && node.awaitModifier !== undefined;
    if (isAwait) isAsync = true;
    const id = loops.length + 1;
    loopCounts[currentFile] += 1;
    loops.push({
      id,
      file: currentFile,
      number: loopCounts[currentFile],
      suffix: getSuffix(currentFile, loopCounts[currentFile]),
    });
    const loopId = defineBasedId("Loop", currentFile, id, loopCounts[currentFile]);
    const initializer = node.initializer;
    const body = statement(node.statement, scope, []);
    let bind: CodeNode;
    let tdz: string[] = [];
    let tdzSlots: number[] = [];
    if (isVariableDeclarationList(initializer) && initializer.declarations.length === 0) {
      if (!isEnumerate || scope.isStrict) {
        throw new TlaTypeScriptError("tla-ts can't compile a declaration of no names", node);
      }
      words.add("let");
      if (!moduleNames.has("let")) identifiers.add("let");
      bind = apply("ResultThen", [
        "ctx",
        apply("AssignToThen", [
          applyStatic1(TEXT_VAL, "value"),
          apply("ResolveBinding", ["value.s", "ctx", codeUnits("let"), "FALSE"]),
        ]),
      ]);
    } else if (isVariableDeclarationList(initializer)) {
      const declaration = initializer.declarations[0];
      if (
        declaration.initializer !== undefined &&
        (!isEnumerate ||
          scope.isStrict ||
          isLexical(initializer) ||
          !isIdentifier(declaration.name))
      ) {
        throw new TlaTypeScriptError(
          "tla-ts can't compile an initializer in a for-in head to JS.tla yet",
          node,
        );
      }
      const names = getBoundNames(declaration.name);
      const pattern = binding(declaration.name, scope);
      const slot = scope.locals?.slots.get(declaration.name);
      if (isLexical(initializer) && slot !== undefined) {
        tdzSlots = [slot];
        bind = apply("ResultThen", [
          "ctx",
          apply("LocalInitialize", ["value.s", numeral(slot), applyStatic1(TEXT_VAL, "value")]),
        ]);
      } else if (isLexical(initializer)) {
        tdz = names;
        const kind = getResourceKind(initializer);
        if (kind !== "normal") words.add(kind === "sync-dispose" ? "dispose" : "asyncDispose");
        bind = letIn(
          [
            defineOperator("env", [], apply("NewDeclarativeEnvironment", ["value.s", "ctx.lex"])),
            defineOperator("iterCtx", [], apply("WithLex", ["ctx", "env.e"])),
            defineOperator(
              "s1",
              [],
              apply("BlockBindNames", [
                "env.s",
                "env.e",
                tuple(names.map(codeUnits)),
                getBool(isConst(initializer)),
              ]),
            ),
          ],
          apply("ResultThen", [
            "iterCtx",
            kind === "normal"
              ? pattern("s1", "iterCtx", applyStatic1(TEXT_VAL, "value"), "env.e")
              : checked(
                  "added",
                  apply("AddDisposableResource", [
                    "s1",
                    "env.e",
                    applyStatic1(TEXT_VAL, "value"),
                    string(kind),
                  ]),
                  pattern("added.s", "iterCtx", applyStatic1(TEXT_VAL, "value"), "env.e"),
                ),
          ]),
        );
      } else if (isIdentifier(declaration.name)) {
        bind = apply("ResultThen", [
          "ctx",
          apply("AssignToThen", [
            applyStatic1(TEXT_VAL, "value"),
            nameReference(declaration.name, scope)("value.s", "ctx"),
          ]),
        ]);
      } else {
        bind = apply("ResultThen", [
          "ctx",
          pattern("value.s", "ctx", applyStatic1(TEXT_VAL, "value"), "NoEnv"),
        ]);
      }
    } else if (isObjectLiteralExpression(initializer) || isArrayLiteralExpression(initializer)) {
      bind = apply("ResultThen", [
        "ctx",
        destructuring(initializer, scope)("value.s", "ctx", applyStatic1(TEXT_VAL, "value")),
      ]);
    } else {
      bind = apply("ResultThen", [
        "ctx",
        apply("AssignToThen", [
          applyStatic1(TEXT_VAL, "value"),
          reference(initializer, scope)("value.s", "ctx"),
        ]),
      ]);
    }
    const iterated =
      isVariableDeclarationList(initializer) && isUsing(initializer)
        ? apply("DisposeThen", [
            dot(applyStatic1(TEXT_VAL, "bound"), "lex"),
            body("bound.s", applyStatic1(TEXT_VAL, "bound")),
          ])
        : body("bound.s", applyStatic1(TEXT_VAL, "bound"));
    const next = apply("Call", ["s", "it.next", "it.iterator", tuple([])]);
    loops[id - 1].body = letIn(
      [defineOperator("it", [], "loop.it")],
      chain(
        [
          (rest) =>
            checked(
              "r",
              isAwait ? apply("AwaitThen", [next]) : next,
              ifThen(
                apply("~", [apply("IsObject", [applyStatic1(TEXT_VAL, "r")])]),
                apply("IteratorResultError", ["r.s", applyStatic1(TEXT_VAL, "r")]),
                rest,
              ),
            ),
          (rest) =>
            checked(
              "done",
              apply("IteratorComplete", ["r.s", applyStatic1(TEXT_VAL, "r")]),
              ifThen(applyStatic1(TEXT_VAL, "done"), applyStatic2(TEXT_OK, "done.s", "v"), rest),
            ),
          (rest) =>
            checked(
              "value",
              apply("Get", ["done.s", applyStatic1(TEXT_VAL, "r"), apply("SV", [string("value")])]),
              rest,
            ),
          (rest) => checked("bound", bind, rest, apply("ForInOfClose", ["loop", "it", "bound"])),
        ],
        apply("ForInOfStatementThen", ["ctx", "loop", "it", "v", iterated]),
        4,
      ),
    );
    const expression = value(node.expression, scope);
    const innerInitialized =
      isVariableDeclarationList(initializer) &&
      initializer.declarations[0]?.initializer !== undefined
        ? declarationList(initializer, scope)
        : undefined;
    const head =
      innerInitialized !== undefined
        ? checked("d", innerInitialized("s", "ctx"), expression("d.s", "ctx"))
        : tdz.length === 0
          ? expression(resetSlots("s", tdzSlots), "ctx")
          : letIn(
              [defineOperator("env", [], apply("NewDeclarativeEnvironment", ["s", "ctx.lex"]))],
              expression(
                apply("BlockBindNames", ["env.s", "env.e", tuple(tdz.map(codeUnits)), "FALSE"]),
                apply("WithLex", ["ctx", "env.e"]),
              ),
            );
    const printed = getPrintedText(node.expression);
    return defineCode(
      "ForInOf",
      apply("BreakTargetThen", [
        apply("ForInOfHeadThen", [
          "ctx",
          recordOf([
            ["id", loopId],
            ["labels", setOf(labels.map(codeUnits))],
            ["lets", tuple([])],
            ["it", "Empty"],
            [
              "iterationKind",
              string(isEnumerate ? "enumerate" : isAwait ? "async-iterate" : "iterate"),
            ],
            ["iteratorKind", string(isAwait ? "async" : "sync")],
            [
              "text",
              isEnumerate || isAwait || printed === undefined ? "Empty" : codeUnits(printed),
            ],
          ]),
          head,
        ]),
      ]),
    );
  };

  const switchStatement = (node: ts.SwitchStatement, scope: Scope): Code => {
    const clauses = node.caseBlock.clauses;
    const defaultIndex = clauses.findIndex(isDefaultClause);
    const runs: string[] = [];
    for (let index = clauses.length - 1; index >= 0; index--) {
      const list = statementList(clauses[index].statements, scope);
      const next = runs[0];
      runs.unshift(
        define(
          "CaseRun",
          ["s", "ctx", "v"],
          checked(
            "r",
            list("s", "ctx"),
            next === undefined
              ? applyStatic2(TEXT_OK, "r.s", apply("NextIterationValue", ["r.c", "v"]))
              : apply(next, ["r.s", "ctx", apply("NextIterationValue", ["r.c", "v"])]),
            apply("Abrupt", ["r.s", apply("UpdateEmpty", ["r.c", "v"])]),
          ),
        ),
      );
    }
    const order = clauses.map((_value, index) => index).filter((index) => index !== defaultIndex);
    let search: CodeNode =
      defaultIndex === -1
        ? applyStatic2(TEXT_OK, "s", "Undefined")
        : apply(runs[defaultIndex], ["s", "ctx", "Undefined"]);
    for (let position = order.length - 1; position >= 0; position--) {
      const index = order[position];
      const clause = clauses[index];
      if (!isCaseClause(clause)) continue;
      const selector = value(clause.expression, scope);
      const rest = define("CaseSearch", ["s", "ctx", "input"], search);
      search = checked(
        "r",
        selector("s", "ctx"),
        ifThen(
          apply("IsStrictlyEqual", ["input", applyStatic1(TEXT_VAL, "r")]),
          apply(runs[index], ["r.s", "ctx", "Undefined"]),
          apply(rest, ["r.s", "ctx", "input"]),
        ),
      );
    }
    const first = define("CaseSearch", ["s", "ctx", "input"], search);
    const discriminant = value(node.expression, scope);
    const declarations = getLexicalDeclarations(
      clauses.flatMap((clause) => [...clause.statements]),
      true,
    );
    const declared = blockDeclarations(declarations, scope);
    const evaluated = discriminant("s", "ctx");
    if (!hasBound(declarations, scope)) {
      return defineCode(
        "Switch",
        checked(
          "r",
          evaluated,
          apply("BreakTargetThen", [
            apply(first, [declared("r.s", "ctx"), "ctx", applyStatic1(TEXT_VAL, "r")]),
          ]),
        ),
      );
    }
    return defineCode(
      "Switch",
      checked(
        "r",
        evaluated,
        letIn(
          [defineOperator("env", [], apply("NewDeclarativeEnvironment", ["r.s", "ctx.lex"]))],
          apply("BreakTargetThen", [
            apply(first, [
              declared("env.s", apply("WithLex", ["ctx", "env.e"])),
              apply("WithLex", ["ctx", "env.e"]),
              applyStatic1(TEXT_VAL, "r"),
            ]),
          ]),
        ),
      ),
    );
  };

  const tryStatement = (node: ts.TryStatement, scope: Scope): Code => {
    const tryBlock = block(node.tryBlock.statements, scope);
    const clause = node.catchClause;
    const steps: Step[] = [letStep(["r", tryBlock("s", "ctx")])];
    if (clause !== undefined) {
      const catchBlock = block(clause.block.statements, scope);
      const parameter = clause.variableDeclaration;
      const slot = parameter === undefined ? undefined : scope.locals?.slots.get(parameter.name);
      const handler =
        parameter === undefined
          ? catchBlock("r.s", "ctx")
          : slot !== undefined
            ? catchBlock(
                dot(apply("LocalInitialize", ["r.s", numeral(slot), "r.c.value"]), "s"),
                "ctx",
              )
            : letIn(
                [
                  defineOperator("env", [], apply("NewCatchEnvironment", ["r.s", "ctx.lex"])),
                  defineOperator("cctx", [], apply("WithLex", ["ctx", "env.e"])),
                  defineOperator(
                    "b",
                    [],
                    binding(parameter.name, scope)(
                      apply("BlockBindNames", [
                        "env.s",
                        "env.e",
                        tuple(getBoundNames(parameter.name).map(codeUnits)),
                        "FALSE",
                      ]),
                      "cctx",
                      "r.c.value",
                      "env.e",
                    ),
                  ),
                ],
                ifThen(apply("IsAbrupt", ["b"]), "b", catchBlock("b.s", "cctx")),
              );
      steps.push(
        letStep([
          "c",
          ifThen(
            apply("=", ["r.c.type", string("throw")]),
            ifThen(apply("IsExiting", ["r.s"]), "r", handler),
            "r",
          ),
        ]),
      );
    } else steps.push(letStep(["c", "r"]));
    return defineCode(
      "Try",
      chain(
        steps,
        node.finallyBlock === undefined
          ? apply("UpdateEmptyThen", ["Undefined", "c"])
          : ifThen(
              apply("IsExiting", ["c.s"]),
              apply("UpdateEmptyThen", ["Undefined", "c"]),
              apply("TryFinallyThen", [
                "c.c",
                block(node.finallyBlock.statements, scope)("c.s", "ctx"),
              ]),
            ),
      ),
    );
  };

  const script = (sourceFile: ts.SourceFile) => {
    const statements = sourceFile.statements;
    const isStrict = hasUseStrict(statements);
    const scope: Scope = { isStrict, isAsyncGenerator: false };
    const lexical = getLexicalDeclarations(statements, false);
    const lexicalNames = lexical.flatMap((declaration) => declaration.names);
    const varScoped = getVarScoped(statements);
    const functions = getFunctionsToInitialize(varScoped.functions);
    const functionNames = functions.map((declaration) => declaration.name?.text ?? "default");
    const declaredVarNames = dedupe(varScoped.names).filter(
      (name) =>
        !functionNames.includes(name) &&
        !varScoped.functions.some((declaration) => declaration.name?.text === name),
    );
    const steps: Step[] = [
      functions.length === 0
        ? letStep(["env", "s.globalEnv"])
        : letStep(["env", "s.globalEnv"], ["ctx", apply("ScriptContext", ["s"])]),
      (rest) =>
        ifThen(
          exists(
            [boundIn("n", setOf([...lexicalNames, ...dedupe(varScoped.names)].map(codeUnits)))],
            apply("HasLexicalDeclaration", ["s", "env", "n"]),
          ),
          apply("ThrowError", ["s", string("SyntaxError")]),
          rest,
        ),
      (rest) =>
        checked(
          "restricted",
          apply("AnyRestrictedGlobal", ["s", "env", tuple(lexicalNames.map(codeUnits))]),
          ifThen(
            applyStatic1(TEXT_VAL, "restricted"),
            apply("ThrowError", ["restricted.s", string("SyntaxError")]),
            rest,
          ),
        ),
      (rest) =>
        checked(
          "fnCheck",
          apply("CheckGlobalNames", [
            "restricted.s",
            "env",
            tuple([...functionNames].reverse().map(codeUnits)),
            "TRUE",
          ]),
          rest,
        ),
      (rest) =>
        checked(
          "varCheck",
          apply("CheckGlobalNames", [
            "fnCheck.s",
            "env",
            tuple(declaredVarNames.map(codeUnits)),
            "FALSE",
          ]),
          rest,
        ),
    ];
    const hoisted = isStrict ? [] : getHoistableFunctions(statements);
    if (hoisted.length > 0) {
      steps.push((rest) =>
        checked(
          "hoist",
          apply("HoistGlobalFunctions", [
            "varCheck.s",
            "env",
            tuple(
              hoisted.map((declaration) =>
                recordOf([
                  ["name", codeUnits(declaration.name?.text ?? "*default*")],
                  ["site", getSite(declaration)],
                ]),
              ),
            ),
            setOf([...functionNames, ...declaredVarNames].map(codeUnits)),
          ]),
          rest,
        ),
      );
    }
    let state = hoisted.length > 0 ? "hoist.s" : "varCheck.s";
    for (let index = 0; index < lexical.length; index++) {
      const declaration = lexical[index];

      const created = apply("CreateGlobalLexicalNames", [
        state,
        "env",
        tuple(declaration.names.map(codeUnits)),
        getBool(declaration.isConst),
      ]);
      steps.push((rest) => checked(`x${index + 1}`, created, rest));
      state = `x${index + 1}.s`;
    }
    for (let index = 0; index < functions.length; index++) {
      const declaration = functions[index];

      const instantiate = instantiateFunction(declaration, scope);
      const instantiated = instantiate(state, "ctx");
      steps.push(letStep([`g${index + 1}`, instantiated]), (rest) =>
        checked(
          `h${index + 1}`,
          apply("CreateGlobalFunctionBinding", [
            `g${index + 1}.s`,
            "env",
            codeUnits(declaration.name?.text ?? "default"),
            applyStatic1(TEXT_VAL, `g${index + 1}`),
            "FALSE",
          ]),
          rest,
        ),
      );
      state = `h${index + 1}.s`;
    }
    const varState = state;
    steps.push((rest) =>
      checked(
        "i",
        apply("CreateGlobalVars", [varState, "env", tuple(declaredVarNames.map(codeUnits))]),
        rest,
      ),
    );
    return define(
      "Script",
      ["s"],
      chain(steps, statementList(statements, scope)("i.s", apply("ScriptContext", ["i.s"]))),
    );
  };

  const evalCode = (sourceFile: ts.SourceFile, isStrictCaller: boolean) => {
    const statements = sourceFile.statements;
    const isStrict = isStrictCaller || hasUseStrict(statements);
    const scope: Scope = { isStrict, isAsyncGenerator: false };
    const lexical = getLexicalDeclarations(statements, false);
    const varScoped = getVarScoped(statements);
    const varNames = dedupe(varScoped.names);
    const functions = getFunctionsToInitialize(varScoped.functions);
    const functionNames = functions.map((declaration) => declaration.name?.text ?? "default");
    const declaredVarNames = varNames.filter(
      (name) =>
        !functionNames.includes(name) &&
        !varScoped.functions.some((declaration) => declaration.name?.text === name),
    );
    const isGlobal = () =>
      apply("=", [dot(apply("E", ["s", "ctx.var"]), "kind"), string("global")]);
    const steps: Step[] = [];
    let state = "s";
    if (!isStrict) {
      steps.push(
        (rest) =>
          ifThen(
            apply("/\\", [
              isGlobal(),
              exists(
                [boundIn("n", setOf(varNames.map(codeUnits)))],
                apply("HasLexicalDeclaration", ["s", "ctx.var", "n"]),
              ),
            ]),
            apply("ThrowError", ["s", string("SyntaxError")]),
            rest,
          ),
        (rest) =>
          checked(
            "clash",
            apply("EvalVarClash", [
              "s",
              dot(apply("E", ["s", "ctx.lex"]), "outer"),
              "ctx.var",
              tuple(varNames.map(codeUnits)),
            ]),
            ifThen(
              applyStatic1(TEXT_VAL, "clash"),
              apply("ThrowError", ["clash.s", string("SyntaxError")]),
              rest,
            ),
          ),
      );
      state = "clash.s";
    }
    const checkedState = state;
    steps.push(
      (rest) =>
        checked(
          "fnCheck",
          ifThen(
            isGlobal(),
            apply("CheckGlobalNames", [
              checkedState,
              "ctx.var",
              tuple([...functionNames].reverse().map(codeUnits)),
              "TRUE",
            ]),
            applyStatic2(TEXT_OK, checkedState, "Empty"),
          ),
          rest,
        ),
      (rest) =>
        checked(
          "varCheck",
          ifThen(
            isGlobal(),
            apply("CheckGlobalNames", [
              "fnCheck.s",
              "ctx.var",
              tuple(declaredVarNames.map(codeUnits)),
              "FALSE",
            ]),
            applyStatic2(TEXT_OK, "fnCheck.s", "Empty"),
          ),
          rest,
        ),
    );
    state = "varCheck.s";
    const hoisted = isStrict ? [] : getHoistableFunctions(statements);
    if (hoisted.length > 0) {
      steps.push((rest) =>
        checked(
          "hoist",
          apply("HoistFunctions", [
            "varCheck.s",
            "ctx.lex",
            "ctx.var",
            tuple(
              hoisted.map((declaration) =>
                recordOf([
                  [
                    "BindingIdentifier",
                    recordOf([["name", codeUnits(declaration.name?.text ?? "*default*")]]),
                  ],
                  ["site", getSite(declaration)],
                ]),
              ),
            ),
            setOf([...functionNames, ...declaredVarNames].map(codeUnits)),
            "TRUE",
          ]),
          rest,
        ),
      );
      state = "hoist.s";
    }
    for (let index = 0; index < lexical.length; index++) {
      const declaration = lexical[index];
      const created = apply("CreateGlobalLexicalNames", [
        state,
        "ctx.lex",
        tuple(declaration.names.map(codeUnits)),
        getBool(declaration.isConst),
      ]);
      steps.push((rest) => checked(`x${index + 1}`, created, rest));
      state = `x${index + 1}.s`;
    }
    for (let index = 0; index < functions.length; index++) {
      const declaration = functions[index];
      const instantiated = instantiateFunction(declaration, scope)(state, "ctx");
      const name = codeUnits(declaration.name?.text ?? "default");
      steps.push(letStep([`g${index + 1}`, instantiated]), (rest) =>
        checked(
          `h${index + 1}`,
          ifThen(
            isGlobal(),
            apply("CreateGlobalFunctionBinding", [
              `g${index + 1}.s`,
              "ctx.var",
              name,
              applyStatic1(TEXT_VAL, `g${index + 1}`),
              "TRUE",
            ]),
            apply("BindEvalName", [
              `g${index + 1}.s`,
              "ctx.var",
              name,
              applyStatic1(TEXT_VAL, `g${index + 1}`),
              "TRUE",
            ]),
          ),
          rest,
        ),
      );
      state = `h${index + 1}.s`;
    }
    const varState = state;
    steps.push((rest) =>
      checked(
        "i",
        apply("CreateEvalVars", [
          varState,
          "ctx.var",
          isGlobal(),
          tuple(declaredVarNames.map(codeUnits)),
        ]),
        rest,
      ),
    );
    const name = define(
      "Eval",
      ["s", "ctx"],
      chain(
        steps,
        checked(
          "r",
          statementList(statements, scope)("i.s", "ctx"),
          ifThen(
            apply("=", [applyStatic1(TEXT_VAL, "r"), "Empty"]),
            applyStatic2(TEXT_OK, "r.s", "Undefined"),
            "r",
          ),
        ),
      ),
    );
    return {
      name,
      isStrict,
      hasBody: statements.length > 0,
      containsArguments: getContainsArguments(sourceFile),
    };
  };

  const getTargets = (file: ProgramFile) =>
    file.targets.size === 0
      ? tuple([])
      : [...file.targets]
          .map((target) =>
            parenthesized(
              apply(":>", [
                codeUnits(target[0]),
                numeral(target[1] === 0 ? 0 : fileIds[target[1] - 1]),
              ]),
            ),
          )
          .reduce((left, right) => apply("@@", [left, right]));
  const getNames = (file: ProgramFile) => setOf((file.names ?? []).map(codeUnits));
  const getFailures = (file: ProgramFile) => {
    const failures = [...(file.failures ?? [])].filter(
      (failure) => file.targets.get(failure[0]) === 0,
    );
    return failures.length === 0
      ? tuple([])
      : failures
          .map((failure) =>
            parenthesized(
              apply(":>", [
                codeUnits(failure[0]),
                recordOf([
                  ["name", codeUnits(failure[1].name)],
                  ["code", codeUnits(failure[1].code)],
                  ["message", codeUnits(failure[1].message)],
                  ["hasUrl", getBool(failure[1].url !== undefined)],
                  ["url", codeUnits(failure[1].url ?? "")],
                ]),
              ]),
            ),
          )
          .reduce((left, right) => apply("@@", [left, right]));
  };

  const moduleCode = (file: ProgramFile, number: number) => {
    const statements = file.sourceFile.statements;
    const scope: Scope = { isStrict: true, isAsyncGenerator: false };
    const getRequest = (node: ts.ImportDeclaration | ts.ExportDeclaration) => {
      const specifier = node.moduleSpecifier;
      if (specifier === undefined || !isStringLiteral(specifier)) return undefined;
      if (!file.targets.has(specifier.text)) {
        throw new TlaTypeScriptError(`tla-ts can't load the module ${specifier.text}`, node);
      }
      const attributes = (node.attributes?.elements ?? []).map((element) =>
        isStringLiteral(element.value)
          ? parenthesized(
              apply(":>", [codeUnits(element.name.text), codeUnits(element.value.text)]),
            )
          : undefined,
      );
      if (attributes.some((attribute) => attribute === undefined)) {
        throw new TlaTypeScriptError("tla-ts can't read this import attribute", node);
      }
      const request = recordOf([
        ["specifier", codeUnits(specifier.text)],
        [
          "attributes",
          attributes.length === 0
            ? "NoAttributes"
            : attributes
                .flatMap((attribute) => attribute ?? [])
                .reduce((left, right) => apply("@@", [left, right])),
        ],
      ]);
      return { request, text: printCode(request) };
    };
    const imports: CodeNode[] = [];
    const importedNames: string[] = [];
    const exports: CodeNode[] = [];
    const requests: { request: CodeNode; text: string }[] = [];
    for (const innerStatement of statements) {
      if (
        isImportEqualsDeclaration(innerStatement) ||
        (isExportAssignment(innerStatement) && innerStatement.isExportEquals === true)
      ) {
        throw new TlaTypeScriptError(
          "tla-ts can't compile TypeScript's CommonJS syntax to JS.tla",
          innerStatement,
        );
      }
      const clause = isImportDeclaration(innerStatement) ? innerStatement.importClause : undefined;
      if (isImportDeclaration(innerStatement)) {
        const request = getRequest(innerStatement);
        if (request === undefined) continue;
        requests.push(request);
        if (clause?.phaseModifier !== undefined) {
          throw new TlaTypeScriptError(
            "tla-ts can't import a module's source or defer it yet",
            innerStatement,
          );
        }
        const getEntry = (importName: CodeNode, localName: string) => {
          importedNames.push(localName);
          return recordOf([
            ["request", request.request],
            ["isNamespace", "FALSE"],
            ["isSource", "FALSE"],
            ["importName", importName],
            ["localName", codeUnits(localName)],
          ]);
        };
        if (clause?.name !== undefined)
          imports.push(getEntry(codeUnits("default"), clause.name.text));
        const bindings = clause?.namedBindings;
        if (bindings !== undefined && isNamespaceImport(bindings)) {
          importedNames.push(bindings.name.text);
          imports.push(
            recordOf([
              ["request", request.request],
              ["isNamespace", "TRUE"],
              ["isSource", "FALSE"],
              ["isDeferred", "FALSE"],
              ["importName", tuple([])],
              ["localName", codeUnits(bindings.name.text)],
            ]),
          );
        }
        if (bindings !== undefined && isNamedImports(bindings)) {
          for (const element of bindings.elements)
            imports.push(
              getEntry(codeUnits((element.propertyName ?? element.name).text), element.name.text),
            );
        }
        continue;
      }
      if (isExportDeclaration(innerStatement)) {
        const request = getRequest(innerStatement);
        if (request !== undefined) requests.push(request);
        const innerClause = innerStatement.exportClause;
        const getExportEntry = (exportName: CodeNode, kind: string, importName: CodeNode) =>
          apply("ExportEntry", [
            exportName,
            request?.request ?? "Empty",
            string(kind),
            importName,
            tuple([]),
          ]);
        if (request === undefined && innerClause !== undefined && isNamedExports(innerClause)) {
          for (const element of innerClause.elements)
            exports.push(
              apply("LocalExport", [
                codeUnits(element.name.text),
                codeUnits((element.propertyName ?? element.name).text),
              ]),
            );
        } else if (innerClause === undefined) {
          exports.push(getExportEntry(tuple([]), "star", tuple([])));
        } else if (isNamespaceExport(innerClause)) {
          exports.push(getExportEntry(codeUnits(innerClause.name.text), "namespace", tuple([])));
        } else {
          for (const element of innerClause.elements)
            exports.push(
              getExportEntry(
                codeUnits(element.name.text),
                "name",
                codeUnits((element.propertyName ?? element.name).text),
              ),
            );
        }
        continue;
      }
      if (isExportAssignment(innerStatement)) {
        exports.push(apply("LocalExport", [codeUnits("default"), codeUnits("*default*")]));
        continue;
      }
      if (!isExported(innerStatement)) continue;
      if (isVariableStatement(innerStatement)) {
        for (const name of getDeclaredNames(innerStatement.declarationList))
          exports.push(apply("LocalExport", [codeUnits(name), codeUnits(name)]));
      } else if (isFunctionDeclaration(innerStatement) || isClassDeclaration(innerStatement)) {
        const name = getDeclaredName(innerStatement);
        exports.push(
          apply("LocalExport", [
            codeUnits(hasModifier(innerStatement, SK.DefaultKeyword) ? "default" : name),
            codeUnits(name),
          ]),
        );
      } else {
        throw new TlaTypeScriptError(
          `tla-ts can't export ${ts.SyntaxKind[innerStatement.kind]} from a module to JS.tla`,
          innerStatement,
        );
      }
    }
    const lexical = statements.flatMap((innerStatement): LexicalDeclaration[] =>
      isFunctionDeclaration(innerStatement)
        ? [
            {
              names: [getDeclaredName(innerStatement)],
              nodes: [innerStatement],
              isConst: false,
              fn: innerStatement,
            },
          ]
        : isClassDeclaration(innerStatement)
          ? [
              {
                names: [getDeclaredName(innerStatement)],
                nodes: [innerStatement],
                isConst: false,
                fn: undefined,
              },
            ]
          : isExportAssignment(innerStatement)
            ? [{ names: ["*default*"], nodes: [innerStatement], isConst: false, fn: undefined }]
            : getLexicalDeclarations([innerStatement], false),
    );
    const varNames = dedupe(
      getVarScoped(statements.filter((innerStatement) => !isFunctionDeclaration(innerStatement)))
        .names,
    );
    moduleNames = new Set([
      ...varNames,
      ...lexical.flatMap((declaration) => declaration.names),
      ...importedNames,
    ]);
    const declared = lexical.flatMap((declaration) =>
      declaration.fn === undefined
        ? []
        : [
            {
              instantiate: instantiateFunction(declaration.fn, scope),
              mode: "initialize" as const,
              name: declaration.names[0],
              slot: 0,
            },
          ],
    );
    const declarations = define(
      "ModuleDeclarations",
      ["s", "ctx"],
      chain(
        [
          letStep(
            ["env", "ctx.lex"],
            [
              "s1",
              apply("CreateVarBindings", [
                "s",
                "env",
                tuple(varNames.map(codeUnits)),
                "env",
                "FALSE",
                setOf([]),
              ]),
            ],
          ),
          letStep(["s2", createLexicalDeclarations(lexical, "s1", "env")]),
        ],
        applyStatic2(TEXT_OK, instantiateDeclarations(declared, "s2", "ctx", "env"), "Empty"),
      ),
    );
    const bodyOrigin = addBody(statementList(statements, scope));
    const seen = new Set<string>();
    const dedupedRequests = requests.filter((request) => {
      const isNew = !seen.has(request.text);
      seen.add(request.text);
      return isNew;
    });
    addDefinition(
      defineOperator(
        `ModuleNode${moduleKeys[number - 1]}`,
        [],
        recordOf([
          ["file", numeral(fileIds[number - 1])],
          ["kind", string("module")],
          ["facade", numeral(file.facade === undefined ? 0 : fileIds[file.facade - 1])],
          [
            "body",
            recordOf([
              ["code", getBasedNumber("Body", bodyOrigin.file, bodyOrigin.id, bodyOrigin.number)],
            ]),
          ],
          ["hasTopLevelAwait", getBool(hasTopLevelAwait(file.sourceFile))],
          ["imports", tuple(imports)],
          ["exports", tuple(exports)],
          ["requests", tuple(dedupedRequests.map((request) => request.request))],
          [
            "phases",
            tuple(
              dedupedRequests.map((request) =>
                recordOf([
                  ["request", request.request],
                  ["phase", string("evaluation")],
                ]),
              ),
            ),
          ],
          ["targets", getTargets(file)],
          ["names", getNames(file)],
          ["failures", getFailures(file)],
        ]),
      ),
    );
    return declarations;
  };

  const commonJsCode = (file: ProgramFile, number: number) => {
    const directory = file.path.slice(0, Math.max(file.path.lastIndexOf("/"), 1));
    const addNode = (code: Operand) =>
      addDefinition(
        defineOperator(
          `ModuleNode${moduleKeys[number - 1]}`,
          [],
          recordOf([
            ["file", numeral(fileIds[number - 1])],
            ["kind", string("commonjs")],
            ["code", code],
            ["filename", codeUnits(file.path)],
            ["dirname", codeUnits(directory)],
            ["targets", getTargets(file)],
            ["names", getNames(file)],
            ["failures", getFailures(file)],
            ["exportNames", tuple(file.exportNames.map(codeUnits))],
            ["missing", setOf([...(file.missingRequires ?? [])].map(codeUnits))],
          ]),
        ),
      );
    // A module with an early error has no code, which Node fails to compile where it runs it.
    if (file.isRejected === true) {
      addNode("None");
      return undefined;
    }
    const innerStatement = file.sourceFile.statements[0];
    const wrapper =
      isExpressionStatement(innerStatement) && isParenthesizedExpression(innerStatement.expression)
        ? innerStatement.expression.expression
        : undefined;
    if (wrapper === undefined || !isFunctionExpression(wrapper)) {
      throw new TlaTypeScriptError("tla-ts can't read this CommonJS module", innerStatement);
    }
    if (getMayUseArguments(wrapper.body, filePositions, currentFilePositions)) {
      throw new TlaTypeScriptError(
        "tla-ts can't read the arguments of the function that Node wraps a CommonJS module in",
        innerStatement,
      );
    }
    if (number === 1) keptByWrapper.set(wrapper, internalKeys);
    commonJsWrappers.add(wrapper);
    const code = functionCode(
      { node: wrapper, parameters: wrapper.parameters, body: wrapper.body, kind: "normal" },
      { isStrict: false, isAsyncGenerator: false },
    );
    addNode(code);
    return undefined;
  };

  const entry = files[0];
  if (entry.kind === "script" && files.length > 1) {
    addDefinition(
      defineOperator(
        `ModuleNode${moduleKeys[0]}`,
        [],
        recordOf([
          ["file", numeral(fileIds[0])],
          ["kind", string("script")],
          ["targets", getTargets(entry)],
          ["names", getNames(entry)],
          ["failures", getFailures(entry)],
        ]),
      ),
    );
  }
  // A JSON file's node: its text without a byte order mark, which Node strips, where it's valid.
  const jsonCode = (file: ProgramFile, number: number) => {
    addDefinition(
      defineOperator(
        `ModuleNode${moduleKeys[number - 1]}`,
        [],
        recordOf([
          ["file", numeral(fileIds[number - 1])],
          ["kind", string("json")],
          ["isValid", getBool(file.json !== undefined)],
          ["text", codeUnits((file.json ?? "").replace(/^\uFEFF/, ""))],
        ]),
      ),
    );
    return undefined;
  };
  // An ES module with an early error, which Node fails to parse where it loads it.
  const rejectedCode = (number: number) => {
    addDefinition(
      defineOperator(
        `ModuleNode${moduleKeys[number - 1]}`,
        [],
        recordOf([
          ["file", numeral(fileIds[number - 1])],
          ["kind", string("rejected")],
        ]),
      ),
    );
    return undefined;
  };
  const hostCode = (file: ProgramFile, number: number) => {
    const innerStatement = file.sourceFile.statements[0];
    const wrapper =
      isExpressionStatement(innerStatement) && isParenthesizedExpression(innerStatement.expression)
        ? innerStatement.expression.expression
        : undefined;
    if (wrapper === undefined || !isFunctionExpression(wrapper)) {
      throw new TlaTypeScriptError(
        "tla-ts can't read the host's code for import()",
        innerStatement,
      );
    }
    const code = functionCode(
      { node: wrapper, parameters: wrapper.parameters, body: wrapper.body, kind: "normal" },
      { isStrict: true, isAsyncGenerator: false },
    );
    addDefinition(
      defineOperator(
        `ModuleNode${moduleKeys[number - 1]}`,
        [],
        recordOf([
          ["file", numeral(fileIds[number - 1])],
          ["kind", string("host")],
          ["code", code],
        ]),
      ),
    );
    return undefined;
  };
  const unitSourceTextDefs = new Map<number, CodeNode>();
  const globalStore = getCodeStore();
  const compileFileDirect = (file: ProgramFile, index: number) =>
    file.kind === "host"
      ? hostCode(file, index + 1)
      : file.kind === "module"
        ? file.isRejected === true
          ? rejectedCode(index + 1)
          : moduleCode(file, index + 1)
        : file.kind === "commonjs"
          ? commonJsCode(file, index + 1)
          : file.kind === "json"
            ? jsonCode(file, index + 1)
            : undefined;
  const createRecorder = (fileIndex: number): UnitAssumptionRecorder => {
    const summary = fileScanSummaries[fileIndex];
    const usedDeclaredNames = new Set<string>();
    const usedUndeclaredNames = new Set<string>();
    const checkedEscapingTrue = new Set<string>();
    const checkedEscapingFalse = new Set<string>();
    const checkedOccSingle = new Set<string>();
    const checkedOccMulti = new Set<string>();
    const envReads = new Map<string, string | undefined>();
    return {
      usedDeclaredNames,
      usedUndeclaredNames,
      checkedEscapingTrue,
      checkedEscapingFalse,
      checkedOccSingle,
      checkedOccMulti,
      envReads,
      usesDynamicImport: false,
      recordDeclared(name, result) {
        if (result) {
          const localId = summary?.refNameIds.get(name);
          if (localId === undefined || (summary!.localFlags[localId] & 1) === 0) {
            usedDeclaredNames.add(name);
          }
        } else {
          usedUndeclaredNames.add(name);
        }
      },
      recordEscaping(name, result) {
        if (result) {
          const localId = summary?.refNameIds.get(name);
          if (localId === undefined || (summary!.localFlags[localId] & 2) === 0) {
            checkedEscapingTrue.add(name);
          }
        } else {
          checkedEscapingFalse.add(name);
        }
      },
      recordOccurrence(key, isUnnamed) {
        if (isUnnamed) {
          checkedOccSingle.add(key);
        } else {
          const localId = summary?.refNameIds.get(key);
          const localCount = localId === undefined ? 0 : summary!.localOcc[localId];
          if (localCount <= 1) checkedOccMulti.add(key);
        }
      },
      recordEnv(name, val) {
        if (!envReads.has(name)) envReads.set(name, val);
      },
    };
  };
  const blitVerifiedUnit = (unit: CompiledFileUnit, index: number) => {
    const fileNum = index + 1;
    const offset = globalStore.blitRows(unit.rows, unit.uniqueTextFlags);
    const defs = unit.definitions;
    for (let i = 0; i < defs.length; i++) {
      definitions.push(defs[i] + offset);
      definitionFiles.push(fileNum);
    }
    unitSourceTextDefs.set(index, unit.sourceTextDef + offset);
    const codeBase = codes.length;
    const codeDefs = unit.codeDefs;
    for (let i = 0; i < codeDefs.length; i++) {
      codeCounts[fileNum] += 1;
      const localNum = codeCounts[fileNum];
      const def = codeDefs[i];
      codes.push({
        id: codes.length + 1,
        file: fileNum,
        number: localNum,
        suffix: getSuffix(fileNum, localNum),
        definition: def === -1 ? undefined : def + offset,
      });
    }
    const emptyLocals = unit.emptyFunctionCodeLocalNumbers;
    for (let i = 0; i < emptyLocals.length; i++) {
      emptyFunctionCodes.push(codeBase + emptyLocals[i]);
    }
    const loopBodies = unit.loopBodies;
    for (let i = 0; i < loopBodies.length; i++) {
      loopCounts[fileNum] += 1;
      const localNum = loopCounts[fileNum];
      const body = loopBodies[i];
      loops.push({
        id: loops.length + 1,
        file: fileNum,
        number: localNum,
        suffix: getSuffix(fileNum, localNum),
        body: body === -1 ? undefined : body + offset,
      });
    }
    const bodyNodes = unit.bodyNodes;
    for (let i = 0; i < bodyNodes.length; i++) {
      const node = bodyNodes[i] + offset;
      bodies.push(() => node);
      bodyCounts[fileNum] += 1;
      bodyOrigins.push({ id: bodies.length, file: fileNum, number: bodyCounts[fileNum] });
    }
    const instNodes = unit.instantiationNodes;
    for (let i = 0; i < instNodes.length; i++) {
      const node = instNodes[i] + offset;
      instantiations.push(() => node);
      instCounts[fileNum] += 1;
      instOrigins.push({ id: instantiations.length, file: fileNum, number: instCounts[fileNum] });
    }
    for (let i = 0; i < unit.templatesCount; i++) {
      templateCounts[fileNum] += 1;
      templates.push({ id: templates.length + 1, file: fileNum, number: templateCounts[fileNum] });
    }
    const rtClasses = unit.runtimeNamedClasses;
    for (let i = 0; i < rtClasses.length; i++) {
      runtimeNamedClasses.push(rtClasses[i] + offset);
    }
    if (unit.usesSiteBase) siteFiles[fileNum] = 1;
    if (unit.isAsync) isAsync = true;
    for (let i = 0; i < unit.words.length; i++) allWords.add(unit.words[i]);
    for (let i = 0; i < unit.identifiers.length; i++) allIdentifiers.add(unit.identifiers[i]);
    return unit.moduleDeclarationsName === "" ? undefined : unit.moduleDeclarationsName;
  };
  const moduleDeclarations = files.map((file, index) => {
    moduleNames = new Set();
    const verified = candidateUnits[index];
    if (verified !== undefined) {
      return blitVerifiedUnit(verified, index);
    }
    currentFile = index + 1;
    setCurrentSourceFile(file.sourceFile);
    const unitKey = unitKeys[index];
    if (unitKey === undefined) {
      return compileFileDirect(file, index);
    }
    const defStart = definitions.length;
    const codeStart = codes.length;
    const loopStart = loops.length;
    const bodyStart = bodies.length;
    const instStart = instantiations.length;
    const templateStart = templates.length;
    const emptyStart = emptyFunctionCodes.length;
    const classStart = runtimeNamedClasses.length;
    const prevIsAsync = isAsync;
    isAsync = false;
    const fileWords = new Set<string>();
    const fileIdentifiers = new Set<string>();
    words = fileWords;
    identifiers = fileIdentifiers;
    const recorder = createRecorder(index);
    activeRecorder = recorder;
    const fileStore = new CodeStore(true, 1024);
    swapCodeStore(fileStore);
    let declName: string | undefined;
    let bodyNodes: Int32Array;
    let instNodes: Int32Array;
    let sourceTextDef: CodeNode;
    try {
      declName = compileFileDirect(file, index);
      const bodyCount = bodies.length - bodyStart;
      bodyNodes = new Int32Array(bodyCount);
      for (let i = 0; i < bodyCount; i++) {
        bodyNodes[i] = bodies[bodyStart + i]("s", "ctx");
      }
      const instCount = instantiations.length - instStart;
      instNodes = new Int32Array(instCount);
      for (let i = 0; i < instCount; i++) {
        instNodes[i] = instantiations[instStart + i]("s", "ctx");
      }
      const segText = (sourceSegments.get(file.sourceFile) ?? [])
        .map((segment) => getOriginalText(file.sourceFile).slice(segment.start, segment.end))
        .join("");
      sourceTextDef = defineOperator(`SourceText${moduleKeys[index]}`, [], getSourceUnits(segText));
    } finally {
      swapCodeStore(globalStore);
      activeRecorder = undefined;
      words = allWords;
      identifiers = allIdentifiers;
    }
    const fileIsAsync = isAsync;
    isAsync = prevIsAsync || fileIsAsync;
    for (const word of fileWords) allWords.add(word);
    for (const id of fileIdentifiers) allIdentifiers.add(id);
    const unitDefs = new Int32Array(definitions.length - defStart);
    for (let i = 0; i < unitDefs.length; i++) unitDefs[i] = definitions[defStart + i];
    const unitCodeDefs = new Int32Array(codes.length - codeStart);
    for (let i = 0; i < unitCodeDefs.length; i++) {
      const def = codes[codeStart + i].definition;
      unitCodeDefs[i] = def === undefined ? -1 : def;
    }
    const unitLoopBodies = new Int32Array(loops.length - loopStart);
    for (let i = 0; i < unitLoopBodies.length; i++) {
      const body = loops[loopStart + i].body;
      unitLoopBodies[i] = body === undefined ? -1 : body;
    }
    const unitRuntimeClasses = new Int32Array(runtimeNamedClasses.length - classStart);
    for (let i = 0; i < unitRuntimeClasses.length; i++) {
      unitRuntimeClasses[i] = runtimeNamedClasses[classStart + i];
    }
    const unitEmptyLocals = new Int32Array(emptyFunctionCodes.length - emptyStart);
    for (let i = 0; i < unitEmptyLocals.length; i++) {
      unitEmptyLocals[i] = emptyFunctionCodes[emptyStart + i] - codeStart;
    }
    const summary = fileScanSummaries[index];
    const rows = fileStore.getRows();
    const modKey = moduleKeys[index];
    const codePrefix = `Code${modKey}_`;
    const loopPrefix = `Loop${modKey}_`;
    const declPrefix = `ModuleDeclarations${modKey}_`;
    const modNodeName = `ModuleNode${modKey}`;
    const srcTextName = `SourceText${modKey}`;
    const baseSuffix = `Base${modKey}`;
    const uniqueTextFlags = new Uint8Array(rows.texts.length);
    for (let i = 0; i < rows.texts.length; i++) {
      const text = rows.texts[i];
      if (fileStore.textIds.get(text) !== i) {
        uniqueTextFlags[i] = 1;
      } else if (
        text.includes(modKey) &&
        !text.startsWith(codePrefix) &&
        !text.startsWith(loopPrefix) &&
        !text.startsWith(declPrefix) &&
        text !== modNodeName &&
        text !== srcTextName &&
        !text.endsWith(baseSuffix)
      ) {
        uniqueTextFlags[i] = 1;
      }
    }
    const unit: CompiledFileUnit = {
      rows,
      uniqueTextFlags,
      definitions: unitDefs,
      sourceTextDef,
      codeDefs: unitCodeDefs,
      loopBodies: unitLoopBodies,
      bodyNodes,
      instantiationNodes: instNodes,
      runtimeNamedClasses: unitRuntimeClasses,
      emptyFunctionCodeLocalNumbers: unitEmptyLocals,
      templatesCount: templates.length - templateStart,
      usesSiteBase: siteFiles[index + 1] === 1,
      moduleDeclarationsName: declName ?? "",
      isAsync: fileIsAsync,
      usesDynamicImport: recorder.usesDynamicImport,
      words: [...fileWords],
      identifiers: [...fileIdentifiers],
      scanNames: summary?.refNames ?? [],
      scanOcc: summary?.localOcc ?? new Int32Array(0),
      scanFlags: summary?.localFlags ?? new Uint8Array(0),
      usedDeclaredNames: [...recorder.usedDeclaredNames],
      usedUndeclaredNames: [...recorder.usedUndeclaredNames],
      checkedEscapingTrue: [...recorder.checkedEscapingTrue],
      checkedEscapingFalse: [...recorder.checkedEscapingFalse],
      checkedOccSingle: [...recorder.checkedOccSingle],
      checkedOccMulti: [...recorder.checkedOccMulti],
      envReads: [...recorder.envReads],
    };
    saveCompiledFileUnit(unitKey, unit);
    const offset = globalStore.blitRows(unit.rows, unit.uniqueTextFlags);
    for (let i = defStart; i < definitions.length; i++) definitions[i] += offset;
    for (let i = codeStart; i < codes.length; i++) {
      const def = codes[i].definition;
      if (def !== undefined) codes[i].definition = def + offset;
    }
    for (let i = loopStart; i < loops.length; i++) {
      const body = loops[i].body;
      if (body !== undefined) loops[i].body = body + offset;
    }
    for (let i = 0; i < bodyNodes.length; i++) {
      const node = bodyNodes[i] + offset;
      bodies[bodyStart + i] = () => node;
    }
    for (let i = 0; i < instNodes.length; i++) {
      const node = instNodes[i] + offset;
      instantiations[instStart + i] = () => node;
    }
    for (let i = classStart; i < runtimeNamedClasses.length; i++) {
      runtimeNamedClasses[i] += offset;
    }
    unitSourceTextDefs.set(index, sourceTextDef + offset);
    return declName;
  });
  moduleNames = new Set();
  currentFile = 0;
  setCurrentSourceFile(entry.sourceFile);
  const program =
    entry.kind === "module"
      ? apply("RunModuleNode", ["s", apply("ModuleNode", [numeral(fileIds[0])])])
      : entry.kind === "commonjs"
        ? apply("RequireFile", ["s", numeral(fileIds[0]), numeral(0)])
        : apply(script(entry.sourceFile), ["s"]);
  const evalEntries = evals.sources.map((source): EvalEntry => {
    if (source.kind !== "parsed") return source;
    setCurrentSourceFile(source.sourceFile);
    return {
      kind: "compiled",
      key: source.key,
      ...evalCode(source.sourceFile, source.key.isStrict),
    };
  });
  const agentEntries = evals.agents.map((source): AgentEntry => {
    if (source.kind !== "parsed") return source;
    setCurrentSourceFile(source.sourceFile);
    return { kind: "compiled", source: source.source, name: script(source.sourceFile) };
  });
  const functionEntries = evals.functions.map((source): FunctionEntry => {
    if (source.kind !== "parsed") return source;
    setCurrentSourceFile(source.node.getSourceFile());
    return {
      kind: "compiled",
      key: source.key,
      code: functionCode(
        {
          node: source.node,
          parameters: source.node.parameters,
          body: source.node.body,
          kind: "normal",
        },
        { isStrict: false, isAsyncGenerator: false },
      ),
      production: `${FUNCTION_PRODUCTIONS[getFlavor(source.node)]}Expression`,
    };
  });
  setCurrentSourceFile(undefined);
  const defineDispatch = (
    name: string,
    params: string[],
    id: string,
    innerCount: number,
    getArm: (id: number) => Operand,
    message: string,
    getArmId: (index: number) => number,
  ) =>
    addDefinition(
      defineOperator(
        name,
        params,
        onLine(
          toCode(
            innerCount === 0
              ? getUnreachable(message)
              : getDispatch(id, 1, innerCount, getArm, getArmId),
          ),
          2,
        ),
      ),
    );
  defineDispatch(
    "InstantiateCode",
    ["s", "ctx", "id"],
    "id",
    instantiations.length,
    (code) => instantiations[code - 1]("s", "ctx"),
    "tla-ts can't instantiate a function the program doesn't declare",
    getIndex,
  );
  defineDispatch(
    "CallCode",
    ["s", "f", "ctx", "args", "id"],
    "id",
    codes.length,
    (code) => apply(`Code${codes[code - 1].suffix}`, ["s", "f", "ctx", "args"]),
    "tla-ts can't call a function the program doesn't define",
    getIndex,
  );
  defineDispatch(
    "RunBody",
    ["s", "ctx", "body"],
    "body.code",
    bodies.length,
    (number) => bodies[number - 1]("s", "ctx"),
    "tla-ts can't run a generator the program doesn't define",
    getIndex,
  );
  for (const code of codes) {
    if (code.definition !== undefined) addDefinition(code.definition, code.file);
  }
  defineDispatch(
    "LoopIteration",
    ["s", "ctx", "loop", "v"],
    "loop.id",
    loops.length,
    (id) => apply(`Loop${loops[id - 1].suffix}`, ["s", "ctx", "loop", "v"]),
    "tla-ts can't run a loop the program doesn't have",
    getIndex,
  );
  for (const current of loops) {
    if (current.body !== undefined) {
      addDefinition(
        defineOperator(`Loop${current.suffix}`, ["s", "ctx", "loop", "v"], onLine(current.body, 2)),
        current.file,
      );
    }
  }
  const fileRanks = sourceRanks.filter((index) => index < files.length);
  const getRankId = (rank: number) => fileIds[fileRanks[rank - 1]];
  defineDispatch(
    "ModuleNode",
    ["id"],
    "id",
    files.length === 1 && entry.kind === "script" ? 0 : files.length,
    (rank) => `ModuleNode${moduleKeys[fileRanks[rank - 1]]}`,
    "tla-ts can't load a module the program doesn't have",
    getRankId,
  );
  defineDispatch(
    "ModuleDeclarations",
    ["s", "ctx", "node"],
    "node.file",
    moduleDeclarations.length,
    (rank) => {
      const declarations = moduleDeclarations[fileRanks[rank - 1]];
      return declarations === undefined
        ? getUnreachable("tla-ts can't link a module the program doesn't have")
        : apply(declarations, ["s", "ctx"]);
    },
    "",
    getRankId,
  );
  addDefinition(defineOperator("Program", ["s"], program));
  addDefinition(
    defineOperator(
      "IsEmptyFunctionCode",
      ["id"],
      apply("\\in", ["id", setOf(emptyFunctionCodes.map(numeral))]),
    ),
  );
  addDefinition(
    defineOperator(
      "IsRuntimeNamedClass",
      ["pos"],
      apply("\\in", ["pos", setOf(runtimeNamedClasses)]),
    ),
  );
  const sources = sourceFiles.map((sourceFile, position) => {
    const cachedSourceDef = unitSourceTextDefs.get(position);
    if (cachedSourceDef !== undefined) return cachedSourceDef;
    const text = (sourceSegments.get(sourceFile) ?? [])
      .map((segment) => getOriginalText(sourceFile).slice(segment.start, segment.end))
      .join("");
    const key = position < files.length ? moduleKeys[position] : position + 1;
    return defineOperator(`SourceText${key}`, [], getSourceUnits(text));
  });
  const sourceDefinitions = [
    ...sources,
    defineOperator("SourceTexts", [], tuple(sources.map(getDefinitionName))),
    defineOperator(
      "SourceIndex",
      ["id"],
      onLine(
        toCode(
          getDispatch(
            "id",
            1,
            sourceRanks.length,
            (rank) => numeral(sourceRanks[rank - 1] + 1),
            (rank) => fileIds[sourceRanks[rank - 1]],
          ),
        ),
        2,
      ),
    ),
    // TLC prints the line numbers of the actions below, so keep SourceUnits on four lines.
    defineOperator(
      "SourceUnits",
      ["t"],
      apply("SubSeq", [
        onLine(subscript("SourceTexts", [apply("SourceIndex", [subscript("t", [numeral(1)])])]), 2),
        onLine(subscript("t", [numeral(2)]), 2),
        onLine(subscript("t", [numeral(3)]), 2),
      ]),
    ),
  ];
  return {
    definitions: [...sourceDefinitions, ...definitions].map((definition): CodeDefinition => ({
      name: getDefinitionName(definition),
      arity: getDefinitionArity(definition),
      code: definition,
    })),
    definitionFiles: [
      ...sourceDefinitions.map((_definition, index) => (index < files.length ? index + 1 : 0)),
      ...definitionFiles,
    ],
    evals: evals.hasCalls ? { entries: evalEntries, functions: functionEntries } : undefined,
    agents: agentEntries,
    regions,
    loopNames: loops.map((innerLoop) => `Loop${innerLoop.suffix}`),
    bases: [
      ...getBaseLines("Code", codes),
      ...getBaseLines("Loop", loops),
      ...getBaseLines("Body", bodyOrigins),
      ...getBaseLines("Instantiate", instOrigins),
      ...getBaseLines("Template", templates),
      ...files.flatMap((_file, index) =>
        siteFiles[index + 1] === 1
          ? [`SiteBase${moduleKeys[index]} == ${fileStartOffsets[index]}`]
          : [],
      ),
    ],
    words,
    identifiers,
    isAsync,
  };
};
