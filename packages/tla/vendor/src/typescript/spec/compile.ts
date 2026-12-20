import ts from "@typescript/typescript6";
import { getModuleUnitLocation } from "../../ast";
import { convertStreamToBinary, encodeGraph } from "../../graph-codec";
import {
  TlaCommonJsLoadError,
  TlaLinkError,
  TlaStrippingError,
  TlaTypeScriptError,
  type TypelessModule,
} from "../../errors";
import {
  createModulesParser,
  getModuleSyntaxError,
  getNodeParses,
  hasPortedEarlyError,
  isScriptRejected,
  markVmAcceptedScript,
  rejectEarlyErrors,
  rejectScriptEarlyErrors,
  WITH_STATEMENT_CANDIDATE,
} from "../early-errors";
import { isDeadCode, isProcessDeclared } from "../common-js";
import {
  getCompiledText,
  getRunProgram,
  getRunSourceFile,
  getTypedFile,
  parseFile,
} from "../program";
import {
  createModuleResolver,
  getModuleFormat,
  getStaticModuleFormat,
  getTypelessManifest,
  getTypeModuleManifest,
  hasModuleSyntax,
  isLinkedSyncEntry,
  isTypelessModule,
  type ResolutionFailure,
} from "./resolve";
import {
  formatHostProcessDef,
  getHostProcessKeyFromHost,
  patchProgramHostProcess,
} from "../host-env";
import { getHostSystem, type ProgramSystem } from "../system";
import type { PreparedModule } from "../../tlc/order";
import { isMisread, readJavaScript } from "./javascript-syntax";
import { decodeCodeUnits, formatValue, getSequenceElements, type Value } from "../../values";
import { foldNames, getCallBuiltin, HOOKS } from "./library";
import { AGENT_CONFIG, CONFIG, type JsTlaRuntime, ROOT, SCRIPT_STEPS } from "./prepare-fast";
import { type HostRealm, isBuiltinModule } from "./realm";
import { getHostLocale, getHostRealmFacts, getLocaleEntry, LOCALE_METHODS } from "./host-locale";
import { getHostIntlDataSync } from "./host-intl-loader";
import type { Expression, SourceRange } from "../../ast";
import { parenthesizedRanges } from "../../parser";
import {
  type CodeDefinition,
  CodeShapes,
  forEachBodyName,
  forEachTextName,
  layOutModule,
  getStoredCodeLength,
  getStoredLengthUpperBound,
  materializeCode,
  materializeDefinition,
  printCode,
  walkCode,
} from "./code-tree";
import {
  apply,
  applyStatic1,
  caseOf,
  CODE_KINDS,
  type CodeNode,
  type CodeStore,
  codeUnits,
  codeUnitsId,
  createStoredWalker,
  defineOperator,
  defineOperator0Id,
  getCodeStore,
  getNumber,
  INLINE_PLACEMENT,
  installCodeStore,
  isCodeUnitText,
  numeral,
  onLine,
  recordOf,
  ref,
  StoredShapes,
  TEXT_STR,
  tuple,
  withInnerLines,
} from "./code-store";
import { layOutLazyProgramCode, layOutProgramCode } from "./program-code";
import { getEncodedUnits, getUnitsOf, getUnitsText } from "./units";
import { parseCommonJs } from "./cjs-lexer";
import { buildDomDefinitions, DOM_MODEL, DOM_MODULE, type DomTables } from "./react";
import { IO_MODEL, IO_MODULE } from "./io";
import { NODE_IMPORT } from "./node-import";
import {
  type FileWarning,
  isHostProcess,
  isUsing,
  type ProgramFile,
  type ProgramRegion,
  specialize,
} from "./specialize";
import { stripTypes } from "./strip-types";
import {
  type EvalKey,
  type EvalParse,
  type FunctionKey,
  type FunctionParse,
  getEvalDefinitions,
  getEvalSources,
  getAgentDefinitions,
  getLearnedSource,
  hasEvalOrFunctionCalls,
  LEARN_EVAL,
  type LearnedSource,
} from "./eval-code";
import { getHostIntl, getIntlAnswer } from "./intl";
import { suspendDefinitions } from "./suspend";
import { getLeastLengths, isStoredNumbers } from "./least-length";
import { getHeapLimitMb } from "../../worker";
import { DATE_VALUES, STRING_VALUES } from "./frame";
import { getModuleBlocks, getModuleId, getModuleKeys } from "./module-order";
import {
  areModuleUnitsEnabled,
  type CompiledProgramImage,
  computeFileMetaKey,
  hashString,
  loadCompiledProgramImage,
  loadParsedFileMeta,
  type ParsedFileMeta,
  type ParsedFileSpecifier,
  saveCompiledProgramImage,
  saveParsedFileMeta,
  UNIT_FORMAT_VERSION,
} from "./module-unit";

const {
  isArrayBindingPattern,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isClassLike,
  isConditionalExpression,
  isExportDeclaration,
  isExpressionStatement,
  isExternalModule,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isIfStatement,
  isImportDeclaration,
  isIterationStatement,
  isMethodDeclaration,
  isMethodSignature,
  isNamedExports,
  isNamedImports,
  isNamespaceExport,
  isNamespaceImport,
  isOptionalChain,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isPropertySignature,
  isReturnStatement,
  isStringLiteral,
  isStringLiteralLike,
  isSwitchStatement,
  isTryStatement,
  isVariableStatement,
  isWithStatement,
} = ts;

const SK = ts.SyntaxKind;
const NF = ts.NodeFlags;
const forEachChild = ts.forEachChild;

// The URL of a file's absolute path, as Node's pathToFileURL gives it, where Node runs.
const pathToFileURL = (path: string) =>
  globalThis.process?.getBuiltinModule?.("node:url").pathToFileURL(path) ??
  new URL(path, "file:///");

export interface JsTlaEntryCacheInfo {
  readonly programImageKey: string;
  readonly hasProcessWord: boolean;
  readonly hostProcessKey: string;
  readonly navigatorKey: string;
  readonly envReads: readonly (readonly [string, string | undefined])[];
}

export interface JsTlaSpec {
  name: string;
  source: string;
  config: string;
  regions: ProgramRegion[];
  loadModule: (name: string) => string | undefined;
  preparedModules: PreparedModule[];
  codeLength: number;
  typelessModules: readonly TypelessModule[];
  learnKeys: (keys: readonly (Value | undefined)[]) => JsTlaSpec;
  answerHost: ((key: Value) => string | undefined) | undefined;
  entryCache?: JsTlaEntryCacheInfo;
}

interface JsTlaSteps {
  steps: string | ((files: readonly ProgramFile[], fileIds: readonly number[]) => string);
  entries: readonly string[];
  reads?: string;
  isTest262Host?: boolean;
  agentSteps?: string;
  // Defines Node's process where a script reads it, as a model that runs as a script needs.
  hasProcess?: boolean;
  isStrict?: boolean;
  // The entry's source is the JavaScript that Node runs, compiled and with its types stripped.
  isCompiled?: boolean;
  candidates?: readonly string[];
  extensions?: readonly string[];
  assumptions?: readonly string[];
  domTables?: DomTables;
  /** Content fingerprint of any @refines targets (.tla/.cfg/.tla.ts) for cache invalidation. */
  refinementKey?: string;
  /** Resolves tla-ts:io, whose requests a service's model completes. */
  isService?: boolean;
}

const AGENT_CALLS = new Map([
  ["CallNamedAt", "AgentCallNamedAt"],
  ["CallArgumentsAt", "AgentCallArgumentsAt"],
  ["DirectEval", "AgentDirectEval"],
]);

const MOST_BROWSER_CODE_CHARACTERS = 55_000_000;
const CODE_CHARACTERS_PER_HEAP_MB = 13_120;
const CHARACTERS_PER_NODE = 5;

interface UnitsSequence {
  kind: "units" | "numbers";
  key: string;
  length: number;
  uses: number;
  nameId: number;
}

const getSequenceBody = (sequence: UnitsSequence) => {
  const value = sequence.key;
  if (sequence.kind === "numbers") {
    return tuple(
      value
        .slice(2, -2)
        .split(", ")
        .map((text) => numeral(Number(text))),
    );
  }
  return getEncodedUnits(value);
};

const MAX_INLINE_UNITS = 3;

const isInlined = (sequence: UnitsSequence) =>
  sequence.uses === 1 && sequence.length <= MAX_INLINE_UNITS;

const createUnitsNames = () => {
  const sequences = {
    units: new Map<string, UnitsSequence>(),
    numbers: new Map<string, UnitsSequence>(),
  };
  const names = new Map<UnitsSequence, string>();
  const getSequence = (input: string | readonly string[]) => {
    const value =
      typeof input !== "string" && input.every(isCodeUnitText)
        ? decodeCodeUnits(input.map(Number))
        : input;
    const kind = typeof value === "string" ? "units" : "numbers";
    const key = typeof value === "string" ? value : `<<${value.join(", ")}>>`;
    const known = sequences[kind].get(key);
    if (known !== undefined) return known;
    const sequence: UnitsSequence = { kind, key, length: value.length, uses: 0, nameId: -1 };
    sequences[kind].set(key, sequence);
    return sequence;
  };
  const getName = (sequence: UnitsSequence) => {
    const known = names.get(sequence);
    if (known !== undefined) return known;
    const name = `Units${names.size + 1}`;
    names.set(sequence, name);
    return name;
  };
  const renameText = (text: string) =>
    text.replace(/<<[\d, ]+>>/g, (sequence) => {
      const parts = sequence.slice(2, -2).split(", ");
      if (!parts.every((part) => /^\d+$/.test(part))) return sequence;
      const found = getSequence(parts);
      const name = getName(found);
      if (found.nameId === -1) found.nameId = getCodeStore().getTextId(name);
      else if (!getCodeStore().textIds.has(name)) getCodeStore().textIds.set(name, found.nameId);
      return name;
    });
  const getDefinitions = (build: (name: string, code: CodeNode) => NamedDefinition) => {
    const store = getCodeStore();
    const definitions: NamedDefinition[] = [];
    definitions.length = names.size;
    let index = 0;
    for (const [sequence, name] of names) {
      const nameId = sequence.nameId === -1 ? store.addUniqueTextId(name) : sequence.nameId;
      sequence.nameId = nameId;
      definitions[index++] = build(name, defineOperator0Id(nameId, getSequenceBody(sequence)));
    }
    return definitions;
  };
  return { getSequence, getName, renameText, getDefinitions };
};

const foldNode = (expression: Expression): Expression => {
  if (expression.kind === "Identifier" && HOOKS.has(expression.name)) {
    expression.name = `Program${expression.name}`;
  }
  if (expression.kind !== "Apply") return expression;
  const literal = expression.args[0];
  if (
    (expression.operator === "N" || expression.operator === "SV") &&
    expression.args.length === 1 &&
    literal.kind === "String"
  ) {
    const units = codeUnits(literal.value);
    return materializeCode(
      getCodeStore(),
      expression.operator === "N" ? units : apply("Str", [units]),
    );
  }
  if (HOOKS.has(expression.operator)) expression.operator = `Program${expression.operator}`;
  return expression;
};

const HOOK_NAMES = new RegExp(`\\b(?:${[...HOOKS.keys()].join("|")})\\b`, "g");

interface NamedDefinition {
  definition: CodeDefinition;
  names: string[];
  reads: string[];
  readTextIds?: number[];
  readIdsBuf?: Int32Array;
  readStart?: number;
  readEnd?: number;
}

const getTreeWords = (definition: CodeDefinition) => {
  const named: NamedDefinition = { definition, names: [], reads: [] };
  const tree = definition.tree;
  if (tree === undefined) return named;
  forEachTextName([definition.name, ...tree.params.map((param) => param.name)].join(" "), (name) =>
    named.names.push(name),
  );
  return named;
};

const visitWord = (named: NamedDefinition) => (name: string, isInString: boolean) => {
  named.names.push(name);
  if (!isInString) named.reads.push(name);
};

const getTextWords = (definition: CodeDefinition) => {
  const named: NamedDefinition = { definition, names: [], reads: [] };
  forEachTextName(definition.text ?? "", (name) => named.names.push(name));
  forEachBodyName(definition, (name, isInString) => {
    if (!isInString) named.reads.push(name);
  });
  return named;
};

interface NamedSpan {
  name: string;
  start: number;
  end: number;
}

const compact = (definitions: readonly CodeDefinition[]): NamedDefinition[] => {
  const merged = new Map<string, string>();
  const firsts = new Map<string, string>();
  const shapes = new CodeShapes();
  const firstTrees = new Map<number, NamedSpan[]>();
  const rename = (text: string) =>
    text.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (name) => merged.get(name) ?? name);
  const renameNode = (expression: Expression) => {
    if (expression.kind === "Identifier")
      expression.name = merged.get(expression.name) ?? expression.name;
    if (expression.kind === "Apply") {
      expression.operator = merged.get(expression.operator) ?? expression.operator;
    }
    return expression;
  };
  const foldAndShape = (expression: Expression) => {
    const node = renameNode(foldNode(expression));
    shapes.addNode(node);
    return node;
  };
  const folded = definitions.map((definition): CodeDefinition => {
    const name = HOOKS.has(definition.name) ? `Program${definition.name}` : definition.name;
    if (definition.tree === undefined) {
      const text = foldNames(
        (definition.text ?? "").replace(HOOK_NAMES, (hook) => `Program${hook}`),
      );
      if (!HOOKS.has(name.replace(/^Program/, ""))) {
        const key = `${definition.arity} ${rename(text).slice(name.length)}`;
        const first = firsts.get(key);
        if (first === undefined) firsts.set(key, name);
        else merged.set(name, first);
      }
      return { name, arity: definition.arity, text };
    }
    const tree = { ...definition.tree, name };
    if (HOOKS.has(name.replace(/^Program/, ""))) {
      tree.body = walkCode(tree.body, foldNode);
      return { name, arity: definition.arity, tree };
    }
    const start = shapes.length;
    shapes.addHead(tree);
    tree.body = walkCode(tree.body, foldAndShape);
    const hash = shapes.getHash(start);
    const candidates = firstTrees.get(hash);
    const first = candidates?.find((candidate) =>
      shapes.isSame(candidate.start, candidate.end, start, shapes.length),
    );
    if (first !== undefined) {
      merged.set(name, first.name);
      shapes.length = start;
    } else {
      const shape = { name, start, end: shapes.length };
      if (candidates === undefined) firstTrees.set(hash, [shape]);
      else candidates.push(shape);
    }
    return { name, arity: definition.arity, tree };
  });
  const unitsNames = createUnitsNames();
  const getTreeSequence = (expression: Expression) => {
    if (
      expression.kind !== "Tuple" ||
      expression.elements.length === 0 ||
      !expression.elements.every((element) => element.kind === "Number")
    )
      return undefined;
    return unitsNames.getSequence(
      expression.elements.map((element) => element.text ?? String(element.value)),
    );
  };
  const keptDefinitions = folded.filter((definition) => !merged.has(definition.name));
  for (const definition of keptDefinitions) {
    if (definition.tree === undefined) continue;
    walkCode(definition.tree.body, (expression) => {
      const sequence = getTreeSequence(expression);
      if (sequence !== undefined) sequence.uses++;
      return expression;
    });
  }
  const renameUnits = (expression: Expression) => {
    const sequence = getTreeSequence(expression);
    return sequence !== undefined && !isInlined(sequence)
      ? materializeCode(getCodeStore(), ref(unitsNames.getName(sequence)))
      : renameNode(expression);
  };
  const kept = keptDefinitions.map((definition) => {
    const tree = definition.tree;
    if (tree !== undefined) {
      const named = getTreeWords(definition);
      tree.body = walkCode(tree.body, renameUnits, visitWord(named));
      return named;
    }
    return getTextWords({
      ...definition,
      text: unitsNames.renameText(rename(definition.text ?? "")),
    });
  });
  return [
    ...unitsNames.getDefinitions((name, code) => {
      const tree = materializeDefinition(getCodeStore(), code);
      const named = getTreeWords({ name, arity: 0, tree });
      walkCode(tree.body, keepNode, visitWord(named));
      return named;
    }),
    ...kept,
  ];
};

const isSimpleCapitalWord = (text: string): boolean => {
  const first = text.charCodeAt(0);
  if (first < 65 || first > 90) return false;
  for (let index = 1; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (!(
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 95
    )) {
      return false;
    }
  }
  return true;
};

const addWordNames = (text: string, out: string[]) => {
  if (text.length === 0) return;
  const first = text.charCodeAt(0);
  if (first >= 65 && first <= 90 && isSimpleCapitalWord(text)) {
    out.push(text);
    return;
  }
  if ((first >= 97 && first <= 122) || first === 95) {
    let isSimple = true;
    for (let index = 1; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (!(
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57) ||
        code === 95
      )) {
        isSimple = false;
        break;
      }
    }
    if (isSimple) return;
  }
  forEachTextName(text, (name) => out.push(name));
};

const getStoredWords = (store: CodeStore, definition: CodeDefinition) => {
  const named: NamedDefinition = { definition, names: [], reads: [] };
  const code = definition.code;
  if (code === undefined) return named;
  addWordNames(definition.name, named.names);
  const first = store.firsts[code];
  const params = store.counts[code] - 1;
  for (let param = 0; param < params; param++) {
    addWordNames(store.texts[store.names[store.operands[first + param]]], named.names);
  }
  return named;
};

interface CollectedNames {
  list: string[];
  add: (name: string) => void;
  lengthUpperBound?: number;
}

export const compactCode = (
  definitions: readonly CodeDefinition[],
  isRowsMoved: boolean,
  collectedNames?: CollectedNames,
): NamedDefinition[] => {
  const store = getCodeStore();
  if (isRowsMoved) store.moveRows();
  const walker = createStoredWalker(store);
  const initialTextCount = store.texts.length;
  const hookTextIds = new Int32Array(initialTextCount);
  hookTextIds.fill(-1);
  for (const hook of HOOKS.keys()) {
    const id = store.textIds.get(hook);
    if (id !== undefined) hookTextIds[id] = store.getTextId(`Program${hook}`);
    const progId = store.textIds.get(`Program${hook}`);
    if (progId !== undefined && progId < initialTextCount && hookTextIds[progId] === -1) {
      hookTextIds[progId] = -2;
    }
  }
  const nTextId = store.textIds.get("N") ?? -1;
  const svTextId = store.textIds.get("SV") ?? -1;
  let textMerged: Map<string, string> | undefined;
  let hasMerged = false;
  let mergedIds = new Int32Array(Math.max(256, store.texts.length));
  mergedIds.fill(-1);
  const recordMergedId = (fromId: number, toId: number) => {
    hasMerged = true;
    if (fromId >= mergedIds.length) {
      let nextLength = mergedIds.length;
      while (nextLength <= fromId) nextLength *= 2;
      const grown = new Int32Array(nextLength);
      grown.fill(-1);
      grown.set(mergedIds);
      mergedIds = grown;
    }
    mergedIds[fromId] = toId;
  };
  const recordMergedText = (fromName: string, toName: string) => {
    hasMerged = true;
    textMerged ??= new Map();
    textMerged.set(fromName, toName);
    const resolvedFrom = store.textIds.get(fromName);
    if (resolvedFrom !== undefined) {
      recordMergedId(resolvedFrom, store.getTextId(toName));
    }
  };
  const lookupMergedName = (name: string): string | undefined => {
    if (textMerged !== undefined) {
      const direct = textMerged.get(name);
      if (direct !== undefined) return direct;
    }
    const id = store.textIds.get(name);
    if (id !== undefined && id < mergedIds.length) {
      const mapped = mergedIds[id];
      if (mapped >= 0) return store.texts[mapped];
    }
    return undefined;
  };
  const firsts = new Map<string, string>();
  const shapes = new StoredShapes(Math.max(1 << 16, store.size * 2));
  const defCapacity = Math.max(16, definitions.length);
  let shapeTableSize = 32;
  while (shapeTableSize < defCapacity * 2) shapeTableSize *= 2;
  let shapeTableMask = shapeTableSize - 1;
  let shapeTable = new Int32Array(shapeTableSize);
  const shapeHashes = new Int32Array(defCapacity);
  const shapeStarts = new Int32Array(defCapacity);
  const shapeEnds = new Int32Array(defCapacity);
  const shapeNameIds = new Int32Array(defCapacity);
  const shapeNames: string[] = [];
  shapeNames.length = defCapacity;
  let shapeCount = 0;
  const growShapeTable = () => {
    shapeTableSize *= 2;
    shapeTableMask = shapeTableSize - 1;
    shapeTable = new Int32Array(shapeTableSize);
    for (let index = 0; index < shapeCount; index++) {
      let slot = shapeHashes[index] & shapeTableMask;
      while (shapeTable[slot] !== 0) slot = (slot + 1) & shapeTableMask;
      shapeTable[slot] = index + 1;
    }
  };
  const rename = (text: string) =>
    hasMerged
      ? text.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (name) => lookupMergedName(name) ?? name)
      : text;
  const foldStoredNodeFast = (node: CodeNode): CodeNode => {
    const kind = store.kinds[node];
    if (kind === CODE_KINDS.Identifier) {
      const nameId = store.names[node];
      if (nameId < hookTextIds.length) {
        const mapped = hookTextIds[nameId];
        if (mapped >= 0) store.names[node] = mapped;
      }
      return node;
    }
    if (kind !== CODE_KINDS.Apply) return node;
    const nameId = store.names[node];
    if (store.counts[node] === 1 && (nameId === nTextId || nameId === svTextId)) {
      const literal = store.operands[store.firsts[node]];
      if (store.kinds[literal] === CODE_KINDS.String) {
        const units = codeUnitsId(store.names[literal]);
        return nameId === nTextId ? units : applyStatic1(TEXT_STR, units);
      }
    }
    if (nameId < hookTextIds.length) {
      const mapped = hookTextIds[nameId];
      if (mapped >= 0) store.names[node] = mapped;
    }
    return node;
  };
  const sequenceNodes: CodeNode[] = [];
  const sequenceEnds: number[] = [];
  const record = (node: CodeNode) => {
    const kind = store.kinds[node];
    if (kind === CODE_KINDS.Units || (kind === CODE_KINDS.Tuple && isStoredNumbers(store, node)))
      sequenceNodes.push(node);
    return node;
  };
  const foldHook = (node: CodeNode) => record(foldStoredNodeFast(node));
  const foldDefinition = (definition: CodeDefinition): CodeDefinition => {
    const code = definition.code;
    if (code === undefined) {
      const isHook = HOOKS.has(definition.name);
      const name = isHook ? `Program${definition.name}` : definition.name;
      const isHookName = isHook || (name.startsWith("Program") && HOOKS.has(name.slice(7)));
      const text = foldNames(
        (definition.text ?? "").replace(HOOK_NAMES, (hook) => `Program${hook}`),
      );
      if (!isHookName) {
        const key = `${definition.arity} ${rename(text).slice(name.length)}`;
        const first = firsts.get(key);
        if (first === undefined) firsts.set(key, name);
        else recordMergedText(name, first);
      }
      return { name, arity: definition.arity, text };
    }
    const defNameId = store.names[code];
    const hookMapped = defNameId < initialTextCount ? hookTextIds[defNameId] : -1;
    const isHook = hookMapped >= 0;
    const isHookName = hookMapped !== -1;
    const name = isHook ? `Program${definition.name}` : definition.name;
    if (isHook) store.names[code] = hookMapped;
    if (isHookName) {
      walker.walkReplace(code, foldHook);
      return { name, arity: definition.arity, code };
    }
    const start = shapes.length;
    shapes.beginShape();
    shapes.addHead(store, code);
    walker.walkFoldAndShape(
      code,
      hookTextIds,
      nTextId,
      svTextId,
      hasMerged ? mergedIds : undefined,
      shapes,
      sequenceNodes,
    );
    const hash = shapes.hash;
    const end = shapes.length;
    let slot = hash & shapeTableMask;
    let foundName: string | undefined;
    let foundNameId = -1;
    for (;;) {
      const entry = shapeTable[slot];
      if (entry === 0) break;
      const index = entry - 1;
      if (
        shapeHashes[index] === hash &&
        shapes.isSame(shapeStarts[index], shapeEnds[index], start, end)
      ) {
        foundName = shapeNames[index];
        foundNameId = shapeNameIds[index];
        break;
      }
      slot = (slot + 1) & shapeTableMask;
    }
    if (foundName !== undefined) {
      recordMergedId(store.names[code], foundNameId);
      shapes.length = start;
    } else {
      if (shapeCount * 2 >= shapeTableSize) {
        growShapeTable();
        slot = hash & shapeTableMask;
        while (shapeTable[slot] !== 0) slot = (slot + 1) & shapeTableMask;
      }
      const index = shapeCount++;
      shapeHashes[index] = hash;
      shapeStarts[index] = start;
      shapeEnds[index] = end;
      shapeNameIds[index] = store.names[code];
      shapeNames[index] = name;
      shapeTable[slot] = index + 1;
    }
    return { name, arity: definition.arity, code };
  };
  const folded: CodeDefinition[] = [];
  folded.length = definitions.length;
  sequenceEnds.length = definitions.length;
  for (let index = 0; index < definitions.length; index++) {
    folded[index] = foldDefinition(definitions[index]);
    sequenceEnds[index] = sequenceNodes.length;
  }
  const isDefinitionMerged = (definition: CodeDefinition) => {
    const code = definition.code;
    if (code !== undefined) {
      const id = store.names[code];
      return id < mergedIds.length && mergedIds[id] >= 0;
    }
    return textMerged !== undefined && textMerged.has(definition.name);
  };
  const unitsNames = createUnitsNames();
  const sequences: UnitsSequence[] = [];
  sequences.length = sequenceNodes.length;
  for (let index = 0; index < folded.length; index++) {
    if (isDefinitionMerged(folded[index])) continue;
    for (
      let position = index === 0 ? 0 : sequenceEnds[index - 1];
      position < sequenceEnds[index];
      position++
    ) {
      const node = sequenceNodes[position];
      const sequence = unitsNames.getSequence(
        store.kinds[node] === CODE_KINDS.Units
          ? store.getName(node)
          : Array.from({ length: store.counts[node] }, (_value, offset) =>
              store.getName(store.getOperand(node, offset)),
            ),
      );
      sequences[position] = sequence;
      sequence.uses++;
    }
  }
  const nameSequence = (node: CodeNode, sequence: UnitsSequence) => {
    if (store.kinds[node] === CODE_KINDS.Identifier) return;
    if (sequence.nameId === -1) {
      sequence.nameId = store.addUniqueTextId(unitsNames.getName(sequence));
    }
    store.kinds[node] = CODE_KINDS.Identifier;
    store.placements[node] = INLINE_PLACEMENT;
    store.names[node] = sequence.nameId;
    store.counts[node] = 0;
  };
  const renameIds = hasMerged ? mergedIds : undefined;
  if (isRowsMoved) store.moveRows();
  const kept: NamedDefinition[] = [];
  if (isRowsMoved) {
    let currentNames: string[] = [];
    let currentReads: string[] = [];
    const onExactTextId = (textId: number) => {
      const word = store.texts[textId];
      currentNames.push(word);
      currentReads.push(word);
    };
    const onExactWord = (word: string, isInString: boolean) => {
      currentNames.push(word);
      if (!isInString) currentReads.push(word);
    };
    for (let index = 0; index < folded.length; index++) {
      const definition = folded[index];
      if (isDefinitionMerged(definition)) continue;
      if (definition.code === undefined) {
        const renamedText = unitsNames.renameText(rename(definition.text ?? ""));
        kept.push(
          getTextWords({
            ...definition,
            text: renamedText,
          }),
        );
        continue;
      }
      const seqStart = index === 0 ? 0 : sequenceEnds[index - 1];
      const seqEnd = sequenceEnds[index];
      for (let position = seqStart; position < seqEnd; position++) {
        const sequence = sequences[position];
        if (!isInlined(sequence)) nameSequence(sequenceNodes[position], sequence);
      }
      const words = getStoredWords(store, definition);
      if (!store.textIds.has(definition.name)) {
        store.textIds.set(definition.name, store.names[definition.code]);
      }
      currentNames = words.names;
      currentReads = words.reads;
      walker.walkCollect(definition.code, undefined, onExactTextId, onExactWord, false, renameIds);
      kept.push(words);
    }
    const exactUnits = unitsNames.getDefinitions((name, code) => {
      const words = getStoredWords(store, { name, arity: 0, code });
      if (!store.textIds.has(name)) store.textIds.set(name, store.names[code]);
      currentNames = words.names;
      currentReads = words.reads;
      walker.walkCollect(code, undefined, onExactTextId, onExactWord);
      return words;
    });
    return [...exactUnits, ...kept];
  }
  const textCapacity = Math.max(256, store.texts.length * 2);
  let textFlags = new Uint8Array(textCapacity);
  for (let index = 0; index < folded.length; index++) {
    const definition = folded[index];
    if (!isDefinitionMerged(definition)) {
      const id =
        definition.code !== undefined
          ? store.names[definition.code]
          : store.getTextId(definition.name);
      if (id >= textFlags.length) {
        let nextLength = textFlags.length;
        while (nextLength <= id) nextLength *= 2;
        const nextFlags = new Uint8Array(nextLength);
        nextFlags.set(textFlags);
        textFlags = nextFlags;
      }
      textFlags[id] = 1;
    }
  }
  const seenReadEpoch = new Int32Array(textFlags.length);
  const ensureTextTables = (id: number) => {
    if (id < fastCollectCtx.textFlags.length) return;
    let nextLength = fastCollectCtx.textFlags.length;
    while (nextLength <= id) nextLength *= 2;
    const nextFlags = new Uint8Array(nextLength);
    nextFlags.set(fastCollectCtx.textFlags);
    fastCollectCtx.textFlags = nextFlags;
    const nextEpoch = new Int32Array(nextLength);
    nextEpoch.set(fastCollectCtx.seenReadEpoch);
    fastCollectCtx.seenReadEpoch = nextEpoch;
  };
  const seenGlobalStrings = new Set<string>();
  const collectedList = collectedNames?.list;
  const addCollectedText = (word: string) => {
    if (collectedList === undefined) return;
    const id = store.textIds.get(word);
    if (id !== undefined) {
      if (id >= fastCollectCtx.textFlags.length) ensureTextTables(id);
      if ((fastCollectCtx.textFlags[id] & 2) === 0) {
        fastCollectCtx.textFlags[id] |= 2;
        collectedList.push(word);
      }
      return;
    }
    if (!seenGlobalStrings.has(word)) {
      seenGlobalStrings.add(word);
      collectedList.push(word);
    }
  };
  if (collectedNames !== undefined) collectedNames.add = addCollectedText;
  const onFastWord = (word: string, isInString: boolean) => {
    const wordId = store.textIds.get(word);
    if (wordId !== undefined) {
      if (wordId >= fastCollectCtx.textFlags.length) ensureTextTables(wordId);
      const flags = fastCollectCtx.textFlags[wordId];
      if ((flags & 2) === 0) {
        fastCollectCtx.textFlags[wordId] = flags | 2;
        if (fastCollectCtx.currentNames !== undefined) fastCollectCtx.currentNames.push(word);
        if (collectedList !== undefined) collectedList.push(word);
      }
      if (
        !isInString &&
        (flags & 1) !== 0 &&
        fastCollectCtx.seenReadEpoch[wordId] !== fastCollectCtx.epoch
      ) {
        fastCollectCtx.seenReadEpoch[wordId] = fastCollectCtx.epoch;
        let readBuf = fastCollectCtx.readBuf;
        const readCount = fastCollectCtx.readCount;
        if (readCount === readBuf.length) readBuf = fastCollectCtx.growReadBuf();
        readBuf[readCount] = wordId;
        fastCollectCtx.readCount = readCount + 1;
      }
      return;
    }
    if (!seenGlobalStrings.has(word)) {
      seenGlobalStrings.add(word);
      if (fastCollectCtx.currentNames !== undefined) fastCollectCtx.currentNames.push(word);
      if (collectedList !== undefined) collectedList.push(word);
    }
  };
  const emptyNames: string[] = [];
  const emptyReads: string[] = [];
  let packedReadBuf = new Int32Array(Math.max(1024, folded.length * 4));
  const growReadBuf = () => {
    const next = new Int32Array(packedReadBuf.length * 2);
    next.set(packedReadBuf);
    packedReadBuf = next;
    fastCollectCtx.readBuf = next;
    return next;
  };
  const fastCollectCtx = {
    textFlags,
    seenReadEpoch,
    ensureTextTables,
    epoch: 0,
    currentNames: collectedList === undefined ? ([] as string[]) : undefined,
    readBuf: packedReadBuf,
    readCount: 0,
    growReadBuf,
    collectedList,
    seenGlobalStrings,
    onTextWord: onFastWord,
    renameIds,
    lengthUpperBound: -1,
  };
  for (let index = 0; index < folded.length; index++) {
    const definition = folded[index];
    if (isDefinitionMerged(definition)) continue;
    if (definition.code === undefined) {
      const renamedText = unitsNames.renameText(rename(definition.text ?? ""));
      fastCollectCtx.lengthUpperBound += 1 + renamedText.length;
      const textWords = getTextWords({ ...definition, text: renamedText });
      if (collectedList !== undefined) {
        for (let wordIndex = 0; wordIndex < textWords.names.length; wordIndex++) {
          addCollectedText(textWords.names[wordIndex]);
        }
      }
      kept.push(textWords);
      continue;
    }
    const seqStart = index === 0 ? 0 : sequenceEnds[index - 1];
    const seqEnd = sequenceEnds[index];
    for (let position = seqStart; position < seqEnd; position++) {
      const sequence = sequences[position];
      if (!isInlined(sequence)) {
        const seqNode = sequenceNodes[position];
        nameSequence(seqNode, sequence);
        const unitId = store.names[seqNode];
        ensureTextTables(unitId);
        fastCollectCtx.textFlags[unitId] |= 1;
      }
    }
    const readStart = fastCollectCtx.readCount;
    let words: NamedDefinition;
    if (collectedList !== undefined) {
      words = {
        definition,
        names: emptyNames,
        reads: emptyReads,
        readStart,
        readEnd: readStart,
      };
      fastCollectCtx.currentNames = undefined;
    } else {
      words = getStoredWords(store, definition);
      words.readStart = readStart;
      words.readEnd = readStart;
      fastCollectCtx.currentNames = words.names;
    }
    fastCollectCtx.epoch++;
    fastCollectCtx.renameIds = renameIds;
    walker.walkCollectFast(definition.code, fastCollectCtx);
    words.readEnd = fastCollectCtx.readCount;
    kept.push(words);
  }
  const unitsDefinitions = unitsNames.getDefinitions((name, code) => {
    const readStart = fastCollectCtx.readCount;
    const definition: CodeDefinition = { name, arity: 0, code };
    let words: NamedDefinition;
    if (collectedList !== undefined) {
      words = {
        definition,
        names: emptyNames,
        reads: emptyReads,
        readStart,
        readEnd: readStart,
      };
      fastCollectCtx.currentNames = undefined;
    } else {
      words = getStoredWords(store, definition);
      words.readStart = readStart;
      words.readEnd = readStart;
      fastCollectCtx.currentNames = words.names;
    }
    fastCollectCtx.epoch++;
    fastCollectCtx.renameIds = undefined;
    walker.walkCollectFast(code, fastCollectCtx);
    words.readEnd = fastCollectCtx.readCount;
    return words;
  });
  const finalReadBuf = fastCollectCtx.readBuf;
  for (let i = 0; i < unitsDefinitions.length; i++) unitsDefinitions[i].readIdsBuf = finalReadBuf;
  for (let i = 0; i < kept.length; i++) {
    if (kept[i].readStart !== undefined) kept[i].readIdsBuf = finalReadBuf;
  }
  if (collectedNames !== undefined) {
    collectedNames.lengthUpperBound = fastCollectCtx.lengthUpperBound;
  }
  return [...unitsDefinitions, ...kept];
};

const keepNode = (expression: Expression) => expression;

interface DefinitionBlock {
  sorted: CodeDefinition[];
  recursive: Set<string>;
}

const getDefinitionBlocks = (
  definitions: readonly NamedDefinition[],
  blockCount: number,
  fillRanks: (
    definitions: readonly NamedDefinition[],
    blocks: Int32Array,
    rankPositions: Int32Array,
  ) => void,
) => {
  const count = definitions.length;
  const store = getCodeStore();
  const textIds = store.textIds;
  const defIndexByTextId = new Int32Array(store.texts.length);
  defIndexByTextId.fill(-1);
  let fallbackIndexes: Map<string, number> | undefined;
  let minNameLength = Infinity;
  for (let index = 0; index < count; index++) {
    const definition = definitions[index].definition;
    const defName = definition.name;
    const textId =
      definition.code !== undefined ? store.names[definition.code] : textIds.get(defName);
    if (textId !== undefined && textId < defIndexByTextId.length) {
      defIndexByTextId[textId] = index;
    } else {
      fallbackIndexes ??= new Map();
      fallbackIndexes.set(defName, index);
    }
    if (defName.length < minNameLength) minNameLength = defName.length;
  }
  const readStarts = new Int32Array(count + 1);
  let reads = new Int32Array(Math.max(1024, count * 2));
  let readLength = 0;
  const pushRead = (value: number) => {
    if (readLength === reads.length) {
      const grown = new Int32Array(reads.length * 2);
      grown.set(reads);
      reads = grown;
    }
    reads[readLength++] = value;
  };
  const defIndexLength = defIndexByTextId.length;
  for (let index = 0; index < count; index++) {
    const item = definitions[index];
    const readIdsBuf = item.readIdsBuf;
    if (readIdsBuf !== undefined) {
      const rStart = item.readStart ?? 0;
      const rEnd = item.readEnd ?? rStart;
      for (let readIndex = rStart; readIndex < rEnd; readIndex++) {
        const textId = readIdsBuf[readIndex];
        if (textId < defIndexLength) {
          const read = defIndexByTextId[textId];
          if (read >= 0) pushRead(read);
        }
      }
    } else if (item.readTextIds !== undefined) {
      const readTextIds = item.readTextIds;
      for (let readIndex = 0; readIndex < readTextIds.length; readIndex++) {
        const textId = readTextIds[readIndex];
        if (textId < defIndexLength) {
          const read = defIndexByTextId[textId];
          if (read >= 0) pushRead(read);
        }
      }
    }
    const defReads = item.reads;
    if (defReads.length > 0) {
      for (let readIndex = 0; readIndex < defReads.length; readIndex++) {
        const name = defReads[readIndex];
        if (name.length < minNameLength) continue;
        const textId = textIds.get(name);
        if (textId !== undefined && textId < defIndexLength) {
          const read = defIndexByTextId[textId];
          if (read >= 0) pushRead(read);
        } else if (fallbackIndexes !== undefined) {
          const read = fallbackIndexes.get(name);
          if (read !== undefined) pushRead(read);
        }
      }
    }
    readStarts[index + 1] = readLength;
  }
  const blocks = new Int32Array(count);
  const rankPositions = new Int32Array(count);
  fillRanks(definitions, blocks, rankPositions);
  let pending = new Int32Array(Math.max(256, count));
  let pendingLength = 0;
  for (let index = 0; index < count; index++) {
    if (blocks[index] < blockCount && readStarts[index] < readStarts[index + 1]) {
      pending[pendingLength++] = index;
    }
  }
  while (pendingLength > 0) {
    const reader = pending[--pendingLength];
    const readerBlock = blocks[reader];
    const start = readStarts[reader];
    const end = readStarts[reader + 1];
    for (let position = start; position < end; position++) {
      const read = reads[position];
      if (blocks[read] > readerBlock) {
        blocks[read] = readerBlock;
        if (readStarts[read] < readStarts[read + 1]) {
          if (pendingLength === pending.length) {
            const grown = new Int32Array(pending.length * 2);
            grown.set(pending);
            pending = grown;
          }
          pending[pendingLength++] = read;
        }
      }
    }
  }
  const bucketCount = blockCount + 1;
  const bucketSizes = new Int32Array(bucketCount);
  const bucketLastRank = new Int32Array(bucketCount);
  const bucketNeedsSort = new Uint8Array(bucketCount);
  for (let index = 0; index < count; index++) {
    const blockIndex = blocks[index];
    const rank = rankPositions[index];
    if (bucketSizes[blockIndex] > 0 && rank < bucketLastRank[blockIndex]) {
      bucketNeedsSort[blockIndex] = 1;
    }
    bucketLastRank[blockIndex] = rank;
    bucketSizes[blockIndex]++;
  }
  const bucketStarts = new Int32Array(bucketCount + 1);
  for (let blockIndex = 0; blockIndex < bucketCount; blockIndex++) {
    bucketStarts[blockIndex + 1] = bucketStarts[blockIndex] + bucketSizes[blockIndex];
  }
  const bucketCursor = bucketStarts.slice(0, bucketCount);
  const roots = new Int32Array(count);
  for (let index = 0; index < count; index++) {
    const blockIndex = blocks[index];
    roots[bucketCursor[blockIndex]++] = index;
  }
  for (let blockIndex = 0; blockIndex < bucketCount; blockIndex++) {
    if (bucketNeedsSort[blockIndex] === 0) continue;
    const start = bucketStarts[blockIndex];
    const end = bucketStarts[blockIndex + 1];
    const slice = Array.from(roots.subarray(start, end));
    slice.sort((left, right) => rankPositions[left] - rankPositions[right] || left - right);
    for (let offset = 0; offset < slice.length; offset++) roots[start + offset] = slice[offset];
  }
  const result = Array.from({ length: blockCount + 1 }, (): DefinitionBlock => ({
    sorted: [],
    recursive: new Set(),
  }));
  const states = new Uint8Array(count);
  const stack = new Int32Array(count);
  const positions = new Int32Array(count);
  for (let rootIndex = 0; rootIndex < count; rootIndex++) {
    const root = roots[rootIndex];
    if (states[root] !== 0) continue;
    const block = result[blocks[root]];
    const sorted = block.sorted;
    const rootBlock = blocks[root];
    if (readStarts[root] === readStarts[root + 1]) {
      states[root] = 2;
      sorted.push(definitions[root].definition);
      continue;
    }
    let sp = 1;
    states[root] = 1;
    stack[0] = root;
    positions[0] = readStarts[root];
    while (sp > 0) {
      const top = sp - 1;
      const node = stack[top];
      const position = positions[top];
      if (position === readStarts[node + 1]) {
        sp = top;
        states[node] = 2;
        sorted.push(definitions[node].definition);
        continue;
      }
      positions[top] = position + 1;
      const read = reads[position];
      if (blocks[read] !== rootBlock) continue;
      const readState = states[read];
      if (readState === 1) {
        block.recursive.add(definitions[read].definition.name);
        continue;
      }
      if (readState !== 0) continue;
      if (readStarts[read] === readStarts[read + 1]) {
        states[read] = 2;
        sorted.push(definitions[read].definition);
        continue;
      }
      states[read] = 1;
      stack[sp] = read;
      positions[sp] = readStarts[read];
      sp++;
    }
  }
  return result;
};

const createParseProgram = (
  fileName: string,
  isModule: boolean,
  getSourceFile: (languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions) => ts.SourceFile,
) =>
  ts.createProgram({
    rootNames: [fileName],
    options: {
      allowJs: true,
      noLib: true,
      noResolve: true,
      types: [],
      target: ts.ScriptTarget.ESNext,
      module: isModule ? ts.ModuleKind.ESNext : ts.ModuleKind.Preserve,
      moduleDetection: isModule ? ts.ModuleDetectionKind.Force : ts.ModuleDetectionKind.Legacy,
      alwaysStrict: false,
      ignoreDeprecations: "6.0",
      allowNonTsExtensions: true,
    },
    host: {
      jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
      getSourceFile: (name, languageVersion) =>
        name === fileName ? getSourceFile(languageVersion) : undefined,
      fileExists: (name) => name === fileName,
      readFile: () => undefined,
      getDefaultLibFileName: () => "lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "/",
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    },
  });

const getErrors = (diagnostics: readonly ts.Diagnostic[]) =>
  diagnostics.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);

const canFastParseJsScript = (code: string, fileName: string): boolean => {
  const host = globalThis.process;
  const vm = host?.getBuiltinModule?.("node:vm");
  if (vm === undefined || host.versions.bun !== undefined) return false;
  try {
    new vm.Script(code, { filename: fileName });
    return true;
  } catch {
    return false;
  }
};

const getParsed = (code: string, fileName: string, isModule: boolean) => {
  const run = isModule ? getRunSourceFile(fileName, code) : undefined;
  if (run !== undefined) {
    return {
      sourceFile: run.file,
      errors: getErrors(run.errors),
    };
  }
  const isJavaScript = !/\.[cm]?tsx?$/.test(fileName);
  if (isJavaScript && !isModule) {
    const sourceFile = ts.createSourceFile(
      fileName,
      code,
      {
        languageVersion: ts.ScriptTarget.ESNext,
        impliedNodeFormat: ts.ModuleKind.CommonJS,
        jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
      },
      true,
      ts.ScriptKind.JS,
    );
    const parseDiagnostics = (sourceFile as { parseDiagnostics?: readonly ts.Diagnostic[] })
      .parseDiagnostics;
    if (
      parseDiagnostics !== undefined &&
      parseDiagnostics.length === 0 &&
      canFastParseJsScript(code, fileName)
    ) {
      markVmAcceptedScript(sourceFile);
      return { sourceFile, errors: [] };
    }
    const program = createParseProgram(fileName, false, () => sourceFile);
    return {
      sourceFile,
      errors: getErrors(program.getSyntacticDiagnostics(sourceFile)),
    };
  }
  const program = createParseProgram(fileName, isModule, (languageVersion) => {
    const parseOptions: ts.CreateSourceFileOptions =
      typeof languageVersion === "object"
        ? {
            ...languageVersion,
            impliedNodeFormat: isModule ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
            jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
          }
        : {
            languageVersion,
            impliedNodeFormat: isModule ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
            jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
          };
    return ts.createSourceFile(
      fileName,
      code,
      parseOptions,
      true,
      isJavaScript ? ts.ScriptKind.JS : undefined,
    );
  });
  const sourceFile = program.getSourceFile(fileName);
  if (sourceFile === undefined) throw new TlaTypeScriptError(`Can't read ${fileName}`);
  return {
    sourceFile,
    errors: getErrors(program.getSyntacticDiagnostics(sourceFile)),
  };
};

const readScript = (text: string, fileName: string) => {
  const parsed = getParsed(text, fileName, false);
  return parsed.errors.length === 0 && !isMisread(parsed.sourceFile)
    ? parsed.sourceFile
    : readJavaScript(parsed, true, (inner) => getParsed(inner, fileName, false));
};

interface EvalContext {
  head: string;
  tail: string;
}

const getEvalContext = (key: EvalKey): EvalContext | undefined => {
  const member = key.hasSuperCall
    ? { head: "constructor() {\n", tail: "\n}" }
    : key.hasSuperProperty
      ? { head: "m() {\n", tail: "\n}" }
      : key.isInFunction
        ? { head: "m() { (function () {\n", tail: "\n}) }" }
        : undefined;
  if (member === undefined) return undefined;
  if (key.hasSuperCall || key.privateNames.length > 0) {
    return {
      head: `(class${key.hasSuperCall ? " extends Object" : ""} { ${key.privateNames.map((name) => `${name}; `).join("")}${member.head}`,
      tail: `${member.tail} })`,
    };
  }
  const strict = key.isStrict ? '"use strict";\n' : "";
  return key.hasSuperProperty
    ? { head: `${strict}({ m() {\n`, tail: "\n} })" }
    : { head: `${strict}(function () {\n`, tail: "\n})" };
};

const hasOuterReturn = (node: ts.Node): boolean =>
  isReturnStatement(node) ||
  (!isFunctionLike(node) && !isClassLike(node) && (forEachChild(node, hasOuterReturn) ?? false));

const findContextBody = (node: ts.Node, start: number, end: number): ts.Node | undefined =>
  isBlock(node) && node.getStart() === start && node.end === end
    ? node
    : forEachChild(node, (child) => findContextBody(child, start, end));

const getEvalBody = (source: string) => (source.startsWith("#!") ? `//${source.slice(2)}` : source);

// V8 parses a direct eval with the new.target, super and private names of its caller's scope.
const parseEvalSource = (key: EvalKey): EvalParse => {
  const source = getEvalBody(key.source);
  const context = getEvalContext(key);
  if (
    context === undefined
      ? isScriptRejected(key.isStrict ? `"use strict";\n${source}` : key.source)
      : isScriptRejected(`${context.head}${source}${context.tail}`)
  ) {
    return { kind: "rejected" };
  }
  const sourceFile = readScript(key.source, "eval.js");
  if (context === undefined) {
    return sourceFile === undefined ? { kind: "unknown" } : { kind: "parsed", sourceFile };
  }
  const contextFile = readScript(
    `${context.head}${getEvalBody(sourceFile?.text ?? key.source)}${context.tail}`,
    "eval.js",
  );
  if (
    contextFile !== undefined &&
    findContextBody(
      contextFile,
      context.head.length - 2,
      context.head.length + key.source.length + 2,
    ) === undefined
  ) {
    return { kind: "rejected" };
  }
  if (sourceFile === undefined || contextFile === undefined) return { kind: "unknown" };
  return hasOuterReturn(sourceFile) ||
    sourceFile.statements.some(
      (statement) => isVariableStatement(statement) && isUsing(statement.declarationList),
    )
    ? { kind: "rejected" }
    : { kind: "parsed", sourceFile };
};

const parseAgentSource = (source: string): EvalParse => {
  if (isScriptRejected(source)) return { kind: "rejected" };
  const sourceFile = readScript(source, "agent.js");
  return sourceFile === undefined ? { kind: "unknown" } : { kind: "parsed", sourceFile };
};

const FUNCTION_PREFIXES = {
  normal: "function",
  generator: "function*",
  async: "async function",
  asyncGenerator: "async function*",
};

const parseFunctionSource = (key: FunctionKey): FunctionParse => {
  const head = `(${FUNCTION_PREFIXES[key.kind]} anonymous(${key.params}\n) `;
  const text = `${head}{\n${key.body}\n})`;
  if (isScriptRejected(text)) return { kind: "rejected" };
  const sourceFile = readScript(text, "function.js");
  if (sourceFile === undefined) return { kind: "unknown" };
  const statement = sourceFile.statements[0];
  const expression =
    sourceFile.statements.length === 1 &&
    isExpressionStatement(statement) &&
    isParenthesizedExpression(statement.expression)
      ? statement.expression.expression
      : undefined;
  // V8 rejects parameters or a body that ends the function early, as each must parse alone.
  return expression !== undefined &&
    isFunctionExpression(expression) &&
    expression.body.getStart() === head.length &&
    expression.end === text.length - 1
    ? { kind: "parsed", node: expression }
    : { kind: "rejected" };
};

const parseCode = (code: string, fileName: string, isModule: boolean, isImported: boolean) => {
  const parsed = getParsed(code, fileName, isModule);
  const error = parsed.errors.at(0);
  const isJavaScript = !/\.[cm]?tsx?$/.test(fileName);
  const isRead =
    isJavaScript && (error !== undefined || (!isModule && isMisread(parsed.sourceFile)));
  if (!isRead) {
    if (error === undefined) return { sourceFile: parsed.sourceFile, isRespelled: false };
    throw new TlaTypeScriptError(
      ts.flattenDiagnosticMessageText(error.messageText, "\n"),
      parsed.sourceFile,
      error.start,
    );
  }
  const read = readJavaScript(parsed, !isModule, (text) => getParsed(text, fileName, isModule));
  const isRejected =
    (read !== undefined || isImported || error === undefined) &&
    hasEarlyError(
      ts.createSourceFile(
        fileName,
        code,
        {
          languageVersion: ts.ScriptTarget.ESNext,
          impliedNodeFormat: isModule ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
        },
        true,
        ts.ScriptKind.JS,
      ),
      undefined,
    );
  if (read !== undefined && !isRejected) return { sourceFile: read, isRespelled: true };
  // Node rejects it, and the file's load reports the SyntaxError.
  if (isRejected && (isImported || error === undefined)) {
    return { sourceFile: parsed.sourceFile, isRespelled: false };
  }
  throw new TlaTypeScriptError(
    error === undefined
      ? `tla-ts can't read ${fileName}`
      : ts.flattenDiagnosticMessageText(error.messageText, "\n"),
    parsed.sourceFile,
    error?.start,
  );
};

interface TranspileOptions {
  wrapper?: string[];
  isImported?: boolean;
  isStripped?: boolean;
}

const transpile = (
  source: string,
  fileName: string,
  isModule: boolean,
  options: TranspileOptions = {},
) => {
  const wrapper = options.wrapper ?? ["", ""];
  const isTypeScript = /\.[cm]?ts$/.test(fileName);
  const parsed = parseCode(
    isTypeScript ? source : `${wrapper[0]}${source}${wrapper[1]}`,
    fileName,
    isModule,
    options.isImported ?? false,
  );
  return {
    code: `${wrapper[0]}${isTypeScript && options.isStripped !== true ? stripTypes(parsed.sourceFile) : source}${wrapper[1]}`,
    sourceFile: parsed.sourceFile,
    isRespelled: parsed.isRespelled,
  };
};

interface ParsedNames {
  paths: Map<string, string>;
  wrapped: Map<string, number>;
}

const record = (
  sourceFile: ts.SourceFile,
  path: string,
  names: ParsedNames,
  wrapper?: readonly string[],
) => {
  names.paths.set(sourceFile.fileName, path);
  if (wrapper !== undefined) names.wrapped.set(sourceFile.fileName, wrapper[0].length);
  return sourceFile;
};

const findLineBrokenLets = (root: ts.Node): number[] => {
  const sourceFile = root.getSourceFile();
  if (!WITH_STATEMENT_CANDIDATE.test(sourceFile.text)) return [];
  const found: number[] = [];
  const visit = (node: ts.Node): void => {
    if (
      isVariableStatement(node) &&
      isWithStatement(node.parent) &&
      (node.declarationList.flags & NF.Let) !== 0
    ) {
      const name = node.declarationList.declarations.at(0)?.name;
      if (name !== undefined && !isArrayBindingPattern(name)) {
        const start = node.declarationList.getStart(sourceFile) + "let".length;
        if (sourceFile.text.slice(start, name.getStart(sourceFile)).includes("\n")) {
          found.push(start);
        }
      }
    }
    forEachChild(node, visit);
  };
  visit(root);
  return found;
};

const parse = (
  code: string,
  fileName: string,
  isModule: boolean,
  isRespelled = false,
): ts.SourceFile => {
  const name = fileName.replace(/\.[cm]?tsx?$/, ".js");
  const options: ts.CreateSourceFileOptions = {
    languageVersion: ts.ScriptTarget.ESNext,
    impliedNodeFormat: isModule ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
    // The code runs as Node runs it, which reads no JSDoc.
    jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
  };
  const create = (text: string) => ts.createSourceFile(name, text, options, true, ts.ScriptKind.JS);
  const read = (text: string) => {
    if (!isRespelled) return create(text);
    const getRead = (respelled: string) => {
      const created = create(respelled);
      return {
        sourceFile: created,
        errors: getErrors(
          createParseProgram(name, isModule, () => created).getSyntacticDiagnostics(created),
        ),
      };
    };
    const sourceFile = readJavaScript(getRead(text), !isModule, getRead);
    if (sourceFile === undefined) throw new TlaTypeScriptError(`tla-ts can't read ${fileName}`);
    return sourceFile;
  };
  const sourceFile = read(code);
  const lets = findLineBrokenLets(sourceFile);
  if (lets.length > 0) {
    return parse(
      lets.reduceRight(
        (text, end) =>
          `${text.slice(0, end)};${text.slice(/[ \t]/.test(text[end]) ? end + 1 : end)}`,
        code,
      ),
      fileName,
      isModule,
      isRespelled,
    );
  }
  return !isModule || isExternalModule(sourceFile) ? sourceFile : read(`${code}\nexport {};\n`);
};

const getOutcome = <Result>(run: () => Result): { value: Result } | { error: unknown } => {
  try {
    return { value: run() };
  } catch (error) {
    return { error };
  }
};

const hasEarlyError = (
  sourceFile: ts.SourceFile,
  nodeParse: ReturnType<typeof getNodeParses>[number],
) => {
  try {
    rejectEarlyErrors(sourceFile, nodeParse);
    return false;
  } catch (error) {
    if (error instanceof TlaTypeScriptError && / SyntaxError: /.test(error.message)) return true;
    throw error;
  }
};

const isImportCall = (node: ts.Node): node is ts.CallExpression =>
  isCallExpression(node) && node.expression.kind === SK.ImportKeyword;

const getBuiltinModuleIds = (sourceFile: ts.SourceFile) => {
  const ids: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      isCallExpression(node) &&
      isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "getBuiltinModule" &&
      node.arguments.length > 0 &&
      isStringLiteralLike(node.arguments[0])
    ) {
      ids.push(node.arguments[0].text);
    }
    forEachChild(node, visit);
  };
  if (sourceFile.text.includes("getBuiltinModule")) visit(sourceFile);
  return ids;
};

const EVENT_TARGET_GLOBALS = new Set(["EventTarget", "Event", "CustomEvent"]);

const isNamingEventTarget = (sourceFile: ts.SourceFile) => {
  const visit = (node: ts.Node): boolean =>
    (isIdentifier(node) && EVENT_TARGET_GLOBALS.has(node.text)) ||
    (forEachChild(node, visit) ?? false);
  return /\b(?:EventTarget|Event|CustomEvent)\b/.test(sourceFile.text) && visit(sourceFile);
};

const getBuiltinModuleFile = (id: string) =>
  `${id.startsWith("node:") ? id : `node:${id}`}:commonjs`;

const isOnlyImportCalled = (sourceFile: ts.SourceFile, specifier: string) => {
  const isRequested = (node: ts.Node): boolean =>
    ((isImportDeclaration(node) || isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      isStringLiteralLike(node.moduleSpecifier) &&
      node.moduleSpecifier.text === specifier) ||
    (isCallExpression(node) &&
      isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.some(
        (argument) => isStringLiteralLike(argument) && argument.text === specifier,
      )) ||
    (forEachChild(node, isRequested) ?? false);
  return !isRequested(sourceFile);
};

interface Linking {
  failure: ResolutionFailure | "linked" | "unknown";
  loaded: readonly ProgramFile[];
}

const getLinking = (
  files: readonly ProgramFile[],
  system: ProgramSystem,
  realm: HostRealm,
): Linking => {
  const loaded: ProgramFile[] = [];
  if (files.every((file) => (file.failures?.size ?? 0) === 0 && file.warning === undefined)) {
    return { failure: "linked", loaded };
  }
  const visited = new Set<number>();
  const visit = (number: number): ResolutionFailure | "linked" | "unknown" => {
    const file = files[number - 1];
    visited.add(number);
    loaded.push(file);
    if (/\/node_modules\/.*\.[cm]?ts$|\.[jt]sx$/.test(file.path)) return "unknown";
    if (file.warning?.kind === "commonjs") return "unknown";
    if (file.kind !== "module") return "linked";
    if (file.ensureSourceFile !== undefined) {
      file.sourceFile = file.ensureSourceFile();
      file.ensureSourceFile = undefined;
    }
    const statements = file.sourceFile.statements.filter(
      (statement) => isImportDeclaration(statement) || isExportDeclaration(statement),
    );
    for (const statement of statements) {
      const specifier =
        statement.moduleSpecifier !== undefined && isStringLiteral(statement.moduleSpecifier)
          ? statement.moduleSpecifier.text
          : undefined;
      if (specifier === undefined) continue;
      const failure = file.failures?.get(specifier);
      if (failure !== undefined) return failure;
      if (isImportDeclaration(statement) && statement.importClause?.phaseModifier !== undefined) {
        return "unknown";
      }
      const target = file.targets.get(specifier) ?? 0;
      if (target === 0 && isBuiltinModule(realm, specifier)) continue;
      const child: ProgramFile | undefined = files[target - 1];
      const elements = statement.attributes?.elements ?? [];
      const isJsonType =
        elements.length === 1 &&
        elements[0].name.text === "type" &&
        isStringLiteral(elements[0].value) &&
        elements[0].value.text === "json";
      if (
        child?.isRejected === true &&
        child.kind === "module" &&
        elements.length === 0 &&
        /\.m?js$/.test(child.path) &&
        !isTypelessModule(child.path, system)
      ) {
        const error = getModuleSyntaxError(child.path, system.readFile(child.path) ?? "");
        return error?.arrow === undefined
          ? "unknown"
          : {
              name: "SyntaxError",
              code: "",
              message: error.message,
              url: undefined,
              stderr: `${process.getBuiltinModule("node:url").pathToFileURL(child.path).href}:${error.line}\n${error.arrow}\n\nSyntaxError: ${error.message}`,
            };
      }
      if (
        child === undefined ||
        child.isRejected === true ||
        (child.kind === "json") !== isJsonType ||
        (elements.length > 0 && !isJsonType) ||
        (child.kind === "json" && child.json === undefined)
      ) {
        return "unknown";
      }
      const found = visited.has(target) ? "linked" : visit(target);
      if (found !== "linked") return found;
    }
    return "linked";
  };
  return { failure: visit(1), loaded };
};

// Node warns once per package.json where it first loads one of its modules, not where a sync link fails.
const getTypelessModules = (linking: Linking, isLinkedSync: boolean) => {
  const placed = new Map<string, TypelessModule>();
  const isPlaced =
    linking.failure === "linked" ||
    (!isLinkedSync && typeof linking.failure === "object" && linking.failure.stderr !== undefined);
  for (const file of isPlaced ? linking.loaded : []) {
    if (file.warning?.kind === "typeless" && !placed.has(file.warning.manifest)) {
      placed.set(file.warning.manifest, { path: file.path, manifest: file.warning.manifest });
    }
  }
  return placed;
};

interface SpecifierEntry {
  specifier: string;
  literal: ts.StringLiteralLike;
  requireCall: ts.CallExpression | undefined;
}

const SPECIFIER_CALL_PATTERN =
  /\b(?:require|import)\b|\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})[A-Za-z0-9_$\\]*\s*\(/g;
const IMPORT_WORD_PATTERN = /\bimport\b/g;

const findMatchPositions = (text: string, pattern: RegExp): number[] => {
  pattern.lastIndex = 0;
  const positions: number[] = [];
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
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

const collectSpecifierEntries = (
  sourceFile: ts.SourceFile,
  kind: ProgramFile["kind"],
): { map: Map<string, ts.StringLiteralLike>; entries: SpecifierEntry[] } => {
  const map = new Map<string, ts.StringLiteralLike>();
  const entries: SpecifierEntry[] = [];
  const text = sourceFile.text;
  const hasImportText = text.includes("import");
  if (kind === "module") {
    if (!hasImportText && !text.includes("export")) return { map, entries };
    if (!/\bimport\s*\(/.test(text)) {
      const statements = sourceFile.statements;
      for (let index = 0; index < statements.length; index++) {
        const statement = statements[index];
        if (isImportDeclaration(statement) || isExportDeclaration(statement)) {
          const literal = statement.moduleSpecifier;
          if (literal !== undefined && isStringLiteralLike(literal)) {
            map.set(literal.text, literal);
            entries.push({ specifier: literal.text, literal, requireCall: undefined });
          }
        }
      }
      return { map, entries };
    }
  } else if (kind === "commonjs") {
    if (!text.includes("require") && !hasImportText && !text.includes("\\u")) {
      return { map, entries };
    }
  } else if (!hasImportText) {
    return { map, entries };
  }
  const isModuleKind = kind === "module";
  const isCommonJsKind = kind === "commonjs";
  const callPositions = findMatchPositions(
    text,
    isCommonJsKind ? SPECIFIER_CALL_PATTERN : IMPORT_WORD_PATTERN,
  );
  const visit = (node: ts.Node): void => {
    const nodeKind = node.kind;
    if (nodeKind <= SK.LastToken) return;
    if (node.pos >= 0 && !hasPositionInRange(callPositions, node.pos, node.end)) return;
    let literal: ts.Expression | undefined;
    let requireCall: ts.CallExpression | undefined;
    if (isCallExpression(node)) {
      if (hasImportText && node.expression.kind === SK.ImportKeyword) {
        literal = node.arguments[0];
      } else if (
        isCommonJsKind &&
        node.arguments.length === 1 &&
        isIdentifier(node.expression) &&
        node.expression.text === "require"
      ) {
        literal = node.arguments[0];
        requireCall = node;
      }
    }
    if (literal !== undefined && isStringLiteralLike(literal)) {
      map.set(literal.text, literal);
      entries.push({ specifier: literal.text, literal, requireCall });
    }
    forEachChild(node, visit);
  };
  if (isModuleKind) {
    const statements = sourceFile.statements;
    for (let index = 0; index < statements.length; index++) {
      const statement = statements[index];
      if (isImportDeclaration(statement) || isExportDeclaration(statement)) {
        const literal = statement.moduleSpecifier;
        if (literal !== undefined && isStringLiteralLike(literal)) {
          map.set(literal.text, literal);
          entries.push({ specifier: literal.text, literal, requireCall: undefined });
        }
      } else if (callPositions.length > 0) {
        visit(statement);
      }
    }
  } else if (callPositions.length > 0) {
    visit(sourceFile);
  }
  return { map, entries };
};

const getSpecifiers = (
  sourceFile: ts.SourceFile,
  kind: ProgramFile["kind"],
  isSkipped = (_call: ts.CallExpression) => false,
) => {
  const collected = collectSpecifierEntries(sourceFile, kind);
  const specifiers = new Map<string, ts.StringLiteralLike>();
  const entries = collected.entries;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.requireCall !== undefined && isSkipped(entry.requireCall)) continue;
    specifiers.set(entry.specifier, entry.literal);
  }
  return specifiers;
};

const isConditional = (node: ts.Node) =>
  isFunctionLike(node) ||
  isClassLike(node) ||
  isIfStatement(node) ||
  isConditionalExpression(node) ||
  isSwitchStatement(node) ||
  isIterationStatement(node, false) ||
  isTryStatement(node) ||
  isOptionalChain(node) ||
  (isBinaryExpression(node) &&
    [
      SK.AmpersandAmpersandToken,
      SK.BarBarToken,
      SK.QuestionQuestionToken,
      SK.AmpersandAmpersandEqualsToken,
      SK.BarBarEqualsToken,
      SK.QuestionQuestionEqualsToken,
    ].includes(node.operatorToken.kind));

// The function that Node wraps a CommonJS module's code in, as its loader writes it.
const WRAPPER = ["(function (exports, require, module, __filename, __dirname) { ", "\n});"];

const STRICT_WRAPPER = ['"use strict"; ', ""];

const atSourceLocations = <Result>(
  fileName: string,
  system: ProgramSystem,
  compile: (names: ParsedNames) => Result,
): Result => {
  const names: ParsedNames = { paths: new Map(), wrapped: new Map() };
  try {
    return compile(names);
  } catch (error) {
    const found =
      error instanceof TlaTypeScriptError &&
      !(error instanceof TlaStrippingError) &&
      !(error instanceof TlaLinkError)
        ? /^(.+?):(\d+):(\d+) ([^]*)$/.exec(error.message)
        : null;
    if (found === null) throw error;
    const path = names.paths.get(found[1]) ?? found[1];
    const isEntry = system.fileExists(fileName) && path === system.resolvePath(fileName);
    // A place in the wrapper, as the start of a line that V8 names alone, is the line's start.
    const column =
      Number(found[2]) === 1
        ? Math.max(1, Number(found[3]) - (names.wrapped.get(found[1]) ?? 0))
        : Number(found[3]);
    throw new TlaTypeScriptError(`${isEntry ? fileName : path}:${found[2]}:${column} ${found[4]}`);
  }
};

// Whether JSON.parse reads a text, as Node's does where it loads a JSON file.
const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return false;
  }
};

const getWrapperNames = (names: ReadonlySet<string>) => [
  ...names,
  ...["default", "module.exports"].filter((name) => !names.has(name)),
];

const LIST_FORMAT = new Intl.ListFormat("en");

const PROCESS_EXPORTS = [
  "arch",
  "argv",
  "cwd",
  "env",
  "execPath",
  "exitCode",
  "getBuiltinModule",
  "hrtime",
  "platform",
  "stderr",
  "stdin",
  "stdout",
  "version",
  "versions",
];

const CHARACTER_CODES = new Map([
  ["CHAR_UPPERCASE_A", 65],
  ["CHAR_LOWERCASE_A", 97],
  ["CHAR_UPPERCASE_Z", 90],
  ["CHAR_LOWERCASE_Z", 122],
  ["CHAR_DOT", 46],
  ["CHAR_FORWARD_SLASH", 47],
  ["CHAR_BACKWARD_SLASH", 92],
  ["CHAR_COLON", 58],
  ["CHAR_QUESTION_MARK", 63],
]);

const PRIMORDIAL_OWNERS = [
  "Array",
  "Boolean",
  "Error",
  "Function",
  "Number",
  "Object",
  "Promise",
  "Reflect",
  "RegExp",
  "String",
  "Symbol",
];

const getDestructured = (source: string, from: string) =>
  [...(new RegExp(`const \\{([^}]*)\\} = ${from};`).exec(source)?.[1] ?? "").matchAll(/\w+/g)].map(
    (match) => match[0],
  );

// Node's primordials: a global, an uncurried method of its prototype, or a static member, bound for Promise.
const getPrimordial = (name: string) => {
  if (name === "AsyncIteratorPrototype") {
    return `${name}: Reflect.getPrototypeOf(Reflect.getPrototypeOf(async function* () {}).prototype)`;
  }
  if (name === "ErrorCaptureStackTrace") return `${name}: leave`;
  const iterated = /^(Map|Set)IteratorPrototypeNext$/.exec(name);
  if (iterated !== null) {
    return `${name}: uncurryThis(Reflect.getPrototypeOf(new ${iterated[1]}()[Symbol.iterator]()).next)`;
  }
  const owner = PRIMORDIAL_OWNERS.find((inner) => name.startsWith(inner));
  if (owner === undefined) return undefined;
  if (name === owner) return `${name}: ${owner}`;
  const isPrototype = name.startsWith(`${owner}Prototype`);
  const member = name.slice(owner.length + (isPrototype ? "Prototype".length : 0));
  const key = /^[A-Z_]+$/.test(member) ? member : member.charAt(0).toLowerCase() + member.slice(1);
  const holder: unknown = Reflect.get(globalThis, owner);
  const symbolKey = key.startsWith("symbol") ? key.charAt(6).toLowerCase() + key.slice(7) : "";
  const symbol: unknown = Reflect.get(Symbol, symbolKey);
  if (
    isPrototype &&
    typeof symbol === "symbol" &&
    typeof Reflect.get(Object(Reflect.get(Object(holder), "prototype")), symbol) === "function"
  ) {
    return `${name}: uncurryThis(${owner}.prototype[Symbol.${symbolKey}])`;
  }
  const value: unknown = Reflect.get(
    Object(isPrototype ? Reflect.get(Object(holder), "prototype") : holder),
    key,
  );
  if (isPrototype) {
    return typeof value === "function"
      ? `${name}: uncurryThis(${owner}.prototype.${key})`
      : undefined;
  }
  if (typeof value === "function") {
    return owner === "Promise"
      ? `${name}: ${owner}.${key}.bind(${owner})`
      : `${name}: ${owner}.${key}`;
  }
  return typeof value === "number" || typeof value === "symbol"
    ? `${name}: ${owner}.${key}`
    : undefined;
};

const getNodeSource = (id: string, system: ProgramSystem) => {
  const binding: unknown = system.isHost ? Reflect.get(process, "binding") : undefined;
  const source: unknown =
    typeof binding === "function"
      ? Reflect.get(Object(Reflect.apply(binding, process, ["natives"])), id)
      : undefined;
  return typeof source === "string" && process.platform !== "win32" ? source : undefined;
};

const VALIDATORS = `{
    validateBoolean: (value) => { if (typeof value !== "boolean") stop(); },
    validateFunction: (value) => { if (typeof value !== "function") stop(); },
    validateString: (value) => { if (typeof value !== "string") stop(); },
    kValidateObjectAllowObjects: 6,
    validateObject: (value, name, options = 0) => {
      if (options === 0 ? value === null || typeof value !== "object" || Array.isArray(value)
          : ((options & 1) === 0 && value === null) || ((options & 2) === 0 && Array.isArray(value)) ||
            (typeof value !== "object" && ((options & 4) === 0 || typeof value !== "function"))) stop();
    },
    validateNumber: (value, name, min = undefined, max) => {
      if (typeof value !== "number") stop();
      if ((min != null && value < min) || (max != null && value > max) || ((min != null || max != null) && Number.isNaN(value))) stop();
    },
    validateInteger: (value, name, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER) => {
      if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) stop();
    },
    validateAbortSignal: (signal) => {
      if (signal !== undefined && (signal === null || typeof signal !== "object" || !("aborted" in signal))) stop();
    },
  }`;

// Node's own lib/<id>.js, which runs on the primordials and the internal modules it requires.
const getLibraryFacade = (id: string, source: string, internal: string) => {
  const primordials = getDestructured(source, "primordials").map(getPrimordial);
  if (primordials.some((primordial) => primordial === undefined)) return undefined;
  const names = Object.keys(Object(process.getBuiltinModule(`node:${id}`)));
  return {
    kind: "commonjs" as const,
    names,
    isComplete: true,
    text: `"use strict";
const uncurryThis = Function.prototype.bind.bind(Function.prototype.call);
function stop() { process.getBuiltinModule("tla-ts:stop"); }
function leave() { process.getBuiltinModule("tla-ts:leave"); }
const primordials = { ${primordials.join(", ")} };
const internal = {
${internal}
};
module.exports = ((require, module) => {
${source}
return module.exports;
})((name) => (Object.hasOwn(internal, name) ? internal[name] : leave()), { exports: {} });
0 && (${names.map((name) => `exports.${name} = 0`).join(", ")});
`,
  };
};

const getPathFacade = (system: ProgramSystem) => {
  const source = getNodeSource("path", system);
  if (source === undefined) return undefined;
  const constants = getDestructured(source, "require\\('internal/constants'\\)");
  const requires = [...source.matchAll(/require\('([^']+)'\)/g)].map((match) => match[1]);
  if (
    constants.some((name) => !CHARACTER_CODES.has(name)) ||
    requires.some(
      (name) =>
        ![
          "internal/constants",
          "internal/errors",
          "internal/validators",
          "internal/util",
          "internal/fs/glob",
        ].includes(name),
    )
  ) {
    return undefined;
  }
  return getLibraryFacade(
    "path",
    source,
    `  "internal/constants": { ${constants.map((name) => `${name}: ${CHARACTER_CODES.get(name)}`).join(", ")} },
  "internal/errors": { codes: { ERR_INVALID_ARG_TYPE: stop } },
  "internal/validators": ${VALIDATORS},
  "internal/util": { isWindows: false, getLazy: () => stop },`,
  );
};

const EVENT_TARGET_MODULE = "node:internal/event_target";

const EVENT_TARGET_ID = "tla-ts:event_target";

const EVENTS_INTERNALS = `  "internal/util": {
    kEmptyObject: Object.freeze({ __proto__: null }),
    spliceOne: (list, index) => {
      for (; index + 1 < list.length; index++) list[index] = list[index + 1];
      list.pop();
    },
  },
  "internal/util/inspect": { inspect: stop, identicalSequenceRange: stop },
  "internal/errors": {
    AbortError: leave,
    codes: { ERR_INVALID_ARG_TYPE: stop, ERR_UNHANDLED_ERROR: stop },
    genericNodeError: stop,
    kEnhanceStackBeforeInspector: Symbol("kEnhanceStackBeforeInspector"),
  },
  "internal/validators": ${VALIDATORS},
  "internal/events/abort_listener": { addAbortListener: leave },
  get "internal/event_target"() {
    return process.getBuiltinModule(${JSON.stringify(EVENT_TARGET_ID)}) ?? {
      isEventTarget: (obj) => obj?.constructor?.[Symbol.for("nodejs.event_target")],
      kEvents: Symbol("kEvents"),
      kResistStopPropagation: Symbol("kResistStopPropagation"),
    };
  },
  async_hooks: {
    AsyncResource: class AsyncResource {
      constructor() {
        leave();
      }
    },
  },`;

const EVENTS_REQUIRES = [
  "internal/util",
  "internal/util/inspect",
  "internal/errors",
  "internal/validators",
  "internal/events/abort_listener",
  "internal/event_target",
  "internal/fixed_queue",
  "internal/events/symbols",
  "async_hooks",
];

const getEventsFacade = (system: ProgramSystem) => {
  const source = getNodeSource("events", system);
  return source === undefined ||
    [...source.matchAll(/require\('([^']+)'\)/g)].some(
      (match) => !EVENTS_REQUIRES.includes(match[1]),
    )
    ? undefined
    : getLibraryFacade("events", source, EVENTS_INTERNALS);
};

const EVENT_TARGET_REQUIRES = [
  "internal/errors",
  "internal/validators",
  "internal/util",
  "util",
  "internal/webidl",
  "events",
  "internal/perf/utils",
];

const SAFE_CLASS = /^primordials\.(Safe\w+) = makeSafe\([\s\S]*?\n\);$/gm;

const getEventTargetFacade = (system: ProgramSystem) => {
  const source = getNodeSource("internal/event_target", system);
  const primordialsSource = getNodeSource("internal/per_context/primordials", system) ?? "";
  if (
    source === undefined ||
    [...source.matchAll(/require\('([^']+)'\)/g)].some(
      (match) => !EVENT_TARGET_REQUIRES.includes(match[1]),
    ) ||
    getEventsFacade(system) === undefined
  ) {
    return undefined;
  }
  const names = getDestructured(source, "primordials");
  const safe = [...primordialsSource.matchAll(SAFE_CLASS)].filter((match) =>
    names.includes(match[1]),
  );
  const makeSafe = [
    /\nconst createSafeIterator = [\s\S]*?\n\};\n/.exec(primordialsSource)?.[0],
    /\nconst copyProps = [\s\S]*?\n\};\n/.exec(primordialsSource)?.[0],
    /\nconst makeSafe = [\s\S]*?\n\};\n/.exec(primordialsSource)?.[0],
  ];
  const code = makeSafe.join("") + safe.map((match) => `${match[0]}\n`).join("");
  const used = [
    ...new Set(code.match(/\b(?:Array|Function|Object|Reflect|Symbol)[A-Z]\w*/g) ?? []),
  ];
  const primordials = [
    ...new Set([
      ...names.filter((name) => !name.startsWith("Safe")),
      ...used,
      ...(code.match(/\b(?:Map|Set)IteratorPrototypeNext\b/g) ?? []),
    ]),
  ].map(getPrimordial);
  if (
    safe.length !== names.filter((name) => name.startsWith("Safe")).length ||
    makeSafe.some((part) => part === undefined) ||
    primordials.some((primordial) => primordial === undefined)
  ) {
    return undefined;
  }
  return {
    kind: "commonjs" as const,
    text: `"use strict";
const uncurryThis = Function.prototype.bind.bind(Function.prototype.call);
function stop() { process.getBuiltinModule("tla-ts:stop"); }
function unmodeled(name) { process.getBuiltinModule("tla-ts:unmodeled:" + name); }
const primordials = { ${primordials.join(", ")} };
const { ${used.join(", ")} } = primordials;
${code}const hostPerformance = performance;
const hostNow = hostPerformance.now;
const internal = {
  "internal/errors": {
    codes: {
${["ERR_EVENT_RECURSION", "ERR_INVALID_ARG_TYPE", "ERR_INVALID_THIS", "ERR_MISSING_ARGS"]
  .map(
    (errorCode) => `      ${errorCode}: function () { unmodeled("${errorCode}"); },
`,
  )
  .join("")}    },
  },
  "internal/validators": ${VALIDATORS},
  "internal/util": {
    customInspectSymbol: primordials.SymbolFor("nodejs.util.inspect.custom"),
    kEmptyObject: primordials.ObjectFreeze({ __proto__: null }),
    kEnumerableProperty: primordials.ObjectFreeze({ __proto__: null, enumerable: true }),
  },
  util: { inspect: function () { unmodeled("util.inspect"); } },
  "internal/webidl": {
    converters: {
      DOMString: (value) => (typeof value === "symbol" ? unmodeled("ERR_INVALID_ARG_TYPE") : primordials.String(value)),
    },
  },
  events: require("node:events"),
  "internal/perf/utils": { now: () => primordials.ReflectApply(hostNow, hostPerformance, []) },
};
module.exports = ((require, module, process) => {
${source}
return module.exports;
})((name) => internal[name], { exports: {} }, {
  nextTick: () => process.getBuiltinModule("tla-ts:listener"),
  emitWarning: () => process.getBuiltinModule("tla-ts:host:process.emitWarning"),
});
`,
  };
};

// The module that stands for a built-in module of Node that a program loads, by the module's name.
const PROXY_TRAPS = [
  "apply",
  "construct",
  "defineProperty",
  "deleteProperty",
  "get",
  "getOwnPropertyDescriptor",
  "getPrototypeOf",
  "has",
  "isExtensible",
  "ownKeys",
  "preventExtensions",
  "set",
  "setPrototypeOf",
];

const THREAD_DEPENDENT_EXPORTS = new Set([
  "isMainThread",
  "isInternalThread",
  "threadId",
  "threadName",
  "parentPort",
  "workerData",
  "resourceLimits",
]);

const isClass = (value: unknown) =>
  typeof value === "function" &&
  typeof Reflect.get(value, "prototype") === "object" &&
  Object.getOwnPropertyNames(Reflect.get(value, "prototype")).length > 1;

const getHostFacade = (id: string, stop: "host" | "unmodeled") => (system: ProgramSystem) => {
  if (!system.isHost) return undefined;
  const host: object = Object(process.getBuiltinModule(`node:${id}`));
  const values = Object.keys(host).map((key) => {
    if (id === "worker_threads" && THREAD_DEPENDENT_EXPORTS.has(key))
      return { key, text: undefined };
    const value: unknown = Reflect.get(host, key);
    const stub = `stub(${JSON.stringify(`${id}.${key}`)}`;
    return {
      key,
      text:
        value !== undefined && Reflect.get(globalThis, key) === value
          ? `get ${key}() { return globalThis.${key}; }`
          : value === host
            ? `get ${key}() { return module.exports; }`
            : value !== undefined && process.getBuiltinModule(`node:${id}/${key}`) === value
              ? `get ${key}() { return require(${JSON.stringify(`node:${id}/${key}`)}); }`
              : isClass(value)
                ? `${key}: ${stub}, function () {}, ${stub}, {}))`
                : typeof value === "function"
                  ? `${key}: ${stub}, function () {})`
                  : typeof value === "object" && value !== null
                    ? `${key}: ${stub}, ${Array.isArray(value) ? "[]" : "{}"})`
                    : value === undefined ||
                        typeof value === "string" ||
                        typeof value === "number" ||
                        typeof value === "boolean"
                      ? `${key}: ${typeof value === "string" ? JSON.stringify(value) : Object.is(value, -0) ? "-0" : String(value)}`
                      : undefined,
    };
  });
  const names = values.flatMap((value) => (value.text === undefined ? [] : [value.key]));
  return {
    kind: "commonjs" as const,
    names,
    isComplete: names.length === values.length,
    text: `"use strict";
const stub = (name, target, prototype) => {
  const stop = () => process.getBuiltinModule("tla-ts:${stop}:" + name);
  return new Proxy(target, { ${PROXY_TRAPS.map((trap) => (trap === "get" ? `get: prototype === undefined ? stop : (_target, key) => (key === "prototype" ? prototype : stop())` : `${trap}: stop`)).join(", ")} });
};
const values = { ${values.flatMap((value) => (value.text === undefined ? [] : [value.text])).join(", ")} };
const stop = () => process.getBuiltinModule(${JSON.stringify(`tla-ts:${stop}:${id}`)});
module.exports = new Proxy(${typeof host === "function" ? "function () {}" : "{}"}, { ${PROXY_TRAPS.map((trap) => (trap === "get" ? "get: (_target, key) => (Object.hasOwn(values, key) ? values[key] : stop())" : `${trap}: stop`)).join(", ")} });
`,
  };
};

const LIBRARIES = new Map([
  ["node:path", getPathFacade],
  ["node:events", getEventsFacade],
  ...[
    "fs",
    "fs/promises",
    "os",
    "perf_hooks",
    "worker_threads",
    "child_process",
    "net",
    "dns",
    "dns/promises",
    "http",
    "https",
    "module",
    "tty",
    "v8",
  ].map((id) => [`node:${id}`, getHostFacade(id, "host")] as const),
  ...["url", "zlib", "stream", "stream/promises", "buffer"].map(
    (id) => [`node:${id}`, getHostFacade(id, "unmodeled")] as const,
  ),
]);

const getLibrary = (name: string) =>
  LIBRARIES.get(name.endsWith(":commonjs") ? name.slice(0, -":commonjs".length) : name);

// Node's own stripVTControlCharacters from lib/internal/util/inspect.js, on the primordials it reads.
const getStripFunction = (system: ProgramSystem) => {
  const source = getNodeSource("internal/util/inspect", system) ?? "";
  const code = [
    /\nconst ansi = new RegExp\([\s\S]*?\n\);\n/.exec(source)?.[0],
    /\nfunction stripVTControlCharacters\(str\) \{\n[\s\S]*?\n\}\n/.exec(source)?.[0],
  ];
  const primordials = [
    ...new Set(code.join("").match(/\b(?:String|RegExp)Prototype\w+/g) ?? []),
  ].map(getPrimordial);
  return code.some((part) => part === undefined) ||
    primordials.some((primordial) => primordial === undefined)
    ? undefined
    : `const uncurryThis = Function.prototype.bind.bind(Function.prototype.call);
function stop() { process.getBuiltinModule("tla-ts:stop"); }
const { ${primordials.map((primordial) => primordial?.split(":")[0]).join(", ")} } = { ${primordials.join(", ")} };
const validateString = (value) => { if (typeof value !== "string") stop(); };
${code.join("")}export { stripVTControlCharacters };
`;
};

const getUtilFacade = (system: ProgramSystem) => {
  if (!system.isHost) return undefined;
  const strip = getStripFunction(system);
  const host: object = Object(process.getBuiltinModule("node:util"));
  const stubbed = Object.keys(host).filter(
    (key) => key !== "TextEncoder" && (key !== "stripVTControlCharacters" || strip === undefined),
  );
  return {
    kind: "module" as const,
    names: Object.keys(host),
    isComplete: true,
    text: `const host = process.getBuiltinModule("node:util");
export const TextEncoder = host.TextEncoder;
const stub = (name, target) => {
  const stop = () => process.getBuiltinModule("tla-ts:unmodeled:util." + name);
  return new Proxy(target, { ${PROXY_TRAPS.map((trap) => `${trap}: stop`).join(", ")} });
};
${stubbed.map((key) => `export const ${key} = stub(${JSON.stringify(key)}, ${typeof Reflect.get(host, key) === "function" ? "function () {}" : "{}"});\n`).join("")}${strip ?? ""}export default host;
`,
  };
};

const getBuiltinFacade = (name: string, system: ProgramSystem) => {
  if (name === "node:util") return getUtilFacade(system);
  const names =
    name === "node:async_hooks"
      ? ["AsyncLocalStorage", "AsyncResource"]
      : name === "node:process"
        ? PROCESS_EXPORTS
        : undefined;
  const library = getLibrary(name)?.(system);
  return names !== undefined
    ? {
        kind: "module" as const,
        names,
        isComplete: false,
        text: `const host = process.getBuiltinModule(${JSON.stringify(name)});\n${names.map((inner) => `export const ${inner} = host.${inner};\n`).join("")}export default host;\n`,
      }
    : library === undefined || name.endsWith(":commonjs")
      ? library
      : {
          kind: "module" as const,
          names: library.names,
          isComplete: library.isComplete,
          text: `import library from ${JSON.stringify(`${name}:commonjs`)};\nexport default library;\nexport const { ${library.names.join(", ")} } = library;\n`,
        };
};

const getBuiltinSpecifier = (literal: ts.StringLiteralLike, system: ProgramSystem) => {
  const named = literal.text.startsWith("node:") ? literal.text : `node:${literal.text}`;
  const statement = literal.parent;
  const name = isCallExpression(statement) && LIBRARIES.has(named) ? `${named}:commonjs` : named;
  const facade = getBuiltinFacade(name, system);
  if (facade === undefined || (isCallExpression(statement) && facade.kind === "module")) {
    return undefined;
  }
  const clause = isImportDeclaration(statement) ? statement.importClause : undefined;
  const bindings = clause?.namedBindings;
  const exported = isExportDeclaration(statement) ? statement.exportClause : undefined;
  const names = [
    ...(bindings !== undefined && isNamedImports(bindings) ? bindings.elements : []),
    ...(exported !== undefined && isNamedExports(exported) ? exported.elements : []),
  ]
    .filter((element) => !element.isTypeOnly)
    .map((element) => (element.propertyName ?? element.name).text);
  const isEvery =
    (bindings !== undefined && isNamespaceImport(bindings)) ||
    (isExportDeclaration(statement) && exported === undefined) ||
    (exported !== undefined && isNamespaceExport(exported));
  const unmodeled = names.find((inner) => inner !== "default" && !facade.names.includes(inner));
  if ((isEvery && !facade.isComplete) || unmodeled !== undefined) {
    throw new TlaTypeScriptError(
      `tla-ts can't import ${unmodeled ?? "every export"} of ${literal.text}, of which it models ${LIST_FORMAT.format(facade.names)}`,
      literal,
    );
  }
  return name;
};

const isInnerModuleKind = (kind: ProgramFile["kind"]) => kind !== "script" && kind !== "commonjs";

const transpileFile = (
  path: string,
  text: string,
  kind: ProgramFile["kind"],
  options: TranspileOptions = {},
) =>
  transpile(
    // Node reads a hashbang as a comment.
    text.replace(/^#!.*/, (line) => " ".repeat(line.length)),
    path,
    isInnerModuleKind(kind),
    { ...options, wrapper: kind === "commonjs" ? WRAPPER : undefined },
  );

const prepareFile = (
  path: string,
  text: string,
  kind: ProgramFile["kind"],
  transpiled: ReturnType<typeof transpile>,
  names: ParsedNames,
) => {
  const isInnerModule = isInnerModuleKind(kind);
  const expectedFormat = isInnerModule ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS;
  const isReusableTranspiled =
    !/\.[cm]?tsx?$/.test(path) &&
    !transpiled.isRespelled &&
    transpiled.sourceFile.text === transpiled.code &&
    transpiled.sourceFile.impliedNodeFormat === expectedFormat &&
    findLineBrokenLets(transpiled.sourceFile).length === 0;
  const sourceFile = record(
    isReusableTranspiled
      ? transpiled.sourceFile
      : parse(transpiled.code, path, isInnerModule, transpiled.isRespelled),
    path,
    names,
    kind === "commonjs" ? WRAPPER : undefined,
  );
  const isWrittenWrapped =
    kind === "commonjs" &&
    !/\.[cm]?ts$/.test(path) &&
    isReusableTranspiled &&
    /\b(?:require|import)\b/.test(text);
  let written: Map<string, ts.StringLiteralLike>;
  let sourceSpecifiers: SpecifierEntry[] | undefined;
  if (kind === "commonjs" && !/\.[cm]?ts$/.test(path)) {
    if (isWrittenWrapped) {
      const collected = collectSpecifierEntries(sourceFile, kind);
      written = collected.map;
      sourceSpecifiers = collected.entries;
    } else if (/\b(?:require|import)\b/.test(text)) {
      written = getSpecifiers(parseFile(path, text), kind);
    } else {
      written = new Map<string, ts.StringLiteralLike>();
    }
  } else if (isReusableTranspiled) {
    const collected = collectSpecifierEntries(sourceFile, kind);
    written = collected.map;
    sourceSpecifiers = collected.entries;
  } else {
    written = getSpecifiers(transpiled.sourceFile, kind);
  }
  return { path, text, kind, written, sourceSpecifiers, sourceFile, isWrittenWrapped };
};

const getCommonJsLoadFailure = (
  file: ReturnType<typeof prepareFile>,
  nodeParse: ReturnType<typeof getNodeParses>[number],
) =>
  file.kind === "commonjs" &&
  hasEarlyError(file.sourceFile, nodeParse) &&
  hasModuleSyntax(file.path, file.text)
    ? `tla-ts can't print the warning, with Node's process id, that Node prints where it fails to load the ES module ${file.path} as CommonJS`
    : undefined;

const rejectEntry = (
  file: ReturnType<typeof prepareFile>,
  nodeParse: ReturnType<typeof getNodeParses>[number],
) => {
  const failure = getCommonJsLoadFailure(file, nodeParse);
  if (failure !== undefined) throw new TlaCommonJsLoadError(failure);
  if (file.kind === "script") rejectScriptEarlyErrors(file.sourceFile);
  else rejectEarlyErrors(file.sourceFile, nodeParse);
};

export const rejectModuleEntry = (
  source: string,
  fileName: string,
  system = getHostSystem(),
  compiledText?: string,
) =>
  atSourceLocations(fileName, system, (names) => {
    const isFile = system.fileExists(fileName);
    const path = isFile ? system.realpath(system.resolvePath(fileName)) : fileName;
    const text = compiledText ?? getCompiledText(path, source.toWellFormed(), system);
    if (system.isHost) getRunProgram(fileName);
    const kind = isFile ? getModuleFormat(path, text, system) : "module";
    const transpiled = transpileFile(path, text, kind);
    if (isInnerModuleKind(kind) && !hasPortedEarlyError(transpiled.code)) return;
    const file = prepareFile(path, text, kind, transpiled, names);
    const parser = createModulesParser();
    try {
      rejectEntry(file, getNodeParses([file.sourceFile], parser)[0]);
    } finally {
      parser?.close();
    }
  });

const loadFiles = (
  source: string,
  fileName: string,
  isModule: boolean,
  host: Pick<
    JsTlaSteps,
    "isTest262Host" | "candidates" | "domTables" | "isStrict" | "isCompiled" | "isService"
  >,
  names: ParsedNames,
  system: ProgramSystem,
  realm: HostRealm,
  isPruned: boolean,
): { files: ProgramFile[]; isPruning: boolean } => {
  let isPruning = false;
  const unitsEnabled = areModuleUnitsEnabled();
  const nodeEnv = system.getEnvironmentVariable("NODE_ENV") ?? "";
  const textHashCache = new Map<string, string>();
  const getRawTextHash = (path: string, text: string): string => {
    const cached = textHashCache.get(path);
    if (cached !== undefined) return cached;
    const hashed = hashString(text);
    textHashCache.set(path, hashed);
    return hashed;
  };
  const kindCache = new Map<string, "commonjs" | "module">();
  const moduleSyntaxCache = new Map<string, boolean>();
  const cachedMetaByPath = new Map<string, ParsedFileMeta | null>();
  const getValidMeta = (
    path: string,
    text: string,
    formatHint: "commonjs" | "module" | "auto",
  ): ParsedFileMeta | undefined => {
    const known = cachedMetaByPath.get(path);
    if (known !== undefined) return known ?? undefined;
    const key = computeFileMetaKey(formatHint, path, getRawTextHash(path, text), nodeEnv);
    const loaded = loadParsedFileMeta(key);
    if (
      loaded !== undefined &&
      (!loaded.isPruned || isPruned) &&
      loaded.envReads.every(
        ([envName, expected]) => system.getEnvironmentVariable(envName) === expected,
      )
    ) {
      cachedMetaByPath.set(path, loaded);
      kindCache.set(path, loaded.resolvedKind);
      moduleSyntaxCache.set(path, loaded.hasModuleSyntax);
      return loaded;
    }
    cachedMetaByPath.set(path, null);
    return undefined;
  };
  const getCachedModuleSyntax = (path: string, text: string): boolean => {
    const known = moduleSyntaxCache.get(path);
    if (known !== undefined) return known;
    if (unitsEnabled && path !== fileName) {
      const hint = getStaticModuleFormat(path, system) ?? "auto";
      const meta = getValidMeta(path, text, hint);
      if (meta !== undefined) return meta.hasModuleSyntax;
    }
    const syntax = hasModuleSyntax(path, text);
    moduleSyntaxCache.set(path, syntax);
    return syntax;
  };
  const getKind = (path: string, text: string): "commonjs" | "module" => {
    if (host.isTest262Host === true) return "module";
    const known = kindCache.get(path);
    if (known !== undefined) return known;
    const staticFormat = getStaticModuleFormat(path, system);
    if (staticFormat !== undefined) {
      kindCache.set(path, staticFormat);
      return staticFormat;
    }
    if (unitsEnabled && path !== fileName) {
      const meta = getValidMeta(path, text, "auto");
      if (meta !== undefined) return meta.resolvedKind;
    }
    const resolved = getCachedModuleSyntax(path, text) ? "module" : "commonjs";
    kindCache.set(path, resolved);
    return resolved;
  };
  const readFile = (path: string) => {
    const text = system.readFile(path);
    if (text === undefined) throw new TlaTypeScriptError(`Can't read ${path}`);
    return text;
  };
  const isScript = !isModule;
  if (isScript && !/\bimport\s*\(/.test(source)) {
    const wrapper = host.isStrict === true ? STRICT_WRAPPER : undefined;
    const transpiled = transpile(
      host.isCompiled === true ? source : getCompiledText(fileName, source, system),
      fileName,
      false,
      { wrapper, isStripped: host.isCompiled },
    );
    const sourceFile = record(
      parse(transpiled.code, fileName, false, transpiled.isRespelled),
      fileName,
      names,
      wrapper,
    );
    // Node runs nothing of a script that it fails to parse.
    rejectScriptEarlyErrors(sourceFile);
    return {
      files: [
        {
          sourceFile,
          path: fileName,
          kind: "script",
          targets: new Map(),
          exportNames: [],
        },
      ],
      isPruning: false,
    };
  }
  const resolveModule = createModuleResolver(fileName, system);
  const resolve = (literal: ts.StringLiteralLike) => {
    const resolved = resolveModule(
      literal,
      isCallExpression(literal.parent) &&
        isIdentifier(literal.parent.expression) &&
        literal.parent.expression.text === "require",
    );
    const typed = resolved.file === undefined ? undefined : getTypedFile(literal, fileName, system);
    if (
      resolved.file !== undefined &&
      typed !== undefined &&
      getRealPath(resolved.file) !== getRealPath(typed)
    ) {
      throw new TlaTypeScriptError(
        "tla-ts can't read the types of a module that Node loads from another file than TypeScript reads",
        literal,
      );
    }
    return resolved.file;
  };
  const getRealPath = (path: string) => system.realpath(system.resolvePath(path));
  const entry = system.fileExists(fileName) ? getRealPath(fileName) : fileName;
  const numbers = new Map([[entry, 1]]);
  const files: ProgramFile[] = [];
  const esmImported = new Set<string>([entry]);
  const cjsTexts = new Map<string, string>();
  const cjsAnalyses = new Map<
    string,
    { exports: readonly string[]; reexports: readonly string[] }
  >();
  const preparsed = new Map<string, Set<string>>();
  const preparse = (path: string, text: string): Set<string> => {
    const found = preparsed.get(path);
    if (found !== undefined) return found;
    const analysis = cjsAnalyses.get(path) ?? parseCommonJs(text);
    cjsAnalyses.set(path, analysis);
    const innerNames = new Set(analysis.exports);
    preparsed.set(path, innerNames);
    for (const reexport of analysis.reexports) {
      const call = ts.createSourceFile(
        path,
        `require(${JSON.stringify(reexport)})`,
        ts.ScriptTarget.ESNext,
        true,
      );
      const statement = call.statements[0];
      const literal =
        isExpressionStatement(statement) && isCallExpression(statement.expression)
          ? statement.expression.arguments[0]
          : undefined;
      const resolved =
        literal !== undefined && isStringLiteral(literal) ? resolve(literal) : undefined;
      if (resolved === undefined) continue;
      const target = getRealPath(resolved);
      const targetText = readFile(target);
      if (target.endsWith(".js") || getKind(target, targetText) === "commonjs") {
        for (const name of preparse(target, targetText)) innerNames.add(name);
      }
    }
    return innerNames;
  };
  const compiledTexts = new Map<string, string>();
  const readCompiled = (path: string) => {
    const found = compiledTexts.get(path);
    if (found !== undefined) return found;
    const text = getCompiledText(path, readFile(path), system);
    compiledTexts.set(path, text);
    return text;
  };
  const facades = new Map<string, string>();
  const hasCandidates = (host.candidates ?? []).length > 0;
  interface PendingFileMeta {
    readonly fileIndex: number;
    readonly metaKey: string;
    readonly resolvedKind: "commonjs" | "module";
    readonly isPruned: boolean;
    readonly specifiers: readonly ParsedFileSpecifier[];
    readonly builtinModuleIds: readonly string[];
    readonly isNamingEventTarget: boolean;
    readonly envReads: readonly (readonly [string, string | undefined])[];
  }
  const pendingFileMetas: PendingFileMeta[] = [];
  const prepare = (path: string) => {
    const original = facades.get(path);
    const builtin =
      path === EVENT_TARGET_MODULE
        ? getEventTargetFacade(system)
        : path.startsWith("node:")
          ? getBuiltinFacade(path, system)
          : undefined;
    const text =
      builtin !== undefined
        ? builtin.text
        : path === DOM_MODULE
          ? DOM_MODEL
          : path === IO_MODULE
            ? IO_MODEL
            : original !== undefined
              ? `export * from ${JSON.stringify(original)};\nexport { default } from ${JSON.stringify(original)};\nexport const __esModule = true;\n`
              : path === entry
                ? host.isCompiled === true
                  ? source
                  : getCompiledText(path, source, system)
                : readCompiled(path);
    if (path.endsWith(".json")) return { path, text, kind: "json" as const };
    let rawTextHash: string | undefined;
    let metaKey: string | undefined;
    if (unitsEnabled && path !== entry && !hasCandidates) {
      const formatHint: "commonjs" | "module" | "auto" =
        builtin !== undefined
          ? builtin.kind
          : path === DOM_MODULE || path === IO_MODULE
            ? "module"
            : host.isTest262Host === true
              ? "module"
              : (getStaticModuleFormat(path, system) ?? "auto");
      rawTextHash = getRawTextHash(path, text);
      metaKey = computeFileMetaKey(formatHint, path, rawTextHash, nodeEnv);
      const cachedMeta = getValidMeta(path, text, formatHint);
      if (cachedMeta !== undefined) {
        return {
          path,
          text,
          kind: cachedMeta.resolvedKind,
          rawTextHash,
          metaKey,
          cachedMeta,
        };
      }
    }
    const kind =
      builtin !== undefined
        ? builtin.kind
        : path === DOM_MODULE || path === IO_MODULE
          ? "module"
          : path !== entry
            ? getKind(path, text)
            : isScript
              ? "script"
              : system.fileExists(entry)
                ? getKind(path, text)
                : "module";
    const prepared = prepareFile(
      path,
      text,
      kind,
      transpileFile(path, text, kind, {
        isImported: path !== entry,
        isStripped: path === entry && host.isCompiled === true,
      }),
      names,
    );
    return { ...prepared, rawTextHash, metaKey, cachedMeta: undefined };
  };
  const warnings = new Map<string, FileWarning>();
  const warn = (path: string, warning: FileWarning) => {
    if (!warnings.has(path)) warnings.set(path, warning);
  };
  // Node warns once for each package.json, where it first reads a module of it.
  const entryManifest = system.fileExists(entry)
    ? getTypelessManifest(entry, source, system)
    : undefined;
  const warnTypelessImport = (path: string, text: string, node?: ts.Node) => {
    const manifest = path === entry ? undefined : getTypelessManifest(path, text, system);
    if (manifest === undefined || manifest === entryManifest) return;
    warn(path, {
      kind: "typeless",
      manifest,
      stop: new TlaTypeScriptError(
        `tla-ts can't print the warning, with Node's process id, that Node prints where it reads ${path} as an ES module by its syntax, as ${manifest} names no type`,
        node,
      ),
    });
  };
  const load = (
    file: ReturnType<typeof prepare>,
    nodeParse: ReturnType<typeof getNodeParses>[number],
  ) => {
    const path = file.path;
    if (file.kind === "json") {
      files.push({
        sourceFile: ts.createSourceFile(path, "", ts.ScriptTarget.ESNext),
        path,
        kind: "json",
        targets: new Map(),
        exportNames: [],
        json: isJson(file.text.replace(/^\uFEFF/, "")) ? file.text : undefined,
        rawText: file.text,
      });
      return;
    }
    if (file.cachedMeta !== undefined) {
      const meta = file.cachedMeta;
      const text = file.text;
      const kind = file.kind;
      const isFacade = path.startsWith("node:");
      const resolvedSpecs: {
        spec: string;
        isRequire: boolean;
        targetPath: string;
        isBuiltin: boolean;
        needsFacade: boolean;
      }[] = [];
      let canUseFastPath = true;
      const fastMissingRequires = new Set<string>();
      for (let i = 0; i < meta.specifiers.length; i++) {
        const entrySpec = meta.specifiers[i];
        const spec = entrySpec.text;
        const isRequire = entrySpec.isRequire;
        const stub = ts.createSourceFile(
          path,
          isRequire ? `require(${JSON.stringify(spec)})` : `import ${JSON.stringify(spec)}`,
          ts.ScriptTarget.ESNext,
          true,
        );
        const stmt = stub.statements[0];
        const literal = isRequire
          ? isExpressionStatement(stmt) &&
            isCallExpression(stmt.expression) &&
            isStringLiteral(stmt.expression.arguments[0])
            ? stmt.expression.arguments[0]
            : undefined
          : isImportDeclaration(stmt) && isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier
            : undefined;
        if (literal === undefined) {
          canUseFastPath = false;
          break;
        }
        const builtin =
          kind === "module" && !isRequire && spec === IO_MODULE && host.isService === true
            ? IO_MODULE
            : (isRequire ? kind === "commonjs" : kind === "module")
              ? getBuiltinSpecifier(literal, system)
              : undefined;
        if (builtin !== undefined) {
          resolvedSpecs.push({
            spec,
            isRequire,
            targetPath: builtin,
            isBuiltin: true,
            needsFacade: false,
          });
          continue;
        }
        if (isFacade) continue;
        let found: string | undefined;
        try {
          found = resolve(literal);
        } catch {
          canUseFastPath = false;
          break;
        }
        if (found === undefined) {
          if (isRequire && kind === "commonjs") {
            if (resolveModule(literal, true).failure !== undefined) {
              fastMissingRequires.add(spec);
              continue;
            }
            if (!/^\.\.?\//.test(spec)) continue;
          }
          canUseFastPath = false;
          break;
        }
        if (!/\.([cm]?[jt]sx?|json)$/.test(found)) {
          continue;
        }
        const target = getRealPath(found);
        const targetText = target.endsWith(".json") ? undefined : readCompiled(target);
        if (
          isRequire &&
          targetText !== undefined &&
          getKind(target, targetText) === "commonjs" &&
          getCachedModuleSyntax(target, targetText)
        ) {
          continue;
        }
        if (!isRequire && targetText !== undefined && !facades.has(path)) {
          const manifest = getTypelessManifest(target, targetText, system);
          if (manifest !== undefined && manifest !== entryManifest) {
            canUseFastPath = false;
            break;
          }
        }
        const needsFacade =
          kind === "commonjs" &&
          !target.endsWith(".json") &&
          getKind(target, readCompiled(target)) === "module";
        resolvedSpecs.push({
          spec,
          isRequire,
          targetPath: target,
          isBuiltin: false,
          needsFacade,
        });
      }
      if (canUseFastPath) {
        if (meta.isPruned) isPruning = true;
        const targets = new Map<string, number>();
        for (let i = 0; i < resolvedSpecs.length; i++) {
          const item = resolvedSpecs[i];
          if (!numbers.has(item.targetPath)) numbers.set(item.targetPath, numbers.size + 1);
          if (!item.isRequire) esmImported.add(item.targetPath);
          if (item.needsFacade) {
            const facade = `${item.targetPath}.facade.mjs`;
            if (!facades.has(facade)) {
              facades.set(facade, item.targetPath);
              numbers.set(facade, numbers.size + 1);
            }
          }
          targets.set(item.spec, numbers.get(item.targetPath) ?? 0);
        }
        if (
          !isFacade &&
          !numbers.has(EVENT_TARGET_MODULE) &&
          meta.isNamingEventTarget &&
          getEventTargetFacade(system) !== undefined
        ) {
          numbers.set(EVENT_TARGET_MODULE, numbers.size + 1);
        }
        for (const id of isFacade ? [] : meta.builtinModuleIds) {
          const builtin = getBuiltinModuleFile(id);
          if (
            isBuiltinModule(realm, id) &&
            getLibrary(builtin) !== undefined &&
            !numbers.has(builtin)
          ) {
            numbers.set(builtin, numbers.size + 1);
          }
        }
        if (kind === "commonjs") {
          cjsTexts.set(path, text);
          if (meta.hasCjsAnalysis) {
            cjsAnalyses.set(path, { exports: meta.cjsExports, reexports: meta.cjsReexports });
          }
        }
        let parsedSourceFile: ts.SourceFile | undefined;
        const ensureSourceFile = () => {
          if (parsedSourceFile !== undefined) return parsedSourceFile;
          const prepared = prepareFile(
            path,
            text,
            kind,
            transpileFile(path, text, kind, { isImported: true, isStripped: false }),
            names,
          );
          parsedSourceFile = prepared.sourceFile;
          return parsedSourceFile;
        };
        files.push({
          sourceFile: ts.createSourceFile(path, "", ts.ScriptTarget.ESNext),
          path,
          kind,
          targets,
          failures: new Map(),
          missingRequires: fastMissingRequires,
          exportNames: [],
          isRejected: false,
          names: [],
          rawText: text,
          rawTextHash: file.rawTextHash,
          transpiledTextLength: meta.transpiledTextLength,
          cachedMeta: meta,
          ensureSourceFile,
        });
        return;
      }
      // Fallback: lazily parse and run normal load path.
      const prepared = prepareFile(
        path,
        text,
        kind,
        transpileFile(path, text, kind, { isImported: true, isStripped: false }),
        names,
      );
      const fallbackNodeParse = getNodeParses([prepared.sourceFile], parser)[0];
      load(
        {
          ...prepared,
          rawTextHash: file.rawTextHash,
          metaKey: file.metaKey,
          cachedMeta: undefined,
        },
        fallbackNodeParse,
      );
      return;
    }
    const text = file.text;
    const kind = file.kind;
    const written = file.written;
    const sourceFile = file.sourceFile;
    const isWrittenWrapped = file.isWrittenWrapped;
    const wrapperFunction =
      isWrittenWrapped &&
      sourceFile.statements.length === 1 &&
      isExpressionStatement(sourceFile.statements[0]) &&
      isParenthesizedExpression(sourceFile.statements[0].expression)
        ? sourceFile.statements[0].expression.expression
        : undefined;
    let unwrappedWritten: Map<string, ts.StringLiteralLike> | undefined;
    const getUnwrappedLiteral = (specifier: string, fallback: ts.StringLiteralLike) => {
      if (!isWrittenWrapped) return fallback;
      unwrappedWritten ??= getSpecifiers(parseFile(path, text), kind);
      return unwrappedWritten.get(specifier) ?? fallback;
    };
    if (path === entry) rejectEntry(file, nodeParse);
    const failure = path === entry ? undefined : getCommonJsLoadFailure(file, nodeParse);
    if (failure !== undefined)
      warn(path, { kind: "commonjs", stop: new TlaTypeScriptError(failure) });
    const isRejected = path !== entry && kind !== "script" && hasEarlyError(sourceFile, nodeParse);
    const directory = path.slice(0, path.lastIndexOf("/"));
    const candidates = isRejected
      ? []
      : (host.candidates ?? []).flatMap((candidate) => {
          const directoryEnd = candidate.lastIndexOf("/");
          if (getRealPath(candidate.slice(0, directoryEnd)) !== directory) return [];
          const call = ts.createSourceFile(
            path,
            `import(${JSON.stringify(`./${candidate.slice(directoryEnd + 1)}`)})`,
            ts.ScriptTarget.ESNext,
            true,
          ).statements[0];
          const literal =
            isExpressionStatement(call) && isImportCall(call.expression)
              ? call.expression.arguments[0]
              : undefined;
          return literal !== undefined && isStringLiteral(literal)
            ? [[literal.text, literal] as const]
            : [];
        });
    const requested = new Map([...written, ...candidates]);
    let fileHadDeadPruned = false;
    const fileEnvReads = new Map<string, string | undefined>();
    const isDead = (call: ts.CallExpression) => {
      const isSkipped = isPruned && isDeadCode(call, false, system, fileEnvReads);
      if (isSkipped) {
        isPruning = true;
        fileHadDeadPruned = true;
      }
      return isSkipped;
    };
    const failures = new Map<string, ResolutionFailure>();
    const missingRequires = new Set<string>();
    const isFacade = path.startsWith("node:");
    const activeSpecifiers = (() => {
      if (isRejected || written.size === 0) return new Map<string, ts.StringLiteralLike>();
      if (file.sourceSpecifiers === undefined) return getSpecifiers(sourceFile, kind, isDead);
      const filtered = new Map<string, ts.StringLiteralLike>();
      const entries = file.sourceSpecifiers;
      for (let index = 0; index < entries.length; index++) {
        const specifierItem = entries[index];
        if (specifierItem.requireCall !== undefined && isDead(specifierItem.requireCall)) continue;
        filtered.set(specifierItem.specifier, specifierItem.literal);
      }
      return filtered;
    })();
    const targets = new Map(
      [...activeSpecifiers, ...candidates].flatMap((specifierEntry) => {
        const literal = requested.get(specifierEntry[0]);
        const builtin =
          literal === undefined
            ? undefined
            : kind === "module" &&
                !isCallExpression(literal.parent) &&
                literal.text === DOM_MODULE &&
                path === entry &&
                host.domTables !== undefined
              ? DOM_MODULE
              : kind === "module" &&
                  !isCallExpression(literal.parent) &&
                  literal.text === IO_MODULE &&
                  host.isService === true
                ? IO_MODULE
                : (
                      isCallExpression(literal.parent)
                        ? kind === "commonjs" && !isImportCall(literal.parent)
                        : kind === "module"
                    )
                  ? getBuiltinSpecifier(literal, system)
                  : undefined;
        if (builtin !== undefined) {
          if (!numbers.has(builtin)) numbers.set(builtin, numbers.size + 1);
          if (
            literal === undefined ||
            !(isCallExpression(literal.parent) && !isImportCall(literal.parent))
          ) {
            esmImported.add(builtin);
          }
          return [[specifierEntry[0], numbers.get(builtin) ?? 0] as const];
        }
        if (isFacade) return [];
        let found: string | undefined;
        if (literal !== undefined) {
          try {
            found = resolve(literal);
          } catch (error) {
            if (isWrittenWrapped && error instanceof TlaTypeScriptError) {
              found = resolve(getUnwrappedLiteral(specifierEntry[0], literal));
            } else {
              throw error;
            }
          }
        }
        const isRequired =
          found === undefined &&
          literal !== undefined &&
          kind === "commonjs" &&
          isCallExpression(literal.parent) &&
          !isImportCall(literal.parent);
        if (isRequired && resolveModule(literal, true).failure !== undefined) {
          missingRequires.add(specifierEntry[0]);
        } else if (
          isRequired &&
          /^\.\.?\//.test(literal.text) &&
          ts.findAncestor(literal, (node) => node !== wrapperFunction && isConditional(node)) ===
            undefined
        ) {
          throw new TlaTypeScriptError(
            `tla-ts can't load the module ${literal.text}`,
            specifierEntry[1],
          );
        }
        const missing =
          found === undefined &&
          literal !== undefined &&
          (!isCallExpression(literal.parent) || isImportCall(literal.parent))
            ? resolveModule(literal, false)
            : undefined;
        if (missing?.failure !== undefined) failures.set(specifierEntry[0], missing.failure);
        if (
          literal !== undefined &&
          isImportCall(literal.parent) &&
          isOnlyImportCalled(sourceFile, specifierEntry[0]) &&
          missing?.isMissing === true
        ) {
          return [[specifierEntry[0], 0] as const];
        }
        if (found === undefined || !/\.([cm]?[jt]sx?|json)$/.test(found)) return [];
        const target = getRealPath(found);
        const isRequire =
          literal !== undefined &&
          isCallExpression(literal.parent) &&
          !isImportCall(literal.parent);
        const targetText = target.endsWith(".json") ? undefined : readCompiled(target);
        if (
          isRequire &&
          targetText !== undefined &&
          getKind(target, targetText) === "commonjs" &&
          getCachedModuleSyntax(target, targetText)
        ) {
          return [];
        }
        if (!isRequire && targetText !== undefined && !facades.has(path)) {
          warnTypelessImport(target, targetText, specifierEntry[1]);
        }
        if (!numbers.has(target)) numbers.set(target, numbers.size + 1);
        if (!isRequire) esmImported.add(target);
        const facade = `${target}.facade.mjs`;
        if (
          kind === "commonjs" &&
          !target.endsWith(".json") &&
          !facades.has(facade) &&
          getKind(target, readCompiled(target)) === "module"
        ) {
          facades.set(facade, target);
          numbers.set(facade, numbers.size + 1);
        }
        return [[specifierEntry[0], numbers.get(target) ?? 0] as const];
      }),
    );
    const fileIsNamingEventTarget = !isFacade && isNamingEventTarget(sourceFile);
    if (
      fileIsNamingEventTarget &&
      !numbers.has(EVENT_TARGET_MODULE) &&
      getEventTargetFacade(system) !== undefined
    ) {
      numbers.set(EVENT_TARGET_MODULE, numbers.size + 1);
    }
    const fileBuiltinModuleIds = isFacade ? [] : getBuiltinModuleIds(sourceFile);
    for (const id of fileBuiltinModuleIds) {
      const builtin = getBuiltinModuleFile(id);
      if (
        isBuiltinModule(realm, id) &&
        getLibrary(builtin) !== undefined &&
        !numbers.has(builtin)
      ) {
        numbers.set(builtin, numbers.size + 1);
      }
    }
    if (kind === "commonjs") cjsTexts.set(path, text);
    const fileIndex = files.length;
    files.push({
      sourceFile,
      path,
      kind,
      targets,
      failures,
      missingRequires,
      exportNames: [],
      isRejected,
      names:
        candidates.length === 0 ? [] : process.getBuiltinModule("node:fs").readdirSync(directory),
      rawText: text,
      rawTextHash: file.rawTextHash,
      transpiledTextLength: sourceFile.text.length,
    });
    if (
      file.metaKey !== undefined &&
      (kind === "commonjs" || kind === "module") &&
      !isRejected &&
      failure === undefined &&
      !warnings.has(path) &&
      candidates.length === 0 &&
      failures.size === 0
    ) {
      const metaSpecifiers: ParsedFileSpecifier[] = [];
      for (const [spec] of activeSpecifiers) {
        const lit = requested.get(spec);
        if (lit === undefined) continue;
        metaSpecifiers.push({
          text: spec,
          isRequire: isCallExpression(lit.parent) && !isImportCall(lit.parent),
        });
      }
      pendingFileMetas.push({
        fileIndex,
        metaKey: file.metaKey,
        resolvedKind: kind,
        isPruned: fileHadDeadPruned,
        specifiers: metaSpecifiers,
        builtinModuleIds: fileBuiltinModuleIds,
        isNamingEventTarget: fileIsNamingEventTarget,
        envReads: [...fileEnvReads],
      });
    }
  };
  const loadWave = (start: number): void => {
    const wave = [...numbers.keys()].slice(start);
    if (wave.length === 0) return;
    const outcomes: ReturnType<typeof getOutcome<ReturnType<typeof prepare>>>[] = [];
    for (const path of wave) {
      const outcome = getOutcome(() => prepare(path));
      outcomes.push(outcome);
      if ("error" in outcome) break;
    }
    const parsed = outcomes.flatMap((outcome) =>
      "value" in outcome &&
      outcome.value.kind !== "json" &&
      outcome.value.cachedMeta === undefined &&
      (outcome.value.path === entry || outcome.value.kind !== "script")
        ? [outcome.value.sourceFile]
        : [],
    );
    const nodeParses = getNodeParses(parsed, parser);
    for (const outcome of outcomes) {
      if ("error" in outcome) throw outcome.error;
      const file = outcome.value;
      load(
        file,
        file.kind === "json" || file.cachedMeta !== undefined
          ? undefined
          : nodeParses[parsed.indexOf(file.sourceFile)],
      );
    }
    loadWave(start + wave.length);
  };
  const parser = createModulesParser();
  try {
    loadWave(0);
  } finally {
    parser?.close();
  }
  // A program that calls import() runs Node's code for it.
  const fileHasImportCall = new Uint8Array(files.length);
  let isImporting = false;
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    if (file.cachedMeta !== undefined) continue;
    const text = file.sourceFile.text;
    if (!text.includes("import")) continue;
    const positions = findMatchPositions(text, IMPORT_WORD_PATTERN);
    if (positions.length === 0) continue;
    const visit = (node: ts.Node): boolean => {
      if (node.kind <= SK.LastToken) return false;
      if (node.pos >= 0 && !hasPositionInRange(positions, node.pos, node.end)) return false;
      return isImportCall(node) || (forEachChild(node, visit) ?? false);
    };
    if (visit(file.sourceFile)) {
      fileHasImportCall[index] = 1;
      isImporting = true;
    }
  }
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    if (file.kind === "commonjs" && (isImporting || esmImported.has(file.path))) {
      const text = cjsTexts.get(file.path);
      if (text !== undefined) file.exportNames = getWrapperNames(preparse(file.path, text));
    }
  }
  for (let i = 0; i < pendingFileMetas.length; i++) {
    const pending = pendingFileMetas[i];
    const file = files[pending.fileIndex];
    if (fileHasImportCall[pending.fileIndex] === 1 || warnings.has(file.path)) continue;
    const sfText = file.sourceFile.text;
    const cjs = file.kind === "commonjs" ? cjsAnalyses.get(file.path) : undefined;
    const cachedSyntax = moduleSyntaxCache.get(file.path);
    const meta: ParsedFileMeta = {
      resolvedKind: pending.resolvedKind,
      hasModuleSyntax:
        cachedSyntax !== undefined
          ? cachedSyntax
          : pending.resolvedKind === "module"
            ? true
            : getCachedModuleSyntax(file.path, file.rawText ?? sfText),
      isPruned: pending.isPruned,
      transpiledTextLength: sfText.length,
      specifiers: pending.specifiers,
      isProcessDeclared: isProcessDeclared(file.sourceFile),
      hasEvalOrFunction: hasEvalOrFunctionCalls(file.sourceFile),
      hasTimeZoneWord: /\btimeZone\b/.test(sfText),
      hasProcessWord: PROCESS_WORD.test(sfText),
      hasTimerValue: /\bsetTimeout\b/.test(sfText),
      builtinModuleIds: pending.builtinModuleIds,
      isNamingEventTarget: pending.isNamingEventTarget,
      hasCjsAnalysis: cjs !== undefined,
      cjsExports: cjs?.exports ?? [],
      cjsReexports: cjs?.reexports ?? [],
      envReads: pending.envReads,
    };
    file.cachedMeta = meta;
    saveParsedFileMeta(pending.metaKey, meta);
  }
  const withFacades = files.map((file) => ({
    ...file,
    facade: numbers.get(`${file.path}.facade.mjs`),
    warning: warnings.get(file.path),
  }));
  return {
    files: isImporting
      ? [
          ...withFacades,
          {
            sourceFile: parse(
              transpile(NODE_IMPORT, "node-import.js", false).code,
              "node-import.js",
              false,
            ),
            path: "node:internal/modules/esm/import",
            kind: "host" as const,
            targets: new Map(),
            exportNames: [],
          },
        ]
      : withFacades,
    isPruning,
  };
};

const NAME = String.raw`[A-Za-z_][A-Za-z0-9_]*`;
const LEADING_NAME = new RegExp(String.raw`^\s*(${NAME})`);

const getBindings = (text: string) => {
  const list = String.raw`${NAME}(?:\s*,\s*${NAME})*`;
  const patterns = [
    new RegExp(String.raw`(?:\bLET\s+|\n[ \t]+)(${NAME})(?:\(([^()\n]*)\))?\s*==`, "g"),
    new RegExp(String.raw`^${NAME}\(([^()\n]*)\)\s*==`, "gm"),
    new RegExp(String.raw`(?:\\A|\\E|\bCHOOSE)\s+(${list})\s*(?:\\in\b|:)`, "g"),
    new RegExp(String.raw`[{[,]\s*(${NAME})\s*\\in\b`, "g"),
    new RegExp(String.raw`<<(${list})>>\s*\\in\b`, "g"),
    new RegExp(String.raw`\bLAMBDA\s+(${list})\s*:`, "g"),
  ];
  const code = text.replace(
    /"[^"\\\n]*(?:\\.[^"\\\n]*)*"/g,
    (literal) => `"${" ".repeat(literal.length - 2)}"`,
  );
  return patterns.flatMap((pattern) =>
    [...code.matchAll(pattern)].flatMap((match) =>
      match
        .slice(1)
        .flatMap((group) => (group ?? "").split(","))
        .flatMap((part) => LEADING_NAME.exec(part)?.[1] ?? [])
        .map((name) => ({ name, index: match.index })),
    ),
  );
};

const ENTRY_MODULE_FRAMES = [
  "ModuleJob.run (node:internal/modules/esm/module_job:569:25)",
  "async node:internal/modules/esm/loader:650:26",
  "async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:105:5)",
];

const getHostFileLocation = (file: ProgramFile, system: ProgramSystem) =>
  file.kind === "script"
    ? "Empty"
    : getUnitsOf(
        file.kind === "commonjs" && !/\.[cm]?ts$/.test(file.path)
          ? system.resolvePath(file.path)
          : pathToFileURL(system.resolvePath(file.path)).href,
      );

const getHostBuiltinModule = (
  files: readonly ProgramFile[],
  fileIds: readonly number[],
  realm: HostRealm,
) => {
  const ids = new Set(
    files.flatMap((file) =>
      file.path.startsWith("node:")
        ? []
        : file.cachedMeta !== undefined
          ? file.cachedMeta.builtinModuleIds
          : getBuiltinModuleIds(file.sourceFile),
    ),
  );
  const numbers = new Map(files.map((file, index) => [file.path, fileIds[index]]));
  const cases = [
    ...[...ids].map(
      (id) =>
        `id = ${getUnitsOf(id)} -> ${isBuiltinModule(realm, id) ? (numbers.get(getBuiltinModuleFile(id)) ?? -1) : 0}`,
    ),
    ...(numbers.has(getBuiltinModuleFile("node:events")) && !ids.has(EVENT_TARGET_ID)
      ? [`id = ${getUnitsOf(EVENT_TARGET_ID)} -> ${numbers.get(EVENT_TARGET_MODULE) ?? 0}`]
      : []),
  ];
  return cases.length === 0
    ? "HostBuiltinModule(id) == -2"
    : `HostBuiltinModule(id) ==\n  CASE ${[...cases, "OTHER -> -2"].join("\n    [] ")}`;
};

const PROCESS_WORD = /\bprocess\b/;

const REACT_PATH = /\/node_modules\/react(?:-dom)?\//;

const hasProcessWordInFiles = (files: readonly ProgramFile[]) =>
  files.some((file) =>
    file.cachedMeta !== undefined
      ? file.cachedMeta.hasProcessWord
      : PROCESS_WORD.test(file.sourceFile.text),
  );

const getHostProcessKey = (files: readonly ProgramFile[], entry: string, system: ProgramSystem) =>
  getHostProcessKeyFromHost(hasProcessWordInFiles(files) ? system.getProcess() : undefined, entry);

const getHostProcess = (files: readonly ProgramFile[], entry: string, system: ProgramSystem) =>
  formatHostProcessDef(hasProcessWordInFiles(files) ? system.getProcess() : undefined, entry);

const getHostNavigator = (words: ReadonlySet<string>, system: ProgramSystem) => {
  const host = words.has("navigator") ? system.getNavigator() : undefined;
  return host === undefined
    ? `HostNavigator(key) == IF key = "known" THEN FALSE ELSE Empty`
    : `HostNavigator(key) ==
  CASE key = "known" -> TRUE
    [] key = "userAgent" -> ${getUnitsOf(host.userAgent)}
    [] key = "platform" -> ${getUnitsOf(host.platform)}
    [] key = "language" -> ${getUnitsOf(host.language)}`;
};

const getHostParseDate = (
  text: string,
  words: ReadonlySet<string>,
  realm: HostRealm,
): Pick<CodeDefinition, "code" | "text"> => {
  const parseDate = realm.parseDate;
  if (!words.has("Date") || parseDate === undefined) {
    return { text: "HostParseDate(u) == [found |-> FALSE]" };
  }
  const strings = new Set([
    ...[...text.matchAll(/(["'`])((?:(?!\1)[^\\\n]){1,100})\1/g)].map((match) => match[2]),
    "[object Object]",
    ...STRING_VALUES,
    ...DATE_VALUES,
  ]);
  return {
    code: defineOperator(
      "HostParseDate",
      ["u"],
      onLine(
        withInnerLines(
          caseOf(
            [...strings].map(
              (innerString) =>
                [
                  apply("=", ["u", codeUnits(innerString)]),
                  recordOf([
                    ["found", "TRUE"],
                    ["time", getNumber(parseDate(innerString))],
                  ]),
                ] as const,
            ),
            recordOf([["found", "FALSE"]]),
          ),
          4,
        ),
        2,
      ),
    ),
  };
};

const MODULE_GROUPS = new Set(["79-proxy.tla", "86-promise.tla", "88-modules.tla"]);

const getLaidOutText = (definition: unknown) => {
  const ranges: WeakMap<object, SourceRange> = parenthesizedRanges;
  return JSON.stringify(definition, (_key, value: unknown) =>
    typeof value === "object" && value !== null && ranges.has(value)
      ? { ...value, parenthesized: ranges.get(value) }
      : value,
  );
};

const checkReferenceLayout = (
  laidOut: ReturnType<typeof layOutModule>,
  reference: ReturnType<typeof layOutModule>,
  named: readonly NamedDefinition[],
  referenceNamed: readonly NamedDefinition[],
) => {
  const getWords = (items: readonly NamedDefinition[]) =>
    JSON.stringify(items.map((item) => [item.definition.name, item.names, item.reads]));
  const definitions = laidOut.module.definitions;
  const referenceDefinitions = reference.module.definitions;
  const differing =
    getWords(named) !== getWords(referenceNamed)
      ? "the words of its definitions"
      : laidOut.length !== reference.length || laidOut.getText() !== reference.getText()
        ? "its text"
        : JSON.stringify(laidOut.texts) !== JSON.stringify(reference.texts)
          ? "the texts it adds to TLC's order of strings"
          : definitions.length !== referenceDefinitions.length
            ? "its definitions"
            : definitions.find(
                (definition, position) =>
                  getLaidOutText(definition) !== getLaidOutText(referenceDefinitions[position]),
              )?.name;
  if (differing !== undefined) {
    throw new TlaTypeScriptError(
      `tla-ts's stored code lays out differently from its trees: ${differing}`,
    );
  }
};

interface SourceOptions {
  isModule?: boolean;
  model?: JsTlaSteps;
  system?: ProgramSystem;
  /** Releases the TypeScript project after the last pass that loads imports. */
  releaseParsedFiles?: () => void;
  learned?: readonly LearnedSource[];
  learnedHost?: readonly Value[];
}

const MOST_LEARNED_HOST_KEYS = 20_000;

const isHostKey = (key: Value) => {
  const kind = getSequenceElements(key)?.[0];
  return kind === "intl" || kind === "locale";
};

const getLearnedHostKeys = (keys: readonly Value[], kind: "intl" | "locale") =>
  keys.flatMap((key) => {
    const elements = getSequenceElements(key);
    return elements?.[0] === kind ? [elements[1]] : [];
  });

const getHostAnswer = (key: Value, realm: HostRealm) => {
  const elements = getSequenceElements(key);
  return elements?.[0] === "intl"
    ? getIntlAnswer(elements[1], realm.timeZone)
    : elements?.[0] === "locale"
      ? printCode(getLocaleEntry(realm.getLocale?.(getUnitsText(elements[1]))))
      : undefined;
};

const runtimeHashCache = new WeakMap<JsTlaRuntime, string>();

const getRuntimeHash = (runtime: JsTlaRuntime): string => {
  const cached = runtimeHashCache.get(runtime);
  if (cached !== undefined) return cached;
  const realm = runtime.realm;
  const parts: string[] = [
    String(UNIT_FORMAT_VERSION),
    realm.locale ?? "",
    realm.timeZone ?? "",
    realm.getLocale === undefined ? "0" : "1",
    realm.parseDate === undefined ? "0" : "1",
    getHostRealmFacts(realm),
    JSON.stringify(realm.builtinModules ?? null),
    JSON.stringify(realm.scriptGlobals.map((g) => [g.name, g.record ?? ""])),
    JSON.stringify(realm.moduleGlobals.map((g) => [g.name, g.record ?? ""])),
    JSON.stringify(realm.builtInProperties.map((p) => [p.owner, p.key, p.record ?? ""])),
    JSON.stringify(runtime.families.map((f) => [f.group, f.name])),
    JSON.stringify(runtime.gates.map((g) => [g.group, g.triggers, g.stubs])),
    [...runtime.internalKeys].toSorted().join("\0"),
    [...runtime.resumableSteps].toSorted().join("\0"),
    [...runtime.globals].toSorted().join("\0"),
    String(runtime.names.size),
  ];
  const hash = hashString(parts.join("\x1f"));
  runtimeHashCache.set(runtime, hash);
  return hash;
};

const computeProgramImageKey = (
  files: readonly ProgramFile[],
  fileIds: readonly number[],
  moduleKeys: readonly string[],
  fileName: string,
  isModule: boolean,
  isRunningAgents: boolean,
  model: JsTlaSteps,
  stepsText: string,
  configText: string,
  mostCharacters: number,
  runtime: JsTlaRuntime,
  system: ProgramSystem,
): string => {
  const parts: string[] = [
    "prog",
    String(UNIT_FORMAT_VERSION),
    getRuntimeHash(runtime),
    system.resolvePath(fileName),
    isModule ? "1" : "0",
    isRunningAgents ? "1" : "0",
    String(mostCharacters),
    configText,
    stepsText,
    model.reads ?? "",
    model.refinementKey ?? "",
    model.hasProcess === true ? "1" : "0",
    model.isStrict === true ? "1" : "0",
    model.isCompiled === true ? "1" : "0",
    model.isTest262Host === true ? "1" : "0",
    model.isService === true ? "1" : "0",
    JSON.stringify(model.entries),
    JSON.stringify(model.extensions ?? null),
    JSON.stringify(model.assumptions ?? null),
    model.domTables === undefined
      ? ""
      : JSON.stringify({
          kinds: [...model.domTables.kinds.entries()].map(([k, v]) => [k, [...v]]),
          members: [...model.domTables.members.entries()].map(([k, v]) => [k, [...v]]),
          optional: [...model.domTables.optional],
          initials: model.domTables.initials,
        }),
    getHostProcessKey(files, system.resolvePath(fileName), system),
    JSON.stringify(system.getNavigator() ?? null),
    system.getEnvironmentVariable("NODE_ENV") ?? "",
    String(files.length),
  ];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const resolved = system.resolvePath(file.path);
    const textHash = file.rawTextHash ?? hashString(file.rawText ?? file.sourceFile.text);
    const manifest = file.kind === "module" ? (getTypeModuleManifest(file.path, system) ?? "") : "";
    parts.push(
      file.path,
      resolved,
      file.kind,
      String(fileIds[i]),
      moduleKeys[i],
      textHash,
      file.json ?? "",
      file.isRejected === true ? "1" : "0",
      String(file.facade ?? -1),
      manifest,
      getHostFileLocation(file, system),
      JSON.stringify(
        [...file.targets.entries()].toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
      ),
      JSON.stringify(
        file.failures === undefined
          ? null
          : [...file.failures.entries()]
              .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
              .map(([k, f]) => [k, f.name, f.code, f.message, f.url ?? ""]),
      ),
      JSON.stringify(
        file.missingRequires === undefined ? null : [...file.missingRequires].toSorted(),
      ),
      JSON.stringify(file.exportNames),
      JSON.stringify(file.names ?? null),
    );
  }
  return hashString(parts.join("\0"));
};

export const compileToJsTla = (
  source: string,
  fileName: string,
  runtime: JsTlaRuntime,
  options: SourceOptions = {},
): JsTlaSpec => {
  const isModule = options.isModule ?? false;
  const model = options.model ?? { steps: SCRIPT_STEPS, entries: [] };
  const system = options.system ?? getHostSystem();
  const learned = options.learned ?? [];
  const isRunningAgents = model.isTest262Host === true && /\$262\.agent\b/.test(source);
  const suspendingCalls = isRunningAgents ? AGENT_CALLS : new Map<string, string>();
  const config = isRunningAgents ? AGENT_CONFIG : CONFIG;
  const learnedHost = (options.learnedHost ?? []).slice(0, MOST_LEARNED_HOST_KEYS);
  const isHostLearned = (options.learnedHost ?? []).length >= MOST_LEARNED_HOST_KEYS;
  const learnedHostTexts = new Set(options.learnedHost?.map((key) => formatValue(key)));
  const heapMb = getHeapLimitMb();
  const mostCharacters =
    heapMb === undefined ? MOST_BROWSER_CODE_CHARACTERS : heapMb * CODE_CHARACTERS_PER_HEAP_MB;
  const canUseProgramImage =
    system.isHost &&
    areModuleUnitsEnabled() &&
    globalThis.process?.env.TLA_TS_CODE_TREES === undefined &&
    learned.length === 0 &&
    learnedHost.length === 0 &&
    !isHostLearned;
  const recordedEnvReads = new Map<string, string | undefined>();
  const getTrackedEnv = (name: string) => {
    const val = system.getEnvironmentVariable(name);
    if (!recordedEnvReads.has(name)) recordedEnvReads.set(name, val);
    return val;
  };
  let programImageKey: string | undefined;
  let cachedImage: CompiledProgramImage | undefined;
  let cachedEntryCache: JsTlaEntryCacheInfo | undefined;
  let cachedTypelessModules: ReturnType<typeof getTypelessModules> extends Map<unknown, infer V>
    ? V[] | undefined
    : undefined;
  let precomputedSteps: string | undefined;
  const compiled = atSourceLocations(fileName, system, (names) => {
    const load = (isPruned: boolean) =>
      loadFiles(
        source.toWellFormed(),
        fileName,
        isModule,
        model,
        names,
        system,
        runtime.realm,
        isPruned,
      );
    const pruned = getOutcome(() => load(true));
    const loaded =
      "value" in pruned && (!pruned.value.isPruning || isHostProcess(pruned.value.files))
        ? pruned.value.files
        : load(false).files;
    options.releaseParsedFiles?.();
    const linking = getLinking(loaded, system, runtime.realm);
    const typeless = getTypelessModules(linking, isLinkedSyncEntry(fileName, system));
    const failure = linking.failure;
    if (typeof failure === "object" && failure.stderr !== undefined) {
      throw new TlaLinkError(
        `tla-ts can't run a program whose graph of ES modules Node fails to link: ${failure.name}${failure.code === "" ? "" : ` [${failure.code}]`}: ${failure.message}`,
        failure.stderr,
        [...typeless.values()],
      );
    }
    const warning = loaded.find(
      (file) =>
        file.warning !== undefined &&
        (file.warning.kind === "commonjs" || !typeless.has(file.warning.manifest)),
    )?.warning;
    if (warning !== undefined) throw warning.stop;
    const moduleKeys = getModuleKeys(loaded, system);
    if (canUseProgramImage && loaded.length >= 1) {
      const candidateIds = moduleKeys.map(getModuleId);
      const candidateSteps = isRunningAgents
        ? model.agentSteps
        : typeof model.steps === "string"
          ? model.steps
          : model.steps(loaded, candidateIds);
      if (candidateSteps !== undefined) {
        precomputedSteps = candidateSteps;
        programImageKey = computeProgramImageKey(
          loaded,
          candidateIds,
          moduleKeys,
          fileName,
          isModule,
          isRunningAgents,
          model,
          candidateSteps,
          config,
          mostCharacters,
          runtime,
          system,
        );
        const found = loadCompiledProgramImage(programImageKey);
        if (found !== undefined) {
          let envMatches = true;
          for (let i = 0; i < found.envReads.length; i++) {
            const [envName, envVal] = found.envReads[i];
            if (system.getEnvironmentVariable(envName) !== envVal) {
              envMatches = false;
              break;
            }
          }
          if (envMatches) {
            const hasProc = hasProcessWordInFiles(loaded);
            const resolvedEntry = system.resolvePath(fileName);
            const host = hasProc ? system.getProcess() : undefined;
            const nextParts = patchProgramHostProcess(found.parts, host, resolvedEntry);
            cachedImage =
              nextParts === found.parts
                ? found
                : { ...found, parts: nextParts, stringModuleBytes: undefined };
            cachedEntryCache =
              programImageKey === undefined
                ? undefined
                : {
                    programImageKey,
                    hasProcessWord: hasProc,
                    hostProcessKey: getHostProcessKeyFromHost(host, resolvedEntry),
                    navigatorKey: JSON.stringify(system.getNavigator() ?? null),
                    envReads: found.envReads,
                  };
            cachedTypelessModules = [...typeless.values()];
            return undefined;
          }
        }
      }
    }
    for (let i = 0; i < loaded.length; i++) {
      const envReads = loaded[i].cachedMeta?.envReads;
      if (envReads !== undefined) {
        for (let j = 0; j < envReads.length; j++) {
          if (!recordedEnvReads.has(envReads[j][0])) {
            recordedEnvReads.set(envReads[j][0], envReads[j][1]);
          }
        }
      }
    }
    const specialized = specialize(
      loaded,
      moduleKeys,
      getEvalSources(loaded, parseEvalSource, parseFunctionSource, parseAgentSource, learned),
      new Set([...runtime.internalKeys, ...model.entries]),
      getTrackedEnv,
      new Set([
        ...runtime.globals,
        ...runtime.realm.scriptGlobals.map((global) => global.name),
        ...runtime.realm.moduleGlobals.map((global) => global.name),
      ]),
      { hasFrameLocals: !isRunningAgents },
    );
    const findTimerValue = (node: ts.Node): ts.Node | undefined =>
      isIdentifier(node) &&
      node.text === "setTimeout" &&
      !(
        isCallExpression(node.parent) &&
        node.parent.expression === node &&
        isExpressionStatement(node.parent.parent)
      ) &&
      !(
        (isPropertyAccessExpression(node.parent) ||
          isPropertyAssignment(node.parent) ||
          isPropertyDeclaration(node.parent) ||
          isPropertySignature(node.parent) ||
          isMethodDeclaration(node.parent) ||
          isMethodSignature(node.parent)) &&
        node.parent.name === node
      )
        ? node
        : forEachChild(node, findTimerValue);
    const timerValue =
      !isModule && specialized.identifiers.has("setTimeout")
        ? loaded
            .map((file) => {
              if (file.cachedMeta !== undefined && !file.cachedMeta.hasTimerValue) return undefined;
              if (file.ensureSourceFile !== undefined) {
                file.sourceFile = file.ensureSourceFile();
                file.ensureSourceFile = undefined;
              }
              return findTimerValue(file.sourceFile);
            })
            .find((node) => node !== undefined)
        : undefined;
    if (timerValue !== undefined) {
      throw new TlaTypeScriptError("tla-ts can't read the value of setTimeout", timerValue);
    }
    return {
      files: loaded,
      moduleKeys,
      program: specialized,
      typelessModules: [...typeless.values()],
    };
  });
  if (cachedImage !== undefined) {
    const code = layOutLazyProgramCode(
      cachedImage.rows,
      cachedImage.parts,
      cachedImage.shipped,
      cachedImage.texts,
      programImageKey,
      cachedImage.stringModuleBytes,
      cachedImage.treeNameIndex,
    );
    const view = runtime.getView(cachedImage.viewNames, cachedImage.leafNames);
    return {
      name: "Program",
      source: ROOT,
      config: cachedImage.config,
      regions: [...cachedImage.regions],
      loadModule: code.loadModule,
      codeLength: cachedImage.codeLength,
      preparedModules: [...runtime.modules, view, code.programCode],
      typelessModules: cachedTypelessModules ?? [],
      learnKeys: (keys) =>
        compileToJsTla(source, fileName, runtime, {
          isModule,
          model,
          system,
          learned: [
            ...learned,
            ...keys.filter((key) => key === undefined || !isHostKey(key)).map(getLearnedSource),
          ],
          learnedHost: [
            ...(options.learnedHost ?? []),
            ...new Map(
              keys.flatMap((key): [string, Value][] =>
                key !== undefined && isHostKey(key) ? [[formatValue(key), key]] : [],
              ),
            ).values(),
          ],
        }),
      answerHost:
        runtime.realm.getLocale === undefined || isHostLearned
          ? undefined
          : (key) =>
              learnedHostTexts.has(formatValue(key))
                ? undefined
                : getHostAnswer(key, runtime.realm),
      entryCache: cachedEntryCache,
    };
  }
  if (compiled === undefined) {
    throw new TlaTypeScriptError("tla-ts failed to compile the program");
  }
  const files = compiled.files;
  const fileIds = compiled.moduleKeys.map(getModuleId);
  const program = compiled.program;
  const words = new Set([...program.words, ...model.entries]);
  const hostOnly = isModule
    ? undefined
    : (runtime.realm.scriptGlobals.find(
        (global) => program.identifiers.has(global.name) && global.record === undefined,
      )?.name ?? runtime.realm.builtInProperties.find((property) => words.has(property.key))?.key);
  if (hostOnly !== undefined) {
    throw new TlaTypeScriptError(
      `tla-ts can't run the host's ${hostOnly}, which JS.tla leaves out`,
    );
  }
  const isQueuing =
    isModule ||
    program.isAsync ||
    words.has("Promise") ||
    words.has("then") ||
    program.identifiers.has("setTimeout");
  const hostProperties = isModule
    ? [
        ...runtime.realm.moduleGlobals.filter((global) => words.has(global.name)),
        ...runtime.realm.builtInProperties.filter(
          (property) =>
            words.has(property.key) ||
            (property.owner === "Error" && property.key === "stackTraceLimit"),
        ),
      ].flatMap((property) => property.record ?? [])
    : [
        ...runtime.realm.scriptGlobals.flatMap((global) =>
          words.has(global.name) && global.record !== undefined ? [global.record] : [],
        ),
        ...(model.hasProcess !== true || !program.identifiers.has("process")
          ? []
          : runtime.realm.moduleGlobals.flatMap((global) =>
              global.name === "process" && global.record !== undefined ? [global.record] : [],
            )),
      ];
  const isIncluded = (gate: JsTlaRuntime["gates"][number]) =>
    ((isModule || files.length > 1 || hostProperties.length > 0) &&
      MODULE_GROUPS.has(gate.group)) ||
    (isQueuing && gate.group === "86-promise.tla") ||
    (gate.group === "77-json.tla" && files.some((file) => file.kind === "json")) ||
    (gate.group === "87-eval.tla" && program.evals !== undefined) ||
    (isRunningAgents && gate.triggers.includes("createRealm")) ||
    (isModule && gate.group === "84" && words.has("TextEncoder")) ||
    [...gate.triggers].some((word) => words.has(word));
  const included = runtime.gates.filter(isIncluded);
  const kept = new Set(included.flatMap((gate) => gate.reached));
  const leaves = runtime.gates
    .filter((gate) => !isIncluded(gate))
    .flatMap((gate) => gate.stubs)
    .filter((stub) => !kept.has(stub.name));
  const leftOut = new Set(
    runtime.gates.filter((gate) => !isIncluded(gate)).map((gate) => gate.group),
  );
  const hostIndex = files.findIndex((file) => file.kind === "host");
  const hostFile = hostIndex === -1 ? 0 : fileIds[hostIndex];
  const eventTargetIndex = files.findIndex((file) => file.path === EVENT_TARGET_MODULE);
  const defineHost =
    eventTargetIndex === -1
      ? "DefineHost(s, HostProperties)"
      : `LET e == DefineHost(s, HostProperties) IN IF IsAbrupt(e) THEN e ELSE SetupEventTarget(e.s, ${fileIds[eventTargetIndex]})`;
  const hostImport =
    hostFile === 0
      ? defineHost
      : `LET g == ${defineHost} IN IF IsAbrupt(g) THEN g ELSE SetupHostImport(g.s, ${hostFile})`;
  const runJobs =
    "LET j == RunJobs(p.s) IN IF IsAbrupt(j) THEN j ELSE LET u == UnhandledRejection(j.s) IN IF IsAbrupt(u) THEN u ELSE";
  const getEnd = (tasks: string) =>
    model.entries.length === 0 && words.has("MessageChannel")
      ? `LET w == ${tasks} IN IF ~IsAbrupt(w) /\\ IsPortListening(w.s) THEN Assert(FALSE, "tla-ts can't end a program whose MessagePort listens, which keeps Node running") ELSE w`
      : tasks;
  const run =
    files[0].kind === "module"
      ? `RunProgram(s) == LET h == ${hostImport} IN IF IsAbrupt(h) THEN h ELSE LET p == Program(h.s) IN IF IsAbrupt(p) THEN ExplainEntry(p, ${fileIds[0]}) ELSE LET j == RunJobs(p.s) IN IF IsAbrupt(j) THEN j ELSE IF Slots(j.s, Val(p)).state = "rejected" THEN ExplainEntry(Abrupt(j.s, Completion("throw", Slots(j.s, Val(p)).result, [kind |-> "module"])), ${fileIds[0]}) ELSE LET u == UnhandledRejection(j.s) IN IF IsAbrupt(u) THEN u ELSE LET t == ${getEnd("RunTasks(u.s)")} IN IF IsAbrupt(t) THEN t ELSE IF Slots(t.s, Val(p)).state = "pending" THEN LET e == ThrowError(t.s, "Error") IN [e EXCEPT !.c.target = [kind |-> "unsettled"]] ELSE t`
      : isModule
        ? `RunProgram(s) == LET h == ${hostImport} IN IF IsAbrupt(h) THEN h ELSE LET p == Program(h.s) IN IF IsAbrupt(p) THEN p ELSE ${runJobs} ${getEnd("RunTasks(u.s)")}`
        : hostFile !== 0
          ? `RunProgram(s) == LET h == SetupHostImport(s, ${hostFile}) IN IF IsAbrupt(h) THEN h ELSE LET p == Program(h.s) IN IF IsAbrupt(p) THEN p ELSE ${runJobs} RunTasks(u.s)`
          : isQueuing
            ? `RunProgram(s) == LET p == Program(s) IN IF IsAbrupt(p) THEN p ELSE ${runJobs} RunTasks(u.s)`
            : "RunProgram(s) == Program(s)";
  const isHosted = !isModule && hostProperties.length > 0;
  const hosted = isHosted
    ? run.replace(
        "RunProgram(s) ==",
        "RunProgram(start) == LET host == DefineHost(start, HostProperties) IN IF IsAbrupt(host) THEN host ELSE LET s == host.s IN",
      )
    : run;
  const hasAgents = isRunningAgents ? "TRUE" : "FALSE";
  const runProgram =
    model.isTest262Host === true
      ? run.replace(
          "RunProgram(s) ==",
          isHosted
            ? `RunProgram(start) == LET context == DefineContextHost262(start, ${hasAgents}) IN IF IsAbrupt(context) THEN context ELSE LET host == DefineHost(context.s, HostProperties) IN IF IsAbrupt(host) THEN host ELSE LET s == host.s IN`
            : `RunProgram(start) == LET host == DefineContextHost262(start, ${hasAgents}) IN IF IsAbrupt(host) THEN host ELSE LET s == host.s IN`,
        )
      : `${hosted.replace(/^RunProgram\((\w+)\) == /, "RunProgram($1) == ProgramEnd(")})`;
  const getFileText = (file: ProgramFile) => file.rawText ?? file.sourceFile.text;
  let joinedFileText: string | undefined;
  const getJoinedFileText = () => (joinedFileText ??= files.map(getFileText).join("\n"));
  const intl = getHostIntl(
    files.map((file) => ({
      cacheKey: file.rawTextHash,
      getSourceFile: () => {
        if (file.ensureSourceFile !== undefined) {
          file.sourceFile = file.ensureSourceFile();
          file.ensureSourceFile = undefined;
        }
        return file.sourceFile;
      },
    })),
    runtime.realm.getLocale === undefined ? new Set<string>() : words,
    getLearnedHostKeys(learnedHost, "intl"),
    runtime.realm.timeZone,
  );
  const hostDefinitions: CodeDefinition[] = [
    {
      name: "HostProperties",
      arity: 0,
      text: `HostProperties == <<${hostProperties.join(", ")}>>`,
    },
    {
      name: "HostTimeZone",
      arity: 1,
      ...(words.has("Temporal") ||
      files.some((file) =>
        file.cachedMeta !== undefined
          ? file.cachedMeta.hasTimeZoneWord
          : /\btimeZone\b/.test(file.sourceFile.text),
      )
        ? getHostIntlDataSync().getHostTimeZone(
            [
              ...files.map(getFileText),
              ...(typeof model.steps === "string"
                ? [...model.steps.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((found) =>
                    JSON.stringify(found[1]),
                  )
                : []),
            ].join("\n"),
            runtime.realm,
          )
        : { text: `HostTimeZone(key) == [found |-> "unknown"]` }),
    },
    {
      name: "HostDateFormat",
      arity: 1,
      text:
        runtime.realm.locale === "en-US" &&
        runtime.realm.timeZone === "UTC" &&
        ((words.has("Temporal") && words.has("toLocaleString")) ||
          (words.has("DateTimeFormat") && words.has("format")))
          ? getHostIntlDataSync().getHostDateFormat(words, runtime.realm)
          : `HostDateFormat(key) == [found |-> "unknown"]`,
    },
    {
      name: "HostRealmFact",
      arity: 1,
      text: getHostRealmFacts(runtime.realm),
    },
    {
      name: "HostParseDate",
      arity: 1,
      ...getHostParseDate(getJoinedFileText(), words, runtime.realm),
    },
    ...intl.definitions,
    ...(words.has("Temporal")
      ? getHostIntlDataSync().getHostCalendars(getJoinedFileText(), words)
      : [
          {
            name: "HostCalendarYear",
            arity: 1,
            text: `HostCalendarYear(key) == [found |-> "unknown"]`,
          },
          {
            name: "HostCalendarMonthDay",
            arity: 1,
            text: `HostCalendarMonthDay(key) == [found |-> "unknown"]`,
          },
        ]),
    {
      name: "HostLocale",
      arity: 1,
      ...getHostLocale(
        getJoinedFileText(),
        words,
        intl.strings,
        intl.literals,
        runtime.realm,
        getLearnedHostKeys(learnedHost, "locale").map(getUnitsText),
      ),
    },
    {
      name: "HostFileLocation",
      arity: 1,
      text: `HostFileLocation(file) ==\n  CASE ${files.map((file, index) => `file = ${fileIds[index]} -> ${getHostFileLocation(file, system)}`).join("\n    [] ")}`,
    },
    {
      name: "HostProcess",
      arity: 1,
      text: getHostProcess(files, system.resolvePath(fileName), system),
    },
    {
      name: "HostBuiltinModule",
      arity: 1,
      text: getHostBuiltinModule(files, fileIds, runtime.realm),
    },
    {
      name: "HostNavigator",
      arity: 1,
      text: getHostNavigator(program.words, system),
    },
    {
      name: "HostFilePath",
      arity: 1,
      text: `HostFilePath(file) ==\n  CASE ${files.map((file, index) => `file = ${fileIds[index]} -> ${file.kind === "module" ? getUnitsOf(system.resolvePath(file.path)) : "Empty"}`).join("\n    [] ")}`,
    },
    {
      name: "HostModulePackageJson",
      arity: 1,
      text: `HostModulePackageJson(file) ==\n  CASE ${files
        .map((file, index) => {
          const manifest =
            file.kind === "module" ? getTypeModuleManifest(file.path, system) : undefined;
          return `file = ${fileIds[index]} -> ${manifest === undefined ? "Empty" : getUnitsOf(manifest)}`;
        })
        .join("\n    [] ")}`,
    },
    {
      name: "HostReactFile",
      arity: 1,
      text: `HostReactFile(file) == file \\in {${files.flatMap((file, index) => (REACT_PATH.test(system.resolvePath(file.path)) ? [fileIds[index]] : [])).join(", ")}}`,
    },
    {
      name: "HostFileIds",
      arity: 0,
      text: `HostFileIds == <<${fileIds.join(", ")}>>`,
    },
    {
      name: "HostEntryFile",
      arity: 0,
      text: "HostEntryFile == HostFileIds[1]",
    },
    {
      name: "HostDefaultStackTraceLimit",
      arity: 1,
      // A script, whose realm lacks the host's Error.stackTraceLimit, has Node's default.
      text: `HostDefaultStackTraceLimit(file) == ${isModule ? -1 : 10}`,
    },
    {
      name: "HostEntryFrames",
      arity: 1,
      text: `HostEntryFrames(file) == ${files[0].kind === "module" ? `<<${ENTRY_MODULE_FRAMES.map(getUnitsOf).join(", ")}>>` : "Empty"}`,
    },
    {
      name: "RunProgram",
      arity: 1,
      text: runProgram,
    },
    ...(model.domTables !== undefined
      ? buildDomDefinitions(model.domTables)
      : [{ name: "HostDomOwners", arity: 3, text: "HostDomOwners(kind, fallback, key) == {}" }]),
    {
      name: "SettleJobs",
      arity: 1,
      text: isQueuing
        ? `SettleJobs(s) == ${runJobs.replaceAll("p.s", "s")} RunTasks(u.s)`
        : "SettleJobs(s) == Ok(s, Undefined)",
    },
    ...(program.evals === undefined && !isRunningAgents ? [] : [LEARN_EVAL]),
    ...(program.evals === undefined
      ? []
      : getEvalDefinitions(program.evals.entries, program.evals.functions, learned)),
    ...(isRunningAgents ? getAgentDefinitions(program.agents, learned) : []),
    {
      name: "CallBuiltin",
      arity: 6,
      text: getCallBuiltin(
        "CallBuiltin",
        runtime.families.filter((family) => !leftOut.has(family.group)),
        LOCALE_METHODS,
      ),
    },
  ];
  const store = getCodeStore();
  const referenceTrees =
    globalThis.process?.env.TLA_TS_CODE_TREES === undefined
      ? undefined
      : [...program.definitions, ...hostDefinitions].map((definition): CodeDefinition =>
          definition.code === undefined
            ? definition
            : {
                name: definition.name,
                arity: definition.arity,
                tree: materializeDefinition(store, definition.code),
              },
        );
  const suspension = suspendDefinitions(
    [...program.definitions, ...hostDefinitions],
    runtime.resumableSteps,
    program.loopNames,
    suspendingCalls,
  );
  const suspended = suspension.definitions;
  const getDefinitionFiles = () =>
    new Map(
      program.definitions.map((definition, index) => [
        definition.name,
        program.definitionFiles[index],
      ]),
    );
  const getTooLong = (
    count: string,
    definitionFiles: ReadonlyMap<string, number>,
    measured: readonly CodeDefinition[],
    sizes: readonly number[],
  ) => {
    const fileSizes = files.map(() => 0);
    for (const [index, definition] of measured.entries()) {
      const file = definitionFiles.get(definition.name) ?? 0;
      if (file > 0) fileSizes[file - 1] += sizes[index];
    }
    const largest = files
      .map((file, index) => ({ path: file.path, size: fileSizes[index] }))
      .filter((file) => file.size > 0)
      .sort((left, right) => right.size - left.size)
      .slice(0, 10);
    return new TlaTypeScriptError(
      `tla-ts can't check a program whose TLA+ spec has more than ${mostCharacters} characters${heapMb === undefined ? "" : ` with Node's heap of ${heapMb} MB`}: this program's has ${count}, which a check would parse and run past the heap.${heapMb === undefined ? "" : " Node's --max-old-space-size flag gives it a larger heap."} Its largest files by characters are ${largest.map((file) => `${file.path} (${file.size})`).join(", ")}`,
    );
  };
  if (store.size * CHARACTERS_PER_NODE > mostCharacters) {
    const leastLengths = getLeastLengths(suspended);
    const least = leastLengths.reduce((total, size) => total + size, -1);
    if (least > mostCharacters) {
      throw getTooLong(`more than ${least - 1}`, getDefinitionFiles(), suspended, leastLengths);
    }
  }
  const fileByTextId = new Int32Array(store.texts.length);
  let fallbackFileNumbers: Map<string, number> | undefined;
  {
    const programDefs = program.definitions;
    const programDefFiles = program.definitionFiles;
    for (let index = 0; index < programDefs.length; index++) {
      const definition = programDefs[index];
      const file = programDefFiles[index];
      if (definition.code !== undefined) {
        const id = store.names[definition.code];
        if (store.texts[id] === definition.name) fileByTextId[id] = file;
      } else {
        fallbackFileNumbers ??= new Map();
        fallbackFileNumbers.set(definition.name, file);
      }
    }
  }
  const collectedNames: CollectedNames | undefined =
    referenceTrees === undefined ? { list: [], add: () => {} } : undefined;
  const named = compactCode(suspended, referenceTrees !== undefined, collectedNames);
  const definitions = named.map((item) => item.definition);
  const bound =
    collectedNames?.lengthUpperBound !== undefined &&
    collectedNames.lengthUpperBound <= mostCharacters
      ? collectedNames.lengthUpperBound
      : getStoredLengthUpperBound(store, definitions, mostCharacters);
  if (bound > mostCharacters) {
    const sizes = definitions.map(
      (definition) =>
        1 +
        (definition.code === undefined
          ? (definition.text ?? "").length
          : getStoredCodeLength(definition.code)),
    );
    const length = sizes.reduce((total, size) => total + size, -1);
    if (length > mostCharacters) {
      const definitionFiles = getDefinitionFiles();
      const hostNames = new Set(hostDefinitions.map((definition) => definition.name));
      for (const item of named) {
        const file = definitionFiles.get(item.definition.name) ?? 0;
        if (file === 0) continue;
        if (item.readIdsBuf !== undefined) {
          const rStart = item.readStart ?? 0;
          const rEnd = item.readEnd ?? rStart;
          for (let readIndex = rStart; readIndex < rEnd; readIndex++) {
            const read = store.texts[item.readIdsBuf[readIndex]];
            if (!definitionFiles.has(read) && !hostNames.has(read)) definitionFiles.set(read, file);
          }
        } else if (item.readTextIds !== undefined) {
          for (let readIndex = 0; readIndex < item.readTextIds.length; readIndex++) {
            const read = store.texts[item.readTextIds[readIndex]];
            if (!definitionFiles.has(read) && !hostNames.has(read)) definitionFiles.set(read, file);
          }
        } else {
          for (const read of item.reads) {
            if (!definitionFiles.has(read) && !hostNames.has(read)) definitionFiles.set(read, file);
          }
        }
      }
      throw getTooLong(String(length), definitionFiles, definitions, sizes);
    }
  }
  const steps =
    precomputedSteps ??
    (isRunningAgents
      ? model.agentSteps
      : typeof model.steps === "string"
        ? model.steps
        : model.steps(files, fileIds));
  if (steps === undefined) {
    throw new TlaTypeScriptError("tla-ts can't run test262's agents without their steps");
  }
  const textCount = store.texts.length;
  const seenDefBits = new Uint32Array((textCount + 31) >>> 5);
  const runtimeBits = new Uint32Array((textCount + 31) >>> 5);
  for (const runtimeName of runtime.names) {
    const id = store.textIds.get(runtimeName);
    if (id !== undefined) runtimeBits[id >>> 5] |= 1 << (id & 31);
  }
  const seenDefFallback = new Set<string>();
  let twice: string | undefined;
  for (let index = 0; index < definitions.length; index++) {
    const definition = definitions[index];
    const name = definition.name;
    if (definition.code !== undefined) {
      const id = store.names[definition.code];
      const word = id >>> 5;
      const bit = 1 << (id & 31);
      if ((seenDefBits[word] & bit) !== 0 || (runtimeBits[word] & bit) !== 0) {
        twice = name;
        break;
      }
      seenDefBits[word] |= bit;
    } else {
      const id = store.textIds.get(name);
      if (id !== undefined) {
        const word = id >>> 5;
        const bit = 1 << (id & 31);
        if ((seenDefBits[word] & bit) !== 0 || (runtimeBits[word] & bit) !== 0) {
          twice = name;
          break;
        }
        seenDefBits[word] |= bit;
      } else {
        if (seenDefFallback.has(name) || runtime.names.has(name)) {
          twice = name;
          break;
        }
        seenDefFallback.add(name);
      }
    }
  }
  const hasSeenDef = (name: string) => {
    const id = store.textIds.get(name);
    if (id !== undefined) return (seenDefBits[id >>> 5] & (1 << (id & 31))) !== 0;
    return seenDefFallback.has(name);
  };
  const markSeenDef = (name: string) => {
    const id = store.textIds.get(name);
    if (id !== undefined) seenDefBits[id >>> 5] |= 1 << (id & 31);
    else seenDefFallback.add(name);
  };
  if (twice === undefined) {
    for (const match of steps.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)(?:\([^)\n]*\))? ==/gm)) {
      const name = match[1];
      if (hasSeenDef(name) || runtime.names.has(name)) {
        twice = name;
        break;
      }
      markSeenDef(name);
    }
  }
  if (twice !== undefined) {
    throw new TlaTypeScriptError(
      `tla-ts can't name ${twice} in TLA+, which the program's spec defines twice or its runtime declares`,
    );
  }
  const stepDefinitions = new Map(
    [...steps.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)(?:\([^)\n]*\))? ==/gm)]
      .toReversed()
      .map((match) => [match[1], match.index] as const),
  );
  const rebound = getBindings(steps).find(
    (binding) =>
      runtime.names.has(binding.name) ||
      (hasSeenDef(binding.name) && !stepDefinitions.has(binding.name)) ||
      (stepDefinitions.get(binding.name) ?? Infinity) < binding.index,
  )?.name;
  if (rebound !== undefined) {
    throw new TlaTypeScriptError(
      `tla-ts can't name ${rebound} in TLA+, which the program's spec binds again after it defines it`,
    );
  }
  let rawViewNames: string[];
  if (collectedNames !== undefined) {
    forEachTextName(`${steps}\n${model.reads ?? ""}\n${ROOT}\n${config}`, collectedNames.add);
    rawViewNames = collectedNames.list;
  } else {
    const names = new Set<string>();
    const addName = (name: string) => names.add(name);
    for (const item of named) for (const name of item.names) addName(name);
    forEachTextName(`${steps}\n${model.reads ?? ""}\n${ROOT}\n${config}`, addName);
    rawViewNames = [...names];
  }
  const viewNames: string[] = [];
  for (let i = 0; i < rawViewNames.length; i++) {
    const name = rawViewNames[i];
    if (runtime.names.has(name)) viewNames.push(name);
  }
  const view = runtime.getView(
    viewNames,
    leaves.map((leaf) => leaf.name),
  );
  const viewed = new Set(view.module.definitions.map((definition) => definition.name));
  const stubs = leaves.filter((leaf) => viewed.has(leaf.name));
  const moduleBlocks = getModuleBlocks(files, compiled.moduleKeys);
  const fileCount = files.length;
  const glueBlock = moduleBlocks.length;
  let totalRankedFiles = 0;
  for (let blockIndex = 0; blockIndex < moduleBlocks.length; blockIndex++) {
    totalRankedFiles += moduleBlocks[blockIndex].length;
  }
  const blockByFile = new Int32Array(fileCount + 1);
  const positionByFile = new Int32Array(fileCount + 1);
  blockByFile.fill(glueBlock);
  positionByFile.fill(totalRankedFiles);
  let rankedPosition = 0;
  for (let blockIndex = 0; blockIndex < moduleBlocks.length; blockIndex++) {
    const block = moduleBlocks[blockIndex];
    for (let fileIndex = 0; fileIndex < block.length; fileIndex++) {
      const fileNumber = block[fileIndex] + 1;
      if (fileNumber <= fileCount) {
        blockByFile[fileNumber] = blockIndex;
        positionByFile[fileNumber] = rankedPosition;
      }
      rankedPosition++;
    }
  }
  const fillStoredRanks = (
    items: readonly NamedDefinition[],
    blocks: Int32Array,
    rankPositions: Int32Array,
  ) => {
    for (let index = 0; index < items.length; index++) {
      const definition = items[index].definition;
      let file = 0;
      if (definition.code !== undefined) {
        const id = store.names[definition.code];
        if (id < fileByTextId.length) file = fileByTextId[id];
      } else {
        const id = store.textIds.get(definition.name);
        if (id !== undefined && id < fileByTextId.length) file = fileByTextId[id];
        if (file === 0 && fallbackFileNumbers !== undefined) {
          file = fallbackFileNumbers.get(definition.name) ?? 0;
        }
      }
      blocks[index] = blockByFile[file];
      rankPositions[index] = positionByFile[file];
    }
  };
  const hostLearn = isHostLearned
    ? `ProgramHostLearn(key) == Assert(FALSE, "tla-ts can't learn more than ${MOST_LEARNED_HOST_KEYS} answers of the host's Intl as the program runs")`
    : `ProgramHostLearn(key) == [found |-> "unknown"]`;
  const codeArgs = model.extensions?.includes("ESCanonical") ? suspension.codeArgs : undefined;
  const getParts = <Tree>(
    blocks: readonly DefinitionBlock[],
    getTree: (definition: CodeDefinition) => Tree | undefined,
  ) => {
    const assumptions = model.assumptions ?? [];
    let total =
      2 +
      program.bases.length +
      stubs.length +
      1 +
      assumptions.length +
      1 +
      (codeArgs === undefined ? 0 : 1) +
      2;
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
      const block = blocks[blockIndex];
      total += block.sorted.length + block.recursive.size;
    }
    // eslint-disable-next-line unicorn/no-new-array
    const out = new Array<string | Tree>(total);
    let cursor = 0;
    out[cursor++] = "---- MODULE ProgramCode ----";
    out[cursor++] = `EXTENDS ${["ESRuntime", ...(model.extensions ?? [])].join(", ")}`;
    for (let i = 0; i < program.bases.length; i++) out[cursor++] = program.bases[i];
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
      const block = blocks[blockIndex];
      const sorted = block.sorted;
      if (block.recursive.size > 0) {
        const recursive = block.recursive;
        for (let i = 0; i < sorted.length; i++) {
          const definition = sorted[i];
          if (recursive.has(definition.name)) {
            let params = "";
            for (let arg = 0; arg < definition.arity; arg++) {
              params += arg === 0 ? "_" : ", _";
            }
            out[cursor++] = `RECURSIVE ${definition.name}(${params})`;
          }
        }
      }
      for (let i = 0; i < sorted.length; i++) {
        const definition = sorted[i];
        out[cursor++] = getTree(definition) ?? definition.text ?? "";
      }
    }
    for (let i = 0; i < stubs.length; i++) {
      const stub = stubs[i];
      out[cursor++] =
        `Stub${stub.name}(${Array.from({ length: stub.arity }, (_value, index) => `p${index + 1}`).join(", ")}) == Assert(FALSE, "tla-ts can't run ${stub.name}, which this program's spec leaves out of JS.tla")`;
    }
    out[cursor++] = steps;
    for (let i = 0; i < assumptions.length; i++) out[cursor++] = assumptions[i];
    out[cursor++] = hostLearn;
    if (codeArgs !== undefined) out[cursor++] = codeArgs;
    out[cursor++] = "====";
    out[cursor++] = "";
    out.length = cursor;
    return out;
  };
  const parts = getParts(
    getDefinitionBlocks(named, moduleBlocks.length, fillStoredRanks),
    (definition) => definition.code,
  );
  const code = layOutProgramCode(parts, programImageKey);
  const laidOut = code.laidOut;
  if (referenceTrees !== undefined) {
    const reference = compact(
      suspendDefinitions(referenceTrees, runtime.resumableSteps, program.loopNames, suspendingCalls)
        .definitions,
    );
    const referenceFileNumbers = getDefinitionFiles();
    const fillReferenceRanks = (
      items: readonly NamedDefinition[],
      blocks: Int32Array,
      rankPositions: Int32Array,
    ) => {
      for (let index = 0; index < items.length; index++) {
        const file = referenceFileNumbers.get(items[index].definition.name) ?? 0;
        blocks[index] = blockByFile[file];
        rankPositions[index] = positionByFile[file];
      }
    };
    checkReferenceLayout(
      laidOut,
      layOutModule(
        "ProgramCode",
        getParts(
          getDefinitionBlocks(reference, moduleBlocks.length, fillReferenceRanks),
          (definition) => definition.tree,
        ),
      ),
      named,
      reference,
    );
  }
  const finalConfig = [
    config,
    ...stubs.map((stub) => `CONSTANT ${stub.name} <- Stub${stub.name}`),
    ...(codeArgs === undefined ? [] : ["CONSTANT CodeArgs <- ProgramCodeArgs"]),
    ...(program.evals === undefined
      ? []
      : [
          "CONSTANT PerformEval <- EvalPerform",
          "CONSTANT CreateDynamicFunction <- DynamicFunctionCreate",
        ]),
    "",
  ].join("\n");
  let missEntryCache: JsTlaEntryCacheInfo | undefined;
  if (programImageKey !== undefined && code.programCode.layout !== undefined) {
    const savedEnvReads = [...recordedEnvReads.entries()];
    const encodedStringGraph = encodeGraph(code.laidOut.stringModule);
    const converted = convertStreamToBinary(
      encodedStringGraph.stream,
      encodedStringGraph.tables[3],
      encodedStringGraph.tables[5],
    );
    const binaryTables = encodedStringGraph.tables.slice() as typeof encodedStringGraph.tables;
    if (converted.starts !== undefined) binaryTables[3] = converted.starts;
    if (converted.lazyStarts !== undefined) binaryTables[5] = converted.lazyStarts;
    const headerBytes = new TextEncoder().encode(
      JSON.stringify({
        tables: binaryTables,
        stream: "",
        ...(encodedStringGraph.bytes === undefined ? {} : { bytes: encodedStringGraph.bytes }),
      }),
    );
    const stringModuleBytes = new Uint8Array(
      4 + headerBytes.byteLength + converted.bytes.byteLength,
    );
    new DataView(stringModuleBytes.buffer).setInt32(0, headerBytes.byteLength, true);
    stringModuleBytes.set(headerBytes, 4);
    stringModuleBytes.set(converted.bytes, 4 + headerBytes.byteLength);
    const stringModule = code.laidOut.stringModule;
    const smDefs = stringModule.definitions;
    const extraDefLines = new Int32Array(smDefs.length);
    // eslint-disable-next-line unicorn/no-new-array
    const extraDefNames = new Array<string>(smDefs.length);
    for (let i = 0; i < smDefs.length; i++) {
      extraDefLines[i] = smDefs[i].location.line;
      extraDefNames[i] = smDefs[i].name;
    }
    const smUnits = stringModule.units;
    const extraUnitLines = new Int32Array(smUnits.length);
    for (let i = 0; i < smUnits.length; i++) {
      extraUnitLines[i] = getModuleUnitLocation(smUnits[i]).line;
    }
    saveCompiledProgramImage(programImageKey, {
      rows: code.programCode.layout.rows,
      parts: code.programCode.layout.parts,
      shipped: code.programCode.layout.shipped,
      texts: code.laidOut.texts,
      codeLength: laidOut.length,
      config: finalConfig,
      viewNames,
      leafNames: leaves.map((leaf) => leaf.name),
      regions: program.regions,
      envReads: savedEnvReads,
      stringModuleBytes,
      extraDefLines,
      extraUnitLines,
      extraDefNames,
    });
    const hasProc = hasProcessWordInFiles(files);
    const resolvedEntry = system.resolvePath(fileName);
    missEntryCache = {
      programImageKey,
      hasProcessWord: hasProc,
      hostProcessKey: getHostProcessKeyFromHost(
        hasProc ? system.getProcess() : undefined,
        resolvedEntry,
      ),
      navigatorKey: JSON.stringify(system.getNavigator() ?? null),
      envReads: savedEnvReads,
    };
  }
  installCodeStore();
  return {
    name: "Program",
    source: ROOT,
    config: finalConfig,
    regions: program.regions,
    loadModule: code.loadModule,
    codeLength: laidOut.length,
    preparedModules: [...runtime.modules, view, code.programCode],
    typelessModules: compiled.typelessModules,
    learnKeys: (keys) =>
      compileToJsTla(source, fileName, runtime, {
        isModule,
        model,
        system,
        learned: [
          ...learned,
          ...keys.filter((key) => key === undefined || !isHostKey(key)).map(getLearnedSource),
        ],
        learnedHost: [
          ...(options.learnedHost ?? []),
          ...new Map(
            keys.flatMap((key): [string, Value][] =>
              key !== undefined && isHostKey(key) ? [[formatValue(key), key]] : [],
            ),
          ).values(),
        ],
      }),
    answerHost:
      runtime.realm.getLocale === undefined || isHostLearned
        ? undefined
        : (key) =>
            learnedHostTexts.has(formatValue(key)) ? undefined : getHostAnswer(key, runtime.realm),
    entryCache: missEntryCache,
  };
};
