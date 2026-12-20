import ts from "@typescript/typescript6";
import { getModifier, hasModifier } from "../context";
import { TlaStrippingError, TlaTypeScriptError } from "../../errors";

const {
  isArrowFunction,
  isAsExpression,
  isBinaryExpression,
  isCallExpression,
  isCatchClause,
  isClassDeclaration,
  isClassExpression,
  isComputedPropertyName,
  isConditionalExpression,
  isConstTypeReference,
  isConstructorDeclaration,
  isDoStatement,
  isEnumDeclaration,
  isExportAssignment,
  isExportDeclaration,
  isExpressionWithTypeArguments,
  isForInStatement,
  isForOfStatement,
  isForStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessor,
  isHeritageClause,
  isIdentifier,
  isIfStatement,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isIndexSignatureDeclaration,
  isInferTypeNode,
  isInterfaceDeclaration,
  isIterationStatement,
  isMethodDeclaration,
  isModuleBlock,
  isModuleDeclaration,
  isNamedExports,
  isNamedImports,
  isNewExpression,
  isNonNullExpression,
  isObjectLiteralExpression,
  isParameter,
  isPrivateIdentifier,
  isPropertyDeclaration,
  isReturnStatement,
  isSatisfiesExpression,
  isSetAccessor,
  isSourceFile,
  isStringLiteral,
  isTaggedTemplateExpression,
  isThrowStatement,
  isTypeAliasDeclaration,
  isTypeAssertionExpression,
  isTypeNode,
  isVariableDeclaration,
  isVariableStatement,
  isWhileStatement,
  isWithStatement,
  isYieldExpression,
} = ts;

interface Token {
  kind: ts.SyntaxKind;
  start: number;
  end: number;
  isAfterLineBreak: boolean;
}

const SyntaxKind = ts.SyntaxKind;

const isKept = (unit: number) =>
  (unit >= 0x09 && unit <= 0x0d) ||
  unit === 0x20 ||
  unit === 0xa0 ||
  unit === 0x1680 ||
  (unit >= 0x2000 && unit <= 0x200a) ||
  unit === 0x2028 ||
  unit === 0x2029 ||
  unit === 0x202f ||
  unit === 0x205f ||
  unit === 0x3000 ||
  unit === 0xfeff;

const NEW_LINE = /[\n\r\u2028\u2029]/;

const SPACE_UNIT = 0x20;

const UNITS_CHUNK = 16_384;

const getUnitsText = (units: Uint16Array, start: number, end: number) => {
  const parts: string[] = [];
  for (let position = start; position < end; position += UNITS_CHUNK) {
    parts.push(
      Reflect.apply(
        String.fromCharCode,
        undefined,
        units.subarray(position, Math.min(position + UNITS_CHUNK, end)),
      ),
    );
  }
  return parts.join("");
};

const PRECEDENCES = new Map([
  [SyntaxKind.AsteriskAsteriskToken, 15],
  [SyntaxKind.AsteriskToken, 14],
  [SyntaxKind.SlashToken, 14],
  [SyntaxKind.PercentToken, 14],
  [SyntaxKind.PlusToken, 13],
  [SyntaxKind.MinusToken, 13],
  [SyntaxKind.LessThanLessThanToken, 12],
  [SyntaxKind.GreaterThanGreaterThanToken, 12],
  [SyntaxKind.GreaterThanGreaterThanGreaterThanToken, 12],
  [SyntaxKind.LessThanToken, 11],
  [SyntaxKind.LessThanEqualsToken, 11],
  [SyntaxKind.GreaterThanToken, 11],
  [SyntaxKind.GreaterThanEqualsToken, 11],
  [SyntaxKind.InKeyword, 11],
  [SyntaxKind.InstanceOfKeyword, 11],
  [SyntaxKind.EqualsEqualsToken, 10],
  [SyntaxKind.ExclamationEqualsToken, 10],
  [SyntaxKind.EqualsEqualsEqualsToken, 10],
  [SyntaxKind.ExclamationEqualsEqualsToken, 10],
  [SyntaxKind.AmpersandToken, 9],
  [SyntaxKind.CaretToken, 8],
  [SyntaxKind.BarToken, 7],
  [SyntaxKind.AmpersandAmpersandToken, 6],
  [SyntaxKind.BarBarToken, 5],
  [SyntaxKind.QuestionQuestionToken, 4],
]);

const ASI_HAZARDS = new Set([
  SyntaxKind.OpenParenToken,
  SyntaxKind.OpenBracketToken,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.SlashToken,
  SyntaxKind.SlashEqualsToken,
]);

const EXPRESSION_HAZARDS = new Set([
  SyntaxKind.OpenParenToken,
  SyntaxKind.OpenBracketToken,
  SyntaxKind.NoSubstitutionTemplateLiteral,
]);

const MODIFIER_FOLLOWERS = new Set([
  SyntaxKind.OpenBracketToken,
  SyntaxKind.OpenBraceToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.DotDotDotToken,
  SyntaxKind.PrivateIdentifier,
  SyntaxKind.StringLiteral,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
]);

const STRIPPED_MODIFIERS = new Set([
  SyntaxKind.ReadonlyKeyword,
  SyntaxKind.PublicKeyword,
  SyntaxKind.ProtectedKeyword,
  SyntaxKind.PrivateKeyword,
  SyntaxKind.OverrideKeyword,
]);

const VISITED_KINDS = new Set([
  SyntaxKind.VariableDeclaration,
  SyntaxKind.Parameter,
  SyntaxKind.ArrowFunction,
  SyntaxKind.ReturnStatement,
  SyntaxKind.ThrowStatement,
  SyntaxKind.YieldExpression,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.ClassExpression,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.VariableStatement,
  SyntaxKind.EnumDeclaration,
  SyntaxKind.ModuleDeclaration,
  SyntaxKind.ImportDeclaration,
  SyntaxKind.ExportDeclaration,
  SyntaxKind.ExportAssignment,
  SyntaxKind.ImportEqualsDeclaration,
  SyntaxKind.AsExpression,
  SyntaxKind.SatisfiesExpression,
  SyntaxKind.NonNullExpression,
  SyntaxKind.TypeAssertionExpression,
  SyntaxKind.ExpressionWithTypeArguments,
  SyntaxKind.CallExpression,
  SyntaxKind.NewExpression,
  SyntaxKind.TaggedTemplateExpression,
  SyntaxKind.IfStatement,
  SyntaxKind.WithStatement,
  SyntaxKind.ForStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.CatchClause,
]);

const isWord = (kind: ts.SyntaxKind) =>
  kind === SyntaxKind.Identifier ||
  (kind >= SyntaxKind.FirstKeyword && kind <= SyntaxKind.LastKeyword);

const isDeclare = (node: ts.Node): boolean => {
  if (isInterfaceDeclaration(node) || isTypeAliasDeclaration(node)) return true;
  if (isModuleDeclaration(node)) {
    return hasModifier(node, SyntaxKind.DeclareKeyword) || isStringLiteral(node.name);
  }
  if (isEnumDeclaration(node) || isVariableStatement(node) || isClassDeclaration(node)) {
    return hasModifier(node, SyntaxKind.DeclareKeyword);
  }
  if (isFunctionDeclaration(node)) {
    return hasModifier(node, SyntaxKind.DeclareKeyword) || node.body === undefined;
  }
  return false;
};

const isUninstantiated = (node: ts.Node): boolean => {
  if (isInterfaceDeclaration(node) || isTypeAliasDeclaration(node)) return true;
  if (!isModuleDeclaration(node) || node.body === undefined) return false;
  return isModuleBlock(node.body)
    ? node.body.statements.every(isUninstantiated)
    : isUninstantiated(node.body);
};

const UNSUPPORTED = "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX";
const INVALID = "ERR_INVALID_TYPESCRIPT_SYNTAX";
const PARAMETER_MODIFIER_WORD = /\b(?:public|private|protected|readonly|override)\b/;
const PARAMETER_MODIFIER_WORDS = new RegExp(PARAMETER_MODIFIER_WORD.source, "g");

const hasStartWithin = (starts: readonly number[], start: number, end: number) => {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle] < start) low = middle + 1;
    else high = middle;
  }
  return low < starts.length && starts[low] < end;
};

const getInvalidParameter = (node: ts.ParameterDeclaration) => {
  const isConstructor = isConstructorDeclaration(node.parent);
  if (node.dotDotDotToken !== undefined) {
    if (!isConstructor) {
      throw new TlaTypeScriptError(
        "tla-ts can't report a rest parameter property outside a constructor",
        node,
      );
    }
    return new TlaStrippingError(
      INVALID,
      "Unexpected token `...`. Expected yield, an identifier, [ or {",
      node,
      node.dotDotDotToken.getStart(),
      node.dotDotDotToken.end,
    );
  }
  if (isConstructor && !isIdentifier(node.name) && node.initializer === undefined) {
    return new TlaStrippingError(
      INVALID,
      "Typescript parameter property must be an identifier or assignment pattern",
      node,
      node.name.getStart(),
      node.end,
    );
  }
  if (isConstructor && node.parent.body !== undefined) return undefined;
  return new TlaStrippingError(
    INVALID,
    "A parameter property is only allowed in a constructor implementation",
    node,
    node.getStart(),
    node.end,
  );
};

const getInvalidBody = (body: ts.Statement | undefined) =>
  body !== undefined &&
  (isFunctionDeclaration(body) || isClassDeclaration(body)) &&
  body.modifiers === undefined
    ? new TlaStrippingError(
        INVALID,
        "Declaration is not allowed",
        body,
        body.getStart(),
        body.getStart() + (isFunctionDeclaration(body) ? "function" : "class").length,
      )
    : undefined;

const hasParameterModifier = (node: ts.ParameterDeclaration) => {
  const modifiers = node.modifiers;
  if (modifiers === undefined) return false;
  for (let index = 0; index < modifiers.length; index++) {
    if (modifiers[index].kind !== SyntaxKind.Decorator) return true;
  }
  return false;
};

const getParseError = (node: ts.Node) => {
  switch (node.kind) {
    case SyntaxKind.Parameter:
      return isParameter(node) && hasParameterModifier(node)
        ? getInvalidParameter(node)
        : undefined;
    case SyntaxKind.WithStatement:
      return new TlaStrippingError(
        INVALID,
        "The 'with' statement is not supported. All symbols in a 'with' block will have type 'any'.",
        node,
        node.getStart(),
        node.getStart() + "with".length,
      );
    case SyntaxKind.IfStatement:
      return isIfStatement(node)
        ? (getInvalidBody(node.thenStatement) ?? getInvalidBody(node.elseStatement))
        : undefined;
    case SyntaxKind.ForStatement:
    case SyntaxKind.ForInStatement:
    case SyntaxKind.ForOfStatement:
    case SyntaxKind.WhileStatement:
    case SyntaxKind.DoStatement:
      return isIterationStatement(node, false) ? getInvalidBody(node.statement) : undefined;
    default:
      return undefined;
  }
};

// Node's parser parses an arrow with a return type speculatively anywhere inside a conditional expression's branch (swc expr.rs:2647).
const isInConditionalBranch = (node: ts.Node) => {
  for (let child = node, parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (isConditionalExpression(parent) && child !== parent.condition) return true;
    child = parent;
  }
  return false;
};

// Node's parser drops parse errors in the code it parses speculatively (swc typescript.rs:826, mod.rs:462 at amaro v1.1.11).
const getSpeculativeRegion = (node: ts.Node) => {
  for (let child = node, parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (isArrowFunction(parent) && parent.typeParameters !== undefined) return "a generic arrow";
    if (isArrowFunction(parent) && parent.type !== undefined && child === parent.type)
      return "an arrow's return type";
    if (
      isArrowFunction(parent) &&
      parent.type !== undefined &&
      child === parent.body &&
      isInConditionalBranch(parent)
    )
      return "an arrow with a return type in a conditional expression";
    if (
      (isCallExpression(parent) ||
        isNewExpression(parent) ||
        isTaggedTemplateExpression(parent) ||
        isExpressionWithTypeArguments(parent)) &&
      parent.typeArguments?.some((argument) => argument === child)
    )
      return "type arguments";
    if (isInferTypeNode(parent)) return "an infer type";
    if (
      (isInterfaceDeclaration(parent) ||
        isTypeAliasDeclaration(parent) ||
        isEnumDeclaration(parent) ||
        isModuleDeclaration(parent) ||
        (isClassDeclaration(parent) && hasModifier(parent, SyntaxKind.AbstractKeyword))) &&
      hasModifier(parent, SyntaxKind.ExportKeyword) &&
      !hasModifier(parent, SyntaxKind.DeclareKeyword) &&
      !hasModifier(parent, SyntaxKind.DefaultKeyword)
    )
      return "an exported TypeScript declaration";
    child = parent;
  }
  return undefined;
};

const getSyntaxName = (node: ts.Node) =>
  isParameter(node)
    ? "a parameter property"
    : isWithStatement(node)
      ? "a `with` statement"
      : "a declaration as a statement body";

const findParseError = (node: ts.Node): TlaStrippingError | undefined => {
  const error = getParseError(node);
  if (error !== undefined && getSpeculativeRegion(node) === undefined) return error;
  return ts.forEachChild(node, findParseError);
};

export const hasNonErasableSyntax = (node: ts.Node): boolean =>
  !isDeclare(node) &&
  (isEnumDeclaration(node) ||
    isTypeAssertionExpression(node) ||
    (isModuleDeclaration(node) && !isUninstantiated(node)) ||
    (isParameter(node) &&
      isConstructorDeclaration(node.parent) &&
      node.parent.body !== undefined &&
      (ts.getModifiers(node)?.length ?? 0) > 0) ||
    (ts.forEachChild(node, hasNonErasableSyntax) ?? false));

export const stripTypes = (sourceFile: ts.SourceFile): string => {
  const text = sourceFile.text;
  const replacements: [number, number][] = [];
  const overwrites = new Map<number, string>();
  const scanner = ts.createScanner(ts.ScriptTarget.ESNext, true, ts.LanguageVariant.Standard, text);

  // Node's SyntaxError at syntax it rejects, which points at the span from start to end.
  // Node's parser rejects invalid syntax anywhere in the file before its stripping rejects anything.
  const createStrippingError = (
    code: string,
    message: string,
    node: ts.Node,
    start = node.getStart(sourceFile),
    end = node.end,
  ) => findParseError(sourceFile) ?? new TlaStrippingError(code, message, node, start, end);

  let speculative: ts.Node | undefined;
  const checkParseError = (node: ts.Node, isErased: boolean) => {
    const error = getParseError(node);
    if (error === undefined) return;
    if (getSpeculativeRegion(node) === undefined) throw findParseError(sourceFile) ?? error;
    if (!isErased) speculative ??= node;
  };
  const checkErased = (
    node: ts.Node,
    modifierStarts: readonly number[],
    start: number,
    end: number,
  ): boolean => {
    if (node.pos >= end) return true;
    if (node.end <= start || !hasStartWithin(modifierStarts, Math.max(node.pos, start), node.end)) {
      return false;
    }
    checkParseError(node, true);
    ts.forEachChild(node, (child) => checkErased(child, modifierStarts, start, end));
    return false;
  };

  const rejectGetterParameters = (node: ts.FunctionLikeDeclaration) => {
    const extra = isGetAccessor(node)
      ? node.parameters.find(
          (parameter) => !isIdentifier(parameter.name) || parameter.name.text !== "this",
        )
      : undefined;
    if (extra !== undefined)
      throw new TlaTypeScriptError("A `get` accessor cannot have parameters", extra);
  };

  const getNextToken = (position: number): Token | undefined => {
    scanner.resetTokenState(position);
    const kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFileToken) return undefined;
    const isGreater = kind === SyntaxKind.GreaterThanToken;
    const rescanned = isGreater ? scanner.reScanGreaterToken() : kind;
    return {
      kind: rescanned,
      start: scanner.getTokenStart(),
      end: scanner.getTokenEnd(),
      isAfterLineBreak: scanner.hasPrecedingLineBreak(),
    };
  };

  const getChildToken = (node: ts.Node, kind: ts.SyntaxKind, after = node.getStart()) => {
    const found = node
      .getChildren(sourceFile)
      .find((child) => child.kind === kind && child.getStart(sourceFile) >= after);
    if (found === undefined)
      throw new TlaTypeScriptError(`tla-ts can't find a ${SyntaxKind[kind]}`, node);
    return found;
  };

  const getPreviousToken = (node: ts.Node): ts.Node | undefined => {
    if (isSourceFile(node)) return undefined;
    const siblings = node.parent
      .getChildren(sourceFile)
      .flatMap((child) =>
        child.kind === SyntaxKind.SyntaxList ? child.getChildren(sourceFile) : [child],
      )
      .filter((child) => child.kind !== SyntaxKind.JSDoc && child.end > child.pos);
    const index = siblings.indexOf(node);
    if (index <= 0) return getPreviousToken(node.parent);
    const previous = siblings[index - 1];
    return previous.getChildCount(sourceFile) === 0 ? previous : previous.getLastToken(sourceFile);
  };

  const replace = (start: number, end: number) => {
    const erased = text.slice(start, end);
    if (erased.includes("(") && PARAMETER_MODIFIER_WORD.test(erased)) {
      const modifierStarts = Array.from(
        erased.matchAll(PARAMETER_MODIFIER_WORDS),
        (match) => start + match.index,
      );
      const statements = sourceFile.statements;
      let low = 0;
      let high = statements.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (statements[middle].end <= start) low = middle + 1;
        else high = middle;
      }
      for (let index = low; index < statements.length && statements[index].pos < end; index++) {
        checkErased(statements[index], modifierStarts, start, end);
      }
    }
    replacements.push([start, end]);
  };
  const replaceNode = (node: ts.Node) => replace(node.getStart(sourceFile), node.end);

  const fixAsi = (node: ts.Node) => {
    const next = getNextToken(node.end);
    if (next === undefined || !next.isAfterLineBreak || !ASI_HAZARDS.has(next.kind)) return;
    const previous = getPreviousToken(node);
    if (previous === undefined) return;
    if (previous.kind === SyntaxKind.SemicolonToken) {
      overwrites.set(previous.getStart(sourceFile), ";");
      return;
    }
    overwrites.set(node.getStart(sourceFile), ";");
  };

  const fixAsiInExpression = (start: number, end: number) => {
    const next = getNextToken(end);
    if (next !== undefined && next.isAfterLineBreak && EXPRESSION_HAZARDS.has(next.kind)) {
      overwrites.set(start, ";");
    }
  };

  const stripModifiers = (start: number, keyStart: number) => {
    let position = start;
    let token = getNextToken(position);
    while (token !== undefined && position < keyStart) {
      position = token.end;
      const next = getNextToken(token.end);
      if (next === undefined || next.isAfterLineBreak) return;
      if (!isWord(next.kind) && !MODIFIER_FOLLOWERS.has(next.kind)) return;
      if (token.kind !== SyntaxKind.StaticKeyword) {
        if (!STRIPPED_MODIFIERS.has(token.kind)) return;
        replace(token.start, token.end);
      }
      token = next;
    }
  };

  const replaceToken = (token: ts.Node | undefined) => {
    if (token !== undefined) replaceNode(token);
  };

  const getMemberStart = (node: ts.Node) => {
    const decorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined;
    return decorators === undefined || decorators.length === 0
      ? node.getStart(sourceFile)
      : decorators[decorators.length - 1].end;
  };

  const hasDecorators = (node: ts.Node) =>
    ts.canHaveDecorators(node) && (ts.getDecorators(node)?.length ?? 0) > 0;

  const replaceAnnotation = (node: ts.Node, type: ts.TypeNode | undefined) => {
    if (type === undefined) return;
    const colon = getChildToken(node, SyntaxKind.ColonToken);
    replace(colon.getStart(sourceFile), type.end);
  };

  const replaceAngles = (node: ts.Node, list: ts.NodeArray<ts.Node> | undefined) => {
    if (list === undefined) return;
    const less = getNextLess(node, list);
    const greater = getChildToken(node, SyntaxKind.GreaterThanToken, list.end);
    replace(less, greater.end);
  };

  const getNextLess = (node: ts.Node, list: ts.NodeArray<ts.Node>) => {
    const less = node
      .getChildren(sourceFile)
      .filter((child) => child.kind === SyntaxKind.LessThanToken && child.end <= list.pos + 1)
      .at(-1);
    if (less === undefined) throw new TlaTypeScriptError("tla-ts can't find a <", node);
    return less.getStart(sourceFile);
  };

  const fixArrowAsi = (node: ts.Expression | undefined) => {
    if (node === undefined || !isArrowFunction(node) || node.typeParameters === undefined) {
      return;
    }
    if (hasModifier(node, SyntaxKind.AsyncKeyword)) return;
    const less = getNextLess(node, node.typeParameters);
    const paren = getChildToken(node, SyntaxKind.OpenParenToken).getStart(sourceFile);
    if (!NEW_LINE.test(text.slice(less, paren))) return;
    overwrites.set(paren, " ");
    overwrites.set(less, "(");
  };

  const getBaseOperator = (node: ts.Expression): ts.SyntaxKind | undefined =>
    isAsExpression(node) || isSatisfiesExpression(node)
      ? getBaseOperator(node.expression)
      : isBinaryExpression(node) && PRECEDENCES.has(node.operatorToken.kind)
        ? node.operatorToken.kind
        : undefined;

  const getRegroupingOperator = (node: ts.AsExpression | ts.SatisfiesExpression) => {
    const next = getNextToken(node.end);
    const nextPrecedence = next === undefined ? undefined : PRECEDENCES.get(next.kind);
    const base = getBaseOperator(node.expression);
    if (nextPrecedence === undefined || base === undefined || next === undefined) return undefined;
    const basePrecedence = PRECEDENCES.get(base) ?? 0;
    const isRegrouping =
      nextPrecedence !== basePrecedence
        ? nextPrecedence > basePrecedence
        : base === SyntaxKind.AsteriskAsteriskToken ||
          next.kind === SyntaxKind.AsteriskAsteriskToken;
    return isRegrouping ? next : undefined;
  };

  const visitParameters = (parameters: ts.NodeArray<ts.ParameterDeclaration>) => {
    const first = parameters.at(0);
    if (first !== undefined && isIdentifier(first.name) && first.name.text === "this") {
      const next = getNextToken(first.end);
      replace(
        first.getStart(sourceFile),
        next?.kind === SyntaxKind.CommaToken ? next.end : first.end,
      );
      for (const item of parameters.slice(1)) visit(item);
      return;
    }
    for (const item of parameters) visit(item);
  };

  const visitFunction = (node: ts.SignatureDeclarationBase & { body?: ts.Node }) => {
    replaceAngles(node, node.typeParameters);
    visitParameters(node.parameters);
    replaceAnnotation(node, node.type);
    if (node.body !== undefined) visit(node.body);
  };

  const visitClassMember = (node: ts.ClassElement) => {
    const isPrivate = node.name !== undefined && isPrivateIdentifier(node.name);
    const isStatic = hasModifier(node, SyntaxKind.StaticKeyword);
    const keyStart = node.name?.getStart(sourceFile) ?? node.getStart(sourceFile);
    const accessibility =
      hasModifier(node, SyntaxKind.PublicKeyword) ||
      hasModifier(node, SyntaxKind.PrivateKeyword) ||
      hasModifier(node, SyntaxKind.ProtectedKeyword);
    const isOverride = hasModifier(node, SyntaxKind.OverrideKeyword);
    const isAbstract = hasModifier(node, SyntaxKind.AbstractKeyword);
    const start = getMemberStart(node);
    const isHazardKey =
      node.name !== undefined &&
      (isComputedPropertyName(node.name) ||
        (isIdentifier(node.name) && ["in", "instanceof"].includes(node.name.text)));
    if (isIndexSignatureDeclaration(node)) {
      replaceNode(node);
      return;
    }
    if (isConstructorDeclaration(node)) {
      if (node.body === undefined) {
        replaceNode(node);
        return;
      }
      if (accessibility) {
        stripModifiers(
          node.getStart(sourceFile),
          getChildToken(node, SyntaxKind.ConstructorKeyword).getStart(sourceFile),
        );
      }
      for (const parameter of node.parameters) {
        if (ts.getModifiers(parameter)?.length) {
          throw createStrippingError(
            UNSUPPORTED,
            "TypeScript parameter property is not supported in strip-only mode",
            parameter,
            parameter.name.getStart(sourceFile),
          );
        }
      }
      visitChildren(node);
      return;
    }
    if (isMethodDeclaration(node) || isGetAccessor(node) || isSetAccessor(node)) {
      rejectGetterParameters(node);
      if (node.body === undefined || (!isPrivate && isAbstract)) {
        replaceNode(node);
        return;
      }
      const hasModifiers = isPrivate ? accessibility : isOverride || accessibility;
      if (hasModifiers) stripModifiers(start, keyStart);
      replaceToken(node.questionToken);
      const isGenerator = isMethodDeclaration(node) && node.asteriskToken !== undefined;
      if (
        !isPrivate &&
        hasModifiers &&
        !isStatic &&
        !hasDecorators(node) &&
        (isHazardKey || isGenerator)
      ) {
        overwrites.set(start, ";");
      }
      visitDecorators(node);
      visit(node.name);
      visitFunction(node);
      return;
    }
    if (isPropertyDeclaration(node)) {
      if (hasModifier(node, SyntaxKind.AccessorKeyword)) {
        if (isAbstract) {
          replaceNode(node);
          return;
        }
        stripModifiers(start, keyStart);
        replaceToken(node.exclamationToken);
        visitDecorators(node);
        visit(node.name);
        replaceAnnotation(node, node.type);
        visit(node.initializer);
        return;
      }
      if (!isPrivate && (hasModifier(node, SyntaxKind.DeclareKeyword) || isAbstract)) {
        replaceNode(node);
        return;
      }
      const isReadonly = hasModifier(node, SyntaxKind.ReadonlyKeyword);
      const hasModifiers = isPrivate
        ? isReadonly || accessibility
        : isReadonly || isOverride || accessibility;
      if (hasModifiers) stripModifiers(start, keyStart);
      replaceToken(node.questionToken);
      replaceToken(node.exclamationToken);
      if (
        !isPrivate &&
        node.initializer === undefined &&
        node.type !== undefined &&
        isIdentifier(node.name) &&
        ["get", "set", "static"].includes(node.name.text)
      ) {
        overwrites.set(getChildToken(node, SyntaxKind.ColonToken).getStart(sourceFile), ";");
      }
      if (!isPrivate && !isStatic && hasModifiers && !hasDecorators(node) && isHazardKey) {
        overwrites.set(start, ";");
      }
      visitDecorators(node);
      visit(node.name);
      replaceAnnotation(node, node.type);
      visit(node.initializer);
      return;
    }
    visitChildren(node);
  };

  const visitDecorators = (node: ts.Node) => {
    if (ts.canHaveDecorators(node)) for (const item of ts.getDecorators(node) ?? []) visit(item);
  };

  const visitClass = (node: ts.ClassLikeDeclaration) => {
    replaceToken(getModifier(node, SyntaxKind.AbstractKeyword));
    for (const clause of node.heritageClauses ?? []) {
      if (clause.token === SyntaxKind.ImplementsKeyword) replaceNode(clause);
    }
    visitDecorators(node);
    replaceAngles(node, node.typeParameters);
    for (const clause of node.heritageClauses ?? []) {
      if (clause.token === SyntaxKind.ExtendsKeyword) for (const item of clause.types) visit(item);
    }
    for (const item of node.members) visitClassMember(item);
  };

  const visitBody = (node: ts.Statement) => {
    visit(node);
    if (isDeclare(node)) overwrites.set(node.getStart(sourceFile), ";");
  };

  const visitChildren = (node: ts.Node) => ts.forEachChild(node, visit);

  const visit = (node: ts.Node | undefined): void => {
    if (node === undefined) return;
    if (isTypeNode(node) && !isExpressionWithTypeArguments(node)) return;
    if (!VISITED_KINDS.has(node.kind)) {
      visitChildren(node);
      return;
    }
    if (isVariableDeclaration(node)) {
      replaceToken(node.exclamationToken);
      visit(node.name);
      replaceAnnotation(node, node.type);
      visit(node.initializer);
      return;
    }
    if (isParameter(node)) {
      checkParseError(node, false);
      visitDecorators(node);
      visit(node.name);
      replaceToken(node.questionToken);
      replaceAnnotation(node, node.type);
      visit(node.initializer);
      return;
    }
    if (isArrowFunction(node)) {
      if (node.typeParameters !== undefined) {
        const less = getNextLess(node, node.typeParameters);
        const greater = getChildToken(node, SyntaxKind.GreaterThanToken, node.typeParameters.end);
        replace(less, greater.end);
        if (
          hasModifier(node, SyntaxKind.AsyncKeyword) &&
          NEW_LINE.test(text.slice(less, greater.end))
        ) {
          const paren = getNextToken(greater.end);
          if (paren !== undefined) overwrites.set(paren.start, " ");
          overwrites.set(less, "(");
        }
      }
      if (node.type !== undefined) {
        const colon = getChildToken(node, SyntaxKind.ColonToken, node.parameters.end);
        replace(colon.getStart(sourceFile), node.type.end);
        const paren = getChildToken(node, SyntaxKind.CloseParenToken, node.parameters.end);
        const parenStart = paren.getStart(sourceFile);
        if (NEW_LINE.test(text.slice(parenStart, node.equalsGreaterThanToken.getStart()))) {
          replace(parenStart, paren.end);
          const point = text.codePointAt(node.type.end - 1) ?? 0;
          const last = point >= 0xdc00 && point < 0xe000 ? node.type.end - 2 : node.type.end - 1;
          overwrites.set(last, ")");
        }
      }
      for (const item of node.parameters) visit(item);
      visit(node.body);
      return;
    }
    if (isReturnStatement(node) || isThrowStatement(node) || isYieldExpression(node)) {
      visit(node.expression);
      fixArrowAsi(node.expression);
      return;
    }
    if (isClassDeclaration(node) || isClassExpression(node)) {
      if (isDeclare(node)) {
        replaceNode(node);
        fixAsi(node);
        return;
      }
      visitClass(node);
      return;
    }
    if (
      isFunctionDeclaration(node) ||
      isFunctionExpression(node) ||
      isMethodDeclaration(node) ||
      isGetAccessor(node) ||
      isSetAccessor(node)
    ) {
      if (isDeclare(node)) {
        replaceNode(node);
        fixAsi(node);
        return;
      }
      rejectGetterParameters(node);
      if (isGetAccessor(node) && isObjectLiteralExpression(node.parent)) {
        const open = getChildToken(node, SyntaxKind.OpenParenToken);
        const close = getChildToken(node, SyntaxKind.CloseParenToken);
        replace(open.end, close.getStart(sourceFile));
        visit(node.name);
        replaceAnnotation(node, node.type);
        visit(node.body);
        return;
      }
      if (isSetAccessor(node) && isObjectLiteralExpression(node.parent)) {
        const first = node.parameters.at(0);
        if (
          first !== undefined &&
          isIdentifier(first.name) &&
          first.name.text === "this" &&
          node.parameters.length > 1
        ) {
          replaceNode(first);
          const comma = getNextToken(first.end);
          if (comma !== undefined) replace(comma.start, comma.end);
          for (const item of node.parameters.slice(1)) visit(item);
        } else {
          for (const item of node.parameters) visit(item);
        }
        visit(node.name);
        replaceAnnotation(node, node.type);
        visit(node.body);
        return;
      }
      visitDecorators(node);
      visit(node.name);
      visitFunction(node);
      return;
    }
    if (isInterfaceDeclaration(node) || isTypeAliasDeclaration(node)) {
      replaceNode(node);
      fixAsi(node);
      return;
    }
    if (isVariableStatement(node)) {
      if (isDeclare(node)) {
        replaceNode(node);
        fixAsi(node);
        return;
      }
      visitChildren(node);
      return;
    }
    if (isEnumDeclaration(node)) {
      if (isDeclare(node)) {
        replaceNode(node);
        fixAsi(node);
        return;
      }
      throw createStrippingError(
        UNSUPPORTED,
        "TypeScript enum is not supported in strip-only mode",
        node,
        (
          getModifier(node, SyntaxKind.ConstKeyword) ?? getChildToken(node, SyntaxKind.EnumKeyword)
        ).getStart(sourceFile),
      );
    }
    if (isModuleDeclaration(node)) {
      if (isDeclare(node) || isUninstantiated(node)) {
        replaceNode(node);
        fixAsi(node);
        return;
      }
      throw createStrippingError(
        UNSUPPORTED,
        "TypeScript namespace declaration is not supported in strip-only mode",
        node,
        getChildToken(node, SyntaxKind.NamespaceKeyword).getStart(sourceFile),
      );
    }
    if (isImportDeclaration(node)) {
      if (node.importClause?.phaseModifier === SyntaxKind.TypeKeyword) {
        replaceNode(node);
        fixAsi(node);
        return;
      }
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && isNamedImports(bindings)) {
        for (const item of bindings.elements) replaceTypeSpecifier(item);
      }
      return;
    }
    if (isExportDeclaration(node)) {
      if (node.isTypeOnly) {
        replaceNode(node);
        fixAsi(node);
        return;
      }
      const clause = node.exportClause;
      if (clause !== undefined && isNamedExports(clause)) {
        for (const item of clause.elements) replaceTypeSpecifier(item);
      }
      return;
    }
    if (isExportAssignment(node)) {
      if (node.isExportEquals === true) {
        throw createStrippingError(
          UNSUPPORTED,
          "TypeScript export assignment is not supported in strip-only mode",
          node,
        );
      }
      visitChildren(node);
      return;
    }
    if (isImportEqualsDeclaration(node)) {
      if (node.isTypeOnly) {
        replaceNode(node);
        fixAsi(node);
        return;
      }
      throw createStrippingError(
        UNSUPPORTED,
        "TypeScript import equals declaration is not supported in strip-only mode",
        node,
      );
    }
    if (isAsExpression(node) || isSatisfiesExpression(node)) {
      const regrouping = getRegroupingOperator(node);
      if (regrouping !== undefined) {
        throw createStrippingError(
          INVALID,
          "An unparenthesized `as` or `satisfies` expression cannot be followed by an operator that would bind differently after type erasure",
          node,
          regrouping.start,
          regrouping.end,
        );
      }
      replace(node.expression.end, node.end);
      if (!isConstTypeReference(node.type) || isSatisfiesExpression(node)) {
        const keyword = getNextToken(node.expression.end);
        fixAsiInExpression(keyword?.start ?? node.end, node.end);
      }
      visit(node.expression);
      return;
    }
    if (isNonNullExpression(node)) {
      replace(node.end - 1, node.end);
      visit(node.expression);
      return;
    }
    if (isTypeAssertionExpression(node)) {
      throw createStrippingError(
        UNSUPPORTED,
        "The angle-bracket syntax for type assertions, `<T>expr`, is not supported in type strip mode. Instead, use the 'as' syntax: `expr as T`.",
        node,
      );
    }
    if (isExpressionWithTypeArguments(node)) {
      if (node.typeArguments !== undefined) {
        if (isHeritageClause(node.parent)) {
          visit(node.expression);
          replaceAngles(node, node.typeArguments);
          return;
        }
        replace(node.expression.end, node.end);
      }
      visit(node.expression);
      return;
    }
    if (isCallExpression(node) || isNewExpression(node)) {
      visit(node.expression);
      replaceAngles(node, node.typeArguments);
      for (const item of node.arguments ?? []) visit(item);
      return;
    }
    if (isTaggedTemplateExpression(node)) {
      visit(node.tag);
      replaceAngles(node, node.typeArguments);
      visit(node.template);
      return;
    }
    if (isIfStatement(node)) {
      checkParseError(node, false);
      visit(node.expression);
      visitBody(node.thenStatement);
      if (node.elseStatement !== undefined) visitBody(node.elseStatement);
      return;
    }
    if (
      isForStatement(node) ||
      isForInStatement(node) ||
      isForOfStatement(node) ||
      isWhileStatement(node) ||
      isDoStatement(node)
    ) {
      checkParseError(node, false);
      ts.forEachChild(node, (child) => (child === node.statement ? undefined : visit(child)));
      visitBody(node.statement);
      return;
    }
    if (isCatchClause(node)) {
      visit(node.variableDeclaration);
      visit(node.block);
      return;
    }
    checkParseError(node, false);
    visitChildren(node);
  };

  const replaceTypeSpecifier = (specifier: ts.ImportSpecifier | ts.ExportSpecifier) => {
    if (!specifier.isTypeOnly) return;
    const next = getNextToken(specifier.end);
    replace(
      specifier.getStart(sourceFile),
      next?.kind === SyntaxKind.CommaToken ? next.end : specifier.end,
    );
  };

  const checkModules = (statements: readonly ts.Statement[]) => {
    for (const statement of statements) {
      if (!isModuleDeclaration(statement)) continue;
      const body = statement.body;
      if (body !== undefined && isModuleBlock(body)) checkModules(body.statements);
      if (isStringLiteral(statement.name) || statement.name.text === "global") continue;
      if ((statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0) continue;
      const keyword = statement
        .getChildren(sourceFile)
        .find(
          (child) =>
            child.kind === SyntaxKind.ModuleKeyword || child.kind === SyntaxKind.NamespaceKeyword,
        );
      if (keyword?.kind === SyntaxKind.ModuleKeyword) {
        throw createStrippingError(
          UNSUPPORTED,
          "`module` keyword is not supported. Use `namespace` instead.",
          statement,
          keyword.getStart(sourceFile),
          statement.name.end,
        );
      }
    }
  };

  checkModules(sourceFile.statements);
  for (const item of sourceFile.statements) visit(item);
  if (speculative !== undefined) {
    throw new TlaTypeScriptError(
      `tla-ts can't tell how Node treats ${getSyntaxName(speculative)} inside ${getSpeculativeRegion(speculative)}`,
      speculative,
    );
  }
  if (replacements.length === 0 && overwrites.size === 0) return text;
  const units = new Uint16Array(text.length);
  for (let index = 0; index < text.length; index++) units[index] = text.charCodeAt(index);
  for (const entry of replacements) {
    for (let index = entry[0]; index < entry[1]; index += 1) {
      if (!isKept(units[index])) units[index] = SPACE_UNIT;
    }
  }
  const parts: string[] = [];
  let start = 0;
  for (const index of [...overwrites.keys()].sort((left, right) => left - right)) {
    parts.push(getUnitsText(units, start, index), overwrites.get(index) ?? "");
    start = index + 1;
  }
  parts.push(getUnitsText(units, start, units.length));
  return parts.join("");
};
