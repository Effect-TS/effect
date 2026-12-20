import type { Expression, SourceLocation, SourceRange } from "../ast";
import { readAtAsIdentifier, tokenize, type Token } from "../lexer";
import { getTabStop } from "./lexer";
import type { SanyLocation } from "./nodes";

export interface SourceFile {
  name: string;
  source: string;
  tokens: Token[];
  lineOffsets: number[];
}

const OPENERS = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["<<", ">>"],
]);

export const createSourceFile = (
  name: string,
  source: string,
  sourceTokens = tokenize(source),
): SourceFile => {
  const tokens = sourceTokens.filter((token) => token.kind !== "End").map(readAtAsIdentifier);
  const lineOffsets = [0, 0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\n" || (source[index] === "\r" && source[index + 1] !== "\n")) {
      lineOffsets.push(index + 1);
    }
  }
  return { name, source, tokens, lineOffsets };
};

export const isToken = (file: SourceFile, index: number, text: string) =>
  file.tokens[index] !== undefined &&
  file.tokens[index].text === text &&
  file.tokens[index].kind !== "String";

const countTokensBefore = (file: SourceFile, position: SourceLocation, isAtCounted: boolean) => {
  let low = 0;
  let high = file.tokens.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const token = file.tokens[middle];
    const isBefore =
      token.line < position.line ||
      (token.line === position.line &&
        (isAtCounted ? token.column <= position.column : token.column < position.column));
    if (isBefore) low = middle + 1;
    else high = middle;
  }
  return low;
};

export const getTokenIndex = (file: SourceFile, position: SourceLocation) =>
  Math.min(countTokensBefore(file, position, false), file.tokens.length - 1);

const getEndTokenIndex = (file: SourceFile, position: SourceLocation) =>
  Math.max(countTokensBefore(file, position, true) - 1, 0);

export const getMatchingIndex = (file: SourceFile, openIndex: number) => {
  const opener = file.tokens[openIndex].text;
  const closer = OPENERS.get(opener);
  if (closer === undefined) return openIndex;
  let depth = 0;
  for (let index = openIndex; index < file.tokens.length; index++) {
    if (isToken(file, index, opener)) depth++;
    else if (isToken(file, index, closer)) {
      depth--;
      if (depth === 0) return index;
    }
  }
  return openIndex;
};

export interface TokenSpan {
  start: number;
  end: number;
}

export const getRangeSpan = (file: SourceFile, range: SourceRange): TokenSpan => ({
  start: getTokenIndex(file, range.start),
  end: getEndTokenIndex(file, range.end),
});

export const getExpressionSpan = (file: SourceFile, expression: Expression): TokenSpan => {
  const range = expression.location.range;
  if (range) return getRangeSpan(file, range);
  const start = getTokenIndex(file, expression.location);
  return { start, end: getMatchingIndex(file, start) };
};

export const getParenthesizedSpan = (file: SourceFile, span: TokenSpan): TokenSpan => {
  const start = span.start - 1;
  const end = span.end + 1;
  if (
    isToken(file, start, "(") &&
    isToken(file, end, ")") &&
    getMatchingIndex(file, start) === end
  ) {
    return getParenthesizedSpan(file, { start, end });
  }
  return span;
};

export const getArgumentSpan = (file: SourceFile, span: TokenSpan): TokenSpan => {
  const start = span.start - 1;
  const end = span.end + 1;
  const isParenthesized =
    isToken(file, start, "(") &&
    getMatchingIndex(file, start) === end &&
    (isToken(file, start - 1, "(") || isToken(file, start - 1, ","));
  return isParenthesized ? getArgumentSpan(file, { start, end }) : span;
};

export const getSpanLocation = (file: SourceFile, span: TokenSpan): SanyLocation => ({
  file: file.name,
  beginLine: file.tokens[span.start].line,
  beginColumn: file.tokens[span.start].column,
  endLine: file.tokens[span.end].line,
  endColumn: file.tokens[span.end].endColumn,
});

export const getTokenLocation = (file: SourceFile, index: number) =>
  getSpanLocation(file, { start: index, end: index });

const getOffset = (file: SourceFile, line: number, column: number) => {
  let width = 0;
  let offset = file.lineOffsets[line];
  while (offset < file.source.length) {
    width = file.source[offset] === "\t" ? getTabStop(width) : width + 1;
    if (width >= column) return offset;
    offset++;
  }
  return offset;
};

export const getTokenSource = (file: SourceFile, index: number) => {
  const token = file.tokens[index];
  const start = getOffset(file, token.line, token.column);
  return file.source.slice(start, getOffset(file, token.line, token.endColumn) + 1);
};

export const getPreComments = (file: SourceFile, index: number) => {
  const previous = file.tokens[index - 1];
  const token = file.tokens[index];
  const start = previous === undefined ? 0 : getOffset(file, previous.line, previous.endColumn) + 1;
  const gap = file.source.slice(start, getOffset(file, token.line, token.column));
  const comments: string[] = [];
  let offset = 0;
  while (offset < gap.length) {
    if (gap.startsWith("\\*", offset)) {
      const lineEnd = gap.indexOf("\n", offset);
      const end = lineEnd === -1 ? gap.length : lineEnd + 1;
      comments.push(gap.slice(offset, end));
      offset = end;
    } else if (gap.startsWith("(*", offset)) {
      let depth = 1;
      let segmentStart = offset;
      let end = offset + 2;
      while (depth > 0 && end < gap.length) {
        const isOpen = gap.startsWith("(*", end);
        const isClose = gap.startsWith("*)", end);
        if (isOpen || isClose) {
          depth += isOpen ? 1 : -1;
          end += 2;
          comments.push(gap.slice(segmentStart, end));
          segmentStart = end;
        } else end++;
      }
      if (segmentStart < end) comments.push(gap.slice(segmentStart, end));
      offset = end;
    } else offset++;
  }
  return comments;
};

export const findNameTokens = (file: SourceFile, start: number, end: number, names: string[]) => {
  const found: number[] = [];
  for (let index = start; index < end && found.length < names.length; index++) {
    const token = file.tokens[index];
    if (token.kind === "Identifier" && token.text === names[found.length]) found.push(index);
  }
  return found;
};

export const findToken = (file: SourceFile, start: number, end: number, text: string) => {
  for (let index = start; index <= end; index++) {
    if (isToken(file, index, text)) return index;
  }
  return -1;
};
