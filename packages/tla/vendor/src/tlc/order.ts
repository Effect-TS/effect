import type { ViewTables } from "../module-view";
import type { CodeRows } from "../typescript/spec/code-store";
import type { ShippedLayout } from "../typescript/spec/code-tree";
import type { PlainRecord } from "../plain-module";
import type { LazyStringList, StringInterner } from "../values";
import {
  type Definition,
  type Expression,
  forEachChild,
  type Instance,
  type Module,
  type SourceLocation,
} from "../ast";
import type { ConfigValue, ModelConfig } from "../config";
import { createMissingModuleError, createSanyError, TlaSyntaxError } from "../errors";
import { getJavaHashCode } from "../java-hash";
import { getDefinitionNameTable } from "../lazy-body";
import type { OperatorLevels } from "../levels";
import { tokenize, type Token } from "../lexer";
import { extractModule, parse, parseModule } from "../parser";
import { isBefore } from "../resolve";
import type { ParsedSource } from "../sany/parse";
import {
  getSanyStandardModuleText,
  getStoredStandardTexts,
  SANY_STANDARD_MODULE_NAMES,
} from "../sany/standard-loader";
import { getSanyParseError } from "../sany/parse-error";
import {
  SANY_BUILTINS,
  SANY_NODE_NAMES,
  SANY_OPERATOR_SYNONYMS,
  TLC_STARTUP_STRINGS,
} from "./jar-data";
import type { Value } from "../values";
import type { LetOwners, PreparedFacts } from "../dependencies";

type SymbolKind = "builtin" | "constant" | "variable" | "definition" | "theorem" | "module";

interface SymbolEntry {
  key: string;
  name: string;
  hash: number;
  kind: SymbolKind;
  isLocal: boolean;
}

export interface SymbolTable {
  put: (entry: SymbolEntry) => void;
  inserted: SymbolEntry[];
  ownStart: number;
  hasLocal: boolean;
  isNested: boolean;
  clone: () => SymbolTable;
  enumerate: () => SymbolEntry[];
}

interface ParsedModule {
  tokens: TokenList;
  start: number;
  end: number;
  isNested: boolean;
  isTreeOnly: boolean;
  isStandard?: boolean;
  getModule: () => Module;
  texts?: ModuleTexts;
}

export interface ModuleTexts {
  parsed: readonly string[];
  strings: readonly string[];
  parsedIndex?: Int32Array;
  stringsIndex?: Int32Array;
  parsedLazy?: LazyStringList;
  stringsLazy?: LazyStringList;
}

interface ModuleFile extends ParsedModule {
  text: string | undefined;
  loaded: string | undefined;
}

type ModuleLoader = ((name: string) => string | undefined) | undefined;

export interface PreparedModule {
  name: string;
  text: string;
  tokens: Token[];
  module: Module;
  levels: readonly (OperatorLevels | undefined)[] | undefined;
  texts?: ModuleTexts;
  /** @internal */
  values?: ReadonlyMap<Definition, Value>;
  /** @internal */
  facts?: ReadonlyMap<string, PreparedFacts>;
  /** @internal */
  letOwners?: LetOwners;
  /** @internal Whether a LET of the module instantiates a module, as the build found. */
  hasLetInstances?: boolean;
  /** @internal Whether the module's source mentions any TLC runtime variable name. */
  hasRuntimeVariables?: boolean;
  /** @internal The module's definitions whose literals are all TLC's integers, as a compile found. */
  checkedLiterals?: ReadonlySet<Definition>;
  /** @internal True when every stored-body definition in the module has only TLC integer literals. */
  isStoredLiteralsChecked?: boolean;
  /** @internal The tables of the module's views, which the build records. */
  viewTables?: ViewTables;
  /** @internal The names and leaves of a view of the runtime, which a check's worker views again. */
  view?: { names: readonly string[]; leaves: readonly string[] };
  /** @internal The code rows and text parts that ProgramCode was laid out from, for a worker. */
  layout?: {
    rows: CodeRows;
    parts: readonly (string | number)[];
    shipped: ShippedLayout;
    cacheKey?: string;
  };
  /** @internal The main thread's plain check of ProgramCode, which a check's worker replays. */
  plain?: PlainRecord;
}

interface ModuleUnit {
  location: SourceLocation;
  entry?: SymbolEntry;
  apply?: (table: SymbolTable) => void;
}

const sortUnits = (units: ModuleUnit[]) => {
  let isSorted = true;
  for (let index = 1; index < units.length; index++) {
    if (isBefore(units[index].location, units[index - 1].location)) {
      isSorted = false;
      break;
    }
  }
  if (isSorted) return units;
  return units.sort((left, right) =>
    isBefore(left.location, right.location) ? -1 : isBefore(right.location, left.location) ? 1 : 0,
  );
};

const SEMANTIC_PRELUDE = ["LAMBDA", "$$InAssume", "nullODN", "nullOpArg", "nullLabelNode"];

const THEOREM_KEYWORDS = new Set(["THEOREM", "LEMMA", "COROLLARY", "PROPOSITION"]);

const CANONICAL_OPERATORS = new Map(
  SANY_OPERATOR_SYNONYMS.flatMap((synonyms) => synonyms.map((name) => [name, synonyms[0]])),
);

const getCanonicalName = (name: string) => {
  if (name.length > 0) {
    const first = name.charCodeAt(0);
    if ((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95) {
      return name;
    }
  }
  return CANONICAL_OPERATORS.get(name) ?? name;
};

interface StandardFastDeclInfo {
  readonly extends: readonly string[];
  readonly defCount: number;
  readonly canonicalDefs: readonly string[];
}

const makeStandardFastDeclInfo = (
  extendsList: readonly string[],
  defCount: number,
  nonLocalDefs: readonly string[],
): StandardFastDeclInfo => ({
  extends: extendsList,
  defCount,
  canonicalDefs: nonLocalDefs.map((name) => getCanonicalName(name)),
});

const STANDARD_FAST_DECL_MODULES = new Map<string, StandardFastDeclInfo>([
  [
    "Naturals",
    makeStandardFastDeclInfo([], 12, [
      "Nat",
      "+",
      "-",
      "*",
      "^",
      "<",
      ">",
      "<=",
      ">=",
      "%",
      "\\div",
      "..",
    ]),
  ],
  ["Integers", makeStandardFastDeclInfo(["Naturals"], 2, ["Int", "-."])],
  ["Reals", makeStandardFastDeclInfo(["Integers"], 3, ["Real", "/", "Infinity"])],
  [
    "Sequences",
    makeStandardFastDeclInfo([], 8, [
      "Seq",
      "Len",
      "\\o",
      "Append",
      "Head",
      "Tail",
      "SubSeq",
      "SelectSeq",
    ]),
  ],
  ["FiniteSets", makeStandardFastDeclInfo([], 2, ["IsFiniteSet", "Cardinality"])],
  [
    "TLC",
    makeStandardFastDeclInfo([], 14, [
      "Print",
      "PrintT",
      "Assert",
      "JavaTime",
      "TLCGet",
      "TLCSet",
      ":>",
      "@@",
      "Permutations",
      "SortSeq",
      "RandomElement",
      "Any",
      "ToString",
      "TLCEval",
    ]),
  ],
  [
    "TLCExt",
    makeStandardFastDeclInfo([], 14, [
      "AssertEq",
      "AssertError",
      "TLCGetOrDefault",
      "TLCGetAndSet",
      "Trace",
      "CounterExample",
      "ToTrace",
      "TLCModelValue",
      "TLCDefer",
      "TLCNoOp",
      "PickSuccessor",
      "TLCCache",
      "TLCFP",
      "TLCEvalDefinition",
    ]),
  ],
  [
    "Bags",
    makeStandardFastDeclInfo([], 14, [
      "IsABag",
      "BagToSet",
      "SetToBag",
      "BagIn",
      "EmptyBag",
      "\\oplus",
      "\\ominus",
      "BagUnion",
      "\\sqsubseteq",
      "SubBag",
      "BagOfAll",
      "BagCardinality",
      "CopiesIn",
    ]),
  ],
  [
    "Randomization",
    makeStandardFastDeclInfo([], 3, [
      "RandomSubset",
      "RandomSetOfSubsets",
      "TestRandomSetOfSubsets",
    ]),
  ],
]);

const createSymbolTable = (
  initialCapacity = 11,
  initialHeads?: Int32Array,
  initialNext?: Int32Array,
  initialHashes?: Int32Array,
  initialInserted?: SymbolEntry[],
  initialThreshold?: number,
): SymbolTable => {
  let capacity = initialCapacity;
  let heads = initialHeads ?? new Int32Array(capacity).fill(-1);
  let next = initialNext ?? new Int32Array(16);
  let hashes = initialHashes ?? new Int32Array(16);
  let threshold = initialThreshold ?? 8;
  const inserted: SymbolEntry[] = initialInserted ?? [];
  const rehash = () => {
    const newCapacity = capacity * 2 + 1;
    const newHeads = new Int32Array(newCapacity).fill(-1);
    for (let bucket = capacity - 1; bucket >= 0; bucket--) {
      let current = heads[bucket];
      while (current !== -1) {
        const after = next[current];
        const target = hashes[current] % newCapacity;
        next[current] = newHeads[target];
        newHeads[target] = current;
        current = after;
      }
    }
    capacity = newCapacity;
    heads = newHeads;
    threshold = Math.floor(capacity * 0.75);
  };
  const table: SymbolTable = {
    put: (entry) => {
      const entryKey = entry.key;
      const entryHash = entry.hash;
      let bucket = entryHash % capacity;
      for (let current = heads[bucket]; current !== -1; current = next[current]) {
        if (hashes[current] === entryHash && inserted[current].key === entryKey) return;
      }
      const index = inserted.length;
      if (index >= threshold) {
        rehash();
        bucket = entryHash % capacity;
      }
      if (index >= next.length) {
        const nextLen = next.length * 2;
        const grownNext = new Int32Array(nextLen);
        grownNext.set(next);
        next = grownNext;
        const grownHashes = new Int32Array(nextLen);
        grownHashes.set(hashes);
        hashes = grownHashes;
      }
      next[index] = heads[bucket];
      hashes[index] = entryHash;
      heads[bucket] = index;
      inserted.push(entry);
      if (entry.isLocal) table.hasLocal = true;
    },
    inserted,
    ownStart: 0,
    hasLocal: false,
    isNested: false,
    clone: () =>
      createSymbolTable(
        capacity,
        heads.slice(),
        next.slice(),
        hashes.slice(),
        inserted.slice(),
        threshold,
      ),
    enumerate: () => {
      const entries: SymbolEntry[] = [];
      entries.length = inserted.length;
      let out = 0;
      for (let bucket = capacity - 1; bucket >= 0; bucket--) {
        for (let current = heads[bucket]; current !== -1; current = next[current]) {
          entries[out++] = inserted[current];
        }
      }
      return entries;
    },
  };
  return table;
};

const createEntry = (name: string, kind: SymbolKind, isLocal: boolean): SymbolEntry => ({
  key: kind === "module" ? `module ${name}` : name,
  name,
  hash: getJavaHashCode(name) & 0x7fffffff,
  kind,
  isLocal,
});

const BUILTIN_ENTRIES = SANY_BUILTINS.toReversed().map((builtin) =>
  createEntry(builtin, "builtin", false),
);
const BUILTIN_NAMES = new Set(SANY_BUILTINS);

const getHashtableCapacity = (count: number) => {
  let capacity = 11;
  let threshold = 8;
  while (count > threshold) {
    capacity = capacity * 2 + 1;
    threshold = Math.floor(capacity * 0.75);
  }
  return capacity;
};

const TOKEN_KINDS: Token["kind"][] = [
  "Identifier",
  "Number",
  "Decimal",
  "String",
  "Operator",
  "Keyword",
  "Step",
  "Separator",
  "ModuleEnd",
  "End",
];

class TokenList {
  readonly kinds: Uint8Array;
  readonly texts: string[];
  readonly lines: Int32Array;
  readonly columns: Int32Array;
  readonly start: number;
  readonly length: number;
  constructor(
    kinds: Uint8Array,
    texts: string[],
    lines: Int32Array,
    columns: Int32Array,
    start: number,
    length: number,
  ) {
    this.kinds = kinds;
    this.texts = texts;
    this.lines = lines;
    this.columns = columns;
    this.start = start;
    this.length = length;
  }
  getKind(index: number) {
    return index >= 0 && index < this.length
      ? TOKEN_KINDS[this.kinds[this.start + index]]
      : undefined;
  }
  getText(index: number) {
    return index >= 0 && index < this.length ? this.texts[this.start + index] : undefined;
  }
  getLine(index: number) {
    return this.lines[this.start + index];
  }
  getColumn(index: number) {
    return this.columns[this.start + index];
  }
  slice(start: number, end: number) {
    return new TokenList(
      this.kinds,
      this.texts,
      this.lines,
      this.columns,
      this.start + start,
      end - start,
    );
  }
}

const TOKEN_KIND_IDS: Record<Token["kind"], number> = {
  Identifier: 0,
  Number: 1,
  Decimal: 2,
  String: 3,
  Operator: 4,
  Keyword: 5,
  Step: 6,
  Separator: 7,
  ModuleEnd: 8,
  End: 9,
};

const listTokens = (tokens: Token[]) => {
  const length = tokens.length;
  const kinds = new Uint8Array(length);
  // SANY interns a module's header through MODULE, and each line of dashes or equal signs, as written.
  const texts: string[] = [];
  texts.length = length;
  const lines = new Int32Array(length);
  const columns = new Int32Array(length);
  for (let index = 0; index < length; index++) {
    const token = tokens[index];
    const kind = token.kind;
    kinds[index] = TOKEN_KIND_IDS[kind];
    texts[index] =
      kind === "Separator" || kind === "ModuleEnd" ? (token.spelling ?? token.text) : token.text;
    lines[index] = token.line;
    columns[index] = token.column;
  }
  return new TokenList(kinds, texts, lines, columns, 0, length);
};

const getInstancedEntries = (table: SymbolTable) => {
  const entries = table.enumerate();
  return [
    ...entries.filter((entry) => entry.kind === "definition"),
    ...entries.filter((entry) => entry.kind === "theorem"),
  ];
};

const getDeclaredName = (tokens: TokenList, start: number) => {
  const first = tokens.getText(start) ?? "";
  const second = tokens.getText(start + 1);
  if (first === "_" && tokens.getKind(start + 1) === "Operator") {
    return tokens.getText(start + 2) === "_"
      ? { name: getCanonicalName(second ?? ""), end: start + 3 }
      : { name: second ?? "", end: start + 2 };
  }
  if (tokens.getKind(start) === "Operator") {
    return { name: first === "-" ? "-." : getCanonicalName(first), end: start + 2 };
  }
  if (second !== "(") return { name: first, end: start + 1 };
  let close = start + 2;
  while (close < tokens.length && tokens.getText(close) !== ")") close++;
  return { name: first, end: close + 1 };
};

const DECLARATION_KINDS = new Map<string, SymbolKind>([
  ["CONSTANT", "constant"],
  ["CONSTANTS", "constant"],
  ["VARIABLE", "variable"],
  ["VARIABLES", "variable"],
]);

const getDeclarations = (tokens: TokenList, start: number) => {
  const names: string[] = [];
  for (let index = start; ;) {
    const declared = getDeclaredName(tokens, index);
    names.push(declared.name);
    if (tokens.getText(declared.end) !== ",") return names;
    index = declared.end + 1;
  }
};

const getLocation = (tokens: TokenList, index: number) => ({
  line: tokens.getLine(index),
  column: tokens.getColumn(index),
});

interface ModuleReferences {
  key: string;
  unit: string | undefined;
  extends: string[];
  instances: string[];
  inner: ModuleReferences[];
  allExtends: Set<string>;
}

type ModuleSearch = (
  module: ModuleReferences,
  visited: Set<string>,
) => [ModuleReferences, string] | undefined;

const getModuleReferences = (
  tokens: TokenList,
  unit: string | undefined,
  innerModules: Map<string, ModuleReferences>,
) => {
  const allExtends = new Set<string>();
  const read = (start: number, key: string): { references: ModuleReferences; end: number } => {
    const references: ModuleReferences = {
      key,
      unit,
      extends: [],
      instances: [],
      inner: [],
      allExtends,
    };
    for (let index = start + 1; index < tokens.length; index++) {
      const kind = tokens.getKind(index);
      const text = tokens.getText(index);
      if (kind === "ModuleEnd") return { references, end: index };
      if (kind === "Separator" && tokens.getText(index + 1) === "MODULE") {
        const name = tokens.getText(index + 2) ?? "";
        const inner = read(index, `${key}/${name}`);
        innerModules.set(name, inner.references);
        references.inner.push(inner.references);
        index = inner.end;
        continue;
      }
      if (tokens.getText(index - 1) === ".") continue;
      if (text === "EXTENDS" && tokens.getText(index - 3) === "MODULE") {
        const names = getDeclarations(tokens, index + 1);
        references.extends.push(...names);
        for (const name of names) allExtends.add(name);
      } else if (text === "INSTANCE" && tokens.getKind(index + 1) === "Identifier") {
        references.instances.push(tokens.getText(index + 1) ?? "");
      }
    }
    return { references, end: tokens.length };
  };
  return read(0, unit ?? "").references;
};

const isAdjacent = (tokens: TokenList, left: number, right: number) =>
  right < tokens.length &&
  tokens.getLine(right) === tokens.getLine(left) &&
  tokens.getColumn(right) === tokens.getColumn(left) + (tokens.getText(left) ?? "").length;

const STRING_ESCAPES: Record<string, string> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\t": "\\t",
  "\r": "\\r",
  "\f": "\\f",
};

const getTokenTexts = (tokens: TokenList) => {
  const texts: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const text = tokens.getText(index) ?? "";
    const isStepLabel =
      text === "<" &&
      isAdjacent(tokens, index, index + 1) &&
      /^(\d+|\*|\+)$/.test(tokens.getText(index + 1) ?? "") &&
      tokens.getText(index + 2) === ">" &&
      isAdjacent(tokens, index + 1, index + 2);
    if (isStepLabel) {
      index += isAdjacent(tokens, index + 2, index + 3) ? 3 : 2;
      continue;
    }
    const isHeader = text === "MODULE" && tokens.getKind(index - 1) === "Separator";
    if (isHeader) continue;
    texts.push(
      tokens.getKind(index) === "String"
        ? `"${text.replace(/[\\"\n\t\r\f]/g, (character) => STRING_ESCAPES[character])}"`
        : text,
    );
  }
  return texts;
};

export const getParsedTexts = (tokens: Token[]) => getTokenTexts(listTokens(tokens));

const getModuleName = (tokens: TokenList) => tokens.getText(2);

const getModuleRange = (tokens: TokenList, ranges: Map<string, ModuleRange>) =>
  ranges.get(getModuleName(tokens) ?? "") ?? { start: 0, end: 0 };

const getStrings = (tokens: TokenList) => {
  const strings: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    if (tokens.getKind(index) === "String") strings.push(tokens.getText(index) ?? "");
  }
  return strings;
};

interface ModuleRange {
  start: number;
  end: number;
}

const getRanges = (tokens: TokenList) => {
  const ranges = new Map<string, ModuleRange>();
  const open: { name: string; start: number }[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const kind = tokens.getKind(index);
    if (kind === "Separator" && tokens.getText(index + 1) === "MODULE") {
      open.push({ name: tokens.getText(index + 2) ?? "", start: index });
    }
    const closed = kind === "ModuleEnd" ? open.pop() : undefined;
    if (closed && !ranges.has(closed.name)) {
      ranges.set(closed.name, { start: closed.start, end: index + 1 });
    }
  }
  return ranges;
};

const getDistinctTexts = (unit: TokenList): ModuleTexts => ({
  parsed: [...new Set(getTokenTexts(unit))],
  strings: [...new Set(getStrings(unit))],
});

export const getUnitTexts = (tokens: Token[]): ModuleTexts => getDistinctTexts(listTokens(tokens));

export const getModuleTexts = (tokens: Token[]): ModuleTexts => {
  const list = listTokens(tokens);
  const range = getModuleRange(list, getRanges(list));
  return getDistinctTexts(list.slice(range.start, range.end));
};

const readStoredTexts = (text: string | undefined): ModuleTexts | undefined => {
  const stored = text === undefined ? undefined : getStoredStandardTexts(text);
  return stored === undefined ? undefined : JSON.parse(stored);
};

const findModule = (modules: Module[], name: string): Module | undefined =>
  modules.find((module) => module.name === name) ??
  modules.map((module) => findModule(module.modules, name)).find(Boolean);

interface ModuleText {
  tokens: TokenList;
  ranges: Map<string, ModuleRange>;
  getModule: () => Module;
}

const readModuleText = (
  text: string | undefined,
  sharedTokens?: Token[],
  sharedModule?: Module,
): ModuleText => {
  let tokens = sharedTokens ?? (text === undefined ? [] : tokenize(text));
  const list = listTokens(tokens);
  let parsedModule = sharedModule;
  return {
    tokens: list,
    ranges: getRanges(list),
    getModule: () => {
      if (parsedModule !== undefined) return parsedModule;
      parsedModule = text === undefined ? parseModule("") : parse(text, "tlc", tokens);
      tokens = [];
      return parsedModule;
    },
  };
};

const createModuleSet = (
  source: string | Module,
  loadModule: ModuleLoader,
  prepared: readonly PreparedModule[],
  parsedSources: ReadonlyMap<string, ParsedSource>,
) => {
  // The parser reads \X(a, b) as a product only outside SANY's mode, so such a text is parsed again.
  const readSharedText = (text: string | undefined) => {
    const parsed = text === undefined ? undefined : parsedSources.get(text);
    const isProductRead = parsed?.tokens.some(
      (token, index) => token.text === "\\X" && parsed.tokens[index + 1]?.text === "(",
    );
    return readModuleText(text, parsed?.tokens, isProductRead ? undefined : parsed?.module);
  };
  const rootText = typeof source === "string" ? source : undefined;
  const files = new Map<string, ModuleFile>();
  const nestedModules = new Map<string, ParsedModule>();
  // TLC reports a file that fails to parse as SANY's parse error in the module it names.
  const parseWithSanyError = (getModule: () => Module, text: string, name: string) => {
    try {
      return getModule();
    } catch (error) {
      if (!(error instanceof TlaSyntaxError)) throw error;
      const parseError = getSanyParseError(text);
      if (parseError === undefined) throw error;
      throw createSanyError(
        [
          {
            location: `In module ${name}`,
            message: `Could not parse module ${name} from file ${name}.tla`,
          },
        ],
        { isFatal: true, parseError },
      );
    }
  };
  const getFile = (name: string | undefined) => {
    const cached = files.get(name ?? "");
    if (cached) return cached;
    if (name === undefined && typeof source !== "string") {
      const file = {
        tokens: listTokens([]),
        start: 0,
        end: 0,
        isNested: false,
        isTreeOnly: true,
        getModule: () => source,
        text: undefined,
        loaded: undefined,
      };
      files.set("", file);
      return file;
    }
    const preparedModule = prepared.find((item) => item.name === name);
    const getLoaded = () =>
      name === undefined ? undefined : (preparedModule?.text ?? loadModule?.(name));
    const loaded = preparedModule === undefined ? getLoaded() : undefined;
    if (
      preparedModule === undefined &&
      loaded === undefined &&
      name !== undefined &&
      SANY_STANDARD_MODULE_NAMES.has(name)
    ) {
      let cachedText: string | undefined;
      let cachedModuleText: ModuleText | undefined;
      let cachedRange: ModuleRange | undefined;
      let cachedTexts: ModuleTexts | undefined | null = null;
      const getStdText = () => (cachedText ??= getSanyStandardModuleText(name));
      const getStdModuleText = () => (cachedModuleText ??= readSharedText(getStdText()));
      const getStdRange = () => {
        if (cachedRange === undefined) {
          const mt = getStdModuleText();
          cachedRange = getModuleRange(mt.tokens, mt.ranges);
        }
        return cachedRange;
      };
      const file: ModuleFile = {
        get tokens() {
          return getStdModuleText().tokens;
        },
        get start() {
          return getStdRange().start;
        },
        get end() {
          return getStdRange().end;
        },
        isNested: false,
        isTreeOnly: false,
        isStandard: true,
        getModule: () => {
          const text = getStdText();
          const mt = getStdModuleText();
          return text === undefined ? mt.getModule() : parseWithSanyError(mt.getModule, text, name);
        },
        get text() {
          return getStdText();
        },
        loaded: undefined,
        get texts() {
          if (cachedTexts === null) cachedTexts = readStoredTexts(getStdText());
          return cachedTexts;
        },
      };
      files.set(name, file);
      return file;
    }
    const getText = () =>
      name === undefined
        ? rootText
        : (getLoaded() ??
          getSanyStandardModuleText(name) ??
          (rootText === undefined ? undefined : extractModule(rootText, name)));
    const text = preparedModule === undefined ? getText() : undefined;
    const preparedTokens = preparedModule && listTokens(preparedModule.tokens);
    const moduleText = preparedTokens
      ? {
          tokens: preparedTokens,
          ranges: getRanges(preparedTokens),
          getModule: () => preparedModule.module,
        }
      : readSharedText(text);
    const range = getModuleRange(moduleText.tokens, moduleText.ranges);
    const file = {
      tokens: moduleText.tokens,
      ...range,
      isNested: false,
      isTreeOnly: preparedModule !== undefined && preparedModule.tokens.length === 0,
      isStandard: false,
      getModule:
        preparedModule || name === undefined || text === undefined
          ? moduleText.getModule
          : () => parseWithSanyError(moduleText.getModule, text, name),
      get text() {
        return preparedModule === undefined ? text : getText();
      },
      get loaded() {
        return preparedModule === undefined ? loaded : getLoaded();
      },
      texts: preparedModule?.texts ?? readStoredTexts(text),
    };
    files.set(name ?? "", file);
    for (const [nestedName, nestedRange] of moduleText.ranges) {
      if (nestedRange.start === range.start || nestedModules.has(nestedName)) continue;
      nestedModules.set(nestedName, {
        tokens: moduleText.tokens,
        ...nestedRange,
        isNested: true,
        isTreeOnly: false,
        getModule: () => findModule(file.getModule().modules, nestedName) ?? file.getModule(),
      });
    }
    return file;
  };
  getFile(undefined);
  return {
    getParsed: (name: string | undefined): ParsedModule =>
      (name === undefined ? undefined : nestedModules.get(name)) ?? getFile(name),
    getModule: (name: string | undefined, text: string) => {
      const file = getFile(name);
      return file.text === text ? file.getModule() : readModuleText(text).getModule();
    },
    parseFile: (text: string, name: string) => {
      const file = getFile(name);
      return file.text === text
        ? file.getModule()
        : parseWithSanyError(readModuleText(text).getModule, text, name);
    },
    getLoadedSource: (name: string) => getFile(name).loaded,
  };
};

type ModuleSet = ReturnType<typeof createModuleSet>["getParsed"];

const internExpressionStrings = (expression: Expression, intern: (text: string) => void): void => {
  const visit = (node: Expression): void => {
    if (node.kind === "String") intern(node.value);
    forEachChild(node, visit);
  };
  visit(expression);
};

const internStrings = (module: Module, intern: (text: string) => void) => {
  for (const unit of module.units) {
    if (unit.kind === "Definition") {
      const definition = unit.definition;
      if (definition.kind === "Function") {
        for (const bound of definition.bounds) internExpressionStrings(bound.set, intern);
      }
      internExpressionStrings(definition.body, intern);
    }
    if (unit.kind === "Assumption") internExpressionStrings(unit.assumption.expression, intern);
  }
};

const createContexts = (getParsed: ModuleSet) => {
  const getUnits = (unit: ParsedModule) => {
    const module = unit.getModule();
    const tokens = unit.tokens;
    const units: ModuleUnit[] = [];
    const statementLocations: SourceLocation[] = [];
    const declare = (index: number, kind: SymbolKind) => {
      const names = getDeclarations(tokens, index + 1);
      units.push({
        location: getLocation(tokens, index),
        apply: (table) => {
          for (const name of names) table.put(createEntry(name, kind, false));
        },
      });
    };
    const recursiveNames = new Set<string>();
    const defs = module.definitions;
    for (let index = 0; index < defs.length; index++) {
      if (defs[index].isRecursive) recursiveNames.add(defs[index].name);
    }
    const declarationKeywords: number[] = [];
    const moduleUnits = module.units;
    for (let index = 0; index < moduleUnits.length; index++) {
      const moduleUnit = moduleUnits[index];
      if (moduleUnit.kind === "Constants" || moduleUnit.kind === "Variables") {
        declarationKeywords.push(moduleUnit.location.line * 0x100000 + moduleUnit.location.column);
      }
    }
    if (tokens.length === 0) {
      for (const moduleUnit of module.units) {
        if (
          moduleUnit.kind !== "Constants" &&
          moduleUnit.kind !== "Variables" &&
          moduleUnit.kind !== "Recursive"
        ) {
          continue;
        }
        const names = moduleUnit.declarations.map((declaration) => declaration.name);
        const kind =
          moduleUnit.kind === "Constants"
            ? "constant"
            : moduleUnit.kind === "Variables"
              ? "variable"
              : "definition";
        if (kind === "definition" && !names.every((name) => recursiveNames.has(name))) continue;
        units.push({
          location: moduleUnit.location,
          apply: (table) => {
            for (const name of names) table.put(createEntry(name, kind, false));
          },
        });
      }
    }
    let depth = 0;
    for (let index = unit.start; index < unit.end; index++) {
      const tokenKind = tokens.getKind(index);
      const text = tokens.getText(index) ?? "";
      if (tokenKind === "Separator" && tokens.getText(index + 1) === "MODULE") {
        depth++;
        if (depth === 2) {
          const name = tokens.getText(index + 2) ?? "";
          units.push({
            location: getLocation(tokens, index),
            apply: (table) => table.put(createEntry(name, "module", false)),
          });
        }
        continue;
      }
      if (tokenKind === "ModuleEnd") depth--;
      if (depth !== 1 || tokenKind !== "Keyword") continue;
      const kind = DECLARATION_KINDS.get(text);
      if (
        kind !== undefined &&
        declarationKeywords.includes(tokens.getLine(index) * 0x100000 + tokens.getColumn(index))
      ) {
        declare(index, kind);
      }
      if (text === "RECURSIVE") {
        const names = getDeclarations(tokens, index + 1);
        if (names.every((name) => recursiveNames.has(name))) declare(index, "definition");
      }
      const isNamedTheorem =
        THEOREM_KEYWORDS.has(text) &&
        tokens.getKind(index + 1) === "Identifier" &&
        tokens.getText(index + 2) === "==";
      if (isNamedTheorem) {
        const name = tokens.getText(index + 1) ?? "";
        statementLocations.push(getLocation(tokens, index));
        units.push({
          location: getLocation(tokens, index),
          apply: (table) => table.put(createEntry(name, "theorem", false)),
        });
      }
    }
    for (const assumption of module.assumptions) {
      statementLocations.push(assumption.location);
      const name = assumption.name;
      if (name === undefined) continue;
      units.push({
        location: assumption.location,
        apply: (table) => table.put(createEntry(name, "theorem", false)),
      });
    }
    const hasStatements = statementLocations.length > 0;
    const isStatement = (location: SourceLocation) =>
      hasStatements &&
      statementLocations.some(
        (statement) => statement.line === location.line && statement.column === location.column,
      );
    for (let index = 0; index < defs.length; index++) {
      const definition = defs[index];
      if (isStatement(definition.location)) continue;
      units.push({
        location: definition.location,
        entry: createEntry(getCanonicalName(definition.name), "definition", definition.isLocal),
      });
    }
    for (const instance of module.instances) {
      units.push({ location: instance.location, apply: (table) => putInstance(table, instance) });
    }
    return sortUnits(units);
  };

  const putInstance = (table: SymbolTable, instance: Instance) => {
    const prefix = instance.name === undefined ? "" : `${instance.name}!`;
    for (const entry of getInstancedEntries(getContext(instance.module))) {
      if (entry.isLocal) continue;
      table.put(createEntry(`${prefix}${entry.name}`, entry.kind, instance.isLocal));
    }
    if (instance.name !== undefined) {
      table.put(createEntry(instance.name, "definition", instance.isLocal));
    }
  };

  const contexts = new Map<string, SymbolTable>();
  const getContext = (name: string | undefined): SymbolTable => {
    const cached = contexts.get(name ?? "");
    if (cached) return cached;
    const unit = getParsed(name);
    const module = unit.getModule();
    const extended = module.extends;
    let table: SymbolTable;
    let startExtend = 0;
    if (!unit.isNested && extended.length > 0) {
      const firstContext = getContext(extended[0]);
      if (!firstContext.isNested && !firstContext.hasLocal) {
        table = firstContext.clone();
        startExtend = 1;
      } else {
        table = createSymbolTable();
        for (let index = 0; index < BUILTIN_ENTRIES.length; index++) {
          table.put(BUILTIN_ENTRIES[index]);
        }
      }
    } else {
      table = createSymbolTable();
      if (!unit.isNested) {
        for (let index = 0; index < BUILTIN_ENTRIES.length; index++) {
          table.put(BUILTIN_ENTRIES[index]);
        }
      }
    }
    table.isNested = unit.isNested;
    contexts.set(name ?? "", table);
    for (let extIndex = startExtend; extIndex < extended.length; extIndex++) {
      const entries = getContext(extended[extIndex]).inserted;
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index];
        if (!entry.isLocal) table.put(entry);
      }
    }
    table.ownStart = table.inserted.length;
    if (
      unit.tokens.length === 0 &&
      module.instances.length === 0 &&
      module.assumptions.length === 0 &&
      module.modules.length === 0 &&
      module.constants.length === 0 &&
      module.variables.length === 0 &&
      module.units.length === module.definitions.length
    ) {
      const defs = module.definitions;
      let isSorted = true;
      for (let index = 1; index < defs.length; index++) {
        if (isBefore(defs[index].location, defs[index - 1].location)) {
          isSorted = false;
          break;
        }
      }
      if (isSorted) {
        for (let index = 0; index < defs.length; index++) {
          const def = defs[index];
          table.put(createEntry(getCanonicalName(def.name), "definition", def.isLocal));
        }
        return table;
      }
    }
    const items = getUnits(unit);
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (item.entry !== undefined) table.put(item.entry);
      else item.apply?.(table);
    }
    return table;
  };
  return {
    getContext,
    getOwnEntries: (name: string | undefined) => {
      const table = getContext(name);
      return table.inserted.slice(table.ownStart);
    },
    getLetOrder: (definitions: Definition[], instances: Instance[]) => {
      const table = createSymbolTable();
      const units: ModuleUnit[] = [
        ...definitions.map((definition): ModuleUnit => ({
          location: definition.location,
          entry: createEntry(getCanonicalName(definition.name), "definition", false),
        })),
        ...instances.map((instance): ModuleUnit => ({
          location: instance.location,
          apply: (letTable) => putInstance(letTable, instance),
        })),
      ];
      const sorted = sortUnits(units);
      for (let index = 0; index < sorted.length; index++) {
        const unit = sorted[index];
        if (unit.entry !== undefined) table.put(unit.entry);
        else unit.apply?.(table);
      }
      return table.enumerate().map((entry) => entry.name);
    },
  };
};

const collectStringOrder = (
  getParsed: ModuleSet,
  source: string | Module,
  config: ModelConfig,
  runtimeModules: string[],
  rootExtendees: string[],
  intern: StringInterner,
): void => {
  const internConfigValue = (value: ConfigValue): void => {
    if (value.kind === "ModelValue") intern(value.name);
    if (value.kind === "String") intern(value.value);
    if (value.kind === "Set") for (const element of value.elements) internConfigValue(element);
  };
  for (const constant of config.constants) {
    for (const argument of constant.args ?? []) internConfigValue(argument);
    internConfigValue(constant.value);
  }
  for (const text of TLC_STARTUP_STRINGS) intern(text);
  const getUnitTokens = (name: string | undefined) => {
    const unit = getParsed(name);
    return unit.tokens.slice(unit.start, unit.end);
  };
  const innerModules = new Map<string, ModuleReferences>();
  const unitReferences = new Map<string | undefined, ModuleReferences>();
  const getUnitReferences = (name: string | undefined) => {
    const cached = unitReferences.get(name);
    if (cached) return cached;
    const unit = getParsed(name);
    const module = unit.isTreeOnly ? unit.getModule() : undefined;
    const references = module
      ? {
          key: name ?? "",
          unit: name,
          extends: module.extends,
          instances: module.instances.map((instance) => instance.module),
          inner: [],
          allExtends: new Set(module.extends),
        }
      : getModuleReferences(getUnitTokens(name), name, innerModules);
    unitReferences.set(name, references);
    return references;
  };
  const getReferenced = (name: string) => innerModules.get(name) ?? getUnitReferences(name);
  const relations = new Set<string>();
  const isResolved = (module: ModuleReferences, name: string) =>
    innerModules.has(name) || relations.has(`${module.key}>${name}`);
  const searchReferences = (
    module: ModuleReferences,
    visited: Set<string>,
    search: ModuleSearch,
  ) => {
    const nested = [
      ...module.extends.map(getReferenced),
      ...module.instances.filter((name) => isResolved(module, name)).map(getReferenced),
      ...module.inner,
    ];
    for (const item of nested) {
      const found = search(item, visited);
      if (found) return found;
    }
    return undefined;
  };
  const createSearch = (getNames: (module: ModuleReferences) => string[]) => {
    const search: ModuleSearch = (module, visited) => {
      if (visited.has(module.key)) return undefined;
      visited.add(module.key);
      const name = getNames(module).find((referenced) => !isResolved(module, referenced));
      return name === undefined ? searchReferences(module, visited, search) : [module, name];
    };
    return search;
  };
  const findExtension = createSearch((module) => module.extends);
  const findInstantiation = createSearch((module) => module.instances);
  const parsedUnits = new Set<string | undefined>([undefined]);
  const dependencies = new Map<string | undefined, string[]>();
  // Without source text, only string literals are interned, unlike TLC reading the text.
  if (typeof source !== "string") {
    for (let index = 0; index < SANY_NODE_NAMES.length; index++) intern(SANY_NODE_NAMES[index]);
  }
  getParsed(undefined).getModule();
  const rootTokenTexts = getTokenTexts(getUnitTokens(undefined));
  for (let index = 0; index < rootTokenTexts.length; index++) {
    if (index === 3) {
      for (let nameIndex = 0; nameIndex < SANY_NODE_NAMES.length; nameIndex++)
        intern(SANY_NODE_NAMES[nameIndex]);
    }
    intern(rootTokenTexts[index]);
  }
  const rootReferences = getUnitReferences(undefined);
  rootReferences.extends.push(...rootExtendees);
  for (const name of rootExtendees) rootReferences.allExtends.add(name);
  while (true) {
    const found =
      findExtension(rootReferences, new Set()) ?? findInstantiation(rootReferences, new Set());
    if (!found) break;
    const module = found[0];
    const name = found[1];
    relations.add(`${module.key}>${name}`);
    dependencies.set(module.unit, [...(dependencies.get(module.unit) ?? []), name]);
    if (parsedUnits.has(name)) continue;
    parsedUnits.add(name);
    const unit = getParsed(name);
    if (!unit.isStandard && unit.tokens.length === 0 && !unit.isTreeOnly) {
      const importer = module.unit ?? getModuleName(getParsed(undefined).tokens);
      throw createMissingModuleError(name, importer);
    }
    const precomputedTexts = unit.texts;
    if (!(unit.isStandard && precomputedTexts !== undefined)) {
      unit.getModule();
    }
    const precomputedParsed = precomputedTexts?.parsed;
    if (precomputedParsed !== undefined && intern.internUniqueBatch !== undefined) {
      intern.internUniqueBatch(
        precomputedParsed,
        precomputedTexts?.parsedIndex,
        precomputedTexts?.parsedLazy,
      );
    } else {
      const parsedTexts = precomputedParsed ?? getTokenTexts(getUnitTokens(name));
      for (let index = 0; index < parsedTexts.length; index++) intern(parsedTexts[index]);
    }
  }
  for (let index = 0; index < SEMANTIC_PRELUDE.length; index++) intern(SEMANTIC_PRELUDE[index]);
  const analyzed = new Set<string | undefined>();
  const analyze = (name: string | undefined) => {
    if (analyzed.has(name)) return;
    analyzed.add(name);
    const unitDependencies = dependencies.get(name) ?? [];
    const extendees = getUnitReferences(name).allExtends;
    for (const dependency of [
      ...unitDependencies.filter((item) => extendees.has(item)),
      ...unitDependencies.filter((item) => !extendees.has(item)),
    ])
      analyze(dependency);
    if (name === undefined && typeof source !== "string") {
      internStrings(source, intern);
      return;
    }
    const precomputedTexts = getParsed(name).texts;
    const precomputedStrings = precomputedTexts?.strings;
    if (precomputedStrings !== undefined && intern.internUniqueBatch !== undefined) {
      intern.internUniqueBatch(
        precomputedStrings,
        precomputedTexts?.stringsIndex,
        precomputedTexts?.stringsLazy,
      );
    } else {
      const unitStrings = precomputedStrings ?? getStrings(getUnitTokens(name));
      for (let index = 0; index < unitStrings.length; index++) intern(unitStrings[index]);
    }
  };
  analyze(undefined);
  for (const name of runtimeModules) {
    const tokens = getUnitTokens(name);
    const tokenTexts = getTokenTexts(tokens);
    for (let index = 0; index < tokenTexts.length; index++) intern(tokenTexts[index]);
    const tokenStrings = getStrings(tokens);
    for (let index = 0; index < tokenStrings.length; index++) intern(tokenStrings[index]);
  }
};

const getStringOrder = (
  getParsed: ModuleSet,
  source: string | Module,
  config: ModelConfig,
  runtimeModules: string[],
  rootExtendees: string[],
): string[] => {
  const order = new Set<string>();
  collectStringOrder(getParsed, source, config, runtimeModules, rootExtendees, (text) => {
    order.add(text);
  });
  return [...order];
};

export const getHashtableOrder = (names: string[]) => {
  const table = createSymbolTable();
  for (const name of names) table.put(createEntry(name, "definition", false));
  return table.enumerate().map((entry) => entry.name);
};

export interface TlcOrder {
  getStringOrder: (
    config: ModelConfig,
    runtimeModules: string[],
    rootExtendees: string[],
  ) => string[];
  collectStringOrder: (
    config: ModelConfig,
    runtimeModules: string[],
    rootExtendees: string[],
    intern: StringInterner,
  ) => void;
  getDeclarationOrder: (kind: "variable" | "constant", module?: string) => string[];
  getDefinitionOrder: (module: string | undefined) => string[];
  getInstanceDeclarations: (module: string) => string[];
  getInstanceDefinitions: (module: string) => string[];
  getLetOrder: (definitions: Definition[], instances: Instance[]) => string[];
  hasInstancedDefinition: (module: string) => boolean;
  getInnerModuleOrder: (module: string | undefined) => string[];
  createDefinitionOrder: () => (name: string | undefined) => string[];
  getModule: (name: string | undefined, source: string) => Module;
  parseFile: (source: string, name: string) => Module;
  getLoadedSource: (name: string) => string | undefined;
  getPreparedModule: (name: string) => PreparedModule | undefined;
}

export const createTlcOrder = (
  source: string | Module,
  loadModule: ModuleLoader,
  prepared: readonly PreparedModule[] = [],
  parsedSources: ReadonlyMap<string, ParsedSource> = new Map(),
): TlcOrder => {
  const modules = createModuleSet(source, loadModule, prepared, parsedSources);
  const getParsed = modules.getParsed;
  let contexts: ReturnType<typeof createContexts> | undefined;
  const getContexts = () => (contexts ??= createContexts(getParsed));
  const preparedByName = new Map<string, PreparedModule>();
  for (let index = 0; index < prepared.length; index++) {
    preparedByName.set(prepared[index].name, prepared[index]);
  }
  const fastDeclarationCache = new Map<string, string[] | null>();
  const getFastDeclarationOrder = (
    kind: "variable" | "constant",
    moduleName: string | undefined,
  ): string[] | undefined => {
    const cacheKey = `${kind}:${moduleName ?? ""}`;
    const cached = fastDeclarationCache.get(cacheKey);
    if (cached !== undefined) return cached ?? undefined;
    const computed = computeFastDeclarationOrder(kind, moduleName);
    fastDeclarationCache.set(cacheKey, computed ?? null);
    return computed;
  };
  const computeFastDeclarationOrder = (
    kind: "variable" | "constant",
    moduleName: string | undefined,
  ): string[] | undefined => {
    const visited = new Set<string>();
    const declared: string[] = [];
    const declaredSet = new Set<string>();
    const closure: { mod?: Module; standardDefs?: readonly string[]; isLayout: boolean }[] = [];
    let totalMax = BUILTIN_ENTRIES.length;
    let uniqueMin = BUILTIN_ENTRIES.length;
    let layoutModuleCount = 0;
    const visit = (name: string | undefined, isRoot: boolean): boolean => {
      const key = name ?? "";
      if (visited.has(key)) return true;
      visited.add(key);
      const unit = getParsed(name);
      if (unit.isNested) return false;
      if (!isRoot && unit.isStandard && name !== undefined) {
        const standard = STANDARD_FAST_DECL_MODULES.get(name);
        if (standard !== undefined) {
          for (let index = 0; index < standard.extends.length; index++) {
            if (!visit(standard.extends[index], false)) return false;
          }
          closure.push({ standardDefs: standard.canonicalDefs, isLayout: false });
          totalMax += standard.defCount;
          return true;
        }
      }
      const mod = unit.getModule();
      if (mod.modules.length > 0) return false;
      if (isRoot ? mod.instances.length > 0 : mod.instances.some((inst) => !inst.isLocal)) {
        return false;
      }
      for (let index = 0; index < mod.extends.length; index++) {
        if (!visit(mod.extends[index], false)) return false;
      }
      const defCount = mod.definitions.length;
      const prep = name === undefined ? undefined : preparedByName.get(name);
      const isLayout = prep?.layout !== undefined;
      if (isLayout) {
        layoutModuleCount++;
        if (defCount > uniqueMin) uniqueMin = defCount;
      }
      closure.push({ mod, isLayout });
      const list = kind === "constant" ? mod.constants : mod.variables;
      for (let index = 0; index < list.length; index++) {
        const declName = list[index].name;
        if (!declaredSet.has(declName)) {
          declaredSet.add(declName);
          declared.push(declName);
        }
      }
      totalMax +=
        mod.constants.length +
        mod.variables.length +
        defCount +
        mod.assumptions.length +
        mod.theorems.length;
      return true;
    };
    if (!visit(moduleName, true)) return undefined;
    if (declared.length === 0) return [];
    for (let index = 0; index < declared.length; index++) {
      if (BUILTIN_NAMES.has(declared[index])) return undefined;
    }
    for (let modIndex = 0; modIndex < closure.length; modIndex++) {
      const item = closure[modIndex];
      if (item.standardDefs !== undefined) {
        for (let index = 0; index < item.standardDefs.length; index++) {
          if (declaredSet.has(item.standardDefs[index])) return undefined;
        }
        continue;
      }
      const mod = item.mod!;
      const isRoot = modIndex === closure.length - 1;
      const otherList = kind === "constant" ? mod.variables : mod.constants;
      for (let index = 0; index < otherList.length; index++) {
        if (declaredSet.has(otherList[index].name)) return undefined;
      }
      const defs = mod.definitions;
      if (item.isLayout && defs.length > 512) {
        const table = getDefinitionNameTable(defs);
        if (!table.hasNonIdentifierName && (!table.hasLocal || isRoot)) {
          for (let index = 0; index < declared.length; index++) {
            if (table.getIndex(declared[index]) !== -1) return undefined;
          }
        } else {
          for (let index = 0; index < defs.length; index++) {
            const def = defs[index];
            if (!isRoot && def.isLocal) continue;
            if (declaredSet.has(getCanonicalName(def.name))) return undefined;
          }
        }
      } else {
        for (let index = 0; index < defs.length; index++) {
          const def = defs[index];
          if (!isRoot && def.isLocal) continue;
          if (declaredSet.has(getCanonicalName(def.name))) return undefined;
        }
      }
      const assumptions = mod.assumptions;
      for (let index = 0; index < assumptions.length; index++) {
        const assumptionName = assumptions[index].name;
        if (assumptionName !== undefined && declaredSet.has(assumptionName)) return undefined;
      }
      const theorems = mod.theorems;
      for (let index = 0; index < theorems.length; index++) {
        const theoremName = theorems[index].name;
        if (theoremName !== undefined && declaredSet.has(theoremName)) return undefined;
      }
    }
    if (declared.length === 1) return declared;
    let capacity = getHashtableCapacity(uniqueMin);
    if (capacity !== getHashtableCapacity(totalMax)) {
      if (layoutModuleCount > 1) return undefined;
      const rootMod = closure[closure.length - 1].mod!;
      const seenNames = new Set<string>(SANY_BUILTINS);
      let layoutMod: Module | undefined;
      for (let modIndex = 0; modIndex < closure.length; modIndex++) {
        const item = closure[modIndex];
        if (item.standardDefs !== undefined) {
          for (let index = 0; index < item.standardDefs.length; index++) {
            seenNames.add(item.standardDefs[index]);
          }
          continue;
        }
        const mod = item.mod!;
        const isRoot = mod === rootMod;
        if (item.isLayout) {
          layoutMod = mod;
          continue;
        }
        for (let index = 0; index < mod.constants.length; index++) {
          seenNames.add(mod.constants[index].name);
        }
        for (let index = 0; index < mod.variables.length; index++) {
          seenNames.add(mod.variables[index].name);
        }
        const defs = mod.definitions;
        for (let index = 0; index < defs.length; index++) {
          const def = defs[index];
          if (!isRoot && def.isLocal) continue;
          seenNames.add(getCanonicalName(def.name));
        }
        for (let index = 0; index < mod.assumptions.length; index++) {
          const assumptionName = mod.assumptions[index].name;
          if (assumptionName !== undefined) seenNames.add(assumptionName);
        }
        for (let index = 0; index < mod.theorems.length; index++) {
          const theoremName = mod.theorems[index].name;
          if (theoremName !== undefined) seenNames.add(theoremName);
        }
        if (mod.units.length > mod.definitions.length) {
          for (let index = 0; index < mod.units.length; index++) {
            const unit = mod.units[index];
            if (unit.kind === "Recursive") {
              for (let declIndex = 0; declIndex < unit.declarations.length; declIndex++) {
                if (!seenNames.has(unit.declarations[declIndex].name)) return undefined;
              }
            }
          }
        }
      }
      let uniqueCount = seenNames.size;
      if (layoutMod !== undefined) {
        const layoutDefs = layoutMod.definitions;
        const table = layoutDefs.length > 512 ? getDefinitionNameTable(layoutDefs) : undefined;
        if (
          table !== undefined &&
          !table.hasNonIdentifierName &&
          table.uniqueCount === layoutDefs.length &&
          (!table.hasLocal || layoutMod === rootMod)
        ) {
          let overlap = 0;
          for (const name of seenNames) {
            if (table.getIndex(name) !== -1) overlap++;
          }
          uniqueCount += layoutDefs.length - overlap;
        } else {
          for (let index = 0; index < layoutDefs.length; index++) {
            const def = layoutDefs[index];
            if (def.isLocal && layoutMod !== rootMod) return undefined;
            if (!seenNames.has(def.name)) uniqueCount++;
          }
        }
      }
      capacity = getHashtableCapacity(uniqueCount);
    }
    const keyed: { name: string; bucket: number }[] = [];
    for (let index = 0; index < declared.length; index++) {
      const declName = declared[index];
      const bucket = (getJavaHashCode(declName) & 0x7fffffff) % capacity;
      for (let prev = 0; prev < index; prev++) {
        if (keyed[prev].bucket === bucket) return undefined;
      }
      keyed.push({ name: declName, bucket });
    }
    keyed.sort((left, right) => left.bucket - right.bucket);
    const ordered: string[] = [];
    for (let index = 0; index < keyed.length; index++) ordered.push(keyed[index].name);
    return ordered;
  };
  return {
    getStringOrder: (config, runtimeModules, rootExtendees) =>
      getStringOrder(getParsed, source, config, runtimeModules, rootExtendees),
    collectStringOrder: (config, runtimeModules, rootExtendees, intern) =>
      collectStringOrder(getParsed, source, config, runtimeModules, rootExtendees, intern),
    getDeclarationOrder: (kind, module) => {
      const fast = getFastDeclarationOrder(kind, module);
      if (fast !== undefined) return fast;
      return getContexts()
        .getContext(module)
        .enumerate()
        .filter((entry) => entry.kind === kind)
        .map((entry) => entry.name)
        .reverse();
    },
    getDefinitionOrder: (module) =>
      getContexts()
        .getContext(module)
        .inserted.filter((entry) => entry.kind === "definition")
        .map((entry) => entry.name),
    getInstanceDeclarations: (module) =>
      getContexts()
        .getContext(module)
        .enumerate()
        .filter((entry) => entry.kind === "constant" || entry.kind === "variable")
        .map((entry) => entry.name),
    getInstanceDefinitions: (module) =>
      getInstancedEntries(getContexts().getContext(module)).map((entry) => entry.name),
    getLetOrder: (definitions, instances) => getContexts().getLetOrder(definitions, instances),
    hasInstancedDefinition: (module) =>
      getInstancedEntries(getContexts().getContext(module)).some(
        (entry) => entry.kind === "definition" && !entry.isLocal,
      ),
    // SANY's ModuleNode#getInnerModules walks the module's Context, so inherited modules come too.
    getInnerModuleOrder: (module) =>
      getContexts()
        .getContext(module)
        .enumerate()
        .filter((entry) => entry.kind === "module")
        .map((entry) => entry.name),
    getModule: modules.getModule,
    parseFile: modules.parseFile,
    getLoadedSource: modules.getLoadedSource,
    getPreparedModule: (name) => prepared.find((item) => item.name === name),
    createDefinitionOrder: () => {
      const moduleContexts = getContexts();
      moduleContexts.getContext(undefined);
      return (name) =>
        moduleContexts
          .getOwnEntries(name)
          .filter((entry) => entry.kind === "definition")
          .map((entry) => entry.name);
    },
  };
};
