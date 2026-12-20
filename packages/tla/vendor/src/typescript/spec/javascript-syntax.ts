import ts from "@typescript/typescript6";
import { hasModifier } from "../context";

interface Parsed {
  sourceFile: ts.SourceFile;
  errors: readonly ts.Diagnostic[];
}

interface NameRespelling {
  kind: "name";
  start: number;
  end: number;
  name: string;
}

interface CommentRespelling {
  kind: "openComment" | "closeComment";
  start: number;
  end: number;
}

type Respelling = NameRespelling | CommentRespelling;

const ESCAPE = String.raw`\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})`;
const IDENTIFIER_NAME = new RegExp(
  `#?(?:[\\p{ID_Start}$_]|${ESCAPE})(?:[\\p{ID_Continue}$\\u200c\\u200d]|${ESCAPE})*`,
  "uy",
);
const IDENTIFIER_PART = /^[\p{ID_Continue}$\u200c\u200d]$/u;
const ENDING_ESCAPE = new RegExp(`${ESCAPE}$`);
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;

const KEYWORD_ESCAPE_CODE = 1260;
const INVALID_CHARACTER_CODE = 1127;

// TypeScript reports legacy octals, \8, \9 and o?.#x, yet builds the node and value that V8 does.
const NODE_KEEPING_CODES = new Set([1121, 1487, 1488, 1489, 18030]);

const getCookedName = (text: string) =>
  text.replace(new RegExp(ESCAPE, "g"), (escape) =>
    String.fromCodePoint(Number.parseInt(escape.replace(/^\\u\{?|\}$/g, ""), 16)),
  );

const getIdentifierStart = (text: string, position: number) => {
  let start = position;
  while (start > 0) {
    const before = text.slice(Math.max(start - 2, 0), start);
    const unit = /[\ud800-\udbff][\udc00-\udfff]$/.test(before) ? before : before.slice(-1);
    const escape = ENDING_ESCAPE.exec(text.slice(Math.max(start - 12, 0), start))?.[0];
    if (IDENTIFIER_PART.test(unit)) start -= unit.length;
    else if (escape !== undefined && IDENTIFIER_PART.test(getCookedName(escape)))
      start -= escape.length;
    else return unit === "#" ? start - 1 : start;
  }
  return start;
};

const getNameRename = (
  text: string,
  start: number,
  covered: number,
): NameRespelling | undefined => {
  IDENTIFIER_NAME.lastIndex = start;
  const spelled = IDENTIFIER_NAME.exec(text)?.[0];
  if (spelled === undefined || start + spelled.length <= covered) return undefined;
  const name = getCookedName(spelled);
  return name === "constructor"
    ? undefined
    : { kind: "name", start, end: start + spelled.length, name };
};

// https://tc39.es/ecma262/#sec-html-like-comments
const isComment = (sourceFile: ts.SourceFile, comment: Respelling) => {
  let node: ts.Node = sourceFile;
  for (;;) {
    const child = node
      .getChildren(sourceFile)
      .find((candidate) => candidate.pos <= comment.start && comment.end <= candidate.end);
    if (child === undefined) return false;
    if (child.getStart(sourceFile) >= comment.end) {
      return (
        comment.kind === "openComment" ||
        child.pos === 0 ||
        LINE_TERMINATOR.test(sourceFile.text.slice(child.pos, comment.start))
      );
    }
    node = child;
  }
};

const getRespelling = (text: string, error: ts.Diagnostic): Respelling | undefined => {
  const start = error.start ?? 0;
  if (error.code === KEYWORD_ESCAPE_CODE) {
    const rename = getNameRename(text, start, start);
    return rename?.end === start + (error.length ?? 0) ? rename : undefined;
  }
  if (error.code === INVALID_CHARACTER_CODE) {
    return getNameRename(text, getIdentifierStart(text, start), start);
  }
  if (text.startsWith("<!--", start)) return { kind: "openComment", start, end: start + 4 };
  const close = [start, start - 2].find((position) => text.startsWith("-->", position));
  return close === undefined ? undefined : { kind: "closeComment", start: close, end: close + 3 };
};

const getSpelling = (respelling: Respelling) =>
  respelling.kind === "name"
    ? `${respelling.name.startsWith("#") ? "#" : "$"}${"$".repeat(respelling.end - respelling.start - 1)}`
    : "/".repeat(respelling.end - respelling.start);

const restoreNames = (sourceFile: ts.SourceFile, respellings: readonly Respelling[]) => {
  const names = new Map(
    respellings.flatMap((respelling): [number, NameRespelling][] =>
      respelling.kind === "name" ? [[respelling.start, respelling]] : [],
    ),
  );
  let restored = 0;
  const visit = (node: ts.Node): void => {
    const rename = names.get(node.getStart(sourceFile));
    if (
      rename !== undefined &&
      node.end === rename.end &&
      (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
    ) {
      Object.assign(node, { escapedText: ts.escapeLeadingUnderscores(rename.name) });
      restored++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return restored === names.size;
};

const MISREAD_CANDIDATE = /<!--|\b(?:await|let)\b/g;

const findMisreadPositions = (text: string): number[] => {
  MISREAD_CANDIDATE.lastIndex = 0;
  const positions: number[] = [];
  for (;;) {
    const match = MISREAD_CANDIDATE.exec(text);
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

// V8 reads a script's <!--, a non-async await and for (let; as a comment and names, unlike TypeScript.
const getMisreads = (sourceFile: ts.SourceFile) => {
  const text = sourceFile.text;
  const positions = findMisreadPositions(text);
  if (positions.length === 0) return [];
  const hasOpenComment = text.includes("<!--");
  const hasAwait = /\bawait\b/.test(text);
  const hasEmptyLet = /\blet\b/.test(text);
  const found: Respelling[] = [];
  let isInAsync = false;
  const visit = (node: ts.Node): void => {
    const kind = node.kind;
    if (kind <= ts.SyntaxKind.LastToken) return;
    if (node.pos >= 0 && !hasPositionInRange(positions, node.pos, node.end)) return;
    if (
      hasOpenComment &&
      kind === ts.SyntaxKind.BinaryExpression &&
      (node as ts.BinaryExpression).operatorToken.kind === ts.SyntaxKind.LessThanToken
    ) {
      const comment = (node as ts.BinaryExpression).operatorToken.getStart(sourceFile);
      if (text.startsWith("<!--", comment)) {
        found.push({ kind: "openComment", start: comment, end: comment + 4 });
      }
    } else if (hasAwait && kind === ts.SyntaxKind.AwaitExpression && !isInAsync) {
      const start = node.getStart(sourceFile);
      if (text.startsWith("await", start)) {
        found.push({ kind: "name", start, end: start + 5, name: "await" });
      }
    } else if (
      hasEmptyLet &&
      kind === ts.SyntaxKind.VariableDeclarationList &&
      (node.flags & ts.NodeFlags.Let) !== 0 &&
      (node as ts.VariableDeclarationList).declarations.length === 0
    ) {
      const start = node.getStart(sourceFile);
      if (text.startsWith("let", start)) {
        found.push({ kind: "name", start, end: start + 3, name: "let" });
      }
    }
    if (ts.isFunctionLike(node)) {
      const previous = isInAsync;
      isInAsync = hasModifier(node, ts.SyntaxKind.AsyncKeyword);
      ts.forEachChild(node, visit);
      isInAsync = previous;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

export const getOriginalText = (sourceFile: ts.SourceFile) =>
  "sourceText" in sourceFile && typeof sourceFile.sourceText === "string"
    ? sourceFile.sourceText
    : sourceFile.text;

export const isMisread = (sourceFile: ts.SourceFile) =>
  /<!--|\blet\b|\bawait\b/.test(sourceFile.text) && getMisreads(sourceFile).length > 0;

// TypeScript rejects escaped keywords, newer Unicode names and HTML-like comments that V8 reads.
export const readJavaScript = (
  read: Parsed,
  isScript: boolean,
  parse: (text: string) => Parsed,
): ts.SourceFile | undefined => {
  const code = read.sourceFile.text;
  const respellings: Respelling[] = [];
  let parsed = read;
  for (;;) {
    const sourceFile = parsed.sourceFile;
    const text = sourceFile.text;
    const errors = parsed.errors.filter((error) => !NODE_KEEPING_CODES.has(error.code));
    const found = new Map<number, Respelling>();
    for (const respelling of [
      ...errors.map((error) => getRespelling(text, error)),
      ...(isScript ? getMisreads(sourceFile) : []),
    ]) {
      if (
        respelling !== undefined &&
        (respelling.kind === "name" || isScript) &&
        ![...found.values(), ...respellings].some(
          (other) => other.start < respelling.end && respelling.start < other.end,
        )
      ) {
        found.set(respelling.start, respelling);
      }
    }
    if (errors.length === 0 && found.size === 0) {
      const comments = respellings.filter((respelling) => respelling.kind !== "name");
      if (
        !comments.every((comment) => isComment(sourceFile, comment)) ||
        !restoreNames(sourceFile, respellings)
      ) {
        return undefined;
      }
      return Object.assign(sourceFile, {
        text: comments.reduce(
          (respelled, comment) =>
            `${respelled.slice(0, comment.start)}${getSpelling(comment)}${respelled.slice(comment.end)}`,
          code,
        ),
        sourceText: code,
      });
    }
    if (found.size === 0) return undefined;
    respellings.push(...found.values());
    parsed = parse(
      [...found.values()].reduce(
        (respelled, respelling) =>
          `${respelled.slice(0, respelling.start)}${getSpelling(respelling)}${respelled.slice(respelling.end)}`,
        text,
      ),
    );
  }
};
