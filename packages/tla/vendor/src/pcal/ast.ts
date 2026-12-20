import { PcalBugError, PcalError, PcalRuntimeError } from "../errors";
import type { TlcVersion } from "../tlc/version";

export const PCAL_TOKEN = { builtin: 1, number: 2, string: 3, ident: 4, added: 5 } as const;

export interface PcalToken {
  string: string;
  column: number;
  type: number;
}

export interface PcalExpr {
  tokens: PcalToken[][];
  anchorTokens: (PcalToken | undefined)[] | undefined;
  anchorTokCol: number[] | undefined;
}

interface PcalCoord {
  line: number;
  item: number;
}

export interface PcalParams {
  labelFlag: boolean;
  labelRoot: string;
  fairnessOption: string;
  checkTermination: boolean;
  specOption: boolean;
  myspecOption: boolean;
  inputVersionNumber: number;
}

export const PCAL_VERSION_WEIGHT = 1903;

export const createPcalParams = (): PcalParams => ({
  labelFlag: false,
  labelRoot: "Lbl_",
  fairnessOption: "",
  checkTermination: false,
  specOption: false,
  myspecOption: false,
  inputVersionNumber: PCAL_VERSION_WEIGHT,
});

export const getPcalVersionNumber = (text: string) => {
  let result = 0;
  let digitsAfterDecimal = 0;
  let isAfterDecimal = false;
  for (const char of text) {
    if (char === ".") {
      isAfterDecimal = true;
      continue;
    }
    if (char < "0" || char > "9") return -1;
    result = 10 * result + Number(char);
    if (isAfterDecimal) digitsAfterDecimal += 1;
    if (digitsAfterDecimal > 3) return -1;
  }
  return result * 10 ** Math.max(0, 3 - digitsAfterDecimal);
};

interface PcalBase {
  col: number;
  line: number;
  macroCol: number;
  macroLine: number;
  lbl: string;
}

interface PcalUniprocess extends PcalBase {
  kind: "Uniprocess";
  name: string;
  decls: PcalVarDecl[];
  defs: PcalExpr;
  prcds: PcalProcedure[];
  body: PcalStmt[];
}

interface PcalMultiprocess extends PcalBase {
  kind: "Multiprocess";
  name: string;
  decls: PcalVarDecl[];
  defs: PcalExpr;
  prcds: PcalProcedure[];
  procs: PcalProcess[];
}

export interface PcalProcedure extends PcalBase {
  kind: "Procedure";
  name: string;
  minusLabels: string[];
  plusLabels: string[];
  proceduresCalled: string[];
  params: PcalPVarDecl[];
  decls: PcalPVarDecl[];
  body: PcalStmt[];
}

const PCAL_FAIRNESS = ["unfair", "wf", "sf"];

export interface PcalProcess extends PcalBase {
  kind: "Process";
  name: string;
  fairness: number;
  minusLabels: string[];
  plusLabels: string[];
  proceduresCalled: string[];
  isEq: boolean;
  id: PcalExpr;
  decls: PcalVarDecl[];
  body: PcalStmt[];
}

export interface PcalVarDecl extends PcalBase {
  kind: "VarDecl";
  var: string;
  isEq: boolean;
  val: PcalExpr;
}

export interface PcalPVarDecl extends PcalBase {
  kind: "PVarDecl";
  var: string;
  val: PcalExpr;
}

export interface PcalLabeledStmt extends PcalBase {
  kind: "LabeledStmt";
  label: string;
  stmts: PcalStmt[];
}

export interface PcalWhile extends PcalBase {
  kind: "While";
  test: PcalExpr;
  unlabDo: PcalStmt[];
  labDo: PcalLabeledStmt[];
}

export interface PcalAssign extends PcalBase {
  kind: "Assign";
  ass: PcalSingleAssign[];
}

export interface PcalSingleAssign extends PcalBase {
  kind: "SingleAssign";
  lhs: PcalLhs;
  rhs: PcalExpr;
}

export interface PcalLhs extends PcalBase {
  kind: "Lhs";
  var: string;
  sub: PcalExpr;
}

interface PcalIf extends PcalBase {
  kind: "If";
  test: PcalExpr;
  Then: PcalStmt[];
  Else: PcalStmt[];
}

interface PcalEither extends PcalBase {
  kind: "Either";
  ors: PcalStmt[][];
}

export interface PcalWith extends PcalBase {
  kind: "With";
  var: string;
  isEq: boolean;
  exp: PcalExpr;
  Do: PcalStmt[];
}

export interface PcalWhen extends PcalBase {
  kind: "When";
  exp: PcalExpr;
}

interface PcalPrintS extends PcalBase {
  kind: "PrintS";
  exp: PcalExpr;
}

interface PcalAssert extends PcalBase {
  kind: "Assert";
  exp: PcalExpr;
}

interface PcalSkip extends PcalBase {
  kind: "Skip";
}

export interface PcalLabelIf extends PcalBase {
  kind: "LabelIf";
  test: PcalExpr;
  unlabThen: PcalStmt[];
  labThen: PcalLabeledStmt[];
  unlabElse: PcalStmt[];
  labElse: PcalLabeledStmt[];
}

export interface PcalLabelEither extends PcalBase {
  kind: "LabelEither";
  clauses: PcalClause[];
}

export interface PcalClause extends PcalBase {
  kind: "Clause";
  unlabOr: PcalStmt[];
  labOr: PcalLabeledStmt[];
}

export interface PcalCall extends PcalBase {
  kind: "Call";
  returnTo: string;
  to: string;
  args: PcalExpr[];
}

export interface PcalReturn extends PcalBase {
  kind: "Return";
  from: string | undefined;
}

export interface PcalCallReturn extends PcalBase {
  kind: "CallReturn";
  from: string | undefined;
  to: string;
  args: PcalExpr[];
}

interface PcalCallGoto extends PcalBase {
  kind: "CallGoto";
  after: string;
  to: string;
  args: PcalExpr[];
}

interface PcalGoto extends PcalBase {
  kind: "Goto";
  to: string;
}

export interface PcalMacro extends PcalBase {
  kind: "Macro";
  name: string;
  params: string[];
  body: PcalStmt[];
}

export interface PcalMacroCall extends PcalBase {
  kind: "MacroCall";
  name: string;
  args: PcalExpr[];
}

export type PcalStmt =
  | PcalLabeledStmt
  | PcalWhile
  | PcalAssign
  | PcalIf
  | PcalEither
  | PcalWith
  | PcalWhen
  | PcalPrintS
  | PcalAssert
  | PcalSkip
  | PcalLabelIf
  | PcalLabelEither
  | PcalCall
  | PcalReturn
  | PcalCallReturn
  | PcalCallGoto
  | PcalGoto
  | PcalMacroCall;

export type PcalAlgorithm = PcalUniprocess | PcalMultiprocess;

export type PcalNode =
  | PcalStmt
  | PcalAlgorithm
  | PcalProcedure
  | PcalProcess
  | PcalVarDecl
  | PcalPVarDecl
  | PcalSingleAssign
  | PcalLhs
  | PcalClause
  | PcalMacro;

export const createPcalBase = (): PcalBase => ({
  col: 0,
  line: 0,
  macroCol: 0,
  macroLine: -1,
  lbl: "",
});

export const getPcalLocation = (node: PcalBase) =>
  node.macroLine < 0
    ? `line ${node.line}, column ${node.col}`
    : `line ${node.line}, column ${node.col} of macro called at line ${node.macroLine}, column ${node.macroCol}`;

export const toLabeledStmt = (node: PcalStmt) => {
  if (node.kind !== "LabeledStmt") throw new PcalRuntimeError(`ClassCastException: ${node.kind}`);
  return node;
};

export const getElement = <Item>(vector: Item[], index: number) => {
  if (index < 0 || index >= vector.length) {
    throw new PcalRuntimeError(`ArrayIndexOutOfBoundsException: ${index}`);
  }
  return vector[index];
};

export const createPcalToken = (string: string, column: number, type: number): PcalToken => ({
  string,
  column,
  type,
});

export const getPcalTokenWidth = (token: PcalToken) =>
  token.type === PCAL_TOKEN.string ? token.string.length + 2 : token.string.length;

export const createPcalExpr = (tokens: PcalToken[][] = []): PcalExpr => ({
  tokens,
  anchorTokens: undefined,
  anchorTokCol: undefined,
});

export const normalizePcalExpr = (expression: PcalExpr) => {
  while (expression.tokens.length > 0 && expression.tokens[0].length === 0)
    expression.tokens.shift();
  while (
    expression.tokens.length > 0 &&
    expression.tokens[expression.tokens.length - 1].length === 0
  ) {
    expression.tokens.pop();
  }
  const minColumn = Math.min(
    999999,
    ...expression.tokens.filter((line) => line.length > 0).map((line) => line[0].column),
  );
  for (const line of expression.tokens) {
    for (const token of line) {
      token.column -= minColumn;
    }
  }
  const anchorTokens: (PcalToken | undefined)[] = [];
  const anchorTokCol: number[] = [];
  for (const [index, line] of expression.tokens.entries()) {
    anchorTokCol.push(0);
    anchorTokens.push(undefined);
    if (line.length === 0) continue;
    const firstColumn = line[0].column;
    const anchorLine = expression.tokens
      .slice(0, index)
      .findLast((candidate) => candidate.length > 0 && candidate[0].column <= firstColumn);
    if (anchorLine === undefined) continue;
    const stop = anchorLine.findIndex((token, item) => item > 0 && token.column > firstColumn);
    const anchor = anchorLine[(stop === -1 ? anchorLine.length : stop) - 1];
    anchorTokens[index] = anchor;
    anchorTokCol[index] = anchor.column;
  }
  expression.anchorTokens = anchorTokens;
  expression.anchorTokCol = anchorTokCol;
};

export const createNormalizedPcalExpr = (tokens: PcalToken[][]) => {
  const expression = createPcalExpr(tokens);
  normalizePcalExpr(expression);
  return expression;
};

const renormalizePcalExpr = (expression: PcalExpr) => {
  const anchorTokens = expression.anchorTokens;
  const anchorTokCol = expression.anchorTokCol;
  if (anchorTokens === undefined || anchorTokCol === undefined) {
    throw new PcalRuntimeError("NullPointerException: TLAExpr.renormalize");
  }
  for (const [index, line] of expression.tokens.entries()) {
    const anchor = anchorTokens[index];
    if (anchor === undefined) continue;
    const shift = anchor.column - anchorTokCol[index];
    anchorTokCol[index] = anchor.column;
    if (shift < 0) throw new PcalError("TLAExpr.renormalize() found anchor has moved to left.");
    for (const token of line) {
      token.column += shift;
    }
  }
};

export const clonePcalExpr = (expression: PcalExpr) =>
  createNormalizedPcalExpr(expression.tokens.map((line) => line.map((token) => ({ ...token }))));

export const prependPcalExpr = (expression: PcalExpr, prefix: PcalExpr, spaces: number) => {
  const prefixLines = prefix.tokens.length;
  expression.tokens.splice(0, 0, ...prefix.tokens.slice(0, prefixLines - 1));
  const prefixLine = prefix.tokens[prefixLines - 1];
  const exprLine = expression.tokens[prefixLines - 1];
  const last = prefixLine[prefixLine.length - 1];
  const shift = last.column + getPcalTokenWidth(last) + spaces;
  for (const token of exprLine) {
    token.column += shift;
  }
  exprLine.splice(0, 0, ...prefixLine);
  const anchorTokens = [...(prefix.anchorTokens ?? [])];
  const anchorTokCol = [...(prefix.anchorTokCol ?? [])];
  for (let index = prefixLines; index < expression.tokens.length; index++) {
    anchorTokens.push(expression.anchorTokens?.[index - prefixLines + 1]);
    anchorTokCol.push(expression.anchorTokCol?.[index - prefixLines + 1] ?? 0);
  }
  expression.anchorTokens = anchorTokens;
  expression.anchorTokCol = anchorTokCol;
  renormalizePcalExpr(expression);
};

export const isOneTokenPcalExpr = (expression: PcalExpr) =>
  expression.tokens.length === 1 && expression.tokens[0].length === 1;

export const getPcalTokenAt = (expression: PcalExpr, coord: PcalCoord) =>
  getElement(getElement(expression.tokens, coord.line), coord.item);

export const stepPcalCoord = (expression: PcalExpr, coord: PcalCoord, steps: number) => {
  if (expression.tokens.length <= coord.line) {
    throw new PcalBugError("TLAExpr.StepCoord called with line too big");
  }
  if (expression.tokens[coord.line].length <= coord.item) {
    throw new PcalBugError("TLAExpr.StepCoord called with col too big");
  }
  const result = { line: coord.line, item: coord.item };
  for (let step = 0; step < steps; step++) {
    result.item += 1;
    if (expression.tokens[result.line].length === result.item) {
      result.item = 0;
      result.line += 1;
      while (
        result.line < expression.tokens.length &&
        expression.tokens[result.line].length === 0
      ) {
        result.line += 1;
      }
      if (result.line === expression.tokens.length) return undefined;
    }
  }
  return result;
};

const findNextInstance = (expression: PcalExpr, id: string, start: PcalCoord) => {
  for (
    let coord = expression.tokens.length === 0 ? undefined : { ...start };
    coord !== undefined;
  ) {
    const token = getPcalTokenAt(expression, coord);
    const isString = token.type === PCAL_TOKEN.string;
    if (!isString && token.string === id) return coord;
    const afterNext =
      !isString && (token.string === "[" || token.string === ",")
        ? stepPcalCoord(expression, coord, 2)
        : undefined;
    const fieldEnd = afterNext === undefined ? undefined : getPcalTokenAt(expression, afterNext);
    const isFieldName =
      fieldEnd !== undefined &&
      fieldEnd.type !== PCAL_TOKEN.string &&
      [":", "|->", "↦"].includes(fieldEnd.string);
    const steps = isString ? 1 : token.string === "." ? 2 : isFieldName ? 3 : 1;
    coord = stepPcalCoord(expression, coord, steps);
  }
  return undefined;
};

const substituteAt = (
  expression: PcalExpr,
  replacement: PcalExpr,
  coord: PcalCoord,
  isParenthesized: boolean,
) => {
  const token = getPcalTokenAt(expression, coord);
  if (isOneTokenPcalExpr(expression)) {
    const cloned = clonePcalExpr(replacement);
    expression.tokens = cloned.tokens;
    expression.anchorTokens = cloned.anchorTokens;
    expression.anchorTokCol = cloned.anchorTokCol;
    return undefined;
  }
  const tokenLine = expression.tokens[coord.line];
  const spaces =
    coord.item + 1 < tokenLine.length
      ? tokenLine[coord.item + 1].column - (token.column + getPcalTokenWidth(token))
      : 0;
  const restOfLine = tokenLine.splice(coord.item + 1);
  let lineIndex = coord.line;
  let indent = (isParenthesized ? 1 : 0) + token.column;
  let isInserting = !isParenthesized;
  const getLine = () => expression.tokens[lineIndex];
  if (isOneTokenPcalExpr(replacement)) {
    const replacementToken = replacement.tokens[0][0];
    token.string = replacementToken.string;
    token.type = replacementToken.type;
  } else {
    if (isParenthesized) {
      token.string = "(";
      token.type = PCAL_TOKEN.builtin;
    }
    const newExpr = clonePcalExpr(replacement);
    for (const [index, replacementLine] of newExpr.tokens.entries()) {
      for (const nextToken of replacementLine) {
        nextToken.column += indent;
        if (!isInserting) {
          getLine().push(nextToken);
          continue;
        }
        token.string = nextToken.string;
        token.type = nextToken.type;
        isInserting = false;
      }
      if (index + 1 >= newExpr.tokens.length) continue;
      indent = 0;
      lineIndex += 1;
      const currentLine = lineIndex;
      expression.tokens.splice(currentLine, 0, []);
      const oldAnchors = expression.anchorTokens ?? [];
      const oldColumns = expression.anchorTokCol ?? [];
      expression.anchorTokens = expression.tokens.map((_line, item) =>
        item < currentLine
          ? oldAnchors[item]
          : item === currentLine
            ? newExpr.anchorTokens?.[index + 1]
            : oldAnchors[item - 1],
      );
      expression.anchorTokCol = expression.tokens.map((_line, item) =>
        item < currentLine
          ? oldColumns[item]
          : item === currentLine
            ? (newExpr.anchorTokCol?.[index + 1] ?? 0)
            : oldColumns[item - 1],
      );
    }
    if (isParenthesized) {
      const last = getLine()[getLine().length - 1];
      getLine().push(
        createPcalToken(")", last.column + getPcalTokenWidth(last), PCAL_TOKEN.builtin),
      );
    }
  }
  const line = getLine();
  const result = { line: lineIndex, item: line.length - 1 };
  if (restOfLine.length > 0) {
    const previous = line[line.length - 1];
    const shift = previous.column + getPcalTokenWidth(previous) + spaces - restOfLine[0].column;
    for (const oldToken of restOfLine) {
      oldToken.column += shift;
      line.push(oldToken);
    }
  }
  renormalizePcalExpr(expression);
  return stepPcalCoord(expression, result, 1);
};

export const substitutePcalExpr = (
  innerExpression: PcalExpr,
  exprs: PcalExpr[],
  names: string[],
  isParenthesized = true,
) => {
  const next = names.map((name) => findNextInstance(innerExpression, name, { line: 0, item: 0 }));
  for (;;) {
    const nearest = next.reduce<{ index: number; position: PcalCoord } | undefined>(
      (best, position, index) =>
        position !== undefined &&
        (best === undefined ||
          position.line < best.position.line ||
          (position.line === best.position.line && position.item < best.position.item))
          ? { index, position }
          : best,
      undefined,
    );
    if (nearest === undefined) return;
    const afterNext = stepPcalCoord(innerExpression, nearest.position, 1);
    const newPosition = substituteAt(
      innerExpression,
      exprs[nearest.index],
      nearest.position,
      isParenthesized,
    );
    next[nearest.index] =
      newPosition === undefined
        ? undefined
        : findNextInstance(innerExpression, names[nearest.index], newPosition);
    for (const [index, position] of next.entries()) {
      if (index === nearest.index || position === undefined || newPosition === undefined) continue;
      // HACK: TLAExpr.substituteForAll throws an NPE when the substituted token ends the expression.
      if (afterNext === undefined) {
        throw new PcalRuntimeError("NullPointerException: TLAExpr.substituteForAll");
      }
      if (position.line === nearest.position.line)
        position.item += newPosition.item - afterNext.item;
      position.line += newPosition.line - afterNext.line;
    }
  }
};

export const getSubstitutedPcalExpr = (
  expression: PcalExpr,
  args: PcalExpr[],
  params: string[],
) => {
  const result = clonePcalExpr(expression);
  substitutePcalExpr(result, args, params);
  return result;
};

export const substitutePcalExprs = (exprs: PcalExpr[], args: PcalExpr[], params: string[]) =>
  exprs.map((expression) => getSubstitutedPcalExpr(expression, args, params));

const formatPcalExpr = (expression: PcalExpr, version?: TlcVersion) => {
  const getColumn = (token: PcalToken) => (version === "1.7.4" ? "" : `(col${token.column}) `);
  const tokens = expression.tokens.map((line) =>
    line.map((token) => {
      if (token.type === PCAL_TOKEN.string) return `"\\"", "${token.string}", "\\""`;
      if (token.string === "\\/") return `"${getColumn(token)}\\\\/"`;
      if (token.string.startsWith("\\")) return `"\\${token.string}"`;
      if (token.string === "/\\") return `"${getColumn(token)}/\\\\"`;
      return `"${token.string}"`;
    }),
  );
  const firstTokenLine = tokens.findIndex((line) => line.length > 0);
  const text = tokens
    .map((line, index) => {
      const isAfterToken = firstTokenLine !== -1 && index > firstTokenLine;
      return line.map((token, item) => (isAfterToken || item > 0 ? `, ${token}` : token)).join("");
    })
    .join("\n");
  return `<< ${text} >>`;
};

export const formatPcalNode = (
  node: PcalNode,
  inputVersionNumber: number,
  version?: TlcVersion,
) => {
  const formatExpr = (expression: PcalExpr) => formatPcalExpr(expression, version);
  const columns = [0];
  let depth = 0;
  const indent = (text: string) => {
    columns[depth + 1] = columns[depth] + text.length;
    depth += 1;
    return text;
  };
  const endIndent = () => {
    depth -= 1;
    return "";
  };
  const getNewLine = () => `\n${" ".repeat(columns[depth])}`;
  const isOldVersion = inputVersionNumber < 1500;
  const formatSeq = (vector: (PcalNode | PcalExpr)[]) =>
    `${indent("<<")}${vector
      .map(
        (element, index) =>
          `${index > 0 ? `, ${getNewLine()}` : ""}${"kind" in element ? format(element) : formatExpr(element)}`,
      )
      .join("")}>>${endIndent()}`;
  const formatQuotedSeq = (vector: string[]) =>
    `${indent("<<")}${vector.map((element) => `"${element}"`).join(", ")}>>${endIndent()}`;
  const formatSeqOfSeqs = (vectors: PcalStmt[][]) =>
    `${indent("<< ")}${vectors
      .map((vector, index) => `${index > 0 ? `, ${getNewLine()}` : ""}${formatSeq(vector)}`)
      .join("")} >>${endIndent()}`;
  const formatEqOrIn = (isEq: boolean) => (isEq ? '"="' : '"\\\\in"');
  const format = (innerNode: PcalNode): string => {
    switch (innerNode.kind) {
      case "Uniprocess":
        return `${indent("")}[type     |-> "uniprocess", ${getNewLine()} name  |-> "${innerNode.name}", ${getNewLine()}${indent(" decls  |-> ")}${formatSeq(innerNode.decls)},${endIndent()}${getNewLine()}${indent(" defs   |-> ")}${formatExpr(innerNode.defs)},${endIndent()}${getNewLine()}${indent(" prcds  |-> ")}${formatSeq(innerNode.prcds)},${endIndent()}${getNewLine()}${indent(" body  |-> ")}${formatSeq(innerNode.body)}]${endIndent()}${endIndent()}`;
      case "Multiprocess":
        return `${indent("")}[type    |-> "multiprocess", ${getNewLine()} name  |-> "${innerNode.name}", ${getNewLine()}${indent(" decls |-> ")}${formatSeq(innerNode.decls)},${endIndent()}${getNewLine()}${indent(" defs  |-> ")}${formatExpr(innerNode.defs)},${endIndent()}${getNewLine()}${indent(" prcds |-> ")}${formatSeq(innerNode.prcds)},${endIndent()}${getNewLine()}${indent(" procs |-> ")}${formatSeq(innerNode.procs)}]${endIndent()}${endIndent()}`;
      case "Procedure":
        return isOldVersion
          ? `${indent("")}[name   |-> "${innerNode.name}", ${getNewLine()}${indent(" params |-> ")}${formatSeq(innerNode.params)},${endIndent()}${getNewLine()}${indent(" decls  |-> ")}${formatSeq(innerNode.decls)},${endIndent()}${getNewLine()}${indent(" body   |-> ")}${formatSeq(innerNode.body)}]${endIndent()}${endIndent()}`
          : `${indent("")}[name   |-> "${innerNode.name}", ${getNewLine()}minusLabels |-> ${formatQuotedSeq(innerNode.minusLabels)}, plusLabels |->${formatQuotedSeq(innerNode.plusLabels)}, proceduresCalled |->${formatQuotedSeq(innerNode.proceduresCalled)},${getNewLine()}${indent(" params |-> ")}${formatSeq(innerNode.params)},${endIndent()}${getNewLine()}${indent(" decls  |-> ")}${formatSeq(innerNode.decls)},${endIndent()}${getNewLine()}${indent(" body   |-> ")}${formatSeq(innerNode.body)}]${endIndent()}${endIndent()}`;
      case "Process":
        return isOldVersion
          ? `${indent("")}[name   |-> "${innerNode.name}", ${getNewLine()} eqOrIn |-> ${formatEqOrIn(innerNode.isEq)},${getNewLine()} id     |-> ${formatExpr(innerNode.id)},${getNewLine()}${indent(" decls  |-> ")}${formatSeq(innerNode.decls)},${endIndent()}${getNewLine()}${indent(" body   |-> ")}${formatSeq(innerNode.body)}]${endIndent()}${endIndent()}`
          : `${indent("")}[name   |-> "${innerNode.name}",${getNewLine()} fairness |-> "${PCAL_FAIRNESS[innerNode.fairness]}", minusLabels |-> ${formatQuotedSeq(innerNode.minusLabels)}, plusLabels |->${formatQuotedSeq(innerNode.plusLabels)}, proceduresCalled |->${formatQuotedSeq(innerNode.proceduresCalled)},${getNewLine()} eqOrIn |-> ${formatEqOrIn(innerNode.isEq)},${getNewLine()} id     |-> ${formatExpr(innerNode.id)},${getNewLine()}${indent(" decls  |-> ")}${formatSeq(innerNode.decls)},${endIndent()}${getNewLine()}${indent(" body   |-> ")}${formatSeq(innerNode.body)}]${endIndent()}${endIndent()}`;
      case "VarDecl":
        return `${indent("")}[var |-> "${innerNode.var}", eqOrIn |-> ${formatEqOrIn(innerNode.isEq)}, val |-> ${formatExpr(innerNode.val)}]${endIndent()}`;
      case "PVarDecl":
        return `${indent("")}[var |-> "${innerNode.var}", eqOrIn |-> "=", val |-> ${formatExpr(innerNode.val)}]${endIndent()}`;
      case "LabeledStmt":
        return `${indent("")}[label |-> "${innerNode.label}",${getNewLine()}${indent(" stmts |-> ")}${formatSeq(innerNode.stmts)}]${endIndent()}${endIndent()}`;
      case "While":
        return `${indent("")}[type    |-> "while", ${getNewLine()} test    |-> ${formatExpr(innerNode.test)},${getNewLine()}${indent(" labDo   |-> ")}${formatSeq(innerNode.labDo)},${endIndent()}${getNewLine()}${indent(" unlabDo |-> ")}${formatSeq(innerNode.unlabDo)}]${endIndent()}${endIndent()}`;
      case "Assign":
        return `${indent("")}[type |-> "assignment",${getNewLine()}${indent(" ass  |-> ")}${formatSeq(innerNode.ass)}]${endIndent()}${endIndent()}`;
      case "SingleAssign":
        return `${indent("")}[lhs |-> ${format(innerNode.lhs)},${getNewLine()} rhs |-> ${formatExpr(innerNode.rhs)}]${endIndent()}`;
      case "Lhs":
        return `[var |-> "${innerNode.var}", sub |-> ${formatExpr(innerNode.sub)}]`;
      case "If":
        return `${indent("")}[type    |-> "if", ${getNewLine()} test    |-> ${formatExpr(innerNode.test)},${getNewLine()}${indent(" then |-> ")}${formatSeq(innerNode.Then)},${endIndent()}${getNewLine()}${indent(" else |-> ")}${formatSeq(innerNode.Else)}]${endIndent()}${endIndent()}`;
      case "Either":
        return `${indent("")}[type |-> "either", ${getNewLine()}${indent(" ors  |-> ")}${formatSeqOfSeqs(innerNode.ors)}]${endIndent()}${endIndent()}`;
      case "With":
        return `${indent("")}[type   |-> "with", ${getNewLine()} var    |-> "${innerNode.var}",${getNewLine()} eqOrIn |-> ${formatEqOrIn(innerNode.isEq)},${getNewLine()} exp    |-> ${formatExpr(innerNode.exp)},${getNewLine()}${indent(" do     |-> ")}${formatSeq(innerNode.Do)}]${endIndent()}${endIndent()}`;
      case "When":
        return `${indent("")}[type |-> "when", ${getNewLine()} exp |-> ${formatExpr(innerNode.exp)}]${endIndent()}`;
      case "PrintS":
        return `${indent("")}[type |-> "print", ${getNewLine()} exp |-> ${formatExpr(innerNode.exp)}]${endIndent()}`;
      case "Assert":
        return `${indent("")}[type |-> "assert", ${getNewLine()} exp |-> ${formatExpr(innerNode.exp)}]${endIndent()}`;
      case "Skip":
        return '[type |-> "skip"]';
      case "LabelIf":
        return `${indent("")}[type      |-> "labelIf",${getNewLine()} test      |-> ${formatExpr(innerNode.test)},${getNewLine()}${indent(" unlabThen |-> ")}${formatSeq(innerNode.unlabThen)},${endIndent()}${getNewLine()}${indent(" labThen   |-> ")}${formatSeq(innerNode.labThen)},${endIndent()}${getNewLine()}${indent(" unlabElse |-> ")}${formatSeq(innerNode.unlabElse)},${endIndent()}${getNewLine()}${indent(" labElse   |-> ")}${formatSeq(innerNode.labElse)}]${endIndent()}${getNewLine()}${endIndent()}`;
      case "LabelEither":
        return `${indent("")}[type    |-> "labelEither",${getNewLine()}${indent(" clauses |-> ")}${formatSeq(innerNode.clauses)}]${endIndent()}${getNewLine()}${endIndent()}`;
      case "Clause":
        return `${indent("")}${indent("[unlabOr |-> ")}${formatSeq(innerNode.unlabOr)},${endIndent()}${getNewLine()}${indent(" labOr   |-> ")}${formatSeq(innerNode.labOr)}]${endIndent()}${getNewLine()}${endIndent()}`;
      case "Call":
        return `${indent("")}[type     |-> "call",${getNewLine()} returnTo |-> "${innerNode.returnTo}",${getNewLine()} to       |-> "${innerNode.to}",${getNewLine()}${indent(" args     |-> ")}${formatSeq(innerNode.args)}]${endIndent()}${endIndent()}`;
      case "Return":
        return `[type |-> "return", from |-> "${innerNode.from ?? "null"}"]`;
      case "CallReturn":
        return `${indent("")}[type     |-> "callReturn",${getNewLine()} from     |-> "${innerNode.from ?? "null"}",${getNewLine()} to       |-> "${innerNode.to}",${getNewLine()}${indent("args     |-> ")}${formatSeq(innerNode.args)}]${getNewLine()}${endIndent()}${endIndent()}`;
      case "CallGoto":
        return `${indent("")}[type     |-> "callGoto",${getNewLine()} after    |-> "${innerNode.after}",${getNewLine()} to       |-> "${innerNode.to}",${getNewLine()}${indent("args     |-> ")}${formatSeq(innerNode.args)}]${getNewLine()}${endIndent()}${endIndent()}`;
      case "Goto":
        return `[type |-> "goto",  to |-> "${innerNode.to}"]`;
      case "Macro":
        return `${indent("")}[name   |-> "${innerNode.name}", ${getNewLine()}${indent(" params |-> ")}${indent("<<")}${innerNode.params.join(`, ${getNewLine()}`)}>>${endIndent()},${endIndent()}${getNewLine()}${indent(" body   |-> ")}${formatSeq(innerNode.body)}]${endIndent()}${endIndent()}`;
      case "MacroCall":
        return `${indent("")}[type |-> "macrocall",${getNewLine()} name |-> "${innerNode.name}",${getNewLine()}${indent(" args     |-> ")}${formatSeq(innerNode.args)}]${endIndent()}${endIndent()}`;
    }
  };
  return format(node);
};
