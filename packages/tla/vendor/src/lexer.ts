import { TlaSyntaxError } from "./errors";
import { getEndOfFile, getTabStop } from "./sany/lexer";
import { getStoredStandardTokens } from "./sany/standard-loader";

type TokenKind =
  | "Identifier"
  | "Number"
  | "Decimal"
  | "String"
  | "Operator"
  | "Keyword"
  | "Step"
  | "Separator"
  | "ModuleEnd"
  | "End";

export interface Token {
  kind: TokenKind;
  text: string;
  spelling?: string;
  line: number;
  column: number;
  endColumn: number;
}

export const KEYWORDS = new Set([
  "ACTION",
  "ACTIONS",
  "ASSUME",
  "ASSUMPTION",
  "AXIOM",
  "BY",
  "CASE",
  "CHOOSE",
  "CONSTANT",
  "CONSTANTS",
  "COROLLARY",
  "DEF",
  "DEFINE",
  "DEFS",
  "DOMAIN",
  "ELSE",
  "ENABLED",
  "EXCEPT",
  "EXTENDS",
  "HAVE",
  "HIDE",
  "IF",
  "IN",
  "INSTANCE",
  "LAMBDA",
  "LEMMA",
  "LET",
  "LOCAL",
  "MODULE",
  "NEW",
  "OBVIOUS",
  "OMITTED",
  "ONLY",
  "OTHER",
  "PICK",
  "PROOF",
  "PROPOSITION",
  "PROVE",
  "QED",
  "RECURSIVE",
  "STATE",
  "SUBSET",
  "SUFFICES",
  "TAKE",
  "TEMPORAL",
  "TEMPORALS",
  "THEN",
  "THEOREM",
  "UNCHANGED",
  "UNION",
  "USE",
  "VARIABLE",
  "VARIABLES",
  "WITH",
  "WITNESS",
]);

const OPERATORS: (string | [spelling: string, text: string])[] = [
  "\\",
  "\\in",
  "\\notin",
  "\\subseteq",
  "\\subset",
  "\\supseteq",
  "\\supset",
  "\\cup",
  ["\\union", "\\cup"],
  "\\cap",
  ["\\intersect", "\\cap"],
  "\\X",
  ["\\times", "\\X"],
  "\\o",
  ["\\circ", "\\o"],
  "\\div",
  ["\\land", "/\\"],
  ["\\lor", "\\/"],
  ["\\lnot", "~"],
  ["\\neg", "~"],
  ["\\equiv", "<=>"],
  ["\\leq", "<="],
  ["\\geq", ">="],
  "\\A",
  ["\\forall", "\\A"],
  "\\E",
  ["\\exists", "\\E"],
  "\\AA",
  "\\EE",
  "\\cdot",
  "\\sqsubseteq",
  "\\sqsupseteq",
  "\\sqsubset",
  "\\sqsupset",
  "\\sqcap",
  "\\sqcup",
  "\\oplus",
  "\\ominus",
  "\\otimes",
  "\\oslash",
  "\\odot",
  "\\uplus",
  "\\prec",
  "\\preceq",
  "\\succ",
  "\\succeq",
  "\\sim",
  "\\simeq",
  "\\approx",
  "\\cong",
  "\\asymp",
  "\\doteq",
  "\\propto",
  "\\wr",
  "\\star",
  "\\bullet",
  "\\bigcirc",
  "\\ll",
  "\\gg",
  "-+->",
  ["(\\X)", "\\otimes"],
  "<=>",
  "|->",
  "...",
  "::=",
  ">>_",
  ["(+)", "\\oplus"],
  ["(-)", "\\ominus"],
  ["(.)", "\\odot"],
  ["(/)", "\\oslash"],
  "==",
  "=>",
  ["=<", "<="],
  "=|",
  "<<",
  "<=",
  "<>",
  "<-",
  ">>",
  ">=",
  "/\\",
  "\\/",
  ["/=", "#"],
  "[]",
  "]_",
  "|-",
  "|=",
  "||",
  "->",
  "-|",
  "~>",
  "..",
  "::",
  ":=",
  ":>",
  "<:",
  "@@",
  "++",
  "--",
  "-.",
  "**",
  "//",
  "^^",
  "^+",
  "^*",
  "^#",
  "%%",
  "##",
  "&&",
  "$$",
  "??",
  "!!",
  "=",
  "<",
  ">",
  "/",
  "[",
  "]",
  "(",
  ")",
  "{",
  "}",
  "|",
  "-",
  "~",
  ".",
  ":",
  "@",
  ",",
  "'",
  "!",
  "#",
  "%",
  "+",
  "*",
  "^",
  "&",
  "$",
  "?",
  ["∃", "\\E"],
  ["∀", "\\A"],
  ["∷", "::"],
  ["≜", "=="],
  ["⟨", "<<"],
  ["⟩_", ">>_"],
  ["⟩", ">>"],
  ["→", "->"],
  ["←", "<-"],
  ["↦", "|->"],
  ["⁺", "^+"],
  ["¬", "~"],
  ["□", "[]"],
  ["◇", "<>"],
  ["∧", "/\\"],
  ["∨", "\\/"],
  ["∈", "\\in"],
  ["≈", "\\approx"],
  ["≔", ":="],
  ["≍", "\\asymp"],
  ["◯", "\\bigcirc"],
  ["⩴", "::="],
  ["●", "\\bullet"],
  ["∩", "\\cap"],
  ["⋅", "\\cdot"],
  ["∘", "\\o"],
  ["≅", "\\cong"],
  ["∪", "\\cup"],
  ["÷", "\\div"],
  ["≐", "\\doteq"],
  ["‥", ".."],
  ["…", "..."],
  ["≡", "<=>"],
  ["‼", "!!"],
  ["≥", ">="],
  ["≫", "\\gg"],
  ["⇔", "<=>"],
  ["⇒", "=>"],
  ["⫤", "=|"],
  ["↝", "~>"],
  ["≤", "<="],
  ["≪", "\\ll"],
  ["⊣", "-|"],
  ["≠", "#"],
  ["∉", "\\notin"],
  ["⊙", "\\odot"],
  ["⊖", "\\ominus"],
  ["⊕", "\\oplus"],
  ["⊘", "\\oslash"],
  ["⊗", "\\otimes"],
  ["⇸", "-+->"],
  ["≺", "\\prec"],
  ["⪯", "\\preceq"],
  ["∝", "\\propto"],
  ["⁇", "??"],
  ["⊨", "|="],
  ["⊢", "|-"],
  ["∼", "\\sim"],
  ["≃", "\\simeq"],
  ["⊓", "\\sqcap"],
  ["⊔", "\\sqcup"],
  ["⊏", "\\sqsubset"],
  ["⊑", "\\sqsubseteq"],
  ["⊐", "\\sqsupset"],
  ["⊒", "\\sqsupseteq"],
  ["⋆", "\\star"],
  ["⊂", "\\subset"],
  ["⊆", "\\subseteq"],
  ["≻", "\\succ"],
  ["⪰", "\\succeq"],
  ["⊃", "\\supset"],
  ["⊇", "\\supseteq"],
  ["×", "\\X"],
  ["⊎", "\\uplus"],
  ["‖", "||"],
  ["≀", "\\wr"],
];

const getBasedLiteral = (text: string) =>
  `0${text[1] === "h" || text[1] === "H" ? "x" : text[1]}${text.slice(2)}`;

export const getNumeralValue = (text: string) =>
  Number(text.startsWith("\\") ? getBasedLiteral(text) : text);

export const MODULE_HEADER = /-{4,} *MODULE/;

const CODE_TAB = 9;
const CODE_NEWLINE = 10;
const CODE_RETURN = 13;
const CODE_SPACE = 32;
const CODE_QUOTE = 34;
const CODE_OPEN_PAREN = 40;
const CODE_STAR = 42;
const CODE_DASH = 45;
const CODE_DOT = 46;
const CODE_LESS_THAN = 60;
const CODE_EQUALS = 61;
const CODE_BACKSLASH = 92;
const CODE_UNDERSCORE = 95;

const DIGIT = 1;
const LETTER = 2;
const UNDERSCORE = 4;
const BINARY_DIGIT = 8;
const OCTAL_DIGIT = 16;
const HEX_DIGIT = 32;
const IDENTIFIER = DIGIT | LETTER | UNDERSCORE;

const LOWERCASE = "abcdefghijklmnopqrstuvwxyz";

const CHARACTER_CLASSES = new Uint8Array(128);
for (const [characters, characterClass] of new Map([
  ["0123456789", DIGIT | HEX_DIGIT],
  [LOWERCASE + LOWERCASE.toUpperCase(), LETTER],
  ["_", UNDERSCORE],
  ["01", BINARY_DIGIT],
  ["01234567", OCTAL_DIGIT],
  ["abcdefABCDEF", HEX_DIGIT],
])) {
  for (const character of characters) {
    CHARACTER_CLASSES[character.charCodeAt(0)] |= characterClass;
  }
}

const isInClass = (code: number, characterClass: number) =>
  code < 128 && (CHARACTER_CLASSES[code] & characterClass) !== 0;

const skipClass = (source: string, index: number, characterClass: number) => {
  let end = index;
  while (isInClass(source.charCodeAt(end), characterClass)) end++;
  return end;
};

interface Operator {
  spelling: string;
  text: string;
}

const getOperatorPrefix = (source: string, index: number) =>
  (source.charCodeAt(index) << 16) | source.charCodeAt(index + 1);

const SINGLE_OPERATORS = new Map<number, Operator>();
const LONG_OPERATORS = new Map<number, Operator[]>();
for (const entry of OPERATORS) {
  const spelling = typeof entry === "string" ? entry : entry[0];
  const text = typeof entry === "string" ? entry : entry[1];
  if (spelling.length === 1) {
    SINGLE_OPERATORS.set(spelling.charCodeAt(0), { spelling, text });
    continue;
  }
  const start = getOperatorPrefix(spelling, 0);
  const candidates = LONG_OPERATORS.get(start) ?? [];
  candidates.push({ spelling, text });
  LONG_OPERATORS.set(start, candidates);
}
for (const candidates of LONG_OPERATORS.values()) {
  candidates.sort((left, right) => right.spelling.length - left.spelling.length);
}

const matchOperator = (source: string, index: number) => {
  const candidates = LONG_OPERATORS.get(getOperatorPrefix(source, index));
  if (candidates) {
    for (let position = 0; position < candidates.length; position++) {
      const candidate = candidates[position];
      if (candidate.spelling.length === 2 || source.startsWith(candidate.spelling, index))
        return candidate;
    }
  }
  return SINGLE_OPERATORS.get(source.charCodeAt(index));
};

const UNICODE_NAMES = new Set(["ℕ", "ℤ", "ℝ"]);

export const skipWhile = (
  source: string,
  index: number,
  isMatch: (character: string) => boolean,
) => {
  let end = index;
  while (end < source.length && isMatch(source[end])) end++;
  return end;
};

const matchStep = (source: string, index: number, isTlapm: boolean) => {
  const isImplicit = source[index + 1] === "+" || source[index + 1] === "*";
  const levelEnd = isImplicit ? index + 2 : skipClass(source, index + 1, DIGIT);
  if (levelEnd === index + 1 || source[levelEnd] !== ">") return 0;
  const isNamed = !isImplicit || !isTlapm;
  const nameEnd = isNamed ? skipClass(source, levelEnd + 1, IDENTIFIER) : levelEnd + 1;
  const isDash =
    isNamed && nameEnd === levelEnd + 1 && (source[nameEnd] === "*" || source[nameEnd] === "-");
  return (
    skipWhile(source, isDash ? nameEnd + 1 : nameEnd, (character) => character === ".") - index
  );
};

export const readAtAsIdentifier = (token: Token): Token =>
  token.kind === "Operator" && token.text === "@" ? { ...token, kind: "Identifier" } : token;

const STRING_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", f: "\f" };

const BASED_NUMBER_DIGITS = new Map([
  ["b", BINARY_DIGIT],
  ["o", OCTAL_DIGIT],
  ["h", HEX_DIGIT],
]);

// tlapm's lexer reads only \b, \o and \h, and SANY's their capitals too.
const matchBasedNumber = (source: string, index: number, isTlapm: boolean) => {
  const base = source.charAt(index + 1);
  const digits = BASED_NUMBER_DIGITS.get(isTlapm ? base : base.toLowerCase());
  if (digits === undefined) return 0;
  const end = skipClass(source, index + 2, digits);
  return end === index + 2 ? 0 : end - index;
};

// V8 deoptimizes a call to a per-call closure on the next call, but not a call to a method.
class Lexer {
  readonly tokens: Token[] = [];
  readonly source: string;
  index: number;
  line: number;
  columnBase: number;
  nextTab: number;

  constructor(source: string, index: number, line: number, lineStart: number) {
    this.source = source;
    this.index = index;
    this.line = line;
    this.columnBase = lineStart;
    this.nextTab = source.indexOf("\t", lineStart);
  }

  getColumn() {
    while (this.nextTab !== -1 && this.nextTab <= this.index) {
      const tab = this.nextTab;
      if (tab >= this.columnBase) this.columnBase = tab + 1 - getTabStop(tab - this.columnBase);
      this.nextTab = this.source.indexOf("\t", Math.max(tab + 1, this.columnBase));
    }
    return this.index - this.columnBase + 1;
  }

  pushToken(kind: TokenKind, text: string, length: number, spelling?: string) {
    const column = this.getColumn();
    this.tokens.push({
      kind,
      text,
      spelling,
      line: this.line,
      column,
      endColumn: column + length - 1,
    });
    this.index += length;
  }

  advanceOver(length: number) {
    const source = this.source;
    for (let offset = 0; offset < length; offset++) {
      const code = source.charCodeAt(this.index);
      if (
        code === CODE_NEWLINE ||
        (code === CODE_RETURN && source.charCodeAt(this.index + 1) !== CODE_NEWLINE)
      ) {
        this.line++;
        this.columnBase = this.index + 1;
      }
      this.index++;
    }
  }

  createError(message: string) {
    return new TlaSyntaxError(
      `${message} at line ${this.line}, column ${this.getColumn()}`,
      undefined,
      {
        reason: message,
        line: this.line,
        column: this.getColumn(),
        isEnd: this.index >= this.source.length,
      },
    );
  }
}

export const scanTokens = (input: string, isTlapm: boolean): Token[] => {
  const headerMatch = MODULE_HEADER.exec(input);
  if (!headerMatch) {
    // SANY skips the text before a module header, so it fails at the end of the file.
    const end = getEndOfFile(input);
    const reason = "Expected a module header such as ---- MODULE Name ----";
    throw new TlaSyntaxError(`${reason} at line ${end.line}, column ${end.column}`, undefined, {
      reason,
      line: end.line,
      column: end.column,
      isEnd: true,
    });
  }
  const tab = isTlapm ? input.indexOf("\t", headerMatch.index) : -1;
  const source = tab === -1 ? input : input.slice(0, tab);
  const lineRest = /[^\n\r]*/y;
  const commentMark = /\(\*|\*\)|\n|\r(?!\n)/g;
  const names = new Map<string, string>();
  const prefixLines = source.slice(0, headerMatch.index).split(/\r\n?|\n/);
  const lexer = new Lexer(
    source,
    headerMatch.index,
    prefixLines.length,
    headerMatch.index - prefixLines[prefixLines.length - 1].length,
  );
  const tokens = lexer.tokens;
  let moduleDepth = 0;

  scan: while (lexer.index < source.length) {
    const index = lexer.index;
    const code = source.charCodeAt(index);

    if (code === CODE_SPACE || code === CODE_TAB) {
      let end = index + 1;
      while (source.charCodeAt(end) === CODE_SPACE || source.charCodeAt(end) === CODE_TAB) end++;
      lexer.index = end;
      continue;
    }
    if (code === CODE_NEWLINE || code === CODE_RETURN) {
      lexer.advanceOver(1);
      continue;
    }
    if (code === CODE_BACKSLASH) {
      if (source.charCodeAt(index + 1) === CODE_STAR) {
        lineRest.lastIndex = index;
        lineRest.test(source);
        lexer.index = lineRest.lastIndex;
        continue;
      }
      const basedLength = matchBasedNumber(source, index, isTlapm);
      if (basedLength > 0) {
        const numeral = source.slice(index, index + basedLength);
        // Deviation from tlapm: int_of_string wraps based integers above 2^62 − 1 or fails.
        lexer.pushToken(
          "Number",
          isTlapm ? BigInt(getBasedLiteral(numeral)).toString() : numeral,
          basedLength,
        );
        continue;
      }
    }
    if (code === CODE_OPEN_PAREN && source.charCodeAt(index + 1) === CODE_STAR) {
      if (isTlapm && source[index + 2] === "{") {
        lexer.pushToken("Operator", "(*{", 3);
        continue;
      }
      let depth = 0;
      do {
        commentMark.lastIndex = lexer.index;
        const mark = commentMark.exec(source)?.[0];
        if (mark === undefined) {
          lexer.index = source.length;
          if (lexer.index === tab) break scan;
          throw lexer.createError("Unterminated comment");
        }
        lexer.index = commentMark.lastIndex;
        if (mark === "(*") depth++;
        else if (mark === "*)") depth--;
        else {
          lexer.line++;
          lexer.columnBase = lexer.index;
        }
      } while (depth > 0);
      continue;
    }
    if (code === CODE_DASH && source.startsWith("----", index)) {
      const length = skipWhile(source, index, (next) => next === "-") - index;
      const keyword = skipWhile(source, index + length, (next) => next === " ");
      const isHeader = source.startsWith("MODULE", keyword);
      const image = source.slice(index, isHeader ? keyword + 6 : index + length);
      lexer.pushToken("Separator", "----", length, image === "----" ? undefined : image);
      if (!isHeader) continue;
      // SANY and tlapm lex a module header through MODULE, so a name may follow it without a space.
      moduleDepth++;
      lexer.advanceOver(keyword - lexer.index);
      lexer.pushToken("Keyword", "MODULE", 6);
      continue;
    }
    if (code === CODE_EQUALS && source.startsWith("====", index)) {
      const length = skipWhile(source, index, (next) => next === "=") - index;
      lexer.pushToken(
        "ModuleEnd",
        "====",
        length,
        length === 4 ? undefined : source.slice(index, index + length),
      );
      moduleDepth--;
      if (moduleDepth <= 0) break;
      continue;
    }
    if (code === CODE_QUOTE) {
      const startLine = lexer.line;
      const column = lexer.getColumn();
      const characters: string[] | undefined = isTlapm ? undefined : [];
      lexer.advanceOver(1);
      while (source.charCodeAt(lexer.index) !== CODE_QUOTE) {
        const next = source.charCodeAt(lexer.index);
        if (lexer.index >= source.length || next === CODE_NEWLINE || next === CODE_RETURN) {
          if (lexer.index === tab) break scan;
          throw lexer.createError("Unterminated string");
        }
        if (next === CODE_BACKSLASH) {
          const escaped = source[lexer.index + 1];
          if (!characters) {
            lexer.index += escaped === '"' || escaped === "\\" ? 2 : 1;
            continue;
          }
          if (escaped === undefined || !'ntrf\\"'.includes(escaped)) {
            throw lexer.createError("Invalid escape in string");
          }
          characters.push(STRING_ESCAPES[escaped] ?? escaped);
          lexer.advanceOver(2);
          continue;
        }
        let end = lexer.index + 1;
        for (; end < source.length; end++) {
          const inner = source.charCodeAt(end);
          if (
            inner === CODE_QUOTE ||
            inner === CODE_BACKSLASH ||
            inner === CODE_NEWLINE ||
            inner === CODE_RETURN
          ) {
            break;
          }
        }
        characters?.push(source.slice(lexer.index, end));
        lexer.index = end;
      }
      lexer.advanceOver(1);
      tokens.push({
        kind: "String",
        text: characters?.join("") ?? source.slice(index + 1, lexer.index - 1),
        spelling: undefined,
        line: startLine,
        column,
        endColumn: lexer.getColumn() - 1,
      });
      continue;
    }
    if (isInClass(code, IDENTIFIER)) {
      const firstLetter = skipClass(source, index, DIGIT | UNDERSCORE);
      if (!isInClass(source.charCodeAt(firstLetter), LETTER)) {
        while (lexer.index < firstLetter) {
          const start = lexer.index;
          if (source.charCodeAt(start) === CODE_UNDERSCORE) {
            lexer.pushToken("Operator", "_", 1);
            continue;
          }
          const end = skipClass(source, start, DIGIT);
          const fractionEnd =
            isTlapm && source.charCodeAt(end) === CODE_DOT
              ? skipClass(source, end + 1, DIGIT)
              : end;
          const isDecimal = fractionEnd > end + 1;
          const number = source.slice(start, isDecimal ? fractionEnd : end);
          lexer.pushToken(isDecimal ? "Decimal" : "Number", number, number.length);
        }
        continue;
      }
      if (source.startsWith("WF_", index) || source.startsWith("SF_", index)) {
        lexer.pushToken("Keyword", source.slice(index, index + 3), 3);
        continue;
      }
      const word = source.slice(index, skipClass(source, firstLetter + 1, IDENTIFIER));
      const known = names.get(word);
      const name = known ?? word;
      if (known === undefined) names.set(word, word);
      lexer.pushToken(KEYWORDS.has(word) ? "Keyword" : "Identifier", name, word.length);
      continue;
    }
    const character = source[index];
    if (isTlapm && (character === ";" || (character === "}" && source.startsWith("}*)", index)))) {
      const text = character === ";" ? ";" : "}*)";
      lexer.pushToken("Operator", text, text.length);
      continue;
    }
    if (code >= 128 && UNICODE_NAMES.has(character)) {
      lexer.pushToken("Identifier", names.get(character) ?? character, 1);
      names.set(character, character);
      continue;
    }
    if (code === CODE_LESS_THAN) {
      const stepLength = matchStep(source, index, isTlapm);
      if (stepLength > 0) {
        lexer.pushToken("Step", source.slice(index, index + stepLength), stepLength);
        continue;
      }
    }
    const operator = matchOperator(source, index);
    if (operator) {
      const spelling = operator.spelling;
      lexer.pushToken(
        "Operator",
        operator.text,
        spelling.length,
        spelling === operator.text ? undefined : spelling,
      );
      continue;
    }
    throw lexer.createError(`Unexpected character ${JSON.stringify(character)}`);
  }

  const endColumn = lexer.getColumn();
  tokens.push({
    kind: "End",
    text: "",
    spelling: lexer.index === tab ? "\t" : undefined,
    line: lexer.line,
    column: endColumn,
    endColumn,
  });
  return tokens;
};

const readStoredTokens = (stored: string): Token[] => {
  const data: [[TokenKind, string, string?][], number[]] = JSON.parse(stored);
  const entries = data[0];
  const numbers = data[1];
  const tokens: Token[] = [];
  let line = 0;
  for (let index = 0; index < numbers.length; index += 4) {
    const entry = entries[numbers[index]];
    const column = numbers[index + 2];
    line += numbers[index + 1];
    tokens.push({
      kind: entry[0],
      text: entry[1],
      spelling: entry[2],
      line,
      column,
      endColumn: column + numbers[index + 3],
    });
  }
  return tokens;
};

export const tokenize = (source: string, isTlapm = false): Token[] => {
  const stored = isTlapm ? undefined : getStoredStandardTokens(source);
  return stored === undefined ? scanTokens(source, isTlapm) : readStoredTokens(stored);
};
