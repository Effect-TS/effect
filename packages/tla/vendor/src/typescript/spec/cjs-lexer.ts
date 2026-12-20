const STACK_DEPTH = 2048;
const MAX_STAR_EXPORTS = 256;
const NO_TEMPLATE = 65535;

const code = (character: string) => character.charCodeAt(0);

const getTable = (isIn: (byte: number) => boolean) => {
  const table = new Uint8Array(256);
  for (let byte = 0; byte < 256; byte++) table[byte] = isIn(byte) ? 1 : 0;
  return table;
};

const isLetter = (byte: number) => (byte >= 97 && byte <= 122) || (byte >= 65 && byte <= 90);

const PUNCTUATORS = getTable(
  (byte) =>
    byte === 33 ||
    byte === 37 ||
    byte === 38 ||
    byte === 91 ||
    byte === 93 ||
    byte === 94 ||
    (byte >= 40 && byte < 48) ||
    (byte >= 58 && byte < 64) ||
    (byte >= 123 && byte < 127),
);

const EXPRESSION_PUNCTUATORS = getTable(
  (byte) =>
    byte === 33 ||
    byte === 37 ||
    byte === 38 ||
    byte === 91 ||
    byte === 94 ||
    (byte >= 40 && byte < 47 && byte !== 41) ||
    (byte >= 58 && byte < 64) ||
    (byte >= 123 && byte < 127 && byte !== 125),
);

const IDENTIFIER_STARTS = getTable(
  (byte) => isLetter(byte) || byte === 95 || byte === 36 || byte >= 0x80,
);

const IDENTIFIER_CHARACTERS = getTable(
  (byte) => IDENTIFIER_STARTS[byte] === 1 || (byte >= 48 && byte <= 57),
);

const BREAKS_OR_SPACES = getTable((byte) => (byte >= 9 && byte < 14) || byte === 32);

const BR_WS_PUNCT_NOT_DOT = getTable(
  (byte) => BREAKS_OR_SPACES[byte] === 1 || (PUNCTUATORS[byte] === 1 && byte !== 46),
);

const SCAN_CLASS = new Uint8Array(256);
for (let byte = 0; byte < 256; byte++) {
  if (byte === 32 || (byte < 14 && byte > 8)) SCAN_CLASS[byte] = 1;
  else if (
    byte === 40 ||
    byte === 41 ||
    byte === 123 ||
    byte === 125 ||
    byte === 39 ||
    byte === 34 ||
    byte === 47 ||
    byte === 96
  ) {
    SCAN_CLASS[byte] = 2;
  } else if (byte === 105 || byte === 114 || byte === 95) {
    SCAN_CLASS[byte] = 3;
  } else if (byte === 101 || byte === 99 || byte === 109 || byte === 79) {
    SCAN_CLASS[byte] = 4;
  } else if (IDENTIFIER_CHARACTERS[byte] === 0) {
    SCAN_CLASS[byte] = 5;
  }
}

const KEYWORD_SECOND = new Uint8Array(256);
KEYWORD_SECOND[101] = 120; // 'e' -> 'x' (export/exports)
KEYWORD_SECOND[99] = 108; // 'c' -> 'l' (class)
KEYWORD_SECOND[109] = 111; // 'm' -> 'o' (module)
KEYWORD_SECOND[79] = 98; // 'O' -> 'b' (Object)

const SHARED_TEMPLATE_STACK = new Int32Array(STACK_DEPTH);
const SHARED_OPEN_TOKEN_POS_STACK = new Int32Array(STACK_DEPTH);
const SHARED_OPEN_CLASS_POS_STACK = new Uint8Array(STACK_DEPTH);
const SHARED_STAR_SPEC_START = new Int32Array(MAX_STAR_EXPORTS);
const SHARED_STAR_SPEC_END = new Int32Array(MAX_STAR_EXPORTS);
const SHARED_STAR_ID_START = new Int32Array(MAX_STAR_EXPORTS);
const SHARED_STAR_ID_END = new Int32Array(MAX_STAR_EXPORTS);

const SIMPLE_ESCAPES = new Map([
  [code("n"), 10],
  [code("r"), 13],
  [code("t"), 9],
  [code("b"), 8],
  [code("f"), 12],
  [code("v"), 11],
  [code("0"), 0],
  [code("\\"), code("\\")],
  [code("'"), code("'")],
  [code('"'), code('"')],
]);

const getHexDigit = (byte: number) =>
  byte >= code("0") && byte <= code("9")
    ? byte - code("0")
    : byte >= code("a") && byte <= code("f")
      ? byte - code("a") + 10
      : byte >= code("A") && byte <= code("F")
        ? byte - code("A") + 10
        : -1;

// UTF-8, which a browser encodes and decodes as Node does, without Node's Buffer.
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

const getUtf8 = (codePoint: number) => [...ENCODER.encode(String.fromCodePoint(codePoint))];

const unescape = (bytes: readonly number[]): number[] | undefined => {
  const result: number[] = [];
  const readHex = (from: number, to: number) => {
    let value = 0;
    for (let index = from; index < to; index++) {
      const digit = getHexDigit(bytes[index] ?? 0);
      if (digit < 0) return -1;
      value = value * 16 + digit;
      if (value > 0x10ffff) return -1;
    }
    return value;
  };
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index] !== code("\\")) {
      result.push(bytes[index]);
      continue;
    }
    if (++index >= bytes.length) return undefined;
    const simple = SIMPLE_ESCAPES.get(bytes[index]);
    if (simple !== undefined) {
      result.push(simple);
      continue;
    }
    if (bytes[index] === code("x")) {
      if (index + 2 >= bytes.length) return undefined;
      const value = readHex(index + 1, index + 3);
      if (value < 0) return undefined;
      result.push(value);
      index += 2;
    } else if (bytes[index] === code("u")) {
      if (index + 1 >= bytes.length) return undefined;
      if (bytes[index + 1] === code("{")) {
        const start = index + 2;
        let endBrace = bytes.indexOf(code("}"), start);
        if (endBrace === -1 || endBrace === start) return undefined;
        let codePoint = readHex(start, endBrace);
        if (codePoint < 0) return undefined;
        if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
          if (!(
            endBrace + 3 < bytes.length &&
            bytes[endBrace + 1] === code("\\") &&
            bytes[endBrace + 2] === code("u") &&
            bytes[endBrace + 3] === code("{")
          )) {
            return undefined;
          }
          const lowStart = endBrace + 4;
          const lowEnd = bytes.indexOf(code("}"), lowStart);
          if (lowEnd === -1 || lowEnd <= lowStart) return undefined;
          let low = 0;
          for (let digitIndex = lowStart; digitIndex < lowEnd; digitIndex++) {
            const digit = getHexDigit(bytes[digitIndex]);
            if (digit < 0) return undefined;
            low = (low * 16 + digit) >>> 0;
          }
          if (low < 0xdc00 || low > 0xdfff) return undefined;
          codePoint = 0x10000 + (codePoint - 0xd800) * 1024 + (low - 0xdc00);
          endBrace = lowEnd;
        } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
          return undefined;
        }
        result.push(...getUtf8(codePoint));
        index = endBrace;
      } else {
        if (index + 4 >= bytes.length) return undefined;
        let codePoint = readHex(index + 1, index + 5);
        if (codePoint < 0) return undefined;
        if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
          if (!(
            index + 10 < bytes.length &&
            bytes[index + 5] === code("\\") &&
            bytes[index + 6] === code("u")
          )) {
            return undefined;
          }
          const low = readHex(index + 7, index + 11);
          if (low < 0xdc00 || low > 0xdfff) return undefined;
          codePoint = 0x10000 + (codePoint - 0xd800) * 1024 + (low - 0xdc00);
          index += 6;
        } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
          return undefined;
        }
        result.push(...getUtf8(codePoint));
        index += 4;
      }
    } else {
      result.push(bytes[index]);
    }
  }
  return result;
};

const RequireType = { Import: 0, ExportAssign: 1, ExportStar: 2 } as const;

interface CommonJsAnalysis {
  exports: string[];
  reexports: string[];
}

const EMPTY_BYTES = new Uint8Array(0);
const templateStack = SHARED_TEMPLATE_STACK;
const openTokenPosStack = SHARED_OPEN_TOKEN_POS_STACK;
const openClassPosStack = SHARED_OPEN_CLASS_POS_STACK;
const starSpecStart = SHARED_STAR_SPEC_START;
const starSpecEnd = SHARED_STAR_SPEC_END;
const starIdStart = SHARED_STAR_ID_START;
const starIdEnd = SHARED_STAR_ID_END;
const starExportStackEnd = MAX_STAR_EXPORTS - 1;

let source: Uint8Array = EMPTY_BYTES;
let end = 0;
let pos = -1;
let lastTokenPos = -1;
let templateStackDepth = 0;
let openTokenDepth = 0;
let templateDepth = NO_TEMPLATE;
let didLastSlashDivide = false;
let isNextBraceClass = false;
let hasError = false;
let isAborted = false;
let starExportIndex = 0;
let exports: number[][] = [];
let reexports: number[][] = [];

const at = (index: number) => (index >= 0 && index < end ? source[index] : 0);
const matchesAt = (index: number, expected: string) => {
  if (end - index < expected.length) return false;
  for (let offset = 0; offset < expected.length; offset++) {
    if (source[index + offset] !== expected.charCodeAt(offset)) return false;
  }
  return true;
};
const matchesBytes = (index: number, range: [number, number]) => {
  const length = range[1] - range[0];
  if (end - index < length) return false;
  for (let offset = 0; offset < length; offset++) {
    if (source[index + offset] !== source[range[0] + offset]) return false;
  }
  return true;
};

const keywordStart = (p: number) => p === 0 || BR_WS_PUNCT_NOT_DOT[source[p - 1]] === 1;
const readPrecedingKeyword = (p: number, keyword: string) => {
  const start = p - keyword.length + 1;
  if (start < 0) return false;
  return matchesAt(start, keyword) && (start === 0 || BR_WS_PUNCT_NOT_DOT[source[start - 1]] === 1);
};
const isExpressionKeyword = (p: number) => {
  switch (at(p)) {
    case 100:
      return at(p - 1) === 105
        ? readPrecedingKeyword(p - 2, "vo")
        : at(p - 1) === 108 && readPrecedingKeyword(p - 2, "yie");
    case 101:
      if (at(p - 1) === 115) {
        return at(p - 2) === 108
          ? p - 3 >= 0 && at(p - 3) === 101 && keywordStart(p - 3)
          : at(p - 2) === 97 && p - 3 >= 0 && at(p - 3) === 99 && keywordStart(p - 3);
      }
      return at(p - 1) === 116 && readPrecedingKeyword(p - 2, "dele");
    case 102:
      if (at(p - 1) !== 111 || at(p - 2) !== 101) return false;
      return at(p - 3) === 99
        ? readPrecedingKeyword(p - 4, "instan")
        : at(p - 3) === 112 && readPrecedingKeyword(p - 4, "ty");
    case 110:
      return (
        (p - 1 >= 0 && at(p - 1) === 105 && keywordStart(p - 1)) ||
        readPrecedingKeyword(p - 1, "retur")
      );
    case 111:
      return p - 1 >= 0 && at(p - 1) === 100 && keywordStart(p - 1);
    case 114:
      return readPrecedingKeyword(p - 1, "debugge");
    case 116:
      return readPrecedingKeyword(p - 1, "awai");
    case 119:
      return at(p - 1) === 101
        ? p - 2 >= 0 && at(p - 2) === 110 && keywordStart(p - 2)
        : at(p - 1) === 111 && readPrecedingKeyword(p - 2, "thr");
    default:
      return false;
  }
};
const isParenKeyword = (p: number) =>
  readPrecedingKeyword(p, "while") ||
  readPrecedingKeyword(p, "for") ||
  readPrecedingKeyword(p, "if");
const isExpressionTerminator = (p: number) => {
  switch (at(p)) {
    case 62:
      return at(p - 1) === 61;
    case 59:
    case 41:
      return true;
    case 104:
      return readPrecedingKeyword(p - 1, "catc");
    case 121:
      return readPrecedingKeyword(p - 1, "finall");
    case 101:
      return readPrecedingKeyword(p - 1, "els");
    default:
      return false;
  }
};
const syntaxError = () => {
  hasError = true;
  pos = end + 1;
};
const lineComment = () => {
  let p = pos;
  while (++p < end) {
    const ch = source[p];
    if (ch === 10 || ch === 13) {
      pos = p;
      return;
    }
  }
  pos = end;
};
const blockComment = () => {
  let p = pos + 1;
  while (++p < end) {
    if (source[p] === 42 && p + 1 < end && source[p + 1] === 47) {
      pos = p + 1;
      return;
    }
  }
  pos = end;
};
const commentWhitespace = (): number => {
  let ch = 0;
  do {
    if (pos >= end) return 0;
    ch = source[pos];
    if (ch === 47) {
      const next = pos + 1 < end ? source[pos + 1] : 0;
      if (next === 47) lineComment();
      else if (next === 42) blockComment();
      else return ch;
    } else if (BREAKS_OR_SPACES[ch] === 0) {
      return ch;
    }
  } while (pos++ < end);
  return ch;
};
const stringLiteral = (quote: number) => {
  let p = pos;
  while (++p < end) {
    let ch = source[p];
    if (ch === quote) {
      pos = p;
      return;
    }
    if (ch === 92) {
      if (p + 1 >= end) break;
      ch = source[++p];
      if (ch === 13 && p + 1 < end && source[p + 1] === 10) p++;
    } else if (ch === 10 || ch === 13) {
      break;
    }
  }
  pos = p;
  syntaxError();
};
const regexCharacterClass = () => {
  while (++pos < end) {
    const ch = source[pos];
    if (ch === 93) return;
    if (ch === 92) {
      if (pos + 1 < end) pos++;
    } else if (ch === 10 || ch === 13) {
      break;
    }
  }
  syntaxError();
};
const regularExpression = () => {
  while (++pos < end) {
    const ch = source[pos];
    if (ch === 47) return;
    if (ch === 91) regexCharacterClass();
    else if (ch === 92) {
      if (pos + 1 < end) pos++;
    } else if (ch === 10 || ch === 13) {
      break;
    }
  }
  syntaxError();
};
const templateString = () => {
  let p = pos;
  while (++p < end) {
    const ch = source[p];
    if (ch === 36 && p + 1 < end && source[p + 1] === 123) {
      pos = p + 1;
      if (templateStackDepth >= STACK_DEPTH) {
        syntaxError();
        return;
      }
      templateStack[templateStackDepth++] = templateDepth;
      templateDepth = ++openTokenDepth;
      return;
    }
    if (ch === 96) {
      pos = p;
      return;
    }
    if (ch === 92 && p + 1 < end) p++;
  }
  pos = p;
  syntaxError();
};
const identifier = (startCh: number) => {
  if (IDENTIFIER_STARTS[startCh] === 0) return false;
  pos++;
  while (pos < end && IDENTIFIER_CHARACTERS[source[pos]] === 1) pos++;
  return true;
};
const getName = (start: number, finish: number) => {
  const isQuoted = at(start) === code("'") || at(start) === code('"');
  const bytes = [...source.subarray(isQuoted ? start + 1 : start, isQuoted ? finish - 1 : finish)];
  return bytes.includes(code("\\")) ? unescape(bytes) : bytes;
};
const addExport = (start: number, finish: number) => {
  const name = getName(start, finish);
  if (name === undefined) return;
  if (
    exports.some(
      (existing) =>
        existing.length === name.length && existing.every((byte, index) => byte === name[index]),
    )
  ) {
    return;
  }
  exports.push(name);
};
const addReexport = (start: number, finish: number) => {
  const name = getName(start, finish);
  if (name !== undefined) reexports.push(name);
};
const readExportsOrModuleDotExports = (first: number) => {
  let ch = first;
  const revertPos = pos;
  if (ch === code("m") && matchesAt(pos + 1, "odule")) {
    pos += 6;
    ch = commentWhitespace();
    if (ch !== code(".")) {
      pos = revertPos;
      return false;
    }
    pos++;
    ch = commentWhitespace();
  }
  if (ch === code("e") && matchesAt(pos + 1, "xports")) {
    pos += 7;
    return true;
  }
  pos = revertPos;
  return false;
};
const tryParseRequire = (requireType: number) => {
  const revertPos = pos;
  if (!matchesAt(pos + 1, "equire")) return false;
  pos += 7;
  let ch = commentWhitespace();
  if (ch === code("(")) {
    pos++;
    ch = commentWhitespace();
    const reexportStart = pos;
    if (ch === code("'") || ch === code('"')) {
      stringLiteral(ch);
      const reexportEnd = ++pos;
      ch = commentWhitespace();
      if (ch === code(")")) {
        if (requireType === RequireType.Import) {
          if (starExportIndex < starExportStackEnd) {
            starSpecStart[starExportIndex] = reexportStart;
            starSpecEnd[starExportIndex] = reexportEnd;
            starIdStart[starExportIndex] = -1;
          }
        } else {
          addReexport(reexportStart, reexportEnd);
        }
        return true;
      }
    }
  }
  pos = revertPos;
  return false;
};
const tryParsePropertyValue = (ch: number) =>
  (ch === code("r") && tryParseRequire(RequireType.ExportAssign)) || identifier(ch)
    ? at(pos)
    : undefined;
const tryParseLiteralExports = () => {
  const revertPos = pos - 1;
  while (pos++ < end) {
    let ch = commentWhitespace();
    const startPos = pos;
    if (identifier(ch)) {
      const endPos = pos;
      ch = commentWhitespace();
      if (
        ch !== code(":") &&
        endPos - startPos === 3 &&
        matchesAt(startPos, "get") &&
        identifier(ch)
      ) {
        ch = commentWhitespace();
        if (ch === code("(")) {
          pos = revertPos;
          return;
        }
      }
      if (ch === code(":")) {
        pos++;
        const value = tryParsePropertyValue(commentWhitespace());
        if (value === undefined) {
          pos = revertPos;
          return;
        }
        ch = value;
      }
      addExport(startPos, endPos);
    } else if (ch === code("'") || ch === code('"')) {
      const start = pos;
      stringLiteral(ch);
      const endPos = ++pos;
      ch = commentWhitespace();
      if (ch === code(":")) {
        pos++;
        const value = tryParsePropertyValue(commentWhitespace());
        if (value === undefined) {
          pos = revertPos;
          return;
        }
        ch = value;
        addExport(start, endPos);
      }
    } else if (ch === code(".") && matchesAt(pos + 1, "..")) {
      pos += 3;
      if (pos < end && at(pos) === code("r") && tryParseRequire(RequireType.ExportAssign)) {
        pos++;
      } else if (pos < end && !identifier(at(pos))) {
        pos = revertPos;
        return;
      }
      ch = commentWhitespace();
    } else {
      pos = revertPos;
      return;
    }
    if (ch === code("}")) return;
    if (ch !== code(",")) {
      pos = revertPos;
      return;
    }
  }
};
const tryParseExportsDotAssign = (isAssignment: boolean) => {
  pos += 7;
  const revertPos = pos - 1;
  let ch = commentWhitespace();
  if (ch === code(".")) {
    pos++;
    ch = commentWhitespace();
    const startPos = pos;
    if (identifier(ch)) {
      const endPos = pos;
      ch = commentWhitespace();
      if (ch === code("=")) {
        addExport(startPos, endPos);
        return;
      }
    }
  } else if (ch === code("[")) {
    pos++;
    ch = commentWhitespace();
    if (ch === code("'") || ch === code('"')) {
      const startPos = pos;
      stringLiteral(ch);
      const endPos = ++pos;
      ch = commentWhitespace();
      if (ch === code("]")) {
        pos++;
        ch = commentWhitespace();
        if (ch === code("=")) addExport(startPos, endPos);
      }
    }
  } else if (ch === code("=") && isAssignment) {
    reexports.length = 0;
    pos++;
    ch = commentWhitespace();
    if (ch === code("{")) {
      tryParseLiteralExports();
      return;
    }
    if (ch === code("r")) tryParseRequire(RequireType.ExportAssign);
  }
  pos = revertPos;
};
const tryParseModuleExportsDotAssign = () => {
  pos += 6;
  const revertPos = pos - 1;
  let ch = commentWhitespace();
  if (ch === code(".")) {
    pos++;
    ch = commentWhitespace();
    if (ch === code("e") && matchesAt(pos + 1, "xports")) {
      tryParseExportsDotAssign(true);
      return;
    }
  }
  pos = revertPos;
};
const matchIdentifier = (range: [number, number]) => {
  if (!matchesBytes(pos, range)) return false;
  pos += range[1] - range[0];
  return true;
};
const tryParseObjectHasOwnProperty = (itId: [number, number]) => {
  let ch = commentWhitespace();
  if (ch !== code("O") || !matchesAt(pos + 1, "bject")) return false;
  pos += 6;
  ch = commentWhitespace();
  if (ch !== code(".")) return false;
  pos++;
  ch = commentWhitespace();
  if (ch === code("p")) {
    if (!matchesAt(pos + 1, "rototype")) return false;
    pos += 9;
    ch = commentWhitespace();
    if (ch !== code(".")) return false;
    pos++;
    ch = commentWhitespace();
  }
  if (ch !== code("h") || !matchesAt(pos + 1, "asOwnProperty")) return false;
  pos += 14;
  ch = commentWhitespace();
  if (ch !== code(".")) return false;
  pos++;
  ch = commentWhitespace();
  if (ch !== code("c") || !matchesAt(pos + 1, "all")) return false;
  pos += 4;
  ch = commentWhitespace();
  if (ch !== code("(")) return false;
  pos++;
  ch = commentWhitespace();
  if (!identifier(ch)) return false;
  ch = commentWhitespace();
  if (ch !== code(",")) return false;
  pos++;
  commentWhitespace();
  if (!matchIdentifier(itId)) return false;
  ch = commentWhitespace();
  if (ch !== code(")")) return false;
  pos++;
  return true;
};
const tryParseGetter = (returnValue: () => boolean) => {
  if (!matchesAt(pos + 1, "et")) return false;
  pos += 3;
  let ch = commentWhitespace();
  if (ch === code(":")) {
    pos++;
    ch = commentWhitespace();
    if (ch !== code("f")) return false;
    if (!matchesAt(pos + 1, "unction")) return false;
    pos += 8;
    const lastPos = pos;
    ch = commentWhitespace();
    if (ch !== code("(") && (lastPos === pos || !identifier(ch))) return false;
    ch = commentWhitespace();
  }
  if (ch !== code("(")) return false;
  pos++;
  ch = commentWhitespace();
  if (ch !== code(")")) return false;
  pos++;
  ch = commentWhitespace();
  if (ch !== code("{")) return false;
  pos++;
  ch = commentWhitespace();
  if (ch !== code("r")) return false;
  if (!matchesAt(pos + 1, "eturn")) return false;
  pos += 6;
  commentWhitespace();
  if (!returnValue()) return false;
  ch = commentWhitespace();
  if (ch === code(";")) {
    pos++;
    ch = commentWhitespace();
  }
  if (ch !== code("}")) return false;
  pos++;
  ch = commentWhitespace();
  if (ch === code(",")) {
    pos++;
    ch = commentWhitespace();
  }
  if (ch !== code("}")) return false;
  pos++;
  ch = commentWhitespace();
  return ch === code(")");
};
const tryParseObjectDefineOrKeys = (isKeys: boolean) => {
  pos += 6;
  let revertPos = pos - 1;
  let ch = commentWhitespace();
  if (ch === code(".")) {
    pos++;
    ch = commentWhitespace();
    if (ch === code("d") && matchesAt(pos + 1, "efineProperty")) {
      const parsed = (() => {
        pos += 14;
        revertPos = pos - 1;
        ch = commentWhitespace();
        if (ch !== code("(")) return;
        pos++;
        ch = commentWhitespace();
        if (!readExportsOrModuleDotExports(ch)) return;
        ch = commentWhitespace();
        if (ch !== code(",")) return;
        pos++;
        ch = commentWhitespace();
        if (ch !== code("'") && ch !== code('"')) return;
        const exportStart = pos;
        stringLiteral(ch);
        const exportEnd = ++pos;
        ch = commentWhitespace();
        if (ch !== code(",")) return;
        pos++;
        ch = commentWhitespace();
        if (ch !== code("{")) return;
        pos++;
        ch = commentWhitespace();
        if (ch === code("e")) {
          if (!matchesAt(pos + 1, "numerable")) return;
          pos += 10;
          ch = commentWhitespace();
          if (ch !== code(":")) return;
          pos++;
          ch = commentWhitespace();
          if (ch !== code("t") || !matchesAt(pos + 1, "rue")) return;
          pos += 4;
          ch = commentWhitespace();
          if (ch !== code(",")) return;
          pos++;
          ch = commentWhitespace();
        }
        if (ch === code("v")) {
          if (!matchesAt(pos + 1, "alue")) return;
          pos += 5;
          ch = commentWhitespace();
          if (ch !== code(":")) return;
          addExport(exportStart, exportEnd);
          pos = revertPos;
          return "done";
        }
        if (ch !== code("g")) return;
        const isGetter = tryParseGetter(() => {
          if (!identifier(commentWhitespace())) return false;
          ch = commentWhitespace();
          if (ch === code(".")) {
            pos++;
            if (!identifier(commentWhitespace())) return false;
          } else if (ch === code("[")) {
            pos++;
            ch = commentWhitespace();
            if (ch !== code("'") && ch !== code('"')) return false;
            stringLiteral(ch);
            pos++;
            ch = commentWhitespace();
            if (ch !== code("]")) return false;
            pos++;
          }
          return true;
        });
        if (!isGetter) return;
        addExport(exportStart, exportEnd);
        return "done";
      })();
      if (parsed === "done") return;
    } else if (isKeys && ch === code("k") && matchesAt(pos + 1, "eys")) {
      const parsed = (() => {
        pos += 4;
        revertPos = pos - 1;
        ch = commentWhitespace();
        if (ch !== code("(")) return;
        pos++;
        ch = commentWhitespace();
        const idPos = pos;
        if (!identifier(ch)) return;
        const id: [number, number] = [idPos, pos];
        ch = commentWhitespace();
        if (ch !== code(")")) return;
        revertPos = pos++;
        ch = commentWhitespace();
        if (ch !== code(".")) return;
        pos++;
        ch = commentWhitespace();
        if (ch !== code("f") || !matchesAt(pos + 1, "orEach")) return;
        pos += 7;
        ch = commentWhitespace();
        revertPos = pos - 1;
        if (ch !== code("(")) return;
        pos++;
        ch = commentWhitespace();
        if (ch !== code("f") || !matchesAt(pos + 1, "unction")) return;
        pos += 8;
        ch = commentWhitespace();
        if (ch !== code("(")) return;
        pos++;
        ch = commentWhitespace();
        const itIdPos = pos;
        if (!identifier(ch)) return;
        const itId: [number, number] = [itIdPos, pos];
        ch = commentWhitespace();
        if (ch !== code(")")) return;
        pos++;
        ch = commentWhitespace();
        if (ch !== code("{")) return;
        pos++;
        ch = commentWhitespace();
        if (ch !== code("i") || at(pos + 1) !== code("f")) return;
        pos += 2;
        ch = commentWhitespace();
        if (ch !== code("(")) return;
        pos++;
        commentWhitespace();
        if (!matchIdentifier(itId)) return;
        ch = commentWhitespace();
        const readQuoted = (innerText: string) => {
          if (ch !== code('"') && ch !== code("'")) return false;
          const quote = ch;
          if (!matchesAt(pos + 1, innerText)) return false;
          pos += innerText.length + 1;
          ch = commentWhitespace();
          if (ch !== quote) return false;
          pos++;
          ch = commentWhitespace();
          return true;
        };
        const readReturn = () => {
          if (ch !== code("r") || !matchesAt(pos + 1, "eturn")) return false;
          pos += 6;
          ch = commentWhitespace();
          if (ch === code(";")) pos++;
          ch = commentWhitespace();
          return true;
        };
        if (ch === code("=")) {
          if (!matchesAt(pos + 1, "==")) return;
          pos += 3;
          ch = commentWhitespace();
          if (!readQuoted("default")) return;
          if (ch !== code("|") || at(pos + 1) !== code("|")) return;
          pos += 2;
          commentWhitespace();
          if (!matchIdentifier(itId)) return;
          ch = commentWhitespace();
          if (ch !== code("=") || !matchesAt(pos + 1, "==")) return;
          pos += 3;
          ch = commentWhitespace();
          if (!readQuoted("__esModule")) return;
          if (ch !== code(")")) return;
          pos++;
          ch = commentWhitespace();
          if (!readReturn()) return;
          if (ch === code("i") && at(pos + 1) === code("f")) {
            let isInIf = true;
            pos += 2;
            ch = commentWhitespace();
            if (ch !== code("(")) return;
            pos++;
            const ifInnerPos = pos;
            if (tryParseObjectHasOwnProperty(itId)) {
              ch = commentWhitespace();
              if (ch !== code(")")) return;
              pos++;
              ch = commentWhitespace();
              if (!readReturn()) return;
              if (ch === code("i") && at(pos + 1) === code("f")) {
                pos += 2;
                ch = commentWhitespace();
                if (ch !== code("(")) return;
                pos++;
              } else {
                isInIf = false;
              }
            } else {
              pos = ifInnerPos;
            }
            if (isInIf) {
              if (!matchIdentifier(itId)) return;
              ch = commentWhitespace();
              if (ch !== code("i") || !matchesAt(pos + 1, "n ")) return;
              pos += 3;
              ch = commentWhitespace();
              if (!readExportsOrModuleDotExports(ch)) return;
              ch = commentWhitespace();
              if (ch !== code("&") || at(pos + 1) !== code("&")) return;
              pos += 2;
              ch = commentWhitespace();
              if (!readExportsOrModuleDotExports(ch)) return;
              ch = commentWhitespace();
              if (ch !== code("[")) return;
              pos++;
              commentWhitespace();
              if (!matchIdentifier(itId)) return;
              ch = commentWhitespace();
              if (ch !== code("]")) return;
              pos++;
              ch = commentWhitespace();
              if (ch !== code("=") || !matchesAt(pos + 1, "==")) return;
              pos += 3;
              commentWhitespace();
              if (!matchIdentifier(id)) return;
              ch = commentWhitespace();
              if (ch !== code("[")) return;
              pos++;
              commentWhitespace();
              if (!matchIdentifier(itId)) return;
              ch = commentWhitespace();
              if (ch !== code("]")) return;
              pos++;
              ch = commentWhitespace();
              if (ch !== code(")")) return;
              pos++;
              ch = commentWhitespace();
              if (!readReturn()) return;
            }
          }
        } else if (ch === code("!")) {
          if (!matchesAt(pos + 1, "==")) return;
          pos += 3;
          ch = commentWhitespace();
          if (!readQuoted("default")) return;
          if (ch === code("&")) {
            if (at(pos + 1) !== code("&")) return;
            pos += 2;
            ch = commentWhitespace();
            if (ch !== code("!")) return;
            pos++;
            ch = commentWhitespace();
            if (ch === code("O") && matchesAt(pos + 1, "bject.")) {
              if (!tryParseObjectHasOwnProperty(itId)) return;
            } else if (identifier(ch)) {
              ch = commentWhitespace();
              if (ch !== code(".")) return;
              pos++;
              ch = commentWhitespace();
              if (ch !== code("h") || !matchesAt(pos + 1, "asOwnProperty")) return;
              pos += 14;
              ch = commentWhitespace();
              if (ch !== code("(")) return;
              pos++;
              commentWhitespace();
              if (!matchIdentifier(itId)) return;
              ch = commentWhitespace();
              if (ch !== code(")")) return;
              pos++;
            }
            ch = commentWhitespace();
          }
          if (ch !== code(")")) return;
          pos++;
          ch = commentWhitespace();
        } else {
          return;
        }
        if (readExportsOrModuleDotExports(ch)) {
          ch = commentWhitespace();
          if (ch !== code("[")) return;
          pos++;
          commentWhitespace();
          if (!matchIdentifier(itId)) return;
          ch = commentWhitespace();
          if (ch !== code("]")) return;
          pos++;
          ch = commentWhitespace();
          if (ch !== code("=")) return;
          pos++;
          commentWhitespace();
          if (!matchIdentifier(id)) return;
          ch = commentWhitespace();
          if (ch !== code("[")) return;
          pos++;
          commentWhitespace();
          if (!matchIdentifier(itId)) return;
          ch = commentWhitespace();
          if (ch !== code("]")) return;
          pos++;
          ch = commentWhitespace();
          if (ch === code(";")) {
            pos++;
            ch = commentWhitespace();
          }
        } else if (ch === code("O")) {
          if (!matchesAt(pos + 1, "bject")) return;
          pos += 6;
          ch = commentWhitespace();
          if (ch !== code(".")) return;
          pos++;
          ch = commentWhitespace();
          if (ch !== code("d") || !matchesAt(pos + 1, "efineProperty")) return;
          pos += 14;
          ch = commentWhitespace();
          if (ch !== code("(")) return;
          pos++;
          ch = commentWhitespace();
          if (!readExportsOrModuleDotExports(ch)) return;
          ch = commentWhitespace();
          if (ch !== code(",")) return;
          pos++;
          commentWhitespace();
          if (!matchIdentifier(itId)) return;
          ch = commentWhitespace();
          if (ch !== code(",")) return;
          pos++;
          ch = commentWhitespace();
          if (ch !== code("{")) return;
          pos++;
          ch = commentWhitespace();
          if (ch !== code("e") || !matchesAt(pos + 1, "numerable")) return;
          pos += 10;
          ch = commentWhitespace();
          if (ch !== code(":")) return;
          pos++;
          ch = commentWhitespace();
          if (ch !== code("t") || !matchesAt(pos + 1, "rue")) return;
          pos += 4;
          ch = commentWhitespace();
          if (ch !== code(",")) return;
          pos++;
          ch = commentWhitespace();
          if (ch !== code("g")) return;
          const isGetter = tryParseGetter(() => {
            if (!matchIdentifier(id)) return false;
            ch = commentWhitespace();
            if (ch !== code("[")) return false;
            pos++;
            commentWhitespace();
            if (!matchIdentifier(itId)) return false;
            ch = commentWhitespace();
            if (ch !== code("]")) return false;
            pos++;
            return true;
          });
          if (!isGetter) return;
          pos++;
          ch = commentWhitespace();
          if (ch === code(";")) {
            pos++;
            ch = commentWhitespace();
          }
        } else {
          return;
        }
        if (ch !== code("}")) return;
        pos++;
        ch = commentWhitespace();
        if (ch !== code(")")) return;
        const idLen = id[1] - id[0];
        for (let index = 0; index < starExportIndex; index++) {
          const candidateIdStart = starIdStart[index];
          if (
            candidateIdStart >= 0 &&
            starIdEnd[index] - candidateIdStart === idLen &&
            matchesBytes(candidateIdStart, id)
          ) {
            const specStart = starSpecStart[index];
            if (specStart >= 0) {
              addReexport(specStart, starSpecEnd[index]);
              pos = revertPos;
            }
            break;
          }
        }
        return "done";
      })();
      if (parsed === "done") return;
    }
  }
  pos = revertPos;
};
const tryBacktrackAddStarExportBinding = (start: number) => {
  let bPos = start;
  if (bPos < 0) return;
  while (bPos > 0 && at(bPos) === code(" ")) bPos--;
  if (at(bPos) !== code("=")) return;
  if (bPos <= 0) return;
  bPos--;
  while (bPos > 0 && at(bPos) === code(" ")) bPos--;
  const idEnd = bPos;
  let isIdentifierStart = false;
  while (bPos > 0) {
    const ch = at(bPos);
    if (IDENTIFIER_CHARACTERS[ch] === 0) break;
    isIdentifierStart = IDENTIFIER_STARTS[ch] === 1;
    bPos--;
  }
  if (!isIdentifierStart || at(bPos) !== code(" ")) return;
  if (starExportIndex === starExportStackEnd) return;
  starIdStart[starExportIndex] = bPos + 1;
  starIdEnd[starExportIndex] = idEnd + 1;
  while (bPos > 0 && at(bPos) === code(" ")) bPos--;
  if (at(bPos) === code("r")) {
    if (!readPrecedingKeyword(bPos - 1, "va")) return;
  } else if (at(bPos) === code("t")) {
    if (!readPrecedingKeyword(bPos - 1, "le") && !readPrecedingKeyword(bPos - 1, "cons")) return;
  } else {
    return;
  }
  starExportIndex++;
};
const throwIfImportStatement = () => {
  const startPos = pos;
  pos += 6;
  let ch = commentWhitespace();
  if (ch === 40) {
    openTokenPosStack[openTokenDepth++] = startPos;
    return;
  }
  if (ch === 46) {
    pos++;
    ch = commentWhitespace();
    if (ch === 109 && pos + 4 <= end && matchesAt(pos + 1, "eta")) {
      if (pos + 4 < end && IDENTIFIER_CHARACTERS[source[pos + 4]] === 1) return;
      syntaxError();
    }
    return;
  }
  const isStatementStart = ch === 34 || ch === 39 || ch === 123 || ch === 42;
  if (!isStatementStart && pos === startPos + 6) return;
  if (openTokenDepth !== 0) {
    pos--;
    return;
  }
  syntaxError();
};
const throwIfExportStatement = () => {
  pos += 6;
  const curPos = pos;
  const ch = commentWhitespace();
  if (pos === curPos && PUNCTUATORS[ch] === 0) return;
  syntaxError();
};

const handleKeyword4 = (ch: number) => {
  if (ch === 101) {
    if (pos + 6 < end && matchesAt(pos + 2, "port")) {
      if (pos + 7 < end && source[pos + 6] === 115) tryParseExportsDotAssign(false);
      else if (openTokenDepth === 0) throwIfExportStatement();
    }
  } else if (ch === 99) {
    if (pos + 5 < end && matchesAt(pos + 2, "ass") && BREAKS_OR_SPACES[at(pos + 5)] === 1) {
      isNextBraceClass = true;
      pos += 4;
    }
  } else if (ch === 109) {
    if (pos + 6 < end && matchesAt(pos + 2, "dule")) {
      tryParseModuleExportsDotAssign();
    }
  } else if (pos + 6 < end && matchesAt(pos + 2, "ject")) {
    tryParseObjectDefineOrKeys(openTokenDepth === 0);
  }
};

const handleKeyword3 = (ch: number) => {
  if (ch === 105) {
    if (
      pos + 6 < end &&
      source[pos + 1] === 109 &&
      matchesAt(pos + 2, "port") &&
      keywordStart(pos)
    ) {
      throwIfImportStatement();
    }
  } else if (ch === 114) {
    if (pos + 7 < end && source[pos + 1] === 101) {
      const startPos = pos;
      if (tryParseRequire(RequireType.Import) && keywordStart(startPos)) {
        tryBacktrackAddStarExportBinding(startPos - 1);
      }
    }
  } else if (ch === 95) {
    const next = pos + 1 < end ? source[pos + 1] : 0;
    if (
      next === 105 &&
      pos + 23 < end &&
      matchesAt(pos + 2, "nteropRequireWildcard") &&
      (keywordStart(pos) || source[pos - 1] === 46)
    ) {
      const startPos = pos;
      pos += 23;
      if (pos < end && source[pos] === 40) {
        pos++;
        openTokenPosStack[openTokenDepth++] = lastTokenPos;
        if (tryParseRequire(RequireType.Import) && keywordStart(startPos)) {
          tryBacktrackAddStarExportBinding(startPos - 1);
        }
      }
    } else if (
      next === 95 &&
      pos + 8 < end &&
      matchesAt(pos + 2, "export") &&
      (keywordStart(pos) || source[pos - 1] === 46)
    ) {
      pos += 8;
      if (pos + 4 < end && matchesAt(pos, "Star")) pos += 4;
      if (pos < end && source[pos] === 40) {
        openTokenPosStack[openTokenDepth++] = lastTokenPos;
        if (pos + 1 < end && source[pos + 1] === 114) {
          pos++;
          tryParseRequire(RequireType.ExportStar);
        }
      }
    }
  }
};

const handleComplexToken = (ch: number) => {
  if (ch === 125) {
    if (openTokenDepth === 0) {
      isAborted = true;
      return;
    }
    if (openTokenDepth-- === templateDepth) {
      templateDepth = templateStack[--templateStackDepth];
      templateString();
    } else if (templateDepth !== NO_TEMPLATE && openTokenDepth < templateDepth) {
      isAborted = true;
    }
  } else if (ch === 47) {
    const isStartOfInput = lastTokenPos < 0;
    const lastToken = isStartOfInput ? 0 : source[lastTokenPos];
    const openPos = openTokenDepth < STACK_DEPTH ? openTokenPosStack[openTokenDepth] : -1;
    const prevLast = lastTokenPos > 0 ? source[lastTokenPos - 1] : 0;
    const isRegex =
      (EXPRESSION_PUNCTUATORS[lastToken] === 1 &&
        !(lastToken === 46 && lastTokenPos > 0 && prevLast >= 48 && prevLast <= 57) &&
        !(lastToken === 43 && lastTokenPos > 0 && prevLast === 43) &&
        !(lastToken === 45 && lastTokenPos > 0 && prevLast === 45)) ||
      (lastToken === 41 && isParenKeyword(openPos)) ||
      (lastToken === 125 &&
        (openPos < 0 ||
          isExpressionTerminator(openPos) ||
          openClassPosStack[openTokenDepth] === 1)) ||
      (lastToken === 47 && didLastSlashDivide) ||
      (!isStartOfInput && isExpressionKeyword(lastTokenPos)) ||
      lastToken === 0 ||
      isStartOfInput;
    if (isRegex) {
      regularExpression();
      didLastSlashDivide = false;
    } else {
      didLastSlashDivide = true;
    }
  } else if (ch === 96) {
    if (templateDepth === NO_TEMPLATE - 1) {
      isAborted = true;
      return;
    }
    templateString();
  }
};

const scanCommonJsLoop = (buf: Uint8Array, len: number, limit: number) => {
  let p = pos;
  let ltp = lastTokenPos;
  let depth = openTokenDepth;
  let tDepth = templateDepth;
  const scanClassTable = SCAN_CLASS;
  const identChars = IDENTIFIER_CHARACTERS;
  const wsTable = BREAKS_OR_SPACES;
  const kwSecond = KEYWORD_SECOND;
  const brWsPunctNotDot = BR_WS_PUNCT_NOT_DOT;
  const posStack = openTokenPosStack;
  const classStack = openClassPosStack;
  while (p < limit && ++p < len) {
    const ch = buf[p];
    const scanClass = scanClassTable[ch];
    if (scanClass === 0) {
      while (p + 1 < len && identChars[buf[p + 1]] === 1) p++;
      ltp = p;
      continue;
    }
    if (scanClass === 5) {
      ltp = p;
      continue;
    }
    if (scanClass === 1) {
      while (p + 1 < len && wsTable[buf[p + 1]] === 1) p++;
      continue;
    }
    if (scanClass === 4) {
      if (
        p + 1 >= len ||
        buf[p + 1] !== kwSecond[ch] ||
        (p > 0 && brWsPunctNotDot[buf[p - 1]] === 0)
      ) {
        while (p + 1 < len && identChars[buf[p + 1]] === 1) p++;
        ltp = p;
        continue;
      }
      if (depth >= STACK_DEPTH) {
        isAborted = true;
        break;
      }
      const startP = p;
      pos = p;
      lastTokenPos = ltp;
      openTokenDepth = depth;
      templateDepth = tDepth;
      handleKeyword4(ch);
      if (isAborted) break;
      p = pos;
      depth = openTokenDepth;
      tDepth = templateDepth;
      if (p === startP) {
        while (p + 1 < len && identChars[buf[p + 1]] === 1) p++;
      }
      ltp = p;
      continue;
    }
    if (depth >= STACK_DEPTH) {
      isAborted = true;
      break;
    }
    if (scanClass === 3) {
      if (depth === 0) {
        const startP = p;
        pos = p;
        lastTokenPos = ltp;
        openTokenDepth = depth;
        templateDepth = tDepth;
        handleKeyword3(ch);
        if (isAborted) break;
        p = pos;
        depth = openTokenDepth;
        tDepth = templateDepth;
        if (p === startP) {
          while (p + 1 < len && identChars[buf[p + 1]] === 1) p++;
        }
      } else {
        while (p + 1 < len && identChars[buf[p + 1]] === 1) p++;
      }
      ltp = p;
      continue;
    }
    if (ch === 40) {
      posStack[depth++] = ltp;
      ltp = p;
      continue;
    }
    if (ch === 41) {
      if (depth === 0) {
        isAborted = true;
        break;
      }
      depth--;
      ltp = p;
      continue;
    }
    if (ch === 123) {
      classStack[depth] = isNextBraceClass ? 1 : 0;
      isNextBraceClass = false;
      posStack[depth++] = ltp;
      ltp = p;
      continue;
    }
    if (ch === 125 && tDepth === NO_TEMPLATE) {
      if (depth === 0) {
        isAborted = true;
        break;
      }
      depth--;
      ltp = p;
      continue;
    }
    if (ch === 39 || ch === 34) {
      const quote = ch;
      let closed = false;
      while (++p < len) {
        const sc = buf[p];
        if (sc === quote) {
          closed = true;
          break;
        }
        if (sc === 92) {
          if (p + 1 >= len) break;
          const esc = buf[++p];
          if (esc === 13 && p + 1 < len && buf[p + 1] === 10) p++;
        } else if (sc === 10 || sc === 13) {
          break;
        }
      }
      if (!closed) {
        hasError = true;
        p = len + 1;
        break;
      }
      ltp = p;
      continue;
    }
    if (ch === 47) {
      const next = p + 1 < len ? buf[p + 1] : 0;
      if (next === 47) {
        while (++p < len) {
          const cc = buf[p];
          if (cc === 10 || cc === 13) break;
        }
        continue;
      }
      if (next === 42) {
        let star = buf.indexOf(42, p + 2);
        while (star !== -1 && star + 1 < len) {
          if (buf[star + 1] === 47) {
            p = star + 1;
            break;
          }
          star = buf.indexOf(42, star + 1);
        }
        if (star === -1 || star + 1 >= len) p = len;
        continue;
      }
    }
    pos = p;
    lastTokenPos = ltp;
    openTokenDepth = depth;
    templateDepth = tDepth;
    handleComplexToken(ch);
    if (isAborted) break;
    p = pos;
    depth = openTokenDepth;
    tDepth = templateDepth;
    ltp = p;
  }
  pos = p;
  lastTokenPos = ltp;
  openTokenDepth = depth;
  templateDepth = tDepth;
};

const decodeBytes = (bytes: number[]) => DECODER.decode(Uint8Array.from(bytes));

export const parseCommonJs = (text: string): CommonJsAnalysis => {
  const buf = ENCODER.encode(text);
  source = buf;
  end = buf.length;
  pos = -1;
  lastTokenPos = -1;
  templateStackDepth = 0;
  openTokenDepth = 0;
  templateDepth = NO_TEMPLATE;
  didLastSlashDivide = false;
  isNextBraceClass = false;
  hasError = false;
  isAborted = false;
  starExportIndex = 0;
  openTokenPosStack.fill(-1);
  openClassPosStack.fill(0);
  exports = [];
  reexports = [];

  let isAnalyzed = false;
  if (end >= 2 && buf[0] === 35 && buf[1] === 33) {
    if (end === 2) {
      isAnalyzed = true;
      isAborted = true;
    } else {
      pos += 2;
      while (pos < end) {
        const ch = buf[pos];
        if (ch === 10 || ch === 13) break;
        pos++;
      }
      lastTokenPos = pos;
    }
  }
  if (!isAborted) {
    while (!isAborted && pos + 1 < end) {
      const nextLimit = pos + 16384;
      scanCommonJsLoop(buf, end, nextLimit < end ? nextLimit : end);
    }
    if (!isAborted) {
      isAnalyzed = templateDepth === NO_TEMPLATE && openTokenDepth === 0 && !hasError;
    }
  }
  const result = isAnalyzed
    ? { exports: exports.map(decodeBytes), reexports: reexports.map(decodeBytes) }
    : { exports: [], reexports: [] };
  source = EMPTY_BYTES;
  end = 0;
  exports = [];
  reexports = [];
  return result;
};
